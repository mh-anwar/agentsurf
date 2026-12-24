// The fleet harness: the real runtime under N concurrent agent sessions. Written to be run when the machine is quiet.
//
//   node bench/fleet/run.ts                           ramp 10,50,200,1000; 6 steps per session; 10% ghost, 2% chrome
//   node bench/fleet/run.ts --ramp 2 --steps 3 --ghost 0 --chrome 0     the tiny smoke (wire only, seconds)
//   node bench/fleet/run.ts --compare playwright-mcp  the same N and steps against one Playwright MCP per session
//
// What it does per stage N: starts the local farm (bench/sites/farm.ts, in this process, so it is not counted),
// starts a fresh `agentsurf serve` (src/cli.ts) with an in-memory store and a throwaway home, opens N sessions
// at once (REST POST /v1/run, one session name each, spread over tenants so the per-tenant cap of 32 runs does
// not throttle), and each session runs a short program of --steps steps. A session's tier is fixed by its
// index: the first round(N*chrome) are chrome, the next round(N*ghost) are ghost, the rest wire.
// Measured: RSS (and PSS where /proc allows) of the server's whole process tree sampled every 250 ms, step
// latency p50/p95/p99 per tier, origin requests the farm saw, fetches the runtime reports, failures, sessions/s.
// A memory cap ends the stage and the ramp early. Output: results/<stamp>.json and results/<stamp>.md.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFarm } from '../sites/farm.ts';
import { McpClient } from '../baselines/mcp-client.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const args = process.argv.slice(2);
const opt = (k: string, d: string) => {
  const i = args.indexOf(`--${k}`);
  return i < 0 ? d : args[i + 1];
};
const RAMP = opt('ramp', '10,50,200,1000').split(',').map(Number);
const STEPS = Number(opt('steps', '6'));
const GHOST = Number(opt('ghost', '0.1'));
const CHROME = Number(opt('chrome', '0.02'));
const THINK = Number(opt('think-ms', '200')); // an agent thinks between steps: uniform 0..THINK ms
const CAP_GB = Number(opt('mem-cap-gb', '16')); // tree RSS above this stops the stage and the ramp
const WORKERS = opt('workers', '');
const COMPARE = opt('compare', '');
const OUT = opt('out', join(HERE, 'results'));
const SEED = Number(opt('seed', '7'));
const LAUNCH_PER_SEC = Number(opt('launch-per-sec', '0')); // 0 = all sessions start together
const STEP_TIMEOUT = Number(opt('step-timeout-ms', '60000'));
// which engine the light share (--ghost) runs on: ghost (in-process script engine) or lightpanda (one shared
// `lightpanda serve`, one CDP connection per session)
const LIGHT = opt('light', 'ghost') as 'ghost' | 'lightpanda';
if (LIGHT !== 'ghost' && LIGHT !== 'lightpanda') throw new Error(`--light takes ghost or lightpanda, got ${LIGHT}`);
const LIGHTPANDA_BIN = process.env.AGENTSURF_LIGHTPANDA ?? join(process.env.HOME ?? '', '.cache/agentsurf-lightpanda/1.0.7/lightpanda-x86_64-linux');
// the session store of `serve`: memory (1 worker), sqlite (default with workers), or a redis:// URL
const STORE = opt('store', '');
// --target stub: a do-nothing HTTP server instead of `agentsurf serve`, to measure the load generator's own ceiling
const TARGET = opt('target', 'agentsurf');
const STUB_MS = Number(opt('stub-ms', '0'));
const LABEL = opt('label', ''); // appended to the result file names
const KILL_GRACE = Number(opt('kill-grace-ms', '500')); // after a stage, ms the server gets to exit before its group is killed
const AW = process.env.AGENTSURF_CLI ? ['node', process.env.AGENTSURF_CLI] : ['node', join(REPO, 'src', 'cli.ts')];
const PAGE_BYTES = 4096;

