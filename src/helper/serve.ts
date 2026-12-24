// The helper: a background process that keeps one runtime (its sessions' pages, its browser) between `agentsurf run`
// calls that share all their settings (place.ts). It listens on a unix socket only its user can open, ends by itself
// when nobody has called for a while, and closes the pages used longest ago when it holds too many.

import { AsyncLocalStorage } from 'node:async_hooks';
import { closeSync, openSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { treeMemory } from '../engines/chrome/launch.ts';
import { flushHars } from '../har.ts';
import { createAgentsurf, defaultStoreUrl } from '../index.ts';
import type { RuntimeImpl } from '../runtime.ts';
import { attachUsageLog } from '../usage.ts';
import { BUILD } from '../version.ts';
import type { Boot } from './client.ts';
import { dial, listen, meet, nonce, proof, same, say, type Message } from './line.ts';
import { checkDir, fileOf, names, readToken, type Info, type Place } from './place.ts';

/** helpers one user keeps at most (each may hold a browser): a new one ends those used longest ago */
const MAX_HELPERS = 4;

export interface Limits {
  /** end after this long without a call */
  idleMs: number;
  /** open pages kept between calls */
  pages: number;
  /** memory of the helper and its browser, MB */
  mb: number;
}

export function limitsFrom(env: Record<string, string | undefined>): Limits {
  const num = (v: string | undefined, d: number) => (/^\d+(\.\d+)?$/.test(v ?? '') && Number(v) > 0 ? Number(v) : d);
  return { idleMs: num(env.AGENTSURF_STAY_OPEN_IDLE, 600) * 1000, pages: num(env.AGENTSURF_STAY_OPEN_PAGES, 8), mb: num(env.AGENTSURF_STAY_OPEN_MB, 2000) };
}

/** Starting and ending take turns across processes. The system lets go of the lock if its holder dies. */
export async function withLock<T>(dir: string, fn: () => Promise<T> | T): Promise<T> {
  const db = new DatabaseSync(join(dir, 'lock'), { timeout: 10_000 });
  try {
    db.exec('BEGIN EXCLUSIVE');
    return await fn();
  } finally {
    db.close();
  }
}

const sweepFiles = (p: Pick<Place, 'dir' | 'name'>) => {
  for (const ext of ['sock', 'json', 'log'] as const) rmSync(fileOf(p, ext), { force: true });
};

/** Which file or folder a store is, so that one deleted by the user is not kept alive in memory here. */
function storeId(boot: Boot): string {
  const url = String(boot.config.store ?? defaultStoreUrl());
  const path = /^(?:tiered\+)?(?:sqlite|file):(?:\/\/(?:localhost)?(?=\/))?([^?]+)/.exec(url)?.[1];
  if (!path) return '';
  try {
    const st = statSync(resolve(decodeURIComponent(path)));
    return `${st.dev}.${st.ino}`;
  } catch {
    return 'gone';
  }
}

export async function helperMain(name: string): Promise<void> {
  const boot = JSON.parse(readFileSync(0, 'utf8')) as Boot;
  checkDir(boot.dir);
  const place: Place = { dir: boot.dir, name, token: readToken(boot.dir) };
  // what a call's run writes to stderr goes to that call; the rest to this helper's log
  const caller = new AsyncLocalStorage<(text: string) => void>();
  const toLog = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array, enc?: unknown, cb?: unknown) => {
    const to = caller.getStore();
    if (!to) return toLog(chunk as string, enc as never, cb as never);
    to(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    const done = typeof enc === 'function' ? enc : cb;
    if (typeof done === 'function') done();
    return true;
  }) as typeof process.stderr.write;

  const rt = await createAgentsurf({ ...boot.config, policy: boot.policy });
  attachUsageLog(rt, 'shell');
  const h = new Helper(rt, place, limitsFrom(process.env), (say, fn) => caller.run(say, fn), () => storeId(boot));
  const won = await withLock(place.dir, async () => {
    const other = await dial(place);
    if (other !== 'absent') {
      other.destroy();
      return false;
    }
    sweepFilesButLog(place);
    await h.listen();
    return true;
  });
  writeSync(1, won ? 'ready\n' : 'other\n');
  // the caller's pipes: whoever waits for them to close must not wait for us
  for (const fd of [0, 1]) closeSync(fd);
  for (const _ of [0, 1]) openSync('/dev/null', 'r+');
  if (!won) {
    await rt.close();
    process.exit(0);
  }
  for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => void h.end(true));
  process.on('SIGHUP', () => {});
  await tidy(place).catch(() => {});
}

