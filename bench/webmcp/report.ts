// The paired result of run.ts: with the line that names a shop's tools ("on") against without it ("off").
//   node bench/webmcp/report.ts [--arms on,off] [rows.jsonl …]
// Several files are repeats of the same tasks. Two runs of one task are not independent, so everything is counted by
// task: its repeats are averaged first, then the tasks are resampled (fixed seed) and compared by a sign test.
// Only tasks with both arms count.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

type Row = Record<string, any> & { id: string; arm: string; rep: number; ok: boolean };
/** a is the first arm, b the one it is compared with */
interface Pair {
  a: Row;
  b: Row;
}
const args = process.argv.slice(2);
const ai = args.indexOf('--arms');
const [A, B] = (ai >= 0 ? args.splice(ai, 2)[1] : 'on,off').split(',');
const files = args.length ? args : [join(dirname(fileURLToPath(import.meta.url)), '../out/webmcp/rows.jsonl')];
const pairs: Pair[] = files.flatMap((f) => {
  const rows = readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Row);
  return rows.filter((r) => r.arm === A).flatMap((a) => rows.filter((b) => b.arm === B && b.id === a.id && b.rep === a.rep).map((b) => ({ a, b })));
});
const byTask = (some: Pair[]): Pair[][] => [...new Set(some.map((p) => p.a.id))].map((id) => some.filter((p) => p.a.id === id));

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

console.log(`${pairs.length} pairs of ${byTask(pairs).length} tasks, ${A} against ${B}`);
const won = pairs.filter((p) => p.a.ok && !p.b.ok);
const lost = pairs.filter((p) => !p.a.ok && p.b.ok);
const net = byTask(pairs).map((t) => t.reduce((s, p) => s + Number(p.a.ok) - Number(p.b.ok), 0));
const [up, down] = [net.filter((x) => x > 0).length, net.filter((x) => x < 0).length];
console.log(`succeeded: ${A} ${pairs.filter((p) => p.a.ok).length}, ${B} ${pairs.filter((p) => p.b.ok).length}; only ${A} ${won.length} (${won.map((p) => p.a.id + (p.a.called.length ? ' with tools' : '')).join(', ')}), only ${B} ${lost.length}; tasks better ${up}, worse ${down}, p=${sign(up, down).toFixed(3)}`);
// the split by use is made after the fact: it shows where a difference can come from at all, it proves nothing
const groups: [string, Pair[]][] = [
  ['all', pairs],
  ['both succeeded', pairs.filter((p) => p.a.ok && p.b.ok)],
  [`${A} called a tool`, pairs.filter((p) => p.a.called.length)],
  [`${A} called none`, pairs.filter((p) => !p.a.called.length)],
];
for (const [name, some] of groups) {
  const tasks = byTask(some);
  console.log(`${name}: ${some.length} pairs of ${tasks.length} tasks, succeeded ${A} ${some.filter((p) => p.a.ok).length}, ${B} ${some.filter((p) => p.b.ok).length}`);
  if (tasks.length < 2) continue;
  for (const k of ['calls', 'results', 'input', 'uncached', 'output', 'cost']) {
    const d = tasks.map((t) => mean(t.map((p) => p.a[k] - p.b[k])));
    const [lo, hi] = interval(d);
    const [less, more] = [d.filter((x) => x < 0).length, d.filter((x) => x > 0).length];
    const of = (arm: 'a' | 'b') => some.map((p) => p[arm][k] as number);
    console.log(`  ${k.padEnd(9)} ${n(mean(of('a')))} (median ${n(median(of('a')))}) against ${n(mean(of('b')))} (${n(median(of('b')))}); difference ${n(mean(d))} [${n(lo)}, ${n(hi)}]; tasks lower ${less}, higher ${more}, p=${sign(less, more).toFixed(3)}`);
  }
}
for (const p of pairs) for (const r of [p.a, p.b]) if (!r.ok) console.log(`failed ${r.id} ${r.arm}: cart ${JSON.stringify(r.items)}${r.cartError ? ` (${r.cartError})` : ''}, price ${r.price} against ${r.cartPrice}${r.error ? `, ${r.error}` : ''}`);