// seeded randomness, so two runs do the same thing
let rs = SEED >>> 0 || 1;
const rnd = () => ((rs = (Math.imul(rs, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const pct = (a: number[], p: number) => (a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : NaN);

// process tree measurement (same method as bench/vs-playwright/run.mjs)
interface Proc { ppid: number; rss: number; comm: string; cpu: number }
function procs() {
  const m = new Map<number, Proc>();
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const st = readFileSync(`/proc/${d}/stat`, 'utf8');
      const rest = st.slice(st.lastIndexOf(')') + 2).split(' ');
      // rest[k] is field k+3 of proc(5): ppid 4, utime 14, stime 15, rss 24 (pages); cpu in clock ticks (100 Hz)
      const comm = st.slice(st.indexOf('(') + 1, st.lastIndexOf(')'));
      m.set(Number(d), { ppid: Number(rest[1]), rss: Number(rest[21]) * PAGE_BYTES, comm, cpu: Number(rest[11]) + Number(rest[12]) });
    } catch {}
  }
  return m;
}
function treeOf(root: number, all: Map<number, Proc>) {
  const out = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, p] of all) if (!out.has(pid) && out.has(p.ppid)) (out.add(pid), (grew = true));
  }
  return out;
}
function pss(pid: number): number | undefined {
  try {
    const m = /^Pss:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'));
    return m ? Number(m[1]) * 1024 : undefined;
  } catch {
    return undefined;
  }
}
interface Mem { rssNow: number; rssPeak: number; pssPeak: number; procsPeak: number; lpRssPeak: number; lpProcs: number; cpu: Map<number, number> }
/** CPU seconds the tree used since `from` (a snapshot of mem.cpu); a process that exited counts up to its last sample */
const cpuSince = (mem: Mem, from: Map<number, number>) => {
  let t = 0;
  for (const [pid, c] of mem.cpu) t += c - (from.get(pid) ?? 0);
  return t / 100;
};
function watchTree(root: () => number | undefined, onCap: () => void): { mem: Mem; stop(): void } {
  const mem: Mem = { rssNow: 0, rssPeak: 0, pssPeak: 0, procsPeak: 0, lpRssPeak: 0, lpProcs: 0, cpu: new Map() };
  let n = 0;
  let capHit = false;
  const t = setInterval(() => {
    const r = root();
    if (!r) return;
    const all = procs();
    const tree = treeOf(r, all);
    let rss = 0;
    let lp = 0;
    let lpn = 0;
    for (const p of tree) {
      const x = all.get(p);
      if (!x) continue;
      rss += x.rss;
      mem.cpu.set(p, x.cpu);
      if (x.comm.startsWith('lightpanda')) (lp += x.rss), lpn++;
    }
    mem.lpRssPeak = Math.max(mem.lpRssPeak, lp);
    mem.lpProcs = Math.max(mem.lpProcs, lpn);
    mem.rssNow = rss;
    mem.rssPeak = Math.max(mem.rssPeak, rss);
    mem.procsPeak = Math.max(mem.procsPeak, tree.size);
    if (n++ % 8 === 0) {
      let ps = 0;
      for (const p of tree) ps += pss(p) ?? all.get(p)?.rss ?? 0;
      mem.pssPeak = Math.max(mem.pssPeak, ps);
    }
    if (rss > CAP_GB * 1024 ** 3 && !capHit) {
      capHit = true;
      onCap();
    }
  }, 250);
  return { mem, stop: () => clearInterval(t) };
}

