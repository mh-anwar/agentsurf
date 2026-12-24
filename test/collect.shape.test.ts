// The short form collect() prints: it must carry every fact of the long one (evidence=1) except the source quotes.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';
import type { RuntimeImpl } from '../src/runtime.ts';

let server: Server;
let rt: RuntimeImpl;
let base = '';
let seq = 0;
const PRICES: Partial<Record<string, (n: number) => string>> = {
  '/shop': (n) => `£${n}.50`,
  '/mixed': (n) => (n % 2 ? `$${n}.00` : `€${n}.00`),
  '/gaps': (n) => (n % 5 === 2 ? 'sold out' : n % 5 === 4 ? '$1.00 or $2.00' : `$${n}.00`),
};

before(async () => {
  server = createServer((q, r) => {
    const u = new URL(q.url!, 'http://x');
    const p = Number(u.searchParams.get('page') ?? 1);
    const price = PRICES[u.pathname];
    if (!price && u.pathname !== '/none') return r.writeHead(404).end('no');
    const rows = price ? Array.from({ length: 5 }, (_, i) => (p - 1) * 5 + i + 1).map((n) => `<li><a href="/item/${n}">Item "${n}" of oak</a> ${price(n)}</li>`).join('') : '';
    const next = price && p < 3 ? `<a rel="next" href="${u.pathname}?page=${p + 1}">Next</a>` : '';
    return r.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>Shop</title><main><h1>Shop</h1><ul>${rows}</ul>${next}</main>`);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  rt = await createAgentsurf({ store: 'memory:', ghost: false, chrome: false, cache: false, atlas: false });
});
after(async () => {
  await rt?.close();
  await new Promise<void>((r) => server.close(() => r()));
});

const collect = async (path: string, opts: string, budget = 20000) => {
  const r = await rt.run(`shape-${++seq}`, `open('${base}${path}'); collect(name='link', price='money', href='url'${opts})`, { budget });
  assert.ok(r.ok, r.text);
  return { tokens: r.stats.tokens, d: JSON.parse(r.text.slice(r.text.search(/^\{"(?:columns|schema)"/m))) };
};

/** the rows of both forms as [page, value by column, currency, why it is missing] */
const short = (d: any): unknown[] =>
  d.pages.flatMap((p: any) =>
    p.rows.map((row: any[], i: number) => {
      const at = (c: string) => row[d.columns.indexOf(c)];
      const why = (p.errors ?? []).filter((e: string) => e.startsWith(`row ${i + 1}, `)).map((e: string) => e.replace(/^row \d+, /, ''));
      return [p.url, at('name'), at('price'), at('href'), at('price') === null ? null : d.columns.includes('price currency') ? at('price currency') : d.currency?.price, why];
    }),
  );
const long = (d: any): unknown[] => d.rows.map((r: any) => [r.source.url, r.values.name, r.values.price, r.values.href, r.currencies?.price ?? null, Object.entries(r.errors ?? {}).map(([k, v]) => `${k}: ${v}`)]);

for (const path of Object.keys(PRICES)) {
  test(`${path}: the short form has the rows, pages, currencies and errors of the long one`, async () => {
    const a = await collect(path, ', pages=3');
    const b = await collect(path, ', pages=3, evidence=1');
    assert.equal(long(b.d).length, 15);
    assert.deepEqual(short(a.d), long(b.d));
    const { sources, ...coverage } = b.d.coverage;
    assert.deepEqual(a.d.coverage, coverage);
    assert.deepEqual(a.d.pages.map((p: any) => p.url), sources.map((s: any) => s.url));
    assert.ok(a.tokens * 2 < b.tokens, `${a.tokens} against ${b.tokens} tokens`);
  });
}

test('columns are named once; one currency is said once, several get a column', async () => {
  assert.deepEqual((await collect('/shop', '')).d.currency, { price: '£' });
  const mixed = (await collect('/mixed', '')).d;
  assert.deepEqual(mixed.columns, ['name', 'price', 'price currency', 'href']);
  assert.equal(mixed.currency, undefined);
});

test('a page without items is there, empty; evidence can still be a field', async () => {
  const none = (await collect('/none', '')).d;
  assert.deepEqual(none.pages, [{ url: `${base}/none`, rows: [] }]);
  assert.equal(none.coverage.stop, 'no_records');
  assert.deepEqual((await collect('/shop', ", evidence='text'")).d.columns, ['name', 'price', 'href', 'evidence']);
});

test('a small budget cuts whole rows and stays JSON; ranges print the same form', async () => {
  const cut = await collect('/shop', ', pages=3', 800);
  assert.equal(cut.d.coverage.stop, 'budget');
  assert.equal(short(cut.d).length, cut.d.coverage.returned);
  assert.ok(cut.tokens <= 800);
  const range = await collect('/shop', `, urls='${base}/shop?page={1..3}', delay=0`);
  assert.equal(short(range.d).length, 15);
  assert.equal(range.d.pages.length, 3);
});
