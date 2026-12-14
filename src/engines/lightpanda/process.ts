// Run `lightpanda serve` as a child process: pick where it listens (a private Unix socket by
// default, TCP on 127.0.0.1 as the fallback), wait until it answers /json/version, keep the tail
// of its log for error messages, and make sure it never outlives us.

import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AwError } from '../../types.ts';
import { findLightpanda, lightpandaEnv } from './binary.ts';

export interface StartOptions {
  /** the binary; default findLightpanda(env) */
  bin?: string;
  /** base environment (default process.env), filtered by lightpandaEnv: telemetry is always off */
  env?: NodeJS.ProcessEnv;
  /**
   * Listen on a Unix socket (mode 0600) in a fresh 0700 temp dir, so no other local user can reach
   * the CDP endpoint. Default: true on Linux and macOS unless host or port is given.
   */
  unixSocket?: boolean;
  /** TCP only; default 127.0.0.1 */
  host?: string;
  /** TCP only; default a free port */
  port?: number;
  /** --block-private-networks: refuse requests that resolve to private/internal addresses */
  blockPrivateNetworks?: boolean;
  /** --block-cidrs, repeated; prefix '-' to exempt a range */
  blockCidrs?: string[];
  /** --http-proxy. Note: it is a command-line argument, so a user:password in it is visible to local users via ps. */
  httpProxy?: string;
  /** --cdp-max-connections (Lightpanda's default 16) */
  maxConnections?: number;
  /** --http-timeout, ms per transfer (default 15000; 0 = never) */
  httpTimeoutMs?: number;
  /** --http-connect-timeout, ms (default 8000) */
  httpConnectTimeoutMs?: number;
  /** --watchdog-ms: end JS that keeps the browser busy this long (default 30000) */
  watchdogMs?: number;
  /** --v8-max-heap-mb, per browser instance */
  maxHeapMb?: number;
  /** --user-agent-suffix (Lightpanda refuses UAs that impersonate other browsers) */
  userAgentSuffix?: string;
  /** --obey-robots */
  obeyRobots?: boolean;
  /** --log-level (default warn) */
  logLevel?: 'debug' | 'info' | 'warn' | 'error' | 'fatal';
  /** extra `serve` flags, appended last */
  args?: string[];
  /** how long to wait for /json/version; default 5000 */
  readyTimeoutMs?: number;
}

export interface LightpandaProcess {
  pid: number;
  bin: string;
  /** what a CDP client connects to: ws://host:port/ or ws+unix://<socket>:/ */
  wsUrl: string;
  /** set when listening on a Unix socket */
  socketPath?: string;
  /** set when listening on TCP */
  host?: string;
  port?: number;
  /** "Lightpanda/1.0" */
  product: string;
  /** "1.0.7", from /json/version */
  version?: string;
  /** ms from spawn to the first /json/version answer */
  launchMs: number;
  alive(): boolean;
  /** why it stopped, once it has ('' while running) */
  exitReason(): string;
  onExit(fn: (reason: string) => void): void;
  /** resident memory in bytes (Linux, from /proc); undefined elsewhere or once it exited */
  rss(): number | undefined;
  /** the last lines it logged (stdout and stderr), at most 50 */
  stderr(): string[];
  /** SIGTERM, then SIGKILL after 2 s; resolves once it exited */
  close(): Promise<void>;
  /** SIGKILL now */
  kill(): void;
}

const TAIL_LINES = 50;
const TAIL_LINE_CHARS = 2000;

/** the last N lines of a stream, bounded in lines and line length */
class Tail {
  lines: string[] = [];
  partial = '';
  push(chunk: string): void {
    const parts = (this.partial + chunk).split('\n');
    this.partial = (parts.pop() ?? '').slice(-TAIL_LINE_CHARS);
    for (const l of parts) {
      if (!l.trim()) continue;
      this.lines.push(l.length > TAIL_LINE_CHARS ? l.slice(0, TAIL_LINE_CHARS) + '…' : l);
      if (this.lines.length > TAIL_LINES) this.lines.shift();
    }
  }
  all(): string[] {
    return this.partial.trim() ? [...this.lines.slice(-(TAIL_LINES - 1)), this.partial] : [...this.lines];
  }
}

// ───────────────────────────── never outlive us ─────────────────────────────

interface Owned {
  child: ChildProcess;
  dir?: string;
}
const owned = new Set<Owned>();
let exitHookInstalled = false;

const removeDir = (dir: string | undefined): void => {
  if (dir) rmSync(dir, { recursive: true, force: true });
};

