import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PageDriver } from '../src/engines/chrome/page.ts';

test('Chrome retains pending writes when its request ID history rolls over', async () => {
  // Replay the two CDP callbacks at the boundary without issuing hundreds of requests.
  const writeIds = new Map<string, number | undefined>([['pending', 1]]);
  for (let i = 0; i < 200; i++) writeIds.set('done-' + i, undefined);
  const saved: [number, number][] = [];
  const writes = {
    leaving: async () => 2,
    answered: (id: number, status: number) => saved.push([id, status] as [number, number]),
  };
  const page = Object.assign(Object.create(PageDriver.prototype), {
    ctx: { id: 'demo', writes }, opts: {}, writeIds, bodyOf: async () => ({}),
    inflight: new Map([['pending', {}], ['next', {}]]),
  });
  const request = { method: 'POST', url: 'https://demo.invalid/save' };
  assert.equal(await page.leaves({ networkId: 'next', request, resourceType: 'Fetch' }, {}), 'go');
  page.wrote('next', 202);
  page.wrote('pending', 500);
  assert.deepEqual(saved, [[2, 202], [1, 500]]);
  assert.equal(writeIds.size, 200);
  assert.ok(writeIds.has('done-199'));
});