// The programs: realistic short sessions on the farm.
// wire: server-rendered pages only. ghost: a script-built page (the Preact store) on the script engine.
// chrome: the same page on the real browser. Steps cycle through the list.
// Blocks of two steps (open, then look); a session starts at its own block so the origin sees a mix of pages.
const wireBlocks = (u: string) => [
  [`open('${u}/shop/')`, `find('cheapest')`],
  [`open('${u}/news/')`, `read()`],
  [`open('${u}/docs/')`, `find('configuration')`],
  [`open('${u}/forms/')`, `links()`],
];
const scriptBlocks = (u: string, tier: 'ghost' | 'lightpanda' | 'chrome') => [
  [`engine('${tier}'); open('${u}/spa-preact/')`, `find('price')`],
  [`engine('${tier}'); open('${u}/spa-preact/')`, `read()`],
  [`engine('${tier}'); open('${u}/spa-preact/')`, `links()`],
];
type Tier = 'wire' | 'ghost' | 'lightpanda' | 'chrome';
const tierOf = (i: number, n: number): Tier => (i < Math.round(n * CHROME) ? 'chrome' : i < Math.round(n * CHROME) + Math.round(n * GHOST) ? LIGHT : 'wire');
const programs = (u: string, tier: Tier, i: number) => {
  const bl = tier === 'wire' ? wireBlocks(u) : scriptBlocks(u, tier);
  const out: string[] = [];
  for (let k = 0; out.length < STEPS; k++) out.push(...bl[(k + i) % bl.length]);
  return out.slice(0, STEPS);
};

interface Row { tier: string; ms: number; ok: boolean; fetches: number; err?: string }
interface StageResult {
  tool: string; n: number; steps: number; tiers: Record<string, number>; wallS: number; sessionsDone: number; sessionsPerSec: number;
  stepsDone: number; failures: number; failureKinds: Record<string, number>;
  rssIdleMB: number; rssPeakMB: number; pssPeakMB: number; rssPerSessionMB: number; procsPeak: number;
  latency: Record<string, { n: number; p50: number; p95: number; p99: number }>;
  originRequests: number; runtimeFetches: number; originPerStep: number; originOverFetches: number;
  stoppedEarly?: string;
  /** what ran: the light engine, the store, the target (agentsurf or stub) */
  light?: string; store?: string; target?: string;
  /** lightpanda server process(es) in the tree: RSS peak (included in rssPeakMB) and how many */
  lightpandaRssPeakMB?: number; lightpandaProcs?: number;
  /** CPU seconds over the stage: the server tree, and this generator process (which also hosts the farm) */
  serverCpuS?: number; genCpuS?: number;
  /** the generator's event loop delay over the stage (ms): if this is high, latency measures the generator */
  genLoopP99Ms?: number; genLoopMaxMs?: number;
  /** the runtime's own counters from /metrics at the end of the stage (engine pools, store), summed over workers */
  runtimeMetrics?: Record<string, number>;
}
type Farm = Awaited<ReturnType<typeof startFarm>>;

const freePort = () =>
  new Promise<number>((r) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => r(p));
    });
  });

function summarize(rows: Row[]) {
  const by: Record<string, number[]> = {};
  for (const r of rows) if (r.ok) ((by[r.tier] ??= []).push(r.ms), (by.all ??= []).push(r.ms));
  const out: StageResult['latency'] = {};
  for (const [k, v] of Object.entries(by)) {
    v.sort((a, b) => a - b);
    out[k] = { n: v.length, p50: pct(v, 0.5), p95: pct(v, 0.95), p99: pct(v, 0.99) };
  }
  return out;
}
const kinds = (rows: Row[]) => {
  const k: Record<string, number> = {};
  for (const r of rows) if (!r.ok) k[r.err ?? 'unknown'] = (k[r.err ?? 'unknown'] ?? 0) + 1;
  return k;
};
const originTotal = (s: { misc: { requests: Record<string, number> } }) => Object.values(s.misc.requests).reduce((a, b) => a + b, 0);

