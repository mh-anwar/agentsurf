// A tiny raw CDP client over WebSocket (Node's global WebSocket), plus helpers to start lightpanda or Chrome
// with a debugging port. Used by the bench/lightpanda scripts only; the engine has its own client (src/engines/chrome/cdp.ts).

import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

export const LIGHTPANDA_BIN = process.env.LIGHTPANDA_BIN || join(homedir(), '.cache/agentsurf-lightpanda/1.0.7/lightpanda-x86_64-linux');
import { findBrowser } from '../../src/engines/chrome/launch.ts';

/** The browser the chrome engine itself would pick (a Playwright headless shell here). */
export const CHROME_BIN = findBrowser() || '/usr/bin/google-chrome';

export class CdpErr extends Error {
  method: string;
  constructor(method: string, msg: string) {
    super(msg);
    this.method = method;
  }
}

type Listener = (params: any, sessionId: string) => void;

export class Conn {
  ws: WebSocket;
  private id = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; method: string; timer: NodeJS.Timeout }>();
  private listeners = new Map<string, Set<Listener>>();
  closed = '';

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id !== undefined) {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        clearTimeout(p.timer);
        if (m.error) p.reject(new CdpErr(p.method, m.error.message + (m.error.data ? ` (${m.error.data})` : '')));
        else p.resolve(m.result ?? {});
        return;
      }
      for (const key of [m.method, `${m.method}@${m.sessionId ?? ''}`]) for (const fn of this.listeners.get(key) ?? []) fn(m.params ?? {}, m.sessionId ?? '');
    };
    ws.onclose = () => {
      this.closed = 'closed';
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new CdpErr(p.method, 'connection closed'));
      }
      this.pending.clear();
    };
  }

  static open(url: string): Promise<Conn> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.onopen = () => resolve(new Conn(ws));
      ws.onerror = (e: any) => reject(new Error('websocket: ' + (e?.message ?? 'error')));
    });
  }

  send<T = any>(method: string, params: object = {}, sessionId?: string, timeoutMs = 8000): Promise<T> {
    if (this.closed) return Promise.reject(new CdpErr(method, 'connection closed'));
    const id = ++this.id;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CdpErr(method, `no answer in ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, method, timer });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }

  /** `method` alone matches every session; `method@sessionId` one session. Returns an unsubscribe function. */
  on(key: string, fn: Listener): () => void {
    let s = this.listeners.get(key);
    if (!s) this.listeners.set(key, (s = new Set()));
    s.add(fn);
    return () => s!.delete(fn);
  }

  /** Resolve with the first event matching `pred` within `ms`, else undefined. */
  wait(key: string, ms: number, pred: (p: any) => boolean = () => true): Promise<any | undefined> {
    return new Promise((resolve) => {
      const off = this.on(key, (p) => {
        if (!pred(p)) return;
        off();
        clearTimeout(t);
        resolve(p);
      });
      const t = setTimeout(() => {
        off();
        resolve(undefined);
      }, ms);
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {}
  }
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as any).port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}

export const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Poll `fn` every 100 ms until it returns a truthy value or `ms` pass. */
export async function poll<T>(fn: () => Promise<T | undefined> | T | undefined, ms: number): Promise<T | undefined> {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
    if (Date.now() > end) return undefined;
    await delay(100);
  }
}

export interface Running {
  ws: string;
  port: number;
  pid: number;
  proc: ChildProcess;
  stop(): Promise<void>;
}

/** The flags we would ship with: external stylesheets loaded (else CSS-hidden elements read as visible), no metrics endpoint. */
export const LIGHTPANDA_FLAGS = process.env.LP_FLAGS !== undefined ? process.env.LP_FLAGS.split(/\s+/).filter(Boolean) : ['--load-resources', 'stylesheet', '--disable-metrics', '--log-level', 'warn'];

/** Start `lightpanda serve` on a free port (telemetry off). */
export async function startLightpanda(extra: string[] = LIGHTPANDA_FLAGS): Promise<Running> {
  const port = await freePort();
  const proc = spawn(LIGHTPANDA_BIN, ['serve', '--host', '127.0.0.1', '--port', String(port), ...extra], {
    env: { ...process.env, LIGHTPANDA_DISABLE_TELEMETRY: 'true' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let log = '';
  proc.stderr!.on('data', (d) => (log = (log + d).slice(-20000)));
  const ok = await poll(async () => (await fetch(`http://127.0.0.1:${port}/json/version`)).ok, 10_000);
  if (!ok) {
    proc.kill('SIGKILL');
    throw new Error('lightpanda did not start: ' + log.slice(-500));
  }
  return {
    ws: `ws://127.0.0.1:${port}/`,
    port,
    pid: proc.pid!,
    proc,
    async stop() {
      if (proc.exitCode === null) {
        proc.kill('SIGTERM');
        await poll(() => proc.exitCode !== null || proc.signalCode !== null, 3000);
        if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
      }
    },
  };
}

/** Start headless Chrome with a remote-debugging port (for the reference column). */
export async function startChrome(): Promise<Running> {
  const port = await freePort();
  const dir = mkdtempSync(join(tmpdir(), 'lp-bench-chrome-'));
  const proc = spawn(
    CHROME_BIN,
    ['--headless', '--no-sandbox', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', 'about:blank'],
    { stdio: ['ignore', 'ignore', 'ignore'], detached: true },
  );
  const v = await poll(async () => {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`);
    return r.ok ? ((await r.json()) as any) : undefined;
  }, 15_000);
  if (!v) {
    proc.kill('SIGKILL');
    throw new Error('chrome did not start');
  }
  return {
    ws: v.webSocketDebuggerUrl,
    port,
    pid: proc.pid!,
    proc,
    async stop() {
      try {
        process.kill(-proc.pid!, 'SIGTERM');
      } catch {}
      await poll(() => proc.exitCode !== null || proc.signalCode !== null, 5000);
      try {
        process.kill(-proc.pid!, 'SIGKILL');
      } catch {}
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Every descendant of a process (not the process itself), from /proc. */
export function descendants(pid: number): number[] {
  const kids = new Map<number, number[]>();
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const st = readFileSync(`/proc/${d}/stat`, 'utf8');
      const ppid = Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[1]);
      if (!kids.has(ppid)) kids.set(ppid, []);
      kids.get(ppid)!.push(Number(d));
    } catch {}
  }
  const out: number[] = [];
  const stack = [...(kids.get(pid) ?? [])];
  while (stack.length) {
    const p = stack.pop()!;
    out.push(p);
    stack.push(...(kids.get(p) ?? []));
  }
  return out;
}

/** Summed resident memory (KB) and CPU time (ms, user+system) of some processes. */
export function usage(pids: number[]): { rssKb: number; cpuMs: number; processes: number } {
  let rssKb = 0;
  let cpuMs = 0;
  let processes = 0;
  for (const p of pids) {
    try {
      const m = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${p}/status`, 'utf8'));
      const st = readFileSync(`/proc/${p}/stat`, 'utf8');
      const f = st.slice(st.lastIndexOf(')') + 2).split(' ');
      // fields 14 and 15 (utime, stime) are at index 11 and 12 after the comm field; clock ticks of 10 ms
      cpuMs += (Number(f[11]) + Number(f[12])) * 10;
      if (m) rssKb += Number(m[1]);
      processes++;
    } catch {}
  }
  return { rssKb, cpuMs, processes };
}
