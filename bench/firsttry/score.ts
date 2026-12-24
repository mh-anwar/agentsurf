// How often a target an agent might write is the right control, a wrong one, or refused:
// node bench/firsttry/score.ts DIR [--src PATH_TO_ANOTHER_CHECKOUT/src] [--second] [--all]
// DIR holds pages saved by save.ts. A target whose answer is null names several things or none: refusing is right.

import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { estimateTokens } from '../../src/tokens.ts';
import type { Page } from '../../src/types.ts';

const argv = process.argv.slice(2);
const dir = argv[0];
const at = argv.indexOf('--src');
const src = at > 0 ? resolve(argv[at + 1]) : resolve(import.meta.dirname, '../../src');
const { SessionRefs, resolveTarget, allActs } = await import(join(src, 'session.ts'));
type Row = [page: string, verb: string, target: string, want: string | null];
const rows = readFileSync(new URL(argv.includes('--second') ? 'targets-2.jsonl' : 'targets.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Row);
const n = { hit: 0, wrong: 0, 'missed (refused, one was right)': 0, 'rightly refused': 0, skipped: 0 };
let tokens = 0;
for (const [name, verb, raw, want] of rows) {
  const file = join(dir, name + '.json');
  if (!existsSync(file)) {
    n.skipped++;
    continue;
  }
  const page = JSON.parse(readFileSync(file, 'utf8')) as Page;
  const refs = new SessionRefs([]);
  let target = raw;
  const label = /^[[{](.*)[\]}]@$/.exec(raw)?.[1];
  for (const r of allActs(page)) {
    const k = refs.of(r.act);
    if (label && r.act.l === label && target === raw) target = raw.slice(0, -1) + k;
  }
  let got = '';
  let said = '';
  try {
    const r = resolveTarget(page, refs, target, { verb, agent: true, say: (s: string) => (said += s) });
    got = r.act.l;
  } catch (e) {
    said = (e as Error).message + '\n' + ((e as { hint?: string }).hint ?? '');
  }
  tokens += said ? estimateTokens(said) : 0;
  const re = want === null ? undefined : want.startsWith('(?i)') ? new RegExp(want.slice(4), 'i') : new RegExp(want);
  const verdict = got ? (re?.test(got) ? 'hit' : 'wrong') : re ? 'missed (refused, one was right)' : 'rightly refused';
  n[verdict]++;
  if (argv.includes('--all') || verdict === 'wrong' || verdict.startsWith('missed')) console.log(verdict.split(' ')[0].padEnd(8), name, `${verb}(${JSON.stringify(target)})`, '→', got ? `[${got.slice(0, 70)}]` : said.replace(/\n/g, ' ⏎ ').slice(0, 170));
}
console.log(JSON.stringify({ targets: rows.length, ...n, 'tokens of messages': tokens }));