/** Linux: has the process exited (gone, or a zombie we have not reaped)? */
function exitedLinux(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) === 'Z';
  } catch {
    return true;
  }
}

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.on('exit', () => {
    const live = [...owned].filter((o) => o.child.pid !== undefined && o.child.exitCode === null && o.child.signalCode === null);
    for (const o of live) {
      try {
        o.child.kill('SIGTERM');
      } catch {}
    }
    // 'exit' handlers cannot wait for timers: on Linux, block (up to 2 s) until each child is a
    // zombie, then SIGKILL the rest. Elsewhere there is no cheap check, so SIGTERM has to do.
    if (process.platform === 'linux' && live.length) {
      const nap = new Int32Array(new SharedArrayBuffer(4));
      const until = Date.now() + 2000;
      while (Date.now() < until && live.some((o) => !exitedLinux(o.child.pid!))) Atomics.wait(nap, 0, 0, 20);
      for (const o of live) {
        if (!exitedLinux(o.child.pid!)) {
          try {
            o.child.kill('SIGKILL');
          } catch {}
        }
      }
    }
    for (const o of owned) removeDir(o.dir);
  });
}

/**
 * The 'exit' hook cannot run when we are killed (SIGKILL, the OOM killer), and Node has no
 * PR_SET_PDEATHSIG: the child would run on, reparented to init, with its socket dir left behind.
 * So a small detached `sh` watches both pids: once we are gone it ends the child (SIGTERM, then
 * SIGKILL after 2 s) and removes the dir; once the child is gone (or a zombie) it removes the dir and ends.
 */
const WATCHER = [
  'p=$1; c=$2; d=$3',
  // a zombie (dead, not yet reaped by whoever adopted it) answers kill -0: on Linux /proc says Z
  'alive() { kill -0 "$1" 2>/dev/null || return 1; [ -r "/proc/$1/stat" ] || return 0; s=$(sed "s/.*) //" "/proc/$1/stat" 2>/dev/null | cut -c1); [ "$s" != Z ]; }',
  'while alive "$p" && alive "$c"; do sleep 1; done',
  'if alive "$c"; then',
  '  kill -TERM "$c" 2>/dev/null',
  '  i=0; while [ $i -lt 8 ] && alive "$c"; do sleep 0.25; i=$((i+1)); done',
  '  alive "$c" && kill -KILL "$c" 2>/dev/null',
  'fi',
  'case "$d" in */agentsurf-lp-*) rm -rf "$d" ;; esac',
].join('\n');

function watchChild(pid: number, dir: string | undefined): void {
  if (process.platform === 'win32') return;
  try {
    const w = spawn('/bin/sh', ['-c', WATCHER, 'sh', String(process.pid), String(pid), dir ?? ''], { detached: true, stdio: 'ignore' });
    w.on('error', () => {});
    w.unref();
  } catch {}
}

// ───────────────────────────── start ─────────────────────────────

/** a TCP port nobody listens on right now (it can be taken before we use it: callers retry) */
export function freePort(host = '127.0.0.1'): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, host, () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

type Target = { socketPath: string } | { host: string; port: number };

function getJson(t: Target, path: string, timeoutMs: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const req = http.get({ ...t, path, agent: false, timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d: string) => {
        body += d;
        if (body.length > 65536) req.destroy(new Error('answer too large'));
      });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
  });
}

/** the `serve` command line for these options (exported for tests and the engine's diagnostics) */
export function serveArgs(o: StartOptions, where: Target): string[] {
  const a = ['serve'];
  if ('socketPath' in where) a.push('--unix-socket', where.socketPath);
  else a.push('--host', where.host, '--port', String(where.port));
  if (o.blockPrivateNetworks) a.push('--block-private-networks');
  for (const c of o.blockCidrs ?? []) a.push('--block-cidrs', c);
  if (o.httpProxy) a.push('--http-proxy', o.httpProxy);
  if (o.maxConnections !== undefined) a.push('--cdp-max-connections', String(o.maxConnections));
  if (o.httpTimeoutMs !== undefined) a.push('--http-timeout', String(o.httpTimeoutMs));
  if (o.httpConnectTimeoutMs !== undefined) a.push('--http-connect-timeout', String(o.httpConnectTimeoutMs));
  if (o.watchdogMs !== undefined) a.push('--watchdog-ms', String(o.watchdogMs));
  if (o.maxHeapMb !== undefined) a.push('--v8-max-heap-mb', String(o.maxHeapMb));
  if (o.userAgentSuffix) a.push('--user-agent-suffix', o.userAgentSuffix);
  if (o.obeyRobots) a.push('--obey-robots');
  if (o.logLevel) a.push('--log-level', o.logLevel);
  a.push(...(o.args ?? []));
  return a;
}

