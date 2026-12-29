import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alignLines } from '../src/render.ts';

// Slow reference for the exact path. Pair edges first, omit lines with no
// counterpart and on ties skip a line from the previous page.
function reference(a: string[], b: string[]) {
  let lo = 0, n = a.length, m = b.length;
  while (lo < n && lo < m && a[lo] === b[lo]) lo++;
  while (n > lo && m > lo && a[n - 1] === b[m - 1]) {
    n--;
    m--;
  }
  const left = a.slice(lo, n);
  const right = b.slice(lo, m);
  const lengths = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let x = n - 1; x >= lo; x--) {
    for (let y = m - 1; y >= lo; y--) {
      lengths[x][y] = a[x] === b[y] ? 1 + lengths[x + 1][y + 1] : Math.max(lengths[x + 1][y], lengths[x][y + 1]);
    }
  }
  const added: number[] = [];
  const gone: number[][] = [];
  let x = lo, y = lo;
  while (x < n || y < m) {
    if (x < n && y < m && a[x] === b[y]) {
      x++;
      y++;
      continue;
    }
    const from = x;
    while (x < n && (y === m || a[x] !== b[y])) {
      if (y === m || !right.includes(a[x]) || (left.includes(b[y]) && lengths[x + 1][y] >= lengths[x][y + 1])) x++;
      else added.push(y++);
    }
    if (x === n) while (y < m) added.push(y++);
    for (let i = from; i < x; i++) gone.push([i, y]);
  }
  return { added, gone };
}

test('alignment chooses the same occurrence of repeated lines as the length matrix', () => {
  const pages: string[][] = [[]];
  for (let i = 0; i < 5; i++) pages.push(...pages.filter(p => p.length === i).flatMap(p => [[...p, 'a'], [...p, 'b']]));
  for (const before of pages) {
    for (const now of pages) assert.deepEqual(alignLines(before, now), reference(before, now));
  }
});

test('alignment carries across words and handles partial final words', () => {
  for (const width of [31, 32, 33, 63, 64, 65, 127, 128, 129]) {
    const rows = Array.from({ length: width }, (_, i) => String(i));
    const repeated = rows.map((_, i) => String(i % 7));
    for (const original of [rows, repeated]) {
      const before = ['old', ...original, 'old'];
      for (const changed of [[...original].reverse(), [...original.slice(1), original[0]], [...original, original[0]]]) {
        const now = ['new', ...changed, 'new'];
        assert.deepEqual(alignLines(before, now), reference(before, now));
      }
    }
  }
});

test('in-place replacements share the next untouched line and respect duplicate candidates', () => {
  const rows = Array(80).fill('unchanged');
  for (const changes of [1, 2, 8, 9]) {
    const old = Array(changes - 1).fill('old');
    const next = Array(changes - 1).fill('new');
    const before = [...old, ...rows, 'old'];
    const now = [...next, ...rows, 'new'];
    assert.deepEqual(alignLines(before, now), reference(before, now));
    now[2] = 'old';
    assert.deepEqual(alignLines(before, now), reference(before, now));
  }
});
