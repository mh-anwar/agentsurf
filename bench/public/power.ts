// How many tasks and repeats would show a difference of a given size?
//
//   node bench/public/power.ts --from <dir with one run per tool and task> --repeats-from <dir with repeats>[:toolA,toolB]
//
// The test is the one of stats.ts: a difference per task, averaged over its repeats, tested over tasks. The variance of one task's
// difference has two parts: what really differs between tasks, and the luck of a single run, which repeats average out:
//
//   var(R repeats) = between + within / R
//
// `within` can only be seen where a pair ran a task more than once (--repeats-from); that amount is taken out of the variance of --from.
// Two builds of one tool hardly differ between tasks, so nearly all of theirs is luck; two different tools do differ, and that part stays.
// Tasks needed = (1.96 + 0.84)^2 * var / difference^2, for 80% power at p < 0.05, two-sided.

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

/** The variance of a difference between tasks, and the luck of a single run on top of it (0 when no task was run twice). */
export function parts(diffs: number[][]): { between: number; within: number } {
  const many = diffs.filter((d) => d.length > 1);
  const within = many.length ? mean(many.map(variance)) : 0;
  return { between: Math.max(0, variance(diffs.map(mean)) - mean(diffs.map((d) => within / d.length))), within };
}

/** Variance of a task's difference over `repeats` runs, when one run has variance `oneRun` and `within` of it is luck. */
export const varianceWith = (oneRun: number, within: number, repeats: number) => oneRun - Math.min(oneRun, within) * (1 - 1 / repeats);
export const tasksNeeded = (v: number, difference: number) => Math.ceil(((1.959964 + 0.841621) ** 2 * v) / difference ** 2);

/**
 * The formula checked against the real test, for passed or not with one run each: on a share `differ` of tasks the tools disagree, and the
 * other tool passes `difference` fewer in all. Returns the share of made-up comparisons in which stats.ts's sign-flip test finds it.
 */
export function simulatedPower(tasks: number, differ: number, difference: number, trials = 400): number {
  const rng = new Rng(`power:${tasks}:${differ}:${difference}`);
  let found = 0;
  for (let t = 0; t < trials; t++) {
    const diffs = Array.from({ length: tasks }, () => (rng.next() >= differ ? 0 : rng.next() < (1 + difference / differ) / 2 ? -1 : 1));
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
  console.log(`| Difference to show | Against ${values.base} | Tasks seen | SD of one-run difference | of it luck | Tasks needed: 1 run | 2 runs | 3 runs | 5 runs |\n|:--|:--|--:|--:|--:|--:|--:|--:|--:|`);
  for (const [name, value, size] of measures) {
    const luck = again.length ? parts(differences(again, ra!, rb!, value)).within : 0;
    for (const o of others) {
      const d = differences(rows, values.base!, o, value);
      const { between, within } = parts(d);
      const v = between + within;
      const base = mean(rows.filter((r) => r.tool === values.base).flatMap((r) => value(r) ?? []));
      console.log(`| ${name} | ${o} | ${d.length} | ${Math.sqrt(v).toFixed(2)} | ${Math.sqrt(Math.min(luck, v)).toFixed(2)} | ${[1, 2, 3, 5].map((R) => tasksNeeded(varianceWith(v, luck, R), size(base))).join(' | ')} |`);
    }
  }
}
