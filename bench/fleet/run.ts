// The fleet harness: the real runtime under N concurrent agent sessions. Written to be run when the machine is quiet.
//
//   node bench/fleet/run.ts                           ramp 10,50,200,1000; 6 steps per session; 10% ghost, 2% chrome
//   node bench/fleet/run.ts --ramp 2 --steps 3 --ghost 0 --chrome 0     the tiny smoke (wire only, seconds)
//   node bench/fleet/run.ts --compare playwright-mcp  the same N and steps against one Playwright MCP per session
//
// What it does per stage N: starts the local farm (bench/sites/farm.ts, in this process, so it is not counted),
// starts a fresh `agentweb serve` (src/cli.ts) with an in-memory store and a throwaway home, opens N sessions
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
const AW = process.env.AGENTWEB_CLI ? ['node', process.env.AGENTWEB_CLI] : ['node', join(REPO, 'src', 'cli.ts')];
const PAGE_BYTES = 4096;

// seeded randomness, so two runs do the same thing
let rs = SEED >>> 0 || 1;
const rnd = () => ((rs = (Math.imul(rs, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const pct = (a: number[], p: number) => (a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : NaN);

// process tree measurement (same method as bench/vs-playwright/run.mjs)
function procs() {
  const m = new Map<number, { ppid: number; rss: number }>();
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const st = readFileSync(`/proc/${d}/stat`, 'utf8');
      const rest = st.slice(st.lastIndexOf(')') + 2).split(' ');
      m.set(Number(d), { ppid: Number(rest[1]), rss: Number(rest[21]) * PAGE_BYTES });
    } catch {}
  }
  return m;
}
function treeOf(root: number, all: Map<number, { ppid: number }>) {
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
interface Mem { rssNow: number; rssPeak: number; pssPeak: number; procsPeak: number }
function watchTree(root: () => number | undefined, onCap: () => void): { mem: Mem; stop(): void } {
  const mem: Mem = { rssNow: 0, rssPeak: 0, pssPeak: 0, procsPeak: 0 };
  let n = 0;
  let capHit = false;
  const t = setInterval(() => {
    const r = root();
    if (!r) return;
    const all = procs();
    const tree = treeOf(r, all);
    let rss = 0;
    for (const p of tree) rss += all.get(p)?.rss ?? 0;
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
const scriptBlocks = (u: string, tier: 'ghost' | 'chrome') => [
  [`engine('${tier}'); open('${u}/spa-preact/')`, `find('price')`],
  [`engine('${tier}'); open('${u}/spa-preact/')`, `read()`],
  [`engine('${tier}'); open('${u}/spa-preact/')`, `links()`],
];
type Tier = 'wire' | 'ghost' | 'chrome';
const tierOf = (i: number, n: number): Tier => (i < Math.round(n * CHROME) ? 'chrome' : i < Math.round(n * CHROME) + Math.round(n * GHOST) ? 'ghost' : 'wire');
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

// agentweb stage
async function agentwebStage(n: number, farm: Farm): Promise<StageResult> {
  // the per-tenant cap (32 runs) is split across workers, so with W workers put fewer sessions on each tenant
  const perTenant = Number(WORKERS) > 1 ? Math.max(1, Math.floor(16 / Number(WORKERS))) : 16;
  const tenants = Math.max(1, Math.ceil(n / perTenant));
  const keys = Array.from({ length: tenants }, (_, k) => `fleetkey${k}=t${k}`).join(',');
  const home = mkdtempSync(join(tmpdir(), 'aw-fleet-'));
  const port = await freePort();
  const extra = [...(WORKERS ? ['--workers', WORKERS] : []), ...(CHROME === 0 ? ['--no-chrome'] : []), ...(CHROME === 0 && GHOST === 0 ? ['--no-ghost'] : [])];
  const child: ChildProcess = spawn(AW[0], [...AW.slice(1), 'serve', '--port', String(port), ...extra], {
    cwd: REPO,
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe'],
    // with several workers a session lives in the store between steps, so it must be one they all share
    env: { ...process.env, AGENTWEB_STORE: WORKERS && Number(WORKERS) !== 1 ? `sqlite:${join(home, 'fleet.db')}` : 'memory:', AGENTWEB_HOME: home, AGENTWEB_KEYS: keys, AGENTWEB_SECRET: 'fleet-secret-0123456789abcdef', AGENTWEB_ALLOW_PRIVATE: '1', AGENTWEB_NO_SANDBOX: '1', AGENTWEB_USAGE_LOG: '', AGENTWEB_ATLAS: '0' },
  });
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
      if (i > 300) throw new Error('agentweb serve did not start:\n' + stderr);
      await sleep(100);
    }
    await sleep(500);
    const rssIdle = w.mem.rssNow;
    w.mem.rssPeak = rssIdle;
    farm.reset();
    const o0 = originTotal(farm.state());
    const rows: Row[] = [];
    const tiers = { wire: 0, ghost: 0, chrome: 0 };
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
    const origin = originTotal(farm.state()) - o0;
    const fetches = rows.reduce((a, r) => a + r.fetches, 0);
    return {
      tool: 'agentweb', n, steps: STEPS, tiers, wallS, sessionsDone: done, sessionsPerSec: done / wallS, stepsDone: rows.length,
      failures: rows.filter((r) => !r.ok).length, failureKinds: kinds(rows),
      rssIdleMB: rssIdle / 1024 ** 2, rssPeakMB: w.mem.rssPeak / 1024 ** 2, pssPeakMB: w.mem.pssPeak / 1024 ** 2,
      rssPerSessionMB: (w.mem.rssPeak - rssIdle) / 1024 ** 2 / n, procsPeak: w.mem.procsPeak,
      latency: summarize(rows), originRequests: origin, runtimeFetches: fetches, originPerStep: origin / Math.max(1, rows.length), originOverFetches: origin / Math.max(1, fetches),
      stoppedEarly: aborted,
    };
  } finally {
    w.stop();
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
  console.error(`farm at ${farm.url}; ramp ${RAMP.join(',')}; ${STEPS} steps; ghost ${GHOST} chrome ${CHROME}; mem cap ${CAP_GB} GB`);
  const results: StageResult[] = [];
  const tools = COMPARE ? (['agentweb', 'playwright-mcp'] as const) : (['agentweb'] as const);
  try {
    for (const n of RAMP) {
      let stop = false;
      for (const tool of tools) {
        console.error(`-- ${tool} N=${n}`);
        const r = tool === 'agentweb' ? await agentwebStage(n, farm) : await playwrightStage(n, farm);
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
    `steps/session ${STEPS}, think 0..${THINK} ms, ghost share ${GHOST}, chrome share ${CHROME}, memory cap ${CAP_GB} GB, seed ${SEED}, ${AW.join(' ')}`,
    '',
    '| tool | N | sessions done | sessions/s | failed steps | step p50 / p95 / p99 ms | tree RSS idle MB | tree RSS peak MB | PSS peak MB | RSS per session MB | procs peak | origin requests | runtime fetches | origin per step | note |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...results.map((r) => `| ${r.tool} | ${r.n} | ${r.sessionsDone} | ${f(r.sessionsPerSec, 2)} | ${r.failures} | ${lat(r)} | ${f(r.rssIdleMB)} | ${f(r.rssPeakMB)} | ${f(r.pssPeakMB)} | ${f(r.rssPerSessionMB, 2)} | ${r.procsPeak} | ${r.originRequests} | ${r.runtimeFetches || '-'} | ${f(r.originPerStep, 2)} | ${r.stoppedEarly ?? ''} |`),
    '',
    'Per tier (agentweb), step latency p50 / p95 / p99 ms (successful steps):',
    '',
    ...results.filter((r) => r.tool === 'agentweb').map((r) => `- N=${r.n}: ` + Object.entries(r.latency).filter(([k]) => k !== 'all').map(([k, v]) => `${k} ${f(v.p50)} / ${f(v.p95)} / ${f(v.p99)} (${v.n})`).join('; ')),
    ...results.filter((r) => Object.keys(r.failureKinds).length).map((r) => `- failures ${r.tool} N=${r.n}: ` + JSON.stringify(r.failureKinds)),
    '',
  ].join('\n');
  mkdirSync(OUT, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  writeFileSync(join(OUT, `${stamp}.json`), JSON.stringify({ config: { RAMP, STEPS, GHOST, CHROME, THINK, CAP_GB, SEED, WORKERS, COMPARE }, results }, null, 2));
  writeFileSync(join(OUT, `${stamp}.md`), md);
  console.log(md);
  console.error(`wrote ${join(OUT, stamp)}.{json,md}`);
}
await main();
