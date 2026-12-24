// Sweep of the extract area (records, collect, pagination, coverage receipts, sitemap): one test per fixed bug.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf, type Runtime } from '../src/index.ts';
import { extractRow } from '../src/extract/collect.ts';
import { textBlock } from '../src/blocks.ts';
import { estimateTokens } from '../src/tokens.ts';
import { renderMap, type SiteMap } from '../src/sitemap/map.ts';
import type { Page } from '../src/types.ts';

let server: Server;
let base = '';
let rt: Runtime;
const hits: string[] = [];
let n = 0;
const sid = () => `sweep${++n}`;
const html = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body><nav><a href="/">Home</a></nav><main><h1>${title}</h1>${body}</main></body></html>`;
const li = (href: string, name: string, price: string) => `<li><a href="${href}">${name}</a> ${price}</li>`;

before(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    hits.push(req.url ?? '/');
    const send = (body: string, type = 'text/html', status = 200) => res.writeHead(status, { 'content-type': type }).end(body);
    const p = Number(u.searchParams.get('page') ?? 1);
    // two pages whose last "Next" leads back to the first
    if (u.pathname === '/cycle') {
      const items = [1, 2, 3].map((i) => li(`/c/${p}-${i}`, `Cycle item ${p}-${i}`, `$${p}${i}.00`)).join('');
      return send(html(`Cycle ${p}`, `<ul>${items}</ul><nav class="pager"><a href="${p === 2 ? '/cycle' : '/cycle?page=2'}">Next</a></nav>`));
    }
    // three pages of ten long items
    if (u.pathname === '/long') {
      const items = Array.from({ length: 10 }, (_, i) => li(`/l/${p}-${i}`, `Long item ${p}-${i}`, `$${i + 10}.00 solid oak, oiled, made to order in the workshop`)).join('');
      return send(html(`Long ${p}`, `<ul>${items}</ul><nav class="pager">${p < 3 ? `<a href="/long?page=${p + 1}">Next</a>` : ''}</nav>`));
    }
    if (u.pathname === '/sitemap.xml') {
      const b = `http://${req.headers.host}`;
      return send(`<?xml version="1.0"?><urlset>${['/sale/100%-cotton', '/sale/wool', '/dupes'].map((x) => `<url><loc>${b}${x}</loc></url>`).join('')}</urlset>`, 'application/xml');
    }
    if (u.pathname.startsWith('/sale/')) return send(html(`Sale ${u.pathname}`, `<ul>${li('/w/1', 'Wool scarf', '$20.00')}${li('/w/2', 'Wool hat', '$15.00')}</ul>`));
    if (u.pathname === '/dupes') return send(html('Dupes', `<ul>${li('/d/1', 'Item one', '$10.00')}${li('/d/1', 'Item one', '$10.00')}${li('/d/2', 'Item two', '$12.00')}</ul>`));
    if (u.pathname === '/robots.txt') return send('', 'text/plain', 404);
    send(html('Home', '<p>welcome</p>'));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  rt = await createAgentsurf({ store: 'memory:', ghost: false, chrome: false, atlas: false, cache: false, env: { AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '' } });
});

after(async () => {
  await rt.close();
  await new Promise<void>((r) => server.close(() => r()));
});

const page = { url: 'https://test.example/' } as Page;

test('money: the amount ends at the number; a rating, count or sentence punctuation after it is not part of it', () => {
  const cases: [string, number, string][] = [
    ['Oak Desk $29.99 4.5 out of 5 stars', 29.99, '$29.99'],
    ['Oak Desk $29.99 128 reviews', 29.99, '$29.99'],
    ['Pine Stool $20 3 left', 20, '$20'],
    ['Only $12.00, while stocks last', 12, '$12.00'],
    ['Price: $1,250.50.', 1250.5, '$1,250.50'],
    ['USD 12.00 2 colours', 12, 'USD 12.00'],
  ];
  for (const [text, value, quote] of cases) {
    const row = extractRow(page, textBlock(text), { price: 'money' });
    assert.equal(row.values.price, value, `${text}: ${JSON.stringify(row)}`);
    assert.equal(row.evidence.price, quote, text);
  }
  // a space that could group thousands stays ambiguous, never a truncated value
  for (const text of ['€1 250,00', '$1 250.00', '$20 100 sold']) {
    const row = extractRow(page, textBlock(text), { price: 'money' });
    assert.equal(row.values.price, null, `${text}: ${JSON.stringify(row)}`);
  }
});

