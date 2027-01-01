// node bench/discovery/find-pages.ts [checkout containing src/] — CPU only, fixed documents.
// Count distinct matching lines visible in the output, including any supplied as context.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from '../../src/compile.ts';
import { parseHtml } from '../../src/parse.ts';
import { SessionRefs } from '../../src/session.ts';

const src = pathToFileURL(resolve(process.argv[2] ?? '.', 'src/render.ts'));
const { rank, renderFind, renderLine }: typeof import('../../src/render.ts') = await import(src.href);
const saved = (name: string) => readFileSync(new URL(`../fixtures/${name}.html`, import.meta.url), 'utf8');
const projects = Array.from({ length: 61 }, (_, i) =>
  `<li><a href="/${i}">Garden project ${i + 1}</a> ${i % 7 ? 'Plants' : 'A longer description of the planting season'}</li>`).join('');
const cases: [name: string, query: string, html: string, matches: number][] = [
  ['projects', 'garden', `<main><ul>${projects}</ul></main>`, 61],
  ['hn', 'points', saved('hn'), 29],
  ['mdn', 'api', saved('mdn'), 28],
  ['pydocs', 'asyncio', saved('pydocs'), 15],
  ['wikipedia', 'web', saved('wikipedia'), 46],
];
for (const [name, query, html, matches] of cases) {
  const page = compile(parseHtml(html), 'https://example.test/', { tier: 'wire' });
  const refs = new SessionRefs([]);
  const hits = rank(page, query);
  assert.equal(hits.length, matches, name);
  const expected = hits.map(({ index }) => renderLine(page.blocks[index], refs, { maxWords: 70 }));
  assert.equal(new Set(expected).size, matches, name);
  const shown = new Set<string>();
  let from = 1;
  let calls = 0;
  let tokens = 0;
  let peak = 0;
  let firstTokens = 0;
  let first = 0;

  do {
    const result = renderFind(page, { seq: ++calls, seen: {} }, refs, query, 500, from);
    tokens += result.tokens;
    peak = Math.max(peak, result.tokens);
    if (calls === 1) firstTokens = result.tokens;
    const [header, ...body] = result.text.split('\n');
    const output = '\n' + body.join('\n') + '\n';
    for (const line of expected) if (output.includes('\n' + line + '\n')) shown.add(line);
    if (calls === 1) first = shown.size;
    const next = /next: from=(\d+)/.exec(header);
    if (!next) break;
    const offset = Number(next[1]);
    assert.ok(offset > from && offset <= hits.length);
    from = offset;
  } while (true);
  if (!process.argv[2]) {
    assert.equal(shown.size, hits.length, name);
    assert.ok(peak <= 500, name);
  }
  console.log({ name, query, matches, first, visible: shown.size, calls, firstTokens, tokens, peak });
}
