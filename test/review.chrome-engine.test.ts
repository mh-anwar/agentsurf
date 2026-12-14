// Review tests for the chrome engine's new paths (tier/caps, launch spawnServe, Pool pagePerConnection).
//
// Part 1 needs no browser: a CDP server written here (a WebSocket on a unix socket that hands out the same context,
// session and target ids on every connection, as Lightpanda does) drives launch() and the Pool through connection
// closes, server deaths and refused connections at exactly the moments that matter.
// Parts 2 and 3 (review.chrome-engine.live.test.ts) use real Chrome and the real Lightpanda binary.

import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, type ServeHandle } from '../src/engines/chrome/launch.ts';
import { Pool, type PoolHooks, type PoolOptions } from '../src/engines/chrome/pool.ts';
import { FrameReader } from '../src/engines/chrome/unixws.ts';
import { AwError } from '../src/types.ts';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const dir = mkdtempSync(join(tmpdir(), 'aw-rv-ce-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 2000): Promise<boolean> {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await sleep(5);
  return cond();
}

/** an unmasked text frame, as a server sends it */
function textFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  const head = len < 126 ? 2 : len < 65_536 ? 4 : 10;
  const out = Buffer.alloc(head + len);
  out[0] = 0x81;
  if (len < 126) out[1] = len;
  else if (len < 65_536) {
    out[1] = 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = 127;
    out.writeBigUInt64BE(BigInt(len), 2);
  }
  payload.copy(out, head);
  return out;
}

interface Conn {
  sock: Socket;
  /** CDP methods this connection was sent, in order */
  methods: string[];
  /** the same, with their session and parameters */
  calls: { method: string; sessionId: string; params: any }[];
  open: boolean;
  emit(method: string, params: Record<string, unknown>): void;
}

let seq = 0;

/** A CDP server process stand-in: one context per connection, the same ids on every connection. */
class FakeCdp {
  path = join(dir, `cdp${++seq}.sock`);
  conns: Conn[] = [];
  /** answer the next N upgrades with 503 instead of 101 (a server that is alive and says no) */
  refuse = 0;
  /** answer the next N Browser.getVersion calls with an error */
  failVersion = 0;
  /** while set, Target.createTarget is not answered (the page is "being opened") until letGo() */
  hold = false;
  /** while set, Target.createTarget is answered at once but the page's attach event waits for letGo() */
  holdAttach = false;
  /** how many Target.createTarget calls were held so far */
  heldCount = 0;
  exitReason = '';
  private held: (() => void)[] = [];
  private exitFns = new Set<(reason: string) => void>();
  private server!: Server;

  static async start(): Promise<FakeCdp> {
    const f = new FakeCdp();
    f.server = createServer((sock) => f.accept(sock));
    await new Promise<void>((r) => f.server.listen(f.path, r));
    after(() => f.die('test over'));
    return f;
  }

  private accept(sock: Socket): void {
    sock.on('error', () => {});
    let buf = Buffer.alloc(0);
    let conn: Conn | undefined;
    const reader = new FrameReader();
    sock.on('data', (d: Buffer) => {
      if (conn) return this.frames(conn, reader.push(d));
      buf = Buffer.concat([buf, d]);
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      if (this.refuse > 0) {
        this.refuse--;
        sock.end('HTTP/1.1 503 Service Unavailable\r\ncontent-length: 0\r\n\r\n');
        return;
      }
      const key = /sec-websocket-key:\s*(\S+)/i.exec(buf.subarray(0, end).toString('latin1'))![1];
      const accept = createHash('sha1').update(key + GUID).digest('base64');
      sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      const c: Conn = {
        sock,
        methods: [],
        calls: [],
        open: true,
        emit: (method, params) => {
          if (c.open) sock.write(textFrame(JSON.stringify({ method, params })));
        },
      };
      conn = c;
      this.conns.push(c);
      sock.on('close', () => (c.open = false));
      const rest = buf.subarray(end + 4);
      if (rest.length) this.frames(c, reader.push(rest));
    });
  }

