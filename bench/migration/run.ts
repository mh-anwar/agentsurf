// Compare page differences after changing both the header and the footer.
// All three matrix prototypes get already interned IDs for the surviving rows.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { alignLines } from '../../src/render.ts';
import { hash } from '../../src/tree.ts';

function matrix(a: Uint32Array, b: Uint32Array) {
  const w = b.length + 1;
  const lengths = new Uint16Array((a.length + 1) * w);
  for (let x = a.length - 1; x >= 0; x--) {
    for (let y = b.length - 1; y >= 0; y--) {
      const k = x * w + y;
      lengths[k] = a[x] === b[y] ? 1 + lengths[k + w + 1] : Math.max(lengths[k + w], lengths[k + 1]);
    }
  }
  const trace: number[] = [];
  let x = 0, y = 0;
  while (x < a.length && y < b.length) {
    if (a[x] === b[y]) trace.push(x++, y++);
    else if (lengths[(x + 1) * w + y] >= lengths[x * w + y + 1]) x++;
    else y++;
  }
  return trace;
}

const runtime = process.versions.bun ? 'Bun' : 'Node';
const median = (xs: number[]) => xs.sort((a, b) => a - b)[xs.length >> 1].toFixed(3);
const ids = Uint32Array.from({ length: 1900 }, (_, i) => i);
const rows = Array.from(ids, i => hash('Row ' + i));
const edges = ['Header 10', 'Header 11', 'Footer 15', 'Footer 16'].map(hash);
assert.equal(new Set([...rows, ...edges]).size, rows.length + edges.length);
for (const shift of [0, 37]) {
  const rotated = ids.map(i => (i + shift) % rows.length);
  const a = [edges[0], ...rows, edges[2]];
  const b = [edges[1], ...Array.from(rotated, i => rows[i]), edges[3]];
  const pairs = Array.from({ length: rows.length - shift }, (_, j) => [j + shift, j]).flat();
  const ms: number[] = [];
  const kernel: number[] = [];
  for (let i = -5; i < 15; i++) {
    const start = performance.now();
    const { added, gone } = alignLines(a, b);
    const middle = performance.now();
    const trace = matrix(ids, rotated);
    const end = performance.now();
    if (i >= 0) {
      ms.push(middle - start);
      kernel.push(end - middle);
    }
    // A rotation should retain the long run and report both moved and replaced rows.
    const last = rows.length + 1;
    assert.deepEqual(gone, [...Array.from({ length: shift + 1 }, (_, j) => [j, 1]), [last, last + 1]]);
    assert.deepEqual(added, [0, ...Array.from({ length: shift + 1 }, (_, j) => last - shift + j)]);
    assert.deepEqual(trace, pairs);
  }
  console.log(runtime, { shift, alignLinesMs: median(ms), matrixMs: median(kernel) });
  for (const file of process.argv.slice(2)) {
    const output = execFileSync(file, [String(shift)], { encoding: 'utf8' });
    const times = output.trim().split('\n').map(line => {
      const [ns, ...trace] = line.trim().split(/\s+/).map(Number);
      assert.deepEqual(trace, pairs);
      return ns / 1e6;
    });
    assert.equal(times.length, 20);
    console.log(file, { shift, matrixMs: median(times.slice(5)) });
  }
}