test('records stops when the pager leads back to a page it already read', async () => {
  hits.length = 0;
  const r = await rt.run(sid(), `open('${base}/cycle'); records(pages=5)`);
  assert.ok(r.ok, r.text);
  assert.match(r.text, /6 records over 2 pages:/);
  assert.equal(hits.filter((h) => h.startsWith('/cycle')).length, 2, hits.join(' '));
});

test('records says when the budget ran out before the next page', async () => {
  const s = sid();
  await rt.run(s, `open('${base}/long')`);
  const one = await rt.run(s, 'records()', { budget: 3000 });
  const lines = one.text.slice(one.text.indexOf('10 records:')).split('\n').slice(1, 11);
  assert.equal(lines.length, 10);
  const cost = lines.reduce((a, l) => a + estimateTokens(l) + 1, 0);
  // room for page 1 and a little more: not enough to read page 2
  const r = await rt.run(s, 'records(pages=3)', { budget: Math.max(200, 60 + cost + 40) });
  assert.ok(r.ok, r.text);
  assert.match(r.text, /^10 records:/m);
  assert.match(r.text, /page 2 not read/);
});

test('each(crawl=1) filters mapped URLs whose path has a stray percent sign', async () => {
  const s = sid();
  const m = await rt.run(s, `map('${base}', save=1)`);
  assert.ok(m.ok, m.text);
  assert.match(m.text, /: 3 URLs from sitemap/);
  const r = await rt.run(s, "each('wool', crawl=1)");
  assert.ok(r.ok, r.text);
  assert.match(r.text, /1 of 1 mapped page/);
  assert.match(r.text, /## \/sale\/wool/);
});

test("collect(crawl=1) carries each page's duplicate rows into its receipt", async () => {
  const s = sid();
  const one = await rt.run(s, `open('${base}/dupes'); collect(name='link', price='money', evidence=1)`);
  const single = JSON.parse(one.text.slice(one.text.indexOf('{"schema"')));
  assert.equal(single.coverage.duplicates, 1);
  await rt.run(s, `map('${base}', match='/dupes', save=1)`);
  const r = await rt.run(s, "collect(name='link', price='money', evidence=1, crawl=1)", { budget: 3000 });
  assert.ok(r.ok, r.text);
  const crawl = JSON.parse(r.text.slice(r.text.indexOf('{"schema"')));
  assert.equal(crawl.rows.length, 2);
  assert.equal(crawl.coverage.duplicates, 1, JSON.stringify(crawl.coverage));
});

test('map names the save hint once, and not at all once the list is saved', () => {
  const urls = Array.from({ length: 40 }, (_, i) => `https://docs.example/docs/p${i}`);
  const site = (notes: string[]): SiteMap => ({ origin: 'https://docs.example', urls, total: 40, source: 'sitemap', files: ['https://docs.example/sitemap.xml'], complete: true, skipped: {}, notes, tree: [['/', 40], ['/docs/', 40]], at: 0 });
  const unsaved = renderMap(site(['map(save=1) keeps this list for each/collect(..., crawl=1)']), 3000, estimateTokens);
  assert.match(unsaved, /… 10 more kept; map\(match='\/folder\/'\) narrows/);
  assert.equal(unsaved.match(/map\(save=1\)/g)?.length, 1, unsaved);
  const saved = renderMap(site(["saved 40 URLs: each('words', crawl=1) and collect(..., crawl=1) visit them"]), 3000, estimateTokens);
  assert.doesNotMatch(saved, /map\(save=1\)/, saved);
});
