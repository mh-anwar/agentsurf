// Compare-and-set on every store, and what it is for: writers in different workers (here: two store instances on one
// backing store, or two runtimes on one store) never lose each other's updates.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Store } from '../src/types.ts';
import { casUpdate, FileStore, MemoryStore, RedisStore, SqliteStore, TieredStore } from '../src/store/index.ts';
import { FakeRedis } from '../src/store/fake-redis.ts';
import { SESSION_NS, type SessionRecord } from '../src/session.ts';
import { createRuntime } from '../src/runtime.ts';
import { createJar, createWireEngine, encodeForm } from '../src/net/index.ts';
import { createGuard, defaultPolicy } from '../src/guard/index.ts';
import { readBody } from '../src/readers/index.ts';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'aw-cas-'));
  dirs.push(d);
  return d;
};
let redis: FakeRedis;
before(async () => {
  redis = new FakeRedis();
  await redis.listen(0);
});
after(async () => {
  await redis.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** two handles on one backing store, as two workers would have */
const impls: { name: string; pair(): Promise<[Store, Store]> }[] = [
  {
    name: 'memory',
    pair: async () => {
      const m = new MemoryStore();
      return [m, m];
    },
  },
  {
    name: 'file',
    pair: async () => {
      const d = tmp();
      return [new FileStore(d, { gzipAbove: 64 }), new FileStore(d, { gzipAbove: 64 })];
    },
  },
  {
    name: 'sqlite',
    pair: async () => {
      const f = join(tmp(), 'aw.db');
      return [new SqliteStore(f, { gzipAbove: 64 }), new SqliteStore(f, { gzipAbove: 64 })];
    },
  },
  {
    name: 'redis (fake server)',
    pair: async () => {
      const prefix = `c${Math.random().toString(36).slice(2)}:`;
      const a = new RedisStore(redis.url, { prefix, gzipAbove: 64 });
      const b = new RedisStore(redis.url, { prefix, gzipAbove: 64 });
      await a.client.waitReady();
      await b.client.waitReady();
      return [a, b];
    },
  },
  {
    name: 'tiered over sqlite',
    pair: async () => {
      const f = join(tmp(), 't.db');
      return [new TieredStore(new SqliteStore(f), { l1TtlMs: 1000 }), new TieredStore(new SqliteStore(f), { l1TtlMs: 1000 })];
    },
  },
];

for (const impl of impls) {
  describe(`compare-and-set: ${impl.name}`, () => {
    let a: Store;
    let b: Store;
    before(async () => ([a, b] = await impl.pair()));
    after(async () => {
      await a.close();
      if (b !== a) await b.close();
    });

    it('writes only over the value it was given; absent and expired count as undefined', async () => {
      assert.equal(await a.cas!('c', 'k', undefined, { v: 1 }), true);
      assert.equal(await b.cas!('c', 'k', undefined, { v: 9 }), false, 'already there');
      assert.equal(await b.cas!('c', 'k', { v: 2 }, { v: 9 }), false, 'not that value');
      assert.equal(await b.cas!('c', 'k', { v: 1 }, { v: 2 }), true);
      assert.deepEqual(await a.get('c', 'k'), { v: 2 });
      // a large (compressed) value compares by content
      const big = { s: 'x'.repeat(5000), n: [1, 2, 3] };
      assert.equal(await a.cas!<unknown>('c', 'k', { v: 2 }, big), true);
      assert.equal(await b.cas!<unknown>('c', 'k', structuredClone(big), { v: 3 }), true);
      assert.equal(await a.cas!('c', 'k', { v: 3 }, undefined), true, 'undefined deletes');
      assert.equal(await b.get('c', 'k'), undefined);
      await a.set('c', 'e', 1, 0.05);
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(await b.cas!('c', 'e', undefined, 2), true, 'an expired key is absent');
      assert.equal(await a.get('c', 'e'), 2);
    });

    it('120 concurrent read-modify-writes from two writers all survive', async () => {
      const bump = (s: Store) => casUpdate<{ n: number }>(s, 'c', 'counter', (cur) => ({ n: (cur?.n ?? 0) + 1 }));
      await Promise.all(Array.from({ length: 120 }, (_, i) => bump(i % 2 ? a : b)));
      assert.deepEqual(await a.get('c', 'counter'), { n: 120 });
    });
  });
}

describe('sessions across workers', () => {
  let srv: http.Server;
  let url = '';
  before(async () => {
    srv = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<title>t</title><p>hello</p>'));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/`;
  });
  after(() => srv.close());

  const worker = (store: Store) => createRuntime({
    store, engines: { wire: createWireEngine({ polite: false }) }, createJar,
    createGuard: (st) => createGuard(defaultPolicy('local'), st), encodeForm, readBody,
  });
  for (const impl of impls) it(`a stale worker cannot overwrite the next owner's session on ${impl.name}`, async () => {
    const [a, b] = await impl.pair();
    const first = worker(a);
    const next = worker(b);
    try {
      assert.ok((await first.run('race', "help('input')")).ok);
      first.register('yieldlease', async () => {
        // Simulate expiry and a second writer finishing before the first worker can renew.
        await a.del('lease', 'race');
        assert.ok((await next.run('race', "help('shots')")).ok);
      });
      const stale = await first.run('race', 'yieldlease()');
      assert.equal(stale.ok, false);
      assert.match(stale.text, /session changed or expired/);
      assert.equal((await b.get<SessionRecord>(SESSION_NS, 'race'))?.last?.p, "help('shots')");
    } finally {
      await first.close();
      await next.close();
    }
  });

  it('losing a renewal stops the next step and preserves the new lease', async () => {
    const store = new MemoryStore();
    const rt = worker(store);
    let acted = false;
    rt.register('loselease', async (rc) => {
      await store.set('lease', 'lost', { o: 'other', t: Date.now() + 30000 });
      await new Promise<void>((resolve) => rc.ctx.signal!.addEventListener('abort', () => resolve(), { once: true }));
    });
    rt.register('afterloss', async () => { acted = true; });
    try {
      const r = await rt.run('lost', 'loselease(); afterloss()', { signal: AbortSignal.timeout(9000) });
      assert.match(r.text, /session lease lost/);
      assert.equal(acted, false);
      assert.equal((await store.get<{ o: string }>('lease', 'lost'))?.o, 'other');
      assert.equal(await store.get(SESSION_NS, 'lost'), undefined);
    } finally {
      await rt.close();
    }
  });

  it('two runtimes on one store run one session in turn: no run is lost', async () => {
    const store = new MemoryStore();
    const policy = defaultPolicy('local');
    const mk = () => createRuntime({ store, engines: { wire: createWireEngine({ polite: false }) }, createJar, createGuard: (st) => createGuard(policy, st), encodeForm, readBody });
    const w1 = mk();
    const w2 = mk();
    const rs = await Promise.all(Array.from({ length: 120 }, (_, i) => (i % 2 ? w1 : w2).run('shared', `open('${url}')`)));
    assert.ok(rs.every((r) => r.ok));
    const rec = await store.get<SessionRecord>(SESSION_NS, 'shared');
    assert.equal(rec?.view.seq, 120, 'every run counted');
    assert.equal((await store.keys('lease')).length, 0, 'leases are given back');
    await w1.close();
    await w2.close();
  });
});