  private frames(c: Conn, frames: { opcode: number; payload: Buffer }[]): void {
    for (const f of frames) {
      if (f.opcode === 8) {
        // the closing handshake, finished properly
        c.open = false;
        c.sock.end(Buffer.from([0x88, 0x02, 0x03, 0xe8]));
        return;
      }
      if (f.opcode !== 1) continue;
      this.command(c, JSON.parse(f.payload.toString('utf8')));
    }
  }

  private command(c: Conn, m: { id: number; method: string; params?: Record<string, unknown>; sessionId?: string }): void {
    c.methods.push(m.method);
    c.calls.push({ method: m.method, sessionId: m.sessionId ?? '', params: m.params });
    const send = (o: unknown) => {
      if (c.open) c.sock.write(textFrame(JSON.stringify(o)));
    };
    const reply = (result: unknown) => send({ id: m.id, result });
    if (m.method === 'Browser.getVersion') {
      if (this.failVersion > 0) {
        this.failVersion--;
        return send({ id: m.id, error: { code: -32000, message: 'not now' } });
      }
      return reply({ product: 'Fake/1.0', userAgent: 'Fake' });
    }
    if (m.method === 'Target.createBrowserContext') return reply({ browserContextId: 'BID-1' });
    if (m.method === 'Target.createTarget') {
      const attach = () => c.emit('Target.attachedToTarget', { sessionId: 'SID-1', targetInfo: { targetId: 'TID-1', type: 'page', title: '', url: 'about:blank', attached: true, browserContextId: m.params?.browserContextId }, waitingForDebugger: false });
      const go = () => {
        attach();
        reply({ targetId: 'TID-1' });
      };
      if (this.holdAttach) {
        reply({ targetId: 'TID-1' });
        this.held.push(attach);
        this.heldCount++;
        return;
      }
      if (!this.hold) return go();
      this.held.push(go);
      this.heldCount++;
      return;
    }
    reply({});
  }

  letGo(): void {
    this.hold = false;
    this.holdAttach = false;
    for (const go of this.held.splice(0)) go();
  }

  onExit(fn: (reason: string) => void): () => void {
    if (this.exitReason) {
      const why = this.exitReason;
      queueMicrotask(() => fn(why));
      return () => {};
    }
    this.exitFns.add(fn);
    return () => void this.exitFns.delete(fn);
  }

  /** the process is gone: every connection drops, nothing listens any more */
  die(reason: string): void {
    if (this.exitReason) return;
    this.exitReason = reason;
    for (const c of this.conns) c.sock.destroy();
    this.server.close();
    rmSync(this.path, { force: true });
    for (const fn of [...this.exitFns]) fn(reason);
    this.exitFns.clear();
  }
}

interface World {
  fake: FakeCdp;
  leases: number;
  releases: number;
  doubleReleases: number;
  kills: number;
  variants: string[];
  spawnServe: (variant: string) => Promise<ServeHandle>;
  /** a handle on one particular server, dead or alive (spawnServe starts a new server once the last one died) */
  handleFor(fake: FakeCdp): ServeHandle;
  pool(opts?: PoolOptions, hooks?: Partial<PoolHooks<number>>): Pool<number>;
}

async function world(): Promise<World> {
  const pools: Pool<number>[] = [];
  after(async () => {
    for (const p of pools) await p.close().catch(() => {});
  });
  const w: World = {
    fake: await FakeCdp.start(),
    leases: 0,
    releases: 0,
    doubleReleases: 0,
    kills: 0,
    variants: [],
    handleFor(fake) {
      w.leases++;
      let released = false;
      return {
        socketPath: fake.path,
        pid: 4242,
        memory: () => ({ rss: 1, pss: 0, processes: 1 }),
        exited: () => fake.exitReason,
        onExit: (fn) => fake.onExit(fn),
        kill: () => {
          w.kills++;
          fake.die('killed by SIGKILL');
        },
        release: () => {
          if (released) w.doubleReleases++;
          else w.releases++;
          released = true;
        },
      };
    },
    async spawnServe(variant) {
      if (w.fake.exitReason) w.fake = await FakeCdp.start();
      w.variants.push(variant);
      return w.handleFor(w.fake);
    },
    pool(opts = {}, hooks = {}) {
      const p = new Pool<number>({ pagePerConnection: true, spawnServe: w.spawnServe, idleMs: 0, browserIdleMs: 0, launchTimeoutMs: 3000, ...opts }, { create: async () => 1, ...hooks });
      pools.push(p);
      return p;
    },
  };
  return w;
}