// FLUSHDB on a redis:// store before a stage, so sessions of the previous stage are not found
async function flushRedis(url: string) {
  const { connect } = await import('node:net');
  const u = new URL(url);
  const db = u.pathname.replace('/', '') || '0';
  await new Promise<void>((resolve, reject) => {
    const sock = connect(Number(u.port || 6379), u.hostname);
    let got = '';
    sock.on('data', (d) => {
      got += d;
      if ((got.match(/\+OK\r\n/g) ?? []).length >= 2) (sock.end(), resolve());
      else if (got.startsWith('-')) (sock.end(), reject(new Error('redis: ' + got.trim())));
    });
    sock.on('error', reject);
    sock.write(`*2\r\n$6\r\nSELECT\r\n$${db.length}\r\n${db}\r\n*1\r\n$7\r\nFLUSHDB\r\n`);
  });
}
const storeFor = (home: string) => {
  if (STORE === 'memory') return 'memory:';
  if (STORE === 'sqlite') return `sqlite:${join(home, 'fleet.db')}`;
  if (STORE) return STORE;
  // with several workers a session lives in the store between steps, so it must be one they all share
  return WORKERS && Number(WORKERS) !== 1 ? `sqlite:${join(home, 'fleet.db')}` : 'memory:';
};
// The stub target: answers /healthz and POST /v1/run with a fixed ok reply (after --stub-ms), nothing else.
const STUB = `const http=require('http');const ms=Number(process.env.STUB_MS)||0;const body=JSON.stringify({ok:true,text:'x'.repeat(600),stats:{fetches:0}});
http.createServer((q,r)=>{q.resume();q.on('end',()=>{const send=()=>{r.writeHead(200,{'content-type':'application/json'});r.end(body)};ms?setTimeout(send,ms):send()})}).listen(Number(process.env.PORT),'127.0.0.1');`;

