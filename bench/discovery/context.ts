// node bench/discovery/context.ts [directory containing a compatible src/ snapshot]
// Counts tool JSON and output tokens only. No model, network, or browser calls.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { encode } from 'gpt-tokenizer';
import { compile } from '../../src/compile.ts';
import { parseHtml } from '../../src/parse.ts';
import { SessionRefs } from '../../src/session.ts';
import type { ViewState } from '../../src/render.ts';

const src = pathToFileURL(resolve(process.argv[2] ?? '.', 'src') + '/');
const { renderView, renderFind }: typeof import('../../src/render.ts') = await import(new URL('render.ts', src).href);
const { TOOL } = await import(new URL('tooldoc.ts', src).href);
const tokens = (s: string) => encode(s).length;
const dir = new URL('../fixtures/', import.meta.url);
let first = 0;
let repeat = 0;
let searches = 0;
for (const file of readdirSync(dir).filter((f) => f.endsWith('.html'))) {
  const page = compile(parseHtml(readFileSync(new URL(file, dir), 'utf8')), 'https://fixture.example/' + file, { tier: 'wire' });
  const view: ViewState = { seq: 1, seen: {} };
  const refs = new SessionRefs([]);
  first += tokens(renderView(page, view, refs, { budget: 2000 }).text);
  view.seq++;
  repeat += tokens(renderView(page, view, refs, { budget: 2000, prev: page }).text);
  if (file === 'books.html') {
    const state: ViewState = { seq: 1, seen: {} };
    const numbers = new SessionRefs([]);
    const lines = ['in stock', '£', 'add to basket'].map((q) => renderFind(page, state, numbers, q, 2000).text);
    searches = tokens(lines.join('\n'));
  }
}
console.log({ tool: tokens(JSON.stringify(TOOL)), first, repeat, searches });
