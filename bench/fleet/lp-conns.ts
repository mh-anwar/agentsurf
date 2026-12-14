// How many concurrent CDP sessions one `lightpanda serve` holds, and how it fails past that: the binary alone,
// without agentsurf. For each K it starts a fresh server (TCP, the engine's flags), opens K WebSocket connections at
// once, and on each: createTarget, attach, navigate to the farm's Preact store, evaluate the title. All K stay open
// until every one is done, then the server is checked (alive? exit code/signal, stderr tail, RSS).
//
//   node bench/fleet/lp-conns.ts [--k 16,32,48,64,96,128] [--max-conn 64] [--page /spa-preact/] [--out DIR]
//
// LIGHTPANDA=<bin> (default ~/.cache/agentsurf-lightpanda/1.0.7/lightpanda-x86_64-linux).
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFarm } from '../sites/farm.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (k: string, d: string) => {
  const i = args.indexOf(`--${k}`);
  return i < 0 ? d : args[i + 1];
};
const KS = opt('k', '16,32,48,64,96,128').split(',').map(Number);
const MAX_CONN = opt('max-conn', '64');
const PAGE = opt('page', '/spa-preact/');
const OUT = opt('out', join(HERE, 'results'));
const LABEL = opt('label', '');
const BIN = process.env.LIGHTPANDA ?? join(process.env.HOME ?? '', '.cache/agentsurf-lightpanda/1.0.7/lightpanda-x86_64-linux');
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const freePort = () =>
  new Promise<number>((r) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => r(p));
    });
  });