describe('review: launch() with spawnServe (one connection to a server we own)', () => {
  it('every lease is given back exactly once: closed twice, a failed handshake, a server that died first', async () => {
    const w = await world();
    const b1 = await launch({ spawnServe: w.spawnServe });
    assert.equal(b1.remote, false);
    assert.equal(b1.pid, 4242);
    assert.deepEqual(b1.memory(), { rss: 1, pss: 0, processes: 1 });
    await b1.close();
    await b1.close();
    assert.equal(b1.alive(), false);
    assert.deepEqual(b1.memory(), { rss: 0, pss: 0, processes: 0 });
    assert.deepEqual([w.leases, w.releases], [1, 1]);

    w.fake.failVersion = 1;
    await assert.rejects(launch({ spawnServe: w.spawnServe }), /not now/);
    assert.deepEqual([w.leases, w.releases], [2, 2]);
    assert.ok(await until(() => w.fake.conns.every((c) => !c.open)), 'the connection of the failed handshake was left open');

    // the server dies under a live connection: one exit, with the process's reason, and close() after it is a no-op
    const b2 = await launch({ spawnServe: w.spawnServe });
    const exits: string[] = [];
    b2.onExit((r) => exits.push(r));
    const call = b2.cdp.send('Runtime.evaluate', { expression: '1' }, { timeoutMs: 5000 });
    const dead = w.fake;
    dead.die('exited with code 1');
    await assert.rejects(call, (e: any) => e.code === 'gone');
    assert.equal(b2.alive(), false);
    assert.match(b2.exitReason(), /browser process exited with code 1/);
    await b2.close();
    await sleep(20);
    assert.deepEqual(exits, ['browser process exited with code 1']);
    let late = '';
    b2.onExit((r) => (late = r));
    await sleep(5);
    assert.match(late, /exited with code 1/, 'a listener added after the exit still hears of it');
    assert.deepEqual([w.leases, w.releases], [3, 3]);

    // handed a server that is already gone (its owner has not noticed): 'gone' at once, so the pool starts over
    const t0 = Date.now();
    await assert.rejects(launch({ spawnServe: async () => w.handleFor(dead) }), (e: any) => e instanceof AwError && e.code === 'gone');
    assert.ok(Date.now() - t0 < 1000, 'waited for an exit that had already happened');
    assert.deepEqual([w.leases, w.releases, w.doubleReleases], [4, 4, 0]);
  });

  it(
    'a live server that refuses one connection is not killed under the connections it already has',
    async () => {
      const w = await world();
      const first = await launch({ spawnServe: w.spawnServe });
      w.fake.refuse = 1;
      const err = await launch({ spawnServe: w.spawnServe }).then(
        () => undefined,
        (e) => e,
      );
      assert.ok(err instanceof AwError, 'the refused connection is an error');
      assert.equal(w.kills, 0, 'the server was killed');
      assert.equal(first.alive(), true, 'the connection that was already open died');
      await first.close();
      assert.deepEqual([w.leases, w.releases, w.doubleReleases], [2, 2, 0]);
    },
  );
});