const sweepFilesButLog = (p: Place) => {
  for (const ext of ['sock', 'json'] as const) rmSync(fileOf(p, ext), { force: true });
};

/** Take away what crashed helpers left, end idle ones of the same settings and another version, and the oldest beyond the limit. */
async function tidy(me: Place): Promise<void> {
  const rest: { p: Place; at: number }[] = [];
  for (const name of names(me.dir)) {
    if (name === me.name) continue;
    const p = { ...me, name };
    const s = await dial(p).catch(() => undefined);
    if (s === 'absent') {
      await withLock(me.dir, async () => {
        const again = await dial(p).catch(() => undefined);
        if (again === 'absent') {
          // (one that is being started has only its log so far)
          const age = Date.now() - (statSync(fileOf(p, 'log'), { throwIfNoEntry: false })?.mtimeMs ?? 0);
          if (age > 60_000) sweepFiles(p);
        } else again?.destroy();
      });
      continue;
    }
    s?.destroy();
    if (name.split('-')[0] === me.name.split('-')[0]) await endIfIdle(p);
    else rest.push({ p, at: statSync(fileOf(p, 'json'), { throwIfNoEntry: false })?.mtimeMs ?? 0 });
  }
  rest.sort((a, b) => a.at - b.at);
  for (const { p } of rest.slice(0, Math.max(0, rest.length + 1 - MAX_HELPERS))) await endIfIdle(p);
}

async function endIfIdle(p: Place): Promise<void> {
  const line = await meet(p, 2000).catch(() => 'closed' as const);
  if (typeof line === 'string') return;
  say(line.s, { op: 'stop', ifIdle: 1 });
  await line.next(2000);
  line.s.destroy();
}

export class Helper {
  private rt: RuntimeImpl;
  private place: Place;
  private limits: Limits;
  private inCall: <T>(to: (text: string) => void, fn: () => Promise<T>) => Promise<T>;
  private storeId: () => string;
  private store = '';
  private server: Server;
  private active = new Set<AbortController>();
  private started = Date.now();
  private last = Date.now();
  private calls = 0;
  private ending: Promise<void> | undefined;
  private trimming = false;
  /**
   * Called when a call has its answer and the agent is thinking: work done ahead for its next call goes here. The
   * signal says stop: the session's next call has come, or the helper ends. (The helper's limits still apply.)
   */
  afterAnswer: ((session: string, signal: AbortSignal) => Promise<void>) | undefined;
  private thinking = new Map<string, AbortController>();

  constructor(rt: RuntimeImpl, place: Place, limits: Limits, inCall: Helper['inCall'], storeId: () => string) {
    this.rt = rt;
    this.place = place;
    this.limits = limits;
    this.inCall = inCall;
    this.storeId = storeId;
    this.server = createServer((s) => this.serve(s));
  }

  async listen(): Promise<void> {
    const path = fileOf(this.place, 'sock');
    await new Promise<void>((ok, fail) => {
      this.server.once('error', fail);
      this.server.listen(path, ok);
    });
    const info: Info = { pid: process.pid, build: BUILD, started: this.started, cwd: process.cwd() };
    writeFileSync(fileOf(this.place, 'json'), JSON.stringify(info), { mode: 0o600 });
    this.store = this.storeId();
    const every = Math.min(15_000, Math.max(100, this.limits.idleMs / 4));
    setInterval(() => {
      // idle for long enough, or its folder was deleted and no call can find it any more
      if (!this.active.size && (Date.now() - this.last >= this.limits.idleMs || !statSync(path, { throwIfNoEntry: false }))) void this.end(false);
      else if (this.rt.openPages().length) void this.trim();
    }, every).unref();
  }

