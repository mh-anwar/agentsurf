// How many tasks and repeats would show a difference of a given size?
//
//   node bench/public/power.ts --from <dir with one run per tool and task> --repeats-from <dir with repeats>[:toolA,toolB]
//
// The test is the one of stats.ts: a difference per task, averaged over its repeats, tested over tasks. The variance of one task's
// difference has two parts: what really differs between tasks, and the luck of a single run, which repeats average out:
//
//   var(R repeats) = between + within / R
//
// `within` can only be seen where a tool ran a task more than once (--repeats-from); its share of the one-run variance there is
// applied to the variance of --from. Tasks needed = (1.96 + 0.84)^2 * var / difference^2, for 80% power at p < 0.05, two-sided.

import { parseArgs } from 'node:util';
import { Rng } from '../sites/rng.ts';
import { signFlipP } from './stats.ts';
import { readResults } from './store.ts';
import type { Row } from './summary.ts';

export type Value = (r: Row) => number | undefined;
export const PASS: Value = (r) => (r.judge && !r.judge.error ? (r.judge.verdict === 'SUCCESS' ? 1 : 0) : undefined);
export const SECONDS: Value = (r) => r.durationMs / 1000;
/** A ratio of times: a difference of logs. Long runs do not drown the rest. */
export const LOG_SECONDS: Value = (r) => Math.log(r.durationMs / 1000);

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
export const variance = (xs: number[]) => (xs.length < 2 ? 0 : xs.reduce((s, x) => s + (x - mean(xs)) ** 2, 0) / (xs.length - 1));

/** Per task and repeat, b's value minus a's. */
export function differences(rows: Row[], a: string, b: string, value: Value): number[][] {
  const at = new Map(rows.map((r) => [`${r.tool}/${r.task}/${r.repeat}`, r]));
  const byTask = new Map<string, number[]>();
  for (const r of rows) {
    const o = at.get(`${b}/${r.task}/${r.repeat}`);
    if (r.tool !== a || !o) continue;
    const x = value(r), y = value(o);
    if (x === undefined || y === undefined) continue;
    byTask.set(r.task, [...(byTask.get(r.task) ?? []), y - x]);
  }
  return [...byTask.values()];
}

/** The part of a one-run difference's variance that is the luck of the run, 0 to 1. */
export function luckShare(diffs: number[][]): number {
  const many = diffs.filter((d) => d.length > 1);
  if (!many.length) return 0;
  const within = mean(many.map(variance));
  const between = Math.max(0, variance(many.map(mean)) - mean(many.map((d) => variance(d) / d.length)));
  return within + between ? within / (within + between) : 0;
}

export const varianceWith = (oneRun: number, luck: number, repeats: number) => oneRun * (1 - luck + luck / repeats);
export const tasksNeeded = (v: number, difference: number) => Math.ceil(((1.959964 + 0.841621) ** 2 * v) / difference ** 2);

/** The formula, checked with the real test on made-up tasks: the share of trials in which a true difference is found. */
export function simulatedPower(tasks: number, repeats: number, baseRate: number, difference: number, spread: number, trials = 400, seed = 'power'): number {
  const rng = new Rng(seed);
  let found = 0;
  const run = (p: number) => { let k = 0; for (let i = 0; i < repeats; i++) k += rng.next() < p ? 1 : 0; return k / repeats; };
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  for (let t = 0; t < trials; t++) {
    // a share `spread` of tasks is certain (always passed or always failed); the rest are a toss both tools share
    const diffs = Array.from({ length: tasks }, () => {
      const certain = rng.next() < spread;
      const p = certain ? (rng.next() < baseRate ? 1 : 0) : baseRate;
      const shift = certain ? (rng.next() < Math.abs(difference) / Math.max(0.01, p ? baseRate : 1) && p ? -1 : 0) : -Math.abs(difference);
      return run(clamp(p + shift)) - run(p);
    });
    if (signFlipP(diffs, 1000, `t${t}`) < 0.05) found++;
  }
  return found / trials;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values } = parseArgs({ options: { from: { type: 'string' }, 'repeats-from': { type: 'string' }, base: { type: 'string', default: 'agentsurf' } } });
  if (!values.from) throw new Error('--from <results directory> is required');
  const rows = [...readResults(values.from).rows.values()];
  const [dir, pair] = (values['repeats-from'] ?? '').split(':');
  const again = dir ? [...readResults(dir).rows.values()] : [];
  const [ra, rb] = pair?.split(',') ?? [...new Set(again.map((r) => r.tool))];
  const others = [...new Set(rows.map((r) => r.tool))].filter((t) => t !== values.base);
  const measures: [string, Value, (base: number) => number][] = [
    ['passed, 10 points', PASS, () => 0.1],
    ['total seconds, 20% of the mean', SECONDS, (m) => 0.2 * m],
    ['total seconds, 20%, as a ratio', LOG_SECONDS, () => Math.log(1.2)],
  ];
  console.log(`| Difference to show | Against ${values.base} | Tasks seen | SD of one-run difference | Luck share | Tasks needed: 1 run | 2 runs | 3 runs | 5 runs |\n|:--|:--|--:|--:|--:|--:|--:|--:|--:|`);
  for (const [name, value, size] of measures) {
    const luck = again.length ? luckShare(differences(again, ra!, rb!, value)) : 0;
    for (const o of others) {
      const d = differences(rows, values.base!, o, value).map(mean);
      const v = variance(d);
      const base = mean(rows.filter((r) => r.tool === values.base).flatMap((r) => value(r) ?? []));
      console.log(`| ${name} | ${o} | ${d.length} | ${Math.sqrt(v).toFixed(2)} | ${(100 * luck).toFixed(0)}% | ${[1, 2, 3, 5].map((R) => tasksNeeded(varianceWith(v, luck, R), size(base))).join(' | ')} |`);
    }
  }
}