describe('review: Pool pagePerConnection', () => {
  it(
    'closing one session’s connection does not fail the page another session is opening',
    async () => {
      const w = await world();
      const pool = w.pool();
      await pool.use('a', 5000, async () => 1);
      w.fake.hold = true;
      const b = pool.use('b', 5000, async () => 'b ok');
      assert.ok(await until(() => w.fake.heldCount === 1), 'b’s page was never asked for');
      await pool.release('a'); // a’s connection closes while b’s page is being opened on its own connection
      w.fake.letGo();
      assert.equal(await b, 'b ok');
      assert.equal(pool.stats().retries, 0, 'b lost its page to a’s close and had to start again');
      assert.equal(w.fake.conns.length, 2, 'b needed more than one connection');
    },
  );

  it(
    'two sessions ending while a third opens its page do not fail the third',
    async () => {
      const w = await world();
      const pool = w.pool();
      await pool.use('a', 5000, async () => 1);
      await pool.use('c', 5000, async () => 1);
      // (createTarget answered, the attach still to come: with `hold` b would sit on the answer and retry only after letGo)
      w.fake.holdAttach = true;
      const b = pool.use('b', 5000, async () => 'b ok').catch((e: Error) => `failed: ${e.message}`);
      assert.ok(await until(() => w.fake.heldCount === 1));
      await pool.release('a');
      await until(() => w.fake.heldCount === 2, 400); // (only reached when the first close already cost b its page)
      await pool.release('c');
      w.fake.letGo();
      assert.equal(await b, 'b ok');
    },
  );

  it(
    'a page closed on one connection marks that session dead, not the session that holds the same session id on another connection',
    async () => {
      const w = await world();
      const pool = w.pool();
      await pool.use('a', 5000, async () => 1);
      await pool.use('b', 5000, async () => 1);
      assert.equal(w.fake.conns.length, 2);
      w.fake.conns[0].emit('Target.detachedFromTarget', { sessionId: 'SID-1', targetId: 'TID-1' });
      await sleep(60);
      assert.deepEqual({ a: pool.live('a'), b: pool.live('b') }, { a: false, b: true });
    },
  );

  it('a connection the live server refuses is asked for again; the server and the pages on it are left alone', async () => {
    const w = await world();
    const pool = w.pool();
    await pool.use('a', 5000, async () => 1);
    w.fake.refuse = 2;
    assert.equal(await pool.use('b', 5000, async () => 'b ok'), 'b ok');
    assert.equal(w.kills, 0);
    assert.deepEqual({ a: pool.live('a'), b: pool.live('b') }, { a: true, b: true });
  });

  it('a popup is the business of the session on that connection only (same context id everywhere)', async () => {
    const w = await world();
    const popups: string[] = [];
    const pool = w.pool({}, { popup: (slot) => void popups.push(slot.id) });
    await pool.use('a', 5000, async () => 1);
    await pool.use('b', 5000, async () => 1);
    w.fake.conns[0].emit('Target.attachedToTarget', { sessionId: 'SID-2', targetInfo: { targetId: 'TID-2', type: 'page', url: 'about:blank', browserContextId: 'BID-1', openerId: 'TID-1' }, waitingForDebugger: true });
    assert.ok(await until(() => w.fake.conns[0].methods.includes('Target.closeTarget')), 'the popup was not closed');
    assert.deepEqual(popups, ['a']);
    assert.ok(!w.fake.conns[1].methods.includes('Target.closeTarget'), 'the other session’s connection was sent the close');
    assert.equal(pool.stats().popups, 1);
    assert.deepEqual({ a: pool.live('a'), b: pool.live('b') }, { a: true, b: true });
  });

  it('the server dying marks every page dead; the next call starts a new server and a call that had sent nothing is repeated', async () => {
    const w = await world();
    const pool = w.pool();
    for (const id of ['a', 'b', 'c']) await pool.use(id, 5000, async () => 1);
    const first = w.fake;
    assert.equal(w.leases - w.releases, 3);

    // mid-call, before anything irreversible was sent: done again on a new server
    let runs = 0;
    const freshness: boolean[] = [];
    const out = await pool.use('a', 5000, async (slot, fresh) => {
      runs++;
      freshness.push(fresh);
      if (runs === 1) first.die('exited with code 139');
      await slot.session.send('Runtime.evaluate', { expression: '1' }, 2000);
      return 'done';
    });
    assert.equal(out, 'done');
    assert.deepEqual(freshness, [false, true]);
    assert.notEqual(w.fake, first, 'no new server was started');
    assert.deepEqual({ b: pool.live('b'), c: pool.live('c') }, { b: false, c: false });
    assert.equal(pool.stats().contexts, 1);
    assert.equal(w.leases - w.releases, 1, 'only the new page holds the new server');
    assert.ok(pool.stats().crashes >= 1);

    // mid-call, after a click went out: not repeated
    const second = w.fake;
    let again = 0;
    await assert.rejects(
      pool.use('a', 5000, async (slot) => {
        again++;
        slot.committed = true;
        second.die('killed by SIGSEGV');
        await slot.session.send('Input.dispatchMouseEvent', { type: 'mousePressed' }, 2000);
      }),
      (e: any) => e.code === 'gone',
    );
    assert.equal(again, 1);
    assert.equal(pool.live('a'), false);
    assert.equal(w.leases, w.releases);
  });

  it('close() ends every connection and gives every lease back: live pages, a spare, and a page still being opened', async () => {
    const w = await world();
    const pool = w.pool();
    await pool.use('a', 5000, async () => 1);
    await pool.use('b', 5000, async () => 1);
    await pool.prewarm(2);
    // a session is given a ready spare first, so c takes one and one is left
    await pool.use('c', 5000, async () => 1);
    assert.equal(pool.stats().spares, 1);
    // d takes the last spare, e needs a new page (held)
    w.fake.hold = true;
    const d = pool.use('d', 5000, async () => 'opened').catch((e: any) => `${e.code}`);
    const e = pool.use('e', 5000, async () => 'opened').catch((e: any) => `${e.code}`);
    assert.ok(await until(() => w.fake.heldCount === 1));
    assert.equal(w.fake.conns.length, 5);
    await pool.close();
    assert.equal(await e, 'gone');
    await d;
    assert.ok(await until(() => w.fake.conns.every((x) => !x.open)), `${w.fake.conns.filter((x) => x.open).length} connection(s) left open`);
    assert.deepEqual([w.leases, w.releases, w.doubleReleases], [5, 5, 0]);
    assert.equal(w.kills, 0);
    await assert.rejects(pool.use('a', 1000, async () => 1), (e: any) => e.code === 'gone');
    assert.equal(w.leases, 5, 'a closed pool asked for the server again');
  });

  it('a session whose variant changes moves to the other server; a spare serves only its own variant', async () => {
    const w = await world();
    const pool = w.pool();
    const fresh: boolean[] = [];
    const run = (variant: string) => pool.use('a', 5000, async (_s, f) => void fresh.push(f), undefined, variant);
    await run('strict');
    await run('strict');
    await run('');
    assert.deepEqual(fresh, [true, false, true]);
    assert.deepEqual(w.variants, ['strict', '']);
    assert.ok(await until(() => !w.fake.conns[0].open), 'the page in the old server was left open');
    assert.equal(w.leases - w.releases, 1);

    await pool.prewarm(1, 'strict');
    assert.deepEqual(w.variants, ['strict', '', 'strict']);
    await pool.use('x', 5000, async () => 1, undefined, '');
    assert.equal(pool.stats().sparesUsed, 0, 'a session of the open variant was given a strict page');
    await pool.use('y', 5000, async () => 1, undefined, 'strict');
    assert.equal(pool.stats().sparesUsed, 1);
    assert.deepEqual(w.variants, ['strict', '', 'strict', '']);
  });

  it('an idle page is dropped with its connection and its lease', async () => {
    const w = await world();
    const pool = w.pool({ idleMs: 200 });
    await pool.use('a', 5000, async () => 1);
    assert.equal(pool.live('a'), true);
    assert.ok(await until(() => !pool.live('a'), 3000), 'the idle page was kept');
    assert.ok(await until(() => !w.fake.conns[0].open), 'its connection was left open');
    assert.deepEqual([w.leases, w.releases, pool.stats().expired, pool.stats().crashes], [1, 1, 1, 0]);
  });

  it('at the context limit the least recently used page gives way and its connection is closed', async () => {
    const w = await world();
    const pool = w.pool({ maxContexts: 2 });
    await pool.use('a', 5000, async () => 1);
    await sleep(5);
    await pool.use('b', 5000, async () => 1);
    await pool.use('c', 5000, async () => 1);
    assert.deepEqual({ a: pool.live('a'), b: pool.live('b'), c: pool.live('c') }, { a: false, b: true, c: true });
    assert.ok(await until(() => !w.fake.conns[0].open));
    assert.deepEqual([pool.stats().evictions, pool.stats().crashes, w.leases - w.releases], [1, 0, 2]);
  });
});