// agentsurf stage
async function agentsurfStage(n: number, farm: Farm): Promise<StageResult> {
  // the per-tenant cap (32 runs) is split across workers, so with W workers put fewer sessions on each tenant
  const perTenant = Number(WORKERS) > 1 ? Math.max(1, Math.floor(16 / Number(WORKERS))) : 16;
  const tenants = Math.max(1, Math.ceil(n / perTenant));
  const keys = Array.from({ length: tenants }, (_, k) => `fleetkey${k}=t${k}`).join(',');
  const home = mkdtempSync(join(tmpdir(), 'aw-fleet-'));
  const port = await freePort();
  const extra = [...(WORKERS ? ['--workers', WORKERS] : []), ...(CHROME === 0 ? ['--no-chrome'] : []), ...((CHROME === 0 && GHOST === 0) || LIGHT !== 'ghost' ? ['--no-ghost'] : [])];
  const store = storeFor(home);
  if (TARGET !== 'stub' && store.startsWith('redis')) await flushRedis(store);
  const env = { ...process.env, AGENTSURF_USAGE_TEST: '1', AGENTSURF_STORE: store, AGENTSURF_HOME: home, AGENTSURF_KEYS: keys, AGENTSURF_SECRET: 'fleet-secret-0123456789abcdef', AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_NO_SANDBOX: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0', ...(LIGHT === 'lightpanda' ? { AGENTSURF_LIGHT: 'lightpanda', AGENTSURF_LIGHTPANDA: LIGHTPANDA_BIN } : {}) };
  const child: ChildProcess =
    TARGET === 'stub'
      ? spawn(process.execPath, ['-e', STUB], { detached: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, PORT: String(port), STUB_MS: String(STUB_MS) } })
      : spawn(AW[0], [...AW.slice(1), 'serve', '--port', String(port), ...extra], { cwd: REPO, detached: true, stdio: ['ignore', 'ignore', 'pipe'], env });
  let stderr = '';
  child.stderr!.on('data', (d) => {
    stderr = (stderr + d).slice(-4000);
  });
  const base = `http://127.0.0.1:${port}`;
  let aborted: string | undefined;
  const w = watchTree(
    () => child.pid,
    () => (aborted = `memory cap ${CAP_GB} GB reached (${(w.mem.rssNow / 1024 ** 3).toFixed(1)} GB tree RSS)`),
  );
  try {
    for (let i = 0; ; i++) {
      try {
        if ((await fetch(`${base}/healthz`)).ok) break;
      } catch {}
      if (i > 300) throw new Error('agentsurf serve did not start:\n' + stderr);
      await sleep(100);
    }
    await sleep(500);
    const rssIdle = w.mem.rssNow;
    w.mem.rssPeak = rssIdle;
    w.mem.lpRssPeak = 0;
    const cpu0 = new Map(w.mem.cpu);
    const gen0 = process.cpuUsage();
    const loop = monitorEventLoopDelay({ resolution: 10 });
    loop.enable();
    farm.reset();
    const o0 = originTotal(farm.state());
    const rows: Row[] = [];
    const tiers: Record<Tier, number> = { wire: 0, ghost: 0, lightpanda: 0, chrome: 0 };
    let done = 0;
    const t0 = performance.now();
    const session = async (i: number) => {
      const tier = tierOf(i, n);
      tiers[tier]++;
      if (LAUNCH_PER_SEC) await sleep((i / LAUNCH_PER_SEC) * 1000);
      const key = `fleetkey${i % tenants}`;
      let finished = true;
      for (const run of programs(farm.url, tier, i)) {
        if (aborted) {
          finished = false;
          break;
        }
        const s = performance.now();
        try {
          const res = await fetch(`${base}/v1/run`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
            body: JSON.stringify({ run, session: `s${i}` }),
            signal: AbortSignal.timeout(STEP_TIMEOUT),
          });
          const j = (await res.json().catch(() => ({}))) as { ok?: boolean; stats?: { fetches?: number }; message?: string; text?: string };
          const ok = res.status === 200 && j.ok === true;
          rows.push({ tier, ms: performance.now() - s, ok, fetches: j.stats?.fetches ?? 0, err: ok ? undefined : `http ${res.status}: ${(j.message ?? j.text ?? '').replace(/\s+/g, ' ').slice(0, 80)} [${run.slice(0, 20).replace(/http:\/\/[^/]+/, '')}]` });
        } catch (e) {
          rows.push({ tier, ms: performance.now() - s, ok: false, fetches: 0, err: (e as Error).name === 'TimeoutError' ? 'timeout' : 'network: ' + (e as Error).message.slice(0, 60) });
        }
        if (THINK) await sleep(rnd() * THINK);
      }
      if (finished) done++;
    };
    await Promise.all(Array.from({ length: n }, (_, i) => session(i)));
    const wallS = (performance.now() - t0) / 1000;
    loop.disable();
    const g = process.cpuUsage(gen0);
    const runtimeMetrics: Record<string, number> = {};
    if (TARGET !== 'stub') {
      try {
        const txt = await (await fetch(`${base}/metrics`, { headers: { authorization: 'Bearer fleetkey0' }, signal: AbortSignal.timeout(10_000) })).text();
        for (const line of txt.split('\n')) {
          const m = /^(\S*(?:lightpanda|ghost|chrome|store)_\S+)\s+(\S+)$/.exec(line);
          if (m) runtimeMetrics[m[1]] = Number(m[2]);
        }
      } catch {}
    }
    const origin = originTotal(farm.state()) - o0;
    const fetches = rows.reduce((a, r) => a + r.fetches, 0);
    return {
      light: LIGHT, store: store.split(':')[0], target: TARGET,
      lightpandaRssPeakMB: w.mem.lpRssPeak / 1024 ** 2, lightpandaProcs: w.mem.lpProcs,
      serverCpuS: cpuSince(w.mem, cpu0), genCpuS: (g.user + g.system) / 1e6,
      genLoopP99Ms: loop.percentile(99) / 1e6, genLoopMaxMs: loop.max / 1e6, runtimeMetrics,
      tool: 'agentsurf', n, steps: STEPS, tiers, wallS, sessionsDone: done, sessionsPerSec: done / wallS, stepsDone: rows.length,
      failures: rows.filter((r) => !r.ok).length, failureKinds: kinds(rows),
      rssIdleMB: rssIdle / 1024 ** 2, rssPeakMB: w.mem.rssPeak / 1024 ** 2, pssPeakMB: w.mem.pssPeak / 1024 ** 2,
      rssPerSessionMB: (w.mem.rssPeak - rssIdle) / 1024 ** 2 / n, procsPeak: w.mem.procsPeak,
      latency: summarize(rows), originRequests: origin, runtimeFetches: fetches, originPerStep: origin / Math.max(1, rows.length), originOverFetches: origin / Math.max(1, fetches),
      stoppedEarly: aborted,
    };
  } finally {
    w.stop();
    // the server first, so it shuts down its workers itself (and a --cpu-prof run writes its profiles), then the group
    try {
      process.kill(child.pid!, 'SIGTERM');
    } catch {}
    await sleep(KILL_GRACE);
    try {
      process.kill(-child.pid!, 'SIGTERM');
    } catch {}
    await sleep(500);
    try {
      process.kill(-child.pid!, 'SIGKILL');
    } catch {}
    rmSync(home, { recursive: true, force: true });
  }
}

