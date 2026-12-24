// Paired comparison of two tools on the same (task, repeat) cells.
//
// The unit is the task: a tool's value for a task is the mean over its repeats, the difference is taken
// per task, and the interval is a percentile bootstrap over tasks. A verdict also needs an exact
// sign-flip test to agree (p < 0.05): the bootstrap alone is far too sure of itself on a handful of
// tasks (four same-sign differences happen by chance one time in eight and give an interval clear of zero).

import { Rng } from '../sites/rng.ts';
import type { Row } from './summary.ts';

export type Verdict = 'better' | 'worse' | 'no difference shown';

export interface Metric {
  name: string;
  higherIsBetter: boolean;
  value: (r: Row) => number | undefined;
}

export const METRICS: Metric[] = [
  { name: 'pass', higherIsBetter: true, value: (r) => (r.judge && !r.judge.error ? (r.judge.verdict === 'SUCCESS' ? 1 : 0) : undefined) },
  { name: 'input tokens', higherIsBetter: false, value: (r) => r.totalInputTokens },
  { name: 'calls', higherIsBetter: false, value: (r) => r.toolCalls },
  { name: 'total seconds', higherIsBetter: false, value: (r) => r.durationMs / 1000 },
  { name: 'tool seconds', higherIsBetter: false, value: (r) => (r.toolMs === undefined ? undefined : r.toolMs / 1000) },
];

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** 95% percentile bootstrap interval of the mean. Seeded, so a summary reads the same every time. */
export function bootstrapCI(diffs: number[], iterations = 10_000, seed = 'paired'): [number, number] {
  const n = diffs.length;
  if (!n) return [0, 0];
  const rng = new Rng(seed);
  const means = new Float64Array(iterations);
  for (let i = 0; i < iterations; i++) {
    let s = 0;
    for (let k = 0; k < n; k++) s += diffs[Math.floor(rng.next() * n)]!;
    means[i] = s / n;
  }
  means.sort();
  return [means[Math.floor(0.025 * iterations)]!, means[Math.ceil(0.975 * iterations) - 1]!];
}

/** Two-sided p of the mean difference under random signs. Exact up to 20 non-zero differences, sampled above. */
export function signFlipP(diffs: number[], samples = 20_000, seed = 'signflip'): number {
  const d = diffs.filter((x) => x !== 0);
  if (!d.length) return 1;
  const observed = Math.abs(d.reduce((a, b) => a + b, 0)) * (1 - 1e-9);
  if (d.length <= 20) {
    let hits = 0;
    for (let mask = 0; mask < 2 ** d.length; mask++) {
      let s = 0;
      for (let k = 0; k < d.length; k++) s += mask & (1 << k) ? d[k]! : -d[k]!;
      if (Math.abs(s) >= observed) hits++;
    }
    return hits / 2 ** d.length;
  }
  const rng = new Rng(seed);
  let hits = 0;
  for (let i = 0; i < samples; i++) {
    let s = 0;
    for (const x of d) s += rng.next() < 0.5 ? x : -x;
    if (Math.abs(s) >= observed) hits++;
  }
  return (hits + 1) / (samples + 1);
}

const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** Like bootstrapCI, but whole groups (the tasks of one site) are drawn, since they rise and fall together. */
export function groupedCI(groups: number[][], iterations = 10_000, seed = 'paired'): [number, number] {
  if (!groups.length) return [0, 0];
  const rng = new Rng(seed);
  const sums = groups.map(total);
  const means = new Float64Array(iterations);
  for (let i = 0; i < iterations; i++) {
    let s = 0, n = 0;
    for (let k = 0; k < groups.length; k++) {
      const g = Math.floor(rng.next() * groups.length);
      s += sums[g]!;
      n += groups[g]!.length;
    }
    means[i] = s / n;
  }
  means.sort();
  return [means[Math.floor(0.025 * iterations)]!, means[Math.ceil(0.975 * iterations) - 1]!];
}

export interface PairedMetric {
  name: string;
  tasks: number;
  cells: number;
  baseMean: number;
  otherMean: number;
  /** mean of (other - base) per task */
  diff: number;
  lo: number;
  hi: number;
  p: number;
  /** tasks where `other` was higher, lower, equal */
  higher: number;
  lower: number;
  same: number;
  verdict: Verdict;
}

export function verdictOf(lo: number, hi: number, p: number, higherIsBetter: boolean): Verdict {
  if (p >= 0.05 || (lo <= 0 && hi >= 0)) return 'no difference shown';
  return (lo > 0) === higherIsBetter ? 'better' : 'worse';
}

/** `other` against `base`, on the cells both have. `by: 'site'` resamples sites and turns the sign of whole sites, for samples with several tasks per site. */
export function paired(rows: Row[], base: string, other: string, metrics: Metric[] = METRICS, by: 'task' | 'site' = 'task'): PairedMetric[] {
  const siteOf = new Map(rows.map((r) => [r.task, r.site]));
  const cells = new Map<string, { task: string; base?: Row; other?: Row }>();
  for (const r of rows) {
    if (r.tool !== base && r.tool !== other) continue;
    const key = `${r.task}/${r.repeat}`;
    const c = cells.get(key) ?? { task: r.task };
    if (r.tool === base) c.base = r;
    else c.other = r;
    cells.set(key, c);
  }
  return metrics.map((m) => {
    const byTask = new Map<string, { base: number[]; other: number[] }>();
    let n = 0;
    for (const c of cells.values()) {
      if (!c.base || !c.other) continue;
      const a = m.value(c.base), b = m.value(c.other);
      if (a === undefined || b === undefined) continue;
      const t = byTask.get(c.task) ?? { base: [], other: [] };
      t.base.push(a);
      t.other.push(b);
      byTask.set(c.task, t);
      n++;
    }
    // task order fixes the seeded resampling, whatever order the rows were written in
    const perTask = [...byTask.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([task, t]) => ({ site: siteOf.get(task)!, base: mean(t.base), other: mean(t.other) }));
    const diffs = perTask.map((t) => t.other - t.base);
    const bySite = new Map<string, number[]>();
    for (const t of perTask) bySite.set(t.site, [...(bySite.get(t.site) ?? []), t.other - t.base]);
    const groups = [...bySite.values()];
    const [lo, hi] = by === 'task' ? bootstrapCI(diffs) : groupedCI(groups);
    const p = signFlipP(by === 'task' ? diffs : groups.map(total));
    return {
      name: m.name,
      tasks: perTask.length,
      cells: n,
      baseMean: mean(perTask.map((t) => t.base)),
      otherMean: mean(perTask.map((t) => t.other)),
      diff: mean(diffs),
      lo,
      hi,
      p,
      higher: diffs.filter((d) => d > 0).length,
      lower: diffs.filter((d) => d < 0).length,
      same: diffs.filter((d) => d === 0).length,
      verdict: verdictOf(lo, hi, p, m.higherIsBetter),
    };
  });
}
