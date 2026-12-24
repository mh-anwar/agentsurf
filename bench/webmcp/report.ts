// The paired result of run.ts: with the line that names a shop's tools ("on") against without it ("off").
//   node bench/webmcp/report.ts [bench/out/webmcp/rows.jsonl]
// Only tasks with both arms count. Success: exact McNemar. Calls and tokens: the mean of the differences with a
// bootstrap interval (fixed seed), and a sign test.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

type Row = Record<string, any> & { id: string; arm: 'on' | 'off'; rep: number; ok: boolean };
const file = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '../out/webmcp/rows.jsonl');
const rows = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Row);
const by = new Map<string, Partial<Record<'on' | 'off', Row>>>();
for (const r of rows) by.set(`${r.id} ${r.rep}`, { ...by.get(`${r.id} ${r.rep}`), [r.arm]: r });
const pairs = [...by.values()].filter((p): p is Record<'on' | 'off', Row> => !!p.on && !!p.off);

/** two-sided exact sign test: a against b out of a+b */
const sign = (a: number, b: number): number => {
  let p = 0;
  for (let k = 0, c = 0.5 ** (a + b); k <= Math.min(a, b); c = (c * (a + b - k)) / (k + 1), k++) p += c;
  return a === b ? 1 : Math.min(1, 2 * p);
};
const mean = (x: number[]) => x.reduce((s, v) => s + v, 0) / x.length;
const median = (x: number[]) => {
  const s = [...x].sort((a, b) => a - b);
  return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2;
};
let seed = 1;
const rnd = () => ((seed = (seed * 48271) % 2147483647) - 1) / 2147483646;
const interval = (d: number[]): [number, number] => {
  const m = Array.from({ length: 10_000 }, () => mean(d.map(() => d[Math.floor(rnd() * d.length)]))).sort((a, b) => a - b);
  return [m[250], m[9749]];
};
const n = (x: number) => (x && Math.abs(x) < 0.1 ? x.toFixed(4) : Math.abs(x) < 10 ? x.toFixed(2) : Math.round(x).toLocaleString('en-US'));

console.log(`${pairs.length} pairs (${rows.length} runs)`);
const onlyOn = pairs.filter((p) => p.on.ok && !p.off.ok).length;
const onlyOff = pairs.filter((p) => !p.on.ok && p.off.ok).length;
console.log(`success: on ${pairs.filter((p) => p.on.ok).length}, off ${pairs.filter((p) => p.off.ok).length}; only on ${onlyOn}, only off ${onlyOff}, McNemar p=${sign(onlyOn, onlyOff).toFixed(3)}`);
// the split by use is made after the fact: it shows where a difference can come from at all, it proves nothing
const groups: [string, typeof pairs][] = [
  ['all pairs', pairs],
  ['both succeeded', pairs.filter((p) => p.on.ok && p.off.ok)],
  ['"on" called a tool', pairs.filter((p) => p.on.called.length)],
  ['"on" called none', pairs.filter((p) => !p.on.called.length)],
];
for (const [name, some] of groups) {
  console.log(`${name}: ${some.length}, succeeded on ${some.filter((p) => p.on.ok).length}, off ${some.filter((p) => p.off.ok).length}`);
  if (some.length < 2) continue;
  for (const k of ['calls', 'results', 'input', 'uncached', 'output', 'cost']) {
    const d = some.map((p) => p.on[k] - p.off[k]);
    const [lo, hi] = interval(d);
    const [less, more] = [d.filter((x) => x < 0).length, d.filter((x) => x > 0).length];
    console.log(`  ${k.padEnd(9)} on ${n(mean(some.map((p) => p.on[k])))} (median ${n(median(some.map((p) => p.on[k])))}), off ${n(mean(some.map((p) => p.off[k])))} (${n(median(some.map((p) => p.off[k])))}); on-off ${n(mean(d))} [${n(lo)}, ${n(hi)}]; on lower ${less}, higher ${more}, p=${sign(less, more).toFixed(3)}`);
  }
}
const used = pairs.filter((p) => p.on.called.length);
console.log(`on: tools() in ${pairs.filter((p) => p.on.listed).length}, call() in ${used.length}; off: call() in ${pairs.filter((p) => p.off.called.length).length}; rate limited ${rows.filter((r) => r.limited).length}`);
for (const p of pairs) if (!p.on.ok || !p.off.ok) for (const r of [p.on, p.off]) if (!r.ok) console.log(`failed ${r.id} ${r.arm}: cart ${JSON.stringify(r.items)}${r.cartError ? ` (${r.cartError})` : ''}, price ${r.price} against ${r.cartPrice}${r.error ? `, ${r.error}` : ''}`);