// Playwright MCP stage: one server process (and so one browser) per session, which is how an agent harness runs it.
// Same farm, same pages, same number of steps: navigate for open(), a snapshot for everything else.
const PWMCP = process.env.PLAYWRIGHT_MCP_CLI ?? join(REPO, 'bench', 'baselines', 'node_modules', '@playwright', 'mcp', 'cli.js');
const readdirSafe = (d: string) => {
  try {
    return readdirSync(d);
  } catch {
    return [] as string[];
  }
};
const MSPW = join(process.env.HOME ?? '', '.cache/ms-playwright');
const CHROME_BIN =
  process.env.AW_BASELINE_CHROME ??
  readdirSafe(MSPW)
    .filter((d) => d.startsWith('chromium-'))
    .sort()
    .map((d) => join(MSPW, d, 'chrome-linux64/chrome'))
    .filter(existsSync)
    .pop() ??
  '';

async function playwrightStage(n: number, farm: Farm): Promise<StageResult> {
  farm.reset();
  const o0 = originTotal(farm.state());
  let aborted: string | undefined;
  const clients: McpClient[] = [];
  // the MCP servers are children of this process, so the tree is rooted at it (the farm and this script add a small constant)
  const rssIdle = procs().get(process.pid)?.rss ?? 0;
  const w = watchTree(
    () => process.pid,
    () => (aborted = `memory cap ${CAP_GB} GB reached`),
  );
  const rows: Row[] = [];
  let done = 0;
  const t0 = performance.now();
  const session = async (i: number) => {
    if (LAUNCH_PER_SEC) await sleep((i / LAUNCH_PER_SEC) * 1000);
    if (aborted) return;
    const c = new McpClient({ command: process.execPath, args: [PWMCP, '--headless', '--isolated', '--no-sandbox', '--executable-path', CHROME_BIN] }, { requestTimeoutMs: STEP_TIMEOUT });
    clients.push(c);
    try {
      await c.start();
    } catch (e) {
      rows.push({ tier: 'chrome', ms: 0, ok: false, fetches: 0, err: 'start: ' + (e as Error).message.slice(0, 60) });
      return;
    }
    let finished = true;
    for (const run of programs(farm.url, 'wire', i)) {
      if (aborted) {
        finished = false;
        break;
      }
      const open = /^open\('([^']+)'\)/.exec(run);
      const s = performance.now();
      try {
        const r = open ? await c.callTool('browser_navigate', { url: open[1] }) : await c.callTool('browser_snapshot', {});
        rows.push({ tier: 'chrome', ms: performance.now() - s, ok: !r.isError, fetches: 0, err: r.isError ? 'tool error' : undefined });
      } catch (e) {
        rows.push({ tier: 'chrome', ms: performance.now() - s, ok: false, fetches: 0, err: 'error: ' + (e as Error).message.slice(0, 60) });
      }
      if (THINK) await sleep(rnd() * THINK);
    }
    if (finished) done++;
  };
  await Promise.all(Array.from({ length: n }, (_, i) => session(i)));
  const wallS = (performance.now() - t0) / 1000;
  w.stop();
  await Promise.all(clients.map((c) => c.close().catch(() => {})));
  const origin = originTotal(farm.state()) - o0;
  return {
    tool: 'playwright-mcp', n, steps: STEPS, tiers: { chrome: n }, wallS, sessionsDone: done, sessionsPerSec: done / wallS, stepsDone: rows.length,
    failures: rows.filter((r) => !r.ok).length, failureKinds: kinds(rows),
    rssIdleMB: rssIdle / 1024 ** 2, rssPeakMB: w.mem.rssPeak / 1024 ** 2, pssPeakMB: w.mem.pssPeak / 1024 ** 2,
    rssPerSessionMB: (w.mem.rssPeak - rssIdle) / 1024 ** 2 / n, procsPeak: w.mem.procsPeak,
    latency: summarize(rows), originRequests: origin, runtimeFetches: 0, originPerStep: origin / Math.max(1, rows.length), originOverFetches: NaN,
    stoppedEarly: aborted,
  };
}

