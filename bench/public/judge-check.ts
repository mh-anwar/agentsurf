// Would another judge model do? Judges the labelled runs again with the model of AW_JUDGE_MODEL and writes its verdicts to a file of their own;
// the results and their verdicts are not touched.
//
//   AW_JUDGE_MODEL=sonnet node bench/public/judge-check.ts --from <raw results dir> --labels <labels.jsonl> --out <file.jsonl> [--at-once 5]
//   node bench/public/judge-check.ts --from … --labels … --out a.jsonl,b.jsonl --report
//
// --from must be a raw directory: the page text and the transcripts (for pictures) are needed.

import { existsSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { agreement, type Label } from './agreement.ts';
import { pictures } from './evidence.ts';
import { blind, judge, JUDGE_MODEL, type Verdict } from './judge.ts';
import { appendLines, readJsonl, readResults, shardDirs } from './store.ts';

const { values } = parseArgs({ options: { from: { type: 'string' }, labels: { type: 'string' }, out: { type: 'string' }, 'at-once': { type: 'string', default: '5' }, report: { type: 'boolean', default: false } } });
if (!values.from || !values.labels || !values.out) throw new Error('--from, --labels and --out are required');
const { rows } = readResults(values.from);
const labels = readJsonl<Label>(values.labels).rows;
type Check = { key: string; judge: Verdict; ms: number };

if (!values.report) {
  // a transcript may have been copied from another machine: found by its name
  const dirs = [values.from, ...shardDirs(values.from)].map((d) => join(d, 'transcripts')).filter((d) => existsSync(d));
  const files = new Map(dirs.flatMap((d) => readdirSync(d).map((f) => [f, join(d, f)] as const)));
  const done = new Set(readJsonl<Check>(values.out).rows.filter((r) => !r.judge.error).map((r) => r.key));
  const todo = labels.filter((l) => !done.has(l.key));
  let at = 0;
  await Promise.all(Array.from({ length: Number(values['at-once']) }, async () => {
    while (at < todo.length) {
      const { key } = todo[at++]!;
      const r = rows.get(key)!;
      if (!r.lastPage) throw new Error(`${key} has no page text; --from must be the raw directory`);
      const file = r.transcript && files.get(basename(r.transcript));
      if (!file) throw new Error(`${key}: its transcript is not under ${values.from}`);
      const t0 = Date.now();
      const v = await judge({
        ques: r.ques, site: r.site, web: r.web, ref: r.ref, refType: r.refType, answer: blind(r.answer), lastPage: r.lastPage, today: r.date,
        finalPage: r.finalPage ? { url: r.finalPage.url, title: blind(r.finalPage.title) } : null, pictures: pictures(file),
      });
      appendLines(values.out!, { key, judge: v, ms: Date.now() - t0 } satisfies Check);
    }
  }));
  console.log(`${todo.length} runs judged by ${JUDGE_MODEL}`);
}

const first = new Map(labels.map((l) => [l.key, rows.get(l.key)!.judge!]));
const judges: [string, Map<string, Verdict>][] = [['the results\' own', first]];
for (const f of values.out.split(',')) judges.push([basename(f, '.jsonl'), new Map(readJsonl<Check>(f).rows.filter((r) => !r.judge.error).map((r) => [r.key, r.judge]))]);
console.log('| Judge | Labels | Runs | Agree | Kappa | Passed, label fails | Failed, label passes | List price |\n|:--|:--|--:|--:|--:|--:|--:|--:|');
for (const [name, v] of judges)
  for (const corrected of [false, true]) {
    const ls = labels.filter((l) => v.has(l.key));
    const a = agreement(ls.map((l) => [((corrected && l.corrected) || l.label) === 'pass', v.get(l.key)!.verdict === 'SUCCESS']));
    console.log(`| ${name} | ${corrected ? 'corrected' : 'as given'} | ${a.n} | ${a.agree} | ${a.kappa.toFixed(2)} | ${a.tooKind} | ${a.tooStrict} | $${ls.reduce((s, l) => s + v.get(l.key)!.costUsd, 0).toFixed(2)} |`);
  }
for (const [name, v] of judges.slice(1)) {
  const differ = labels.filter((l) => v.has(l.key) && v.get(l.key)!.verdict !== first.get(l.key)!.verdict);
  console.log(`\n${name} differs from the results' own judge on ${differ.length}:`);
  for (const l of differ) console.log(`  #${l.n} ${l.key} ${v.get(l.key)!.verdict} | label ${l.label}${l.corrected ? `, corrected ${l.corrected}` : ''}${l.close ? ', close' : ''} | ${v.get(l.key)!.reason}`);
}
