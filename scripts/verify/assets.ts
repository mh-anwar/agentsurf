// Enumerate all interleavings of three Fetch interceptions, their Network
// notifications and a main-frame commit. Old and new loader IDs are distinct.
import assert from 'node:assert/strict';
import { SkippedAssets } from '../../src/engines/chrome/assets.ts';

const requests = [
  { name: 'old', loader: 'previous', kind: 'Image' },
  { name: 'photo', loader: 'current', kind: 'Image' },
  { name: 'font', loader: 'current', kind: 'Font' },
] as const;
function verify(order: number[]) {
  const assets = new SkippedAssets();
  const inflight = new Map<string, string>();
  assets.navigated('main', 'previous');
  for (const event of order) {
    if (!event) {
      assets.navigated('main', 'current');
      inflight.delete('old');
      continue;
    }
    const { name, loader, kind } = requests[(event - 1) >> 1];
    if (event % 2) {
      assets.request(name, loader);
      inflight.set(name, loader);
    } else {
      assets.skip(kind, '/' + name, 'main', name, inflight.get(name));
    }
  }
  const trace = order.join(' ');
  assert.deepEqual([...assets.pictures], [['/photo', 'main']], trace);
  assert.deepEqual([...assets.fonts], ['/font'], trace);
  assets.navigated('main', 'later');
  assert.equal(assets.pictures.size + assets.fonts.size, 0, trace);
}

function explore(order: number[], remaining: number[]): number {
  if (!remaining.length) {
    verify(order);
    return 1;
  }
  let count = 0;
  for (const next of remaining) count += explore([...order, next], remaining.filter(i => i !== next));
  return count;
}
const schedules = explore([], [0, 1, 2, 3, 4, 5, 6]);
assert.equal(schedules, 5040);
console.log('Image and font event schedules', schedules);