describe('review: Pool, shared and service workers', () => {
  const worker = (sessionId: string, type: string, browserContextId: string) => ({
    sessionId,
    targetInfo: { targetId: 'T-' + sessionId, type, title: '', url: 'http://a.test/w.js', attached: true, browserContextId },
    waitingForDebugger: true,
  });

  it("each is handed to the page of the context it runs in; one of no page of ours goes its way, one of a dead page is closed", async () => {
    const w = await world();
    const handed: string[] = [];
    const gone: string[] = [];
    let refuse = false;
    const pool = w.pool(
      { pagePerConnection: false },
      {
        worker: async (slot, session, info) => {
          handed.push(`${slot.id} ${session.id} ${info.type}`);
          if (refuse) throw new Error('checks could not be put in place');
        },
        workerGone: (slot, sessionId) => void gone.push(`${slot.id} ${sessionId}`),
      },
    );
    const slot = await pool.use('s1', 5000, async (s) => s);
    const c = w.fake.conns[0];
    const auto = c.calls.find((x) => x.method === 'Target.setAutoAttach')!;
    assert.deepEqual(auto.params.filter.map((f: any) => f.type), ['page', 'shared_worker', 'service_worker']);
    assert.equal(auto.params.waitForDebuggerOnStart, true);
    const on = (sid: string) => c.calls.filter((x) => x.sessionId === sid || x.params?.sessionId === sid || x.params?.targetId === 'T-' + sid).map((x) => x.method);

    c.emit('Target.attachedToTarget', worker('W1', 'service_worker', 'BID-1'));
    assert.ok(await until(() => handed.length === 1));
    assert.deepEqual(handed, ['s1 W1 service_worker']);
    c.emit('Target.detachedFromTarget', { sessionId: 'W1', targetId: 'T-W1' });
    assert.ok(await until(() => gone.length === 1));
    assert.deepEqual(gone, ['s1 W1']);
    assert.ok(pool.live('s1'), 'a worker going away is not the page closing');

    // checks that could not be put in place: closed, never resumed
    refuse = true;
    c.emit('Target.attachedToTarget', worker('W2', 'shared_worker', 'BID-1'));
    assert.ok(await until(() => on('W2').includes('Target.closeTarget')));
    assert.ok(!on('W2').includes('Runtime.runIfWaitingForDebugger'));

    // a context that is not ours (a remote browser's own): let go
    c.emit('Target.attachedToTarget', worker('W3', 'service_worker', 'SOMEONE-ELSES'));
    assert.ok(await until(() => on('W3').includes('Target.detachFromTarget')));
    assert.deepEqual(on('W3'), ['Runtime.runIfWaitingForDebugger', 'Target.detachFromTarget']);

    // our context, its page dead: closed, not handed over
    refuse = false;
    pool.kill(slot, 'test');
    c.emit('Target.attachedToTarget', worker('W4', 'shared_worker', 'BID-1'));
    assert.ok(await until(() => on('W4').includes('Target.closeTarget')));
    assert.ok(!on('W4').includes('Runtime.runIfWaitingForDebugger'));
    assert.equal(handed.length, 2);
  });

  it('one connection per page (Lightpanda) attaches pages only', async () => {
    const w = await world();
    const pool = w.pool({}, { worker: async () => {} });
    await pool.use('s1', 5000, async () => 1);
    const auto = w.fake.conns[0].calls.find((x) => x.method === 'Target.setAutoAttach')!;
    assert.deepEqual(auto.params.filter.map((f: any) => f.type), ['page']);
  });
});
