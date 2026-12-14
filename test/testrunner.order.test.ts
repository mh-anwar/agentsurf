// --order longest: the ordering function and the duration store. No browser.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { durationKey, durationsPath, orderLongestFirst, readDurations, resolveOrder, writeDurations } from '../src/test/order.ts';

type C = Parameters<typeof orderLongestFirst>[0][number];
const c = (file: string, name: string, extra: Partial<C> = {}): C => ({ file, name, ...extra }) as C;
const key = (x: C) => durationKey(x.file, x.name);
const names = (xs: C[]) => xs.map((x) => `${x.file}:${x.name}`);

describe('orderLongestFirst', () => {
  it('longest first, unknown as the median, ties in file order', () => {
    const cs = [c('a', '1'), c('a', '2'), c('b', '3'), c('b', '4'), c('c', '5')];
    const d = new Map([[key(cs[0]), 100], [key(cs[1]), 900], [key(cs[3]), 300]]); // 3 and 5 unknown: median 300
    assert.deepEqual(names(orderLongestFirst(cs, d, key)), ['a:2', 'b:3', 'b:4', 'c:5', 'a:1']);
  });
  it('nothing known leaves the order; input untouched', () => {
    const cs = [c('a', '1'), c('a', '2')];
    const out = orderLongestFirst(cs, new Map(), key);
    assert.deepEqual(out, cs);
    assert.notEqual(out, cs);
  });
  it('a file with file hooks is one block ordered by its total, internal order kept; a test\'s own setup does not tie it', () => {
    const cs = [c('x', 'fast1', { fileSetup: ['s'] }), c('x', 'fast2', { fileSetup: ['s'] }), c('y', 'big'), c('z', 'own1', { setup: ['s'] }), c('z', 'own2', { setup: ['s'] })];
    const d = new Map([[key(cs[0]), 10], [key(cs[1]), 10], [key(cs[2]), 50], [key(cs[3]), 40], [key(cs[4]), 40]]);
    assert.deepEqual(names(orderLongestFirst(cs, d, key)), ['y:big', 'z:own1', 'z:own2', 'x:fast1', 'x:fast2']);
  });
  it('skipped tests cost nothing', () => {
    const cs = [c('a', '1', { skip: true }), c('a', '2'), c('a', '3')];
    const d = new Map([[key(cs[1]), 5], [key(cs[2]), 50]]);
    assert.deepEqual(names(orderLongestFirst(cs, d, key)), ['a:3', 'a:2', 'a:1']);
  });
});

describe('resolveOrder / durationsPath', () => {
  it('default follows the memory; flag beats env beats default', () => {
    assert.deepEqual(resolveOrder(undefined, {}), { mode: 'longest', explicit: false });
    assert.deepEqual(resolveOrder(undefined, { AGENTSURF_TEST_MEMORY: '0' }), { mode: 'file', explicit: false });
    assert.deepEqual(resolveOrder(undefined, { AGENTSURF_TEST_MEMORY: '0', AGENTSURF_TEST_ORDER: 'longest' }), { mode: 'longest', explicit: true });
    assert.deepEqual(resolveOrder('file', { AGENTSURF_TEST_ORDER: 'longest' }), { mode: 'file', explicit: true });
  });
  it('beside engines.json; memory 0 only when explicit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'awo-'));
    assert.equal(durationsPath(dir, {}), join(dir, '.agentsurf', 'durations.json'));
    mkdirSync(join(dir, 'node_modules'));
    assert.equal(durationsPath(dir, {}), join(dir, 'node_modules', '.cache', 'agentsurf', 'durations.json'));
    assert.equal(durationsPath(dir, { AGENTSURF_TEST_MEMORY: join(dir, 'm', 'engines.json') }), join(dir, 'm', 'durations.json'));
    assert.equal(durationsPath(dir, { AGENTSURF_TEST_MEMORY: '0' }), undefined);
    assert.equal(durationsPath(dir, { AGENTSURF_TEST_MEMORY: '0' }, true), join(dir, 'node_modules', '.cache', 'agentsurf', 'durations.json'));
  });
});

describe('duration store', () => {
  it('round trip; ran replaces, others kept; old entries expire; bad file reads empty', () => {
    const p = join(mkdtempSync(join(tmpdir(), 'awo-')), 'sub', 'durations.json');
    assert.equal(readDurations(p).size, 0);
    writeDurations(p, [{ key: 'a::1', ms: 100.4 }, { key: 'a::2', ms: 5 }], 1_000);
    writeDurations(p, [{ key: 'a::1', ms: 200 }], 2_000);
    assert.deepEqual([...readDurations(p)], [['a::1', 200], ['a::2', 5]]);
    writeDurations(p, [{ key: 'a::1', ms: 200 }], 20 * 86400_000);
    writeDurations(p, [{ key: 'b::1', ms: 7 }], 31 * 86400_000);
    assert.deepEqual([...readDurations(p)].sort(), [['a::1', 200], ['b::1', 7]].sort());
    writeFileSync(p, 'nope');
    assert.equal(readDurations(p).size, 0);
  });
});