/** a fresh private dir for the socket; sun_path is ~104-108 bytes, so fall back to /tmp when tmpdir() is long */
function socketDir(): string {
  let base = tmpdir();
  if (Buffer.byteLength(join(base, 'agentsurf-lp-XXXXXX', 'cdp.sock')) > 100 && process.platform !== 'win32') base = '/tmp';
  const dir = mkdtempSync(join(base, 'agentsurf-lp-'));
  chmodSync(dir, 0o700);
  return dir;
}

const IN_USE = /AddressInUse|address already in use|EADDRINUSE/i;

/**
 * Spawn `lightpanda serve` and wait until it answers. Rejects with AwError('unsupported') when no
 * binary is found, AwError('internal') with the tail of its log when it dies or never answers.
 */
export async function startLightpanda(o: StartOptions = {}): Promise<LightpandaProcess> {
  const bin = o.bin ?? findLightpanda(o.env ?? process.env)?.path;
  if (!bin) throw new AwError('unsupported', 'lightpanda is not installed', 'run `agentsurf lightpanda install`, or set AGENTSURF_LIGHTPANDA=<path to the binary>');
  const unix = o.unixSocket ?? (process.platform !== 'win32' && o.host === undefined && o.port === undefined);
  for (let attempt = 0; ; attempt++) {
    const r = await startOnce(bin, o, unix);
    if ('proc' in r) return r.proc;
    // a port picked by us can be taken between picking and binding: pick again (twice at most)
    if (!r.inUse || attempt >= 2 || unix || o.port !== undefined) throw r.error;
  }
}

async function startOnce(bin: string, o: StartOptions, unix: boolean): Promise<{ proc: LightpandaProcess } | { error: AwError; inUse: boolean }> {
  const t0 = performance.now();
  const dir = unix ? socketDir() : undefined;
  const host = o.host ?? '127.0.0.1';
  const where: Target = dir ? { socketPath: join(dir, 'cdp.sock') } : { host, port: o.port ?? (await freePort(host)) };

  const tail = new Tail();
  const child = spawn(bin, serveArgs(o, where), { env: lightpandaEnv(o.env ?? process.env), stdio: ['ignore', 'pipe', 'pipe'] });
  const own: Owned = { child, dir };
  owned.add(own);
  installExitHook();
  if (child.pid !== undefined) watchChild(child.pid, dir);
  child.stdout!.setEncoding('utf8').on('data', (d: string) => tail.push(d));
  child.stderr!.setEncoding('utf8').on('data', (d: string) => tail.push(d));

  let dead = '';
  const exitFns: ((reason: string) => void)[] = [];
  let markExited!: () => void;
  const exited = new Promise<void>((r) => (markExited = r));
  const die = (reason: string) => {
    if (dead) return;
    dead = reason;
    owned.delete(own);
    removeDir(dir);
    markExited();
    for (const fn of exitFns.splice(0)) {
      try {
        fn(reason);
      } catch {}
    }
  };
  child.on('error', (e) => die(`could not run ${bin}: ${e.message}`));
  child.on('exit', (code, sig) => die(sig ? `killed by ${sig}` : `exited with code ${code}`));

  const fail = (why: string): { error: AwError; inUse: boolean } => {
    const log = tail.all();
    try {
      child.kill('SIGKILL');
    } catch {}
    owned.delete(own);
    removeDir(dir);
    const last = log.slice(-5).join('\n');
    return {
      error: new AwError('internal', `lightpanda did not start: ${why}${last ? `\n${last}` : ''}`, 'run `agentsurf lightpanda status`; AGENTSURF_LIGHTPANDA=0 turns this engine off'),
      inUse: IN_USE.test(log.join('\n')),
    };
  };

  const deadline = Date.now() + (o.readyTimeoutMs ?? 5000);
  let info: Record<string, unknown> | undefined;
  let wait = 10;
  while (!info) {
    if (dead) return fail(dead);
    if (Date.now() > deadline) return fail(`no answer on /json/version within ${o.readyTimeoutMs ?? 5000} ms`);
    try {
      info = await getJson(where, '/json/version', 500);
    } catch {
      await new Promise((r) => setTimeout(r, wait));
      wait = Math.min(wait * 2, 100);
    }
  }
  if (dead) return fail(dead);

  // an idle browser must not keep a finished program alive
  child.unref();
  for (const s of [child.stdout, child.stderr]) (s as unknown as { unref?: () => void })?.unref?.();

  const pid = child.pid!;
  const advertised = typeof info.webSocketDebuggerUrl === 'string' ? info.webSocketDebuggerUrl : '';
  const wsUrl = 'socketPath' in where ? advertised || `ws+unix://${where.socketPath}:/` : advertised || `ws://${host}:${where.port}/`;

  const proc: LightpandaProcess = {
    pid,
    bin,
    wsUrl,
    socketPath: 'socketPath' in where ? where.socketPath : undefined,
    host: 'port' in where ? where.host : undefined,
    port: 'port' in where ? where.port : undefined,
    product: String(info.Browser ?? 'Lightpanda'),
    version: typeof info['Lightpanda-Version'] === 'string' ? (info['Lightpanda-Version'] as string) : undefined,
    launchMs: performance.now() - t0,
    alive: () => !dead,
    exitReason: () => dead,
    onExit(fn) {
      if (dead) fn(dead);
      else exitFns.push(fn);
    },
    rss() {
      if (dead || process.platform !== 'linux') return undefined;
      try {
        const m = /VmRSS:\s+(\d+)\s*kB/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
        return m ? Number(m[1]) * 1024 : undefined;
      } catch {
        return undefined;
      }
    },
    stderr: () => tail.all(),
    kill() {
      if (dead) return;
      try {
        child.kill('SIGKILL');
      } catch {}
    },
    async close() {
      if (dead) return;
      try {
        child.kill('SIGTERM');
      } catch {}
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([exited, new Promise<void>((r) => (timer = setTimeout(r, 2000)))]);
      clearTimeout(timer);
      if (!dead) {
        try {
          child.kill('SIGKILL');
        } catch {}
        await exited;
      }
    },
  };
  return { proc };
}