  private serve(s: Socket): void {
    s.on('error', () => {});
    const hi = nonce();
    let known = false;
    const slow = setTimeout(() => s.destroy(), 10_000);
    s.once('close', () => clearTimeout(slow));
    listen(s, (m) => {
      if (!known) {
        if (typeof m.n !== 'string' || !same(m.mac, proof(this.place.token, 'caller', hi, m.n))) return void s.destroy();
        known = true;
        clearTimeout(slow);
        return say(s, { mac: proof(this.place.token, 'helper', m.n, hi) });
      }
      if (m.op === 'run') void this.run(s, m);
      else if (m.op === 'status') say(s, this.status());
      else if (m.op === 'stop') {
        if (m.ifIdle && this.active.size) return say(s, { busy: 1 });
        say(s, { ...this.status(), bye: 1 });
        void this.end(true);
      } else s.destroy();
    });
    say(s, { hi });
  }

  private async run(s: Socket, m: Message): Promise<void> {
    if (this.ending || this.storeId() !== this.store) {
      void this.end(false);
      return say(s, { retire: 1 });
    }
    const session = String(m.session);
    this.thinking.get(session)?.abort();
    const ac = new AbortController();
    this.active.add(ac);
    this.calls++;
    // the caller is gone (Ctrl-C, a timeout): its program stops, the page stays
    s.once('close', () => ac.abort());
    const beat = setInterval(() => say(s, { hb: 1 }), 2000);
    say(s, { ok: this.rt.leaseOwner });
    try {
      try {
        say(s, { r: await this.inCall((text) => say(s, { err: text }), () => this.rt.run(session, String(m.program), { budget: typeof m.budget === 'number' ? m.budget : undefined, interactive: true, signal: ac.signal })) });
      } catch (e) {
        say(s, { threw: e instanceof Error ? e.message : String(e) });
      }
      // what a process of its own would write as it ends
      await this.inCall((text) => say(s, { err: text }), async () => {
        await flushHars().catch(() => {});
        await this.rt.deps.atlas?.flush().catch(() => {});
      });
      say(s, { end: 1 });
    } finally {
      clearInterval(beat);
      this.active.delete(ac);
      this.last = Date.now();
      try {
        utimesSync(fileOf(this.place, 'json'), new Date(), new Date());
      } catch {}
    }
    if (this.ending) return;
    if (this.afterAnswer) {
      const think = new AbortController();
      this.thinking.set(session, think);
      await this.afterAnswer(session, think.signal).catch(() => {});
      if (this.thinking.get(session) === think) this.thinking.delete(session);
    }
    setTimeout(() => void this.trim(), 1000).unref();
  }

  /** Close pages, the ones used longest ago first, until the rest are within the limits. */
  private async trim(): Promise<void> {
    if (this.trimming || this.ending) return;
    this.trimming = true;
    try {
      for (;;) {
        const open = this.rt.openPages();
        const n = open.reduce((a, x) => a + x.pages, 0);
        const victim = open.find((x) => !x.busy);
        if (!victim || (n <= this.limits.pages && this.memoryMb() <= this.limits.mb)) return;
        await this.rt.letGo(victim.session);
        await new Promise((r) => setTimeout(r, 300)); // the browser gives a closed page's memory back a moment later
      }
    } finally {
      this.trimming = false;
    }
  }

  /** this process and everything it started; shared memory counted once where the system says how much that is */
  private memoryMb(): number {
    const m = treeMemory(process.pid, true);
    return Math.round((m.pss || m.rss || process.memoryUsage.rss()) / 1048576);
  }

  private status(): Message {
    return {
      pid: process.pid,
      build: BUILD,
      started: this.started,
      idleMs: this.active.size ? 0 : Date.now() - this.last,
      idleLimitMs: this.limits.idleMs,
      running: this.active.size,
      calls: this.calls,
      pages: this.rt.openPages().map((x) => x.session),
      mb: this.memoryMb(),
      cwd: process.cwd(),
    };
  }

  /** Stop taking calls at once, let those running finish (`now`: stop them), close the browser and exit. */
  end(now: boolean): Promise<void> {
    const abort = () => {
      for (const ac of [...this.active, ...this.thinking.values()]) ac.abort();
    };
    if (now) abort();
    return (this.ending ??= (async () => {
      for (const t of this.thinking.values()) t.abort();
      await withLock(this.place.dir, () => {
        // (closing also removes the socket: from here on a new helper can take the place)
        this.server.close();
        sweepFiles(this.place);
      }).catch(() => this.server.close());
      const stop = Date.now() + (now ? 5000 : 120_000);
      while (this.active.size && Date.now() < stop) await new Promise((r) => setTimeout(r, 20));
      await Promise.race([this.rt.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
      process.exit(0);
    })());
  }
}
