import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deferredEngine } from '../src/engines/deferred.ts';
import type { Engine } from '../src/types.ts';

test('HTTP-only work, metrics and teardown never construct unused drivers', async () => {
  for (const tier of ['ghost', 'chrome', 'lightpanda', 'webkit', 'firefox'] as const) {
    let loads = 0;
    const engine = deferredEngine(tier, async () => { loads++; throw new Error('unexpected driver'); });
    assert.equal(engine.live?.('tab'), false);
    assert.equal(engine.stats?.().opens, 0);
    if (tier === 'lightpanda') assert.equal(engine.caps?.pixels, false);
    await engine.release('tab');
    await engine.close();
    assert.equal(loads, 0);
  }
});

test('a concurrent first use shares the driver and shutdown disposes it once', async () => {
  let loads = 0, closes = 0;
  let resolve!: (e: Engine) => void;
  const ready = new Promise<Engine>(done => { resolve = done; });
  const engine = deferredEngine('chrome', () => { loads++; return ready; });
  const first = engine.available();
  const second = engine.available();
  assert.equal(loads, 1);
  resolve({
    tier: 'chrome', available: async () => true, live: id => id === 'first',
    async open() { throw new Error('unused'); }, async release() {}, async close() { closes++; },
  });
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(engine.live?.('first'), true);
  await Promise.all([engine.close(), engine.close()]);
  await assert.rejects(engine.available(), /closed/);
  assert.equal(closes, 1);
});

test('a rejected startup may be retried and closing a pending import drains it', async () => {
  let tries = 0;
  let closed = false;
  const engine = deferredEngine('firefox', async () => {
    if (++tries === 1) throw new Error('missing');
    return {
      tier: 'firefox', available: async () => true, async open() { throw new Error('unused'); },
      async release() {}, async close() { closed = true; },
    };
  });
  await assert.rejects(engine.available(), /missing/);
  await Promise.all([engine.available(), engine.close()]);
  assert.ok(closed);
  assert.equal(tries, 2);
});