const rssMB = (pid: number) => {
  try {
    return (Number(readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')[21]) * 4096) / 1024 ** 2;
  } catch {
    return NaN;
  }
};

class Cdp {
  private id = 0;
  private wait = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>();
  closed = '';
  private ws: WebSocket;
  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      const w = m.id !== undefined && this.wait.get(m.id);
      if (!w) return;
      this.wait.delete(m.id);
      if (m.error) w.rej(new Error(`${m.error.message}`));
      else w.res(m.result);
    };
    ws.onclose = (ev) => {
      this.closed = `closed ${ev.code}`;
      for (const w of this.wait.values()) w.rej(new Error(`connection ${this.closed}`));
      this.wait.clear();
    };
  }
  static open(url: string, ms: number) {
    return new Promise<Cdp>((res, rej) => {
      const ws = new WebSocket(url);
      const t = setTimeout(() => (ws.close(), rej(new Error('connect timeout'))), ms);
      ws.onopen = () => (clearTimeout(t), res(new Cdp(ws)));
      ws.onerror = () => (clearTimeout(t), rej(new Error('connect error')));
    });
  }
  send(method: string, params: object = {}, sessionId?: string, ms = 20_000) {
    const id = ++this.id;
    return new Promise<any>((res, rej) => {
      const t = setTimeout(() => (this.wait.delete(id), rej(new Error(`${method} timeout`))), ms);
      this.wait.set(id, { res: (v) => (clearTimeout(t), res(v)), rej: (e) => (clearTimeout(t), rej(e)) });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  close() {
    this.ws.close();
  }
}

interface Row { k: number; ok: number; failed: number; errors: Record<string, number>; aliveAfter: boolean; exit?: string; rssPeakMB: number; wallS: number; p50: number; p95: number; stderrTail: string }

async function stage(k: number, farmUrl: string): Promise<Row> {
  const port = await freePort();
  const child = spawn(BIN, ['serve', '--host', '127.0.0.1', '--port', String(port), '--cdp-max-connections', MAX_CONN, '--load-resources', 'stylesheet', '--load-resources', 'iframe', '--disable-metrics', '--log-level', 'warn'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, LIGHTPANDA_DISABLE_TELEMETRY: 'true' },
  });
  let stderr = '';
  child.stderr!.on('data', (d) => (stderr = (stderr + d).slice(-3000)));
  let exit: string | undefined;
  child.on('exit', (code, sig) => (exit = `code ${code} signal ${sig}`));
  let rssPeak = 0;
  const t = setInterval(() => (rssPeak = Math.max(rssPeak, rssMB(child.pid!) || 0)), 100);
  try {
    let ver: { webSocketDebuggerUrl?: string } = {};
    for (let i = 0; i < 100 && !ver.webSocketDebuggerUrl; i++) {
      try {
        ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
      } catch {
        await sleep(100);
      }
    }
    const ws = ver.webSocketDebuggerUrl ?? `ws://127.0.0.1:${port}/`;
    const errors: Record<string, number> = {};
    const ms: number[] = [];
    const conns: Cdp[] = [];
    const t0 = performance.now();
    const one = async () => {
      const s = performance.now();
      const c = await Cdp.open(ws, 10_000);
      conns.push(c);
      const { targetId } = await c.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await c.send('Target.attachToTarget', { targetId, flatten: true });
      await c.send('Page.enable', {}, sessionId);
      await c.send('Page.navigate', { url: farmUrl + PAGE }, sessionId);
      const r = await c.send('Runtime.evaluate', { expression: 'document.title + "|" + document.querySelectorAll("*").length', returnByValue: true }, sessionId);
      if (!r?.result?.value) throw new Error('no title');
      ms.push(performance.now() - s);
    };
    const rs = await Promise.allSettled(Array.from({ length: k }, one));
    const wallS = (performance.now() - t0) / 1000;
    for (const r of rs) if (r.status === 'rejected') errors[String(r.reason?.message ?? r.reason).slice(0, 60)] = (errors[String(r.reason?.message ?? r.reason).slice(0, 60)] ?? 0) + 1;
    await sleep(300);
    const aliveAfter = exit === undefined;
    for (const c of conns) c.close();
    ms.sort((a, b) => a - b);
    const ok = rs.filter((r) => r.status === 'fulfilled').length;
    return { k, ok, failed: k - ok, errors, aliveAfter, exit, rssPeakMB: rssPeak, wallS, p50: ms[Math.floor(ms.length / 2)] ?? NaN, p95: ms[Math.floor(ms.length * 0.95)] ?? NaN, stderrTail: stderr.slice(-600) };
  } finally {
    clearInterval(t);
    child.kill('SIGKILL');
  }
}

const farm = await startFarm({ seed: 7 });
const rows: Row[] = [];
try {
  for (const k of KS) {
    const r = await stage(k, farm.url);
    rows.push(r);
    console.error(`K=${k}: ${r.ok} ok, ${r.failed} failed, server ${r.aliveAfter ? 'alive' : 'EXITED ' + r.exit}, rss peak ${r.rssPeakMB.toFixed(0)} MB ${JSON.stringify(r.errors)}`);
  }
} finally {
  await farm.close();
}
const f = (x: number, d = 0) => (Number.isFinite(x) ? x.toFixed(d) : '-');
const md = [
  `# lightpanda serve: concurrent CDP sessions ${new Date().toISOString()}`,
  '',
  `${BIN}, --cdp-max-connections ${MAX_CONN}, page ${PAGE}, one connection + target per session, all held open`,
  '',
  '| K | ok | failed | server after | RSS peak MB | MB per session | wall s | p50 / p95 ms | errors |',
  '|---|---|---|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.k} | ${r.ok} | ${r.failed} | ${r.aliveAfter ? 'alive' : 'exited (' + r.exit + ')'} | ${f(r.rssPeakMB)} | ${f(r.rssPeakMB / r.k, 1)} | ${f(r.wallS, 1)} | ${f(r.p50)} / ${f(r.p95)} | ${Object.entries(r.errors).map(([e, n]) => `${e} x${n}`).join('; ')} |`),
  '',
  ...rows.filter((r) => r.stderrTail.trim()).map((r) => `- K=${r.k} stderr tail: \`${r.stderrTail.replace(/\s+/g, ' ').slice(-300)}\``),
  '',
].join('\n');
mkdirSync(OUT, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-lp-conns' + (LABEL ? '-' + LABEL : '');
writeFileSync(join(OUT, `${stamp}.json`), JSON.stringify({ config: { KS, MAX_CONN, PAGE, BIN }, rows }, null, 2));
writeFileSync(join(OUT, `${stamp}.md`), md);
console.log(md);
