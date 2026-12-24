// How well the judge agrees with labels given by hand (LABELS-V3.md).
//
//   node bench/public/agreement.ts --from <results dir> --labels <labels.jsonl>
//
// A label: {"key": "tool/task/repeat", "n": 0, "label": "pass" | "fail", "close"?: true, "why": "...", "corrected"?: "pass" | "fail"}. `n` is its place in the
// shuffled order: below 25 it may have shaped the instructions, from 25 on it only measures.

import { parseArgs } from 'node:util';
import { readJsonl, readResults } from './store.ts';

export interface Label {
  key: string;
  n: number;
  label: 'pass' | 'fail';
  close?: boolean;
  why?: string;
  corrected?: 'pass' | 'fail';
}

export interface Agreement {
  n: number;
  agree: number;
  kappa: number;
  /** the judge passed what the label fails, and the reverse */
  tooKind: number;
  tooStrict: number;
}

/** Pairs of [label passes, judge passes]. Kappa is 1 when everything agrees, even if every pair is the same. */
export function agreement(pairs: [boolean, boolean][]): Agreement {
  const n = pairs.length;
  const count = (a: boolean, b: boolean) => pairs.filter(([x, y]) => x === a && y === b).length;
  const both = count(true, true), neither = count(false, false), tooKind = count(false, true), tooStrict = count(true, false);
  const observed = n ? (both + neither) / n : 0;
  const chance = n ? ((both + tooStrict) * (both + tooKind) + (neither + tooKind) * (neither + tooStrict)) / n ** 2 : 0;
  return { n, agree: both + neither, kappa: chance === 1 ? 1 : (observed - chance) / (1 - chance), tooKind, tooStrict };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values } = parseArgs({ options: { from: { type: 'string' }, labels: { type: 'string' } } });
  if (!values.from || !values.labels) throw new Error('--from <results directory> and --labels <file> are required');
  const { rows } = readResults(values.from);
  const labels = readJsonl<Label>(values.labels).rows.filter((l) => {
    const j = rows.get(l.key)?.judge;
    if (!j) throw new Error(`${l.key} has no judged run`);
    return !j.error;
  });
  const line = (name: string, ls: Label[], final = false) => {
    const a = agreement(ls.map((l) => [((final && l.corrected) || l.label) === 'pass', rows.get(l.key)!.judge!.verdict === 'SUCCESS']));
    console.log(`| ${name} | ${a.n} | ${a.agree} (${a.n ? Math.round((100 * a.agree) / a.n) : 0}%) | ${a.kappa.toFixed(2)} | ${a.tooKind} | ${a.tooStrict} |`);
  };
  console.log('| Labels | Runs | Agree | Kappa | Judge passed, label fails | Judge failed, label passes |\n|:--|--:|--:|--:|--:|--:|');
  line('all', labels);
  line('first 25, may have shaped the instructions', labels.filter((l) => l.n < 25));
  line('the rest, only measured', labels.filter((l) => l.n >= 25));
  if (labels.some((l) => l.corrected)) line('all, misreadings corrected', labels, true);
  for (const tool of [...new Set(labels.map((l) => l.key.split('/')[0]!))].sort()) line(tool, labels.filter((l) => l.key.startsWith(`${tool}/`)));
}
