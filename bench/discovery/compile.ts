// node bench/discovery/compile.ts <directory with prior src/ and node_modules/>
// Warm elapsed time on stored pages. No HTTP, browser, renderer or model.
import { deepStrictEqual } from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from '../../src/compile.ts';
import { parseDom, parseHtml } from '../../src/parse.ts';

if (!process.argv[2]) throw new Error('Pass a previous source tree for comparison.');
const src = pathToFileURL(resolve(process.argv[2], 'src') + '/');
const prior = {
  parseDom: (await import(new URL('parse.ts', src).href)).parseDom as typeof parseDom,
  parseHtml: (await import(new URL('parse.ts', src).href)).parseHtml as typeof parseHtml,
  compile: (await import(new URL('compile.ts', src).href)).compile as typeof compile,
};
const current = { parseDom, parseHtml, compile };
const dir = new URL('../fixtures/', import.meta.url);
const pages = readdirSync(dir).filter((f) => f.endsWith('.html')).sort().map((f) => ({
  html: readFileSync(new URL(f, dir), 'utf8'), url: 'https://fixture.example/' + f,
}));
for (const { html, url } of pages) {
  const a = prior.parseHtml(html, { url });
  const b = parseHtml(html, { url });
  deepStrictEqual(b, a, url);
  deepStrictEqual(compile(b, url, { tier: 'wire' }), prior.compile(a, url, { tier: 'wire' }), url);
}

function measure(v: typeof current) {
  let domMs = 0, styleAndTreeMs = 0, compileMs = 0;
  for (const { html, url } of pages) {
    const start = performance.now();
    const dom = v.parseDom(html);
    const parsed = performance.now();
    const doc = v.parseHtml(html, { url, dom });
    const styled = performance.now();
    v.compile(doc, url, { tier: 'wire' });
    domMs += parsed - start;
    styleAndTreeMs += styled - parsed;
    compileMs += performance.now() - styled;
  }
  return { domMs, styleAndTreeMs, compileMs, totalMs: domMs + styleAndTreeMs + compileMs };
}

type Sample = ReturnType<typeof measure>;
const samples = { prior: [] as Sample[], current: [] as Sample[] };
for (let i = 0; i < 106; i++) {
  const versions = i % 2 ? [current, prior] : [prior, current];
  for (const v of versions) {
    const row = measure(v);
    if (i >= 6) samples[v === prior ? 'prior' : 'current'].push(row);
  }
}
function medians(rows: Sample[]) {
  const half = rows.length / 2;
  return Object.fromEntries((Object.keys(rows[0]) as (keyof Sample)[]).map((key) => {
    const values = rows.map((r) => r[key]).sort((a, b) => a - b);
    return [key, (values[half - 1] + values[half]) / 2];
  }));
}
console.log({ identicalPages: pages.length, samples: samples.prior.length, prior: medians(samples.prior), current: medians(samples.current) });