// ───────────────────────────── shared handle ─────────────────────────────

export interface LightpandaServerOptions extends StartOptions {
  /** stop the process after this long with no lease; default 60000 */
  idleMs?: number;
}

export interface LightpandaLease {
  proc: LightpandaProcess;
  wsUrl: string;
  /** give the lease back (idempotent) */
  release(): void;
}

export interface LightpandaServer {
  /** the running process (started, or restarted after a crash, on demand) plus a hold on it */
  lease(): Promise<LightpandaLease>;
  /** leases currently held */
  leases(): number;
  current(): LightpandaProcess | undefined;
  /** stop the process now; a later lease() starts a new one */
  close(): Promise<void>;
}

const servers = new Map<string, LightpandaServer>();

/**
 * One lazily started Lightpanda per distinct options. A crash is noticed and the next lease()
 * starts a new process (no restart loop); with no lease for `idleMs` the process is stopped.
 */
export function lightpandaServer(o: LightpandaServerOptions = {}): LightpandaServer {
  const { idleMs: _idle, env: _env, ...rest } = o;
  const key = JSON.stringify({ ...rest, bin: o.bin ?? findLightpanda(o.env ?? process.env)?.path ?? '' }, Object.keys({ ...rest, bin: '' }).sort());
  let s = servers.get(key);
  if (!s) servers.set(key, (s = makeServer(o)));
  return s;
}

function makeServer(o: LightpandaServerOptions): LightpandaServer {
  const idleMs = o.idleMs ?? 60_000;
  let proc: LightpandaProcess | undefined;
  let starting: Promise<LightpandaProcess> | undefined;
  let count = 0;
  let idle: NodeJS.Timeout | undefined;

  const clearIdle = () => {
    if (idle) clearTimeout(idle);
    idle = undefined;
  };
  const armIdle = () => {
    clearIdle();
    if (count > 0 || !proc) return;
    const p = proc;
    idle = setTimeout(() => {
      idle = undefined;
      if (count === 0 && proc === p) {
        proc = undefined;
        void p.close();
      }
    }, idleMs);
    idle.unref();
  };
  const ensure = (): Promise<LightpandaProcess> => {
    if (proc?.alive()) return Promise.resolve(proc);
    proc = undefined;
    starting ??= startLightpanda(o)
      .then((p) => {
        proc = p;
        return p;
      })
      .finally(() => {
        starting = undefined;
      });
    return starting;
  };

  return {
    async lease() {
      count++;
      clearIdle();
      let p: LightpandaProcess;
      try {
        p = await ensure();
      } catch (e) {
        count--;
        armIdle();
        throw e;
      }
      let held = true;
      return {
        proc: p,
        wsUrl: p.wsUrl,
        release() {
          if (!held) return;
          held = false;
          count--;
          armIdle();
        },
      };
    },
    leases: () => count,
    current: () => (proc?.alive() ? proc : undefined),
    async close() {
      clearIdle();
      const p = proc ?? (await starting?.catch(() => undefined));
      proc = undefined;
      await p?.close();
    },
  };
}
