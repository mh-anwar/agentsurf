// node bench/discovery/excerpts.ts [directory containing a compatible src/ snapshot]
// Selected diagnostic queries on long text and code, not a held-out accuracy benchmark.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { encode } from 'gpt-tokenizer';
import { compile } from '../../src/compile.ts';
import { parseHtml } from '../../src/parse.ts';
import { SessionRefs } from '../../src/session.ts';

const src = pathToFileURL(resolve(process.argv[2] ?? '.', 'src') + '/');
const { renderFind }: typeof import('../../src/render.ts') = await import(new URL('render.ts', src).href);
const cases = [
  ['github', 'allowUnrestrictedFileAccess'],
  ['github', 'user data directory'],
  ['github', 'Element.getBoundingClientRect'],
  ['arxiv', 'success rate'],
  ['nextjs', 'semantic overview'],
];
let tokens = 0;
let visible = 0;
for (const [file, query] of cases) {
  const html = readFileSync(new URL(`../fixtures/${file}.html`, import.meta.url), 'utf8');
  const page = compile(parseHtml(html), 'https://fixture.example/' + file, { tier: 'wire' });
  const { text } = renderFind(page, { seq: 1, seen: {} }, new SessionRefs([]), query, 500);
  // The query is repeated in the match count. Count only literal evidence below it.
  const found = text.split('\n').slice(1).join('\n').toLowerCase().includes(query.toLowerCase());
  const n = encode(text).length;
  console.log({ file, query, tokens: n, found });
  tokens += n;
  if (found) visible++;
}
console.log({ tokens, visible, queries: cases.length });