async function main() {
  if (COMPARE && COMPARE !== 'playwright-mcp') throw new Error(`--compare takes playwright-mcp, got ${COMPARE}`);
  if (COMPARE && (!existsSync(PWMCP) || !CHROME_BIN)) {
    console.error(`Playwright MCP is not installed (${PWMCP}) or no Chromium was found.\nInstall: (cd bench/baselines && npm install), or set PLAYWRIGHT_MCP_CLI and AW_BASELINE_CHROME.\nManual procedure: bench/fleet/README.md, "Comparing without the harness".`);
    process.exit(2);
  }
  const farm = await startFarm({ seed: SEED });
  const uptime = () => readFileSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3).join(' ');
  const loadBefore = uptime();
  console.error(`farm at ${farm.url}; ramp ${RAMP.join(',')}; ${STEPS} steps; light share ${GHOST} on ${LIGHT}, chrome ${CHROME}; store ${STORE || 'default'}; target ${TARGET}; mem cap ${CAP_GB} GB; load ${loadBefore}`);
  const results: StageResult[] = [];
  const tools = COMPARE ? (['agentsurf', 'playwright-mcp'] as const) : (['agentsurf'] as const);
  try {
    for (const n of RAMP) {
      let stop = false;
      for (const tool of tools) {
        console.error(`-- ${tool} N=${n}`);
        const r = tool === 'agentsurf' ? await agentsurfStage(n, farm) : await playwrightStage(n, farm);
        results.push(r);
        console.error(`   ${r.sessionsDone}/${n} sessions, ${r.failures} failed steps, peak ${r.rssPeakMB.toFixed(0)} MB${r.stoppedEarly ? ' STOPPED: ' + r.stoppedEarly : ''}`);
        if (r.stoppedEarly) stop = true;
      }
      if (stop) break;
    }
  } finally {
    await farm.close();
  }
  const f = (x: number, d = 0) => (Number.isFinite(x) ? x.toFixed(d) : '-');
  const lat = (r: StageResult) => (r.latency.all ? `${f(r.latency.all.p50)} / ${f(r.latency.all.p95)} / ${f(r.latency.all.p99)}` : '-');
  const md = [
    `# Fleet run ${new Date().toISOString()}`,
    '',
    `steps/session ${STEPS}, think 0..${THINK} ms, light share ${GHOST} on ${LIGHT}, chrome share ${CHROME}, workers ${WORKERS || '-'}, store ${results[0]?.store ?? '-'}, target ${TARGET}${TARGET === 'stub' ? ` (${STUB_MS} ms)` : ''}, memory cap ${CAP_GB} GB, seed ${SEED}, ${AW.join(' ')}`,
    '',
    `load average (1/5/15 min) before ${loadBefore}, after ${uptime()}`,
    '',
    '| tool | N | sessions done | sessions/s | failed steps | step p50 / p95 / p99 ms | tree RSS idle MB | tree RSS peak MB | PSS peak MB | RSS per session MB | procs peak | origin requests | runtime fetches | origin per step | note |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...results.map((r) => `| ${r.tool} | ${r.n} | ${r.sessionsDone} | ${f(r.sessionsPerSec, 2)} | ${r.failures} | ${lat(r)} | ${f(r.rssIdleMB)} | ${f(r.rssPeakMB)} | ${f(r.pssPeakMB)} | ${f(r.rssPerSessionMB, 2)} | ${r.procsPeak} | ${r.originRequests} | ${r.runtimeFetches || '-'} | ${f(r.originPerStep, 2)} | ${r.stoppedEarly ?? ''} |`),
    '',
    'Per tier (agentsurf), step latency p50 / p95 / p99 ms (successful steps):',
    '',
    ...results.filter((r) => r.tool === 'agentsurf').map((r) => `- N=${r.n}: ` + Object.entries(r.latency).filter(([k]) => k !== 'all').map(([k, v]) => `${k} ${f(v.p50)} / ${f(v.p95)} / ${f(v.p99)} (${v.n})`).join('; ')),
    ...results.filter((r) => Object.keys(r.failureKinds).length).map((r) => `- failures ${r.tool} N=${r.n}: ` + JSON.stringify(r.failureKinds)),
    ...results
      .filter((r) => r.runtimeMetrics && Object.keys(r.runtimeMetrics).length)
      .map((r) => `- runtime counters N=${r.n}: ` + Object.entries(r.runtimeMetrics!).filter(([k, v]) => v && /evictions|crashes|launches|contexts|waiting|busyRetries|errors/.test(k)).map(([k, v]) => `${k.replace(/^\S*?((?:lightpanda|ghost|chrome|store)_)/, '$1')} ${v}`).join(', ')),
    '',
    'CPU and the generator (server tree CPU s, its average cores = CPU s / wall s; generator = this process, which also serves the farm):',
    '',
    '| tool | N | wall s | server CPU s | server cores | generator CPU s | generator cores | generator loop delay p99 / max ms | lightpanda RSS peak MB (procs) |',
    '|---|---|---|---|---|---|---|---|---|',
    ...results.map((r) => `| ${r.tool} | ${r.n} | ${f(r.wallS, 1)} | ${f(r.serverCpuS ?? NaN, 1)} | ${f((r.serverCpuS ?? NaN) / r.wallS, 2)} | ${f(r.genCpuS ?? NaN, 1)} | ${f((r.genCpuS ?? NaN) / r.wallS, 2)} | ${f(r.genLoopP99Ms ?? NaN)} / ${f(r.genLoopMaxMs ?? NaN)} | ${r.lightpandaProcs ? `${f(r.lightpandaRssPeakMB ?? NaN)} (${r.lightpandaProcs})` : '-'} |`),
    '',
  ].join('\n');
  mkdirSync(OUT, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-') + (LABEL ? '-' + LABEL : '');
  writeFileSync(join(OUT, `${stamp}.json`), JSON.stringify({ config: { RAMP, STEPS, GHOST, LIGHT, CHROME, THINK, CAP_GB, SEED, WORKERS, STORE, TARGET, STUB_MS, COMPARE, loadBefore, loadAfter: uptime() }, results }, null, 2));
  writeFileSync(join(OUT, `${stamp}.md`), md);
  console.log(md);
  console.error(`wrote ${join(OUT, stamp)}.{json,md}`);
}
await main();
