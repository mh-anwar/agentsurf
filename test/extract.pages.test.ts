// records() and collect() over a range of addresses: order, merging, where the walk stops and how it goes on.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';
import { expandUrls } from '../src/extract/range.ts';

let server: Server;
let base = '';
let rt: Awaited<ReturnType<typeof createAgentsurf>>;
let hits: string[] = [];

const TOTAL = 23;
const list = (from: number, n: number) => `<!doctype html><title>Prints</title><main><h1>Prints</h1><ul>${Array.from({ length: Math.max(0, Math.min(n, TOTAL - from)) }, (_, i) => `<li><a href="/p/${from + i + 1}">Print ${from + i + 1} ${(from + i) % 2 ? 'ink' : 'oil'}</a> Price: $${from + i + 1}.00</li>`).join('')}</ul></main>`;

before(async () => {
  server = createServer((q, s) => {
    const u = new URL(q.url!, 'http://x');
    hits.push(q.url!);
    const at = Number(u.searchParams.get('offset') ?? 0);
    const html = (b: string, status = 200, h = {}) => s.writeHead(status, { 'content-type': 'text/html', ...h }).end(b);
    const LOGIN = '<title>Sign in</title><h1>Sign in</h1><form method=post action=/login><input name=u><input type=password name=p><button>Go</button></form>';
    if (u.pathname === '/overlap') return html(list(at ? at - 1 : 0, 6));
    if (u.pathname === '/clamp') return html(list(Math.min(at, 5), 5));
    if (u.pathname === '/wall' && at >= 10) return html('', 302, { location: '/login' });
    if (u.pathname === '/login') return html(LOGIN);
    if (u.pathname === '/busy' && at >= 5) return html('slow down', 429, { 'retry-after': '60' });
    if (u.pathname === '/forbidden' && at >= 5) return html('<h1>No</h1>', 403);
    if (u.pathname === '/gone' && at >= 5) return html('<h1>Not found</h1>', 404);
    if (u.pathname === '/moved') return html('', 302, { location: '/en/moved' + u.search });
    if (u.pathname === '/away' && at >= 5) return html('', 302, { location: '/' });
    // the second page writes the same items as plain paragraphs
    if (u.pathname === '/prose' && at === 5) return html(`<title>Prints</title><main><h1>Prints</h1>${[6, 7, 8, 9].map((i) => `<p>“A long title of print number ${i}, on paper” by <a href="/by/${i}">Somebody ${i}</a></p><div>Tags: <a href="/t/${i}">t${i}</a></div>`).join('')}</main>`);
    html(list(at, 5));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  rt = await createAgentsurf({ store: 'memory:', ghost: false, chrome: false, atlas: false, env: { AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '' } });
});
after(async () => {
  await rt.close();
  server.close();
});

const run = (p: string, budget = 8000) => {
  hits = [];
  return rt.run('s' + Math.random(), p, { budget });
};
const rowsOf = (t: string) => [...t.matchAll(/\[Print (\d+) /g)].map((m) => Number(m[1]));

test('ranges: steps, padding, counting down, lists, several braces, several addresses', () => {
  const all = (s: string, b?: string) => {
    const r = expandUrls(s, b);
    return Array.from({ length: r.total }, (_, i) => r.at(i));
  };
  assert.equal(expandUrls('https://x.example/l?offset={0..4160..40}').total, 105);
  assert.deepEqual(all('https://x.example/{08..10}'), ['https://x.example/08', 'https://x.example/09', 'https://x.example/10']);
  assert.deepEqual(all('?p={3..1}', 'https://x.example/l?q=1'), ['https://x.example/l?p=3', 'https://x.example/l?p=2', 'https://x.example/l?p=1']);
  assert.deepEqual(all('https://x.example/{cats,dogs}/{1..2} https://y.example/'), ['https://x.example/cats/1', 'https://x.example/cats/2', 'https://x.example/dogs/1', 'https://x.example/dogs/2', 'https://y.example/']);
  assert.throws(() => expandUrls('https://x.example/{0..5..0}'), /not a range/);
  assert.throws(() => expandUrls('https://x.example/{0..999999999}'), /1000000000 addresses/);
});

test('records over a range: in order, merged, ends at the first empty page', async () => {
  const r = await run(`records(urls='${base}/list?offset={0..100..5}', delay=0)`);
  assert.ok(r.ok, r.text);
  assert.deepEqual(rowsOf(r.text), Array.from({ length: TOTAL }, (_, i) => i + 1));
  assert.match(r.text, /^23 records from 5 pages:/m);
  assert.match(r.text, /stopped at page 6 of 21, .*offset=25: no items, so the list ends before it$/m);
  assert.equal(hits.length, 6);
});

test('words filter items and never end the walk; repeats are dropped', async () => {
  const r = await run(`records('oil', urls='${base}/overlap?offset={0..15..5}', delay=0)`);
  assert.deepEqual(rowsOf(r.text), [1, 3, 5, 7, 9, 11, 13, 15, 17, 19]);
  assert.match(r.text, /all 4 pages of the range read/);
});

test('the page cap names the call that goes on, and that call does', async () => {
  const a = await run(`records(urls='${base}/list?offset={0..100..5}', max=2, delay=0)`);
  assert.deepEqual(rowsOf(a.text), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const next = /Go on: (records\(.*\))$/m.exec(a.text)![1];
  const b = await run(next);
  assert.deepEqual(rowsOf(b.text), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
});

test('a page that does not fit the budget is left whole for the next call', async () => {
  const seen: number[] = [];
  let call = `records(urls='${base}/list?offset={0..100..5}', delay=0)`;
  for (let i = 0; i < 12; i++) {
    const r = await run(call, 420);
    assert.ok(r.ok, r.text);
    seen.push(...rowsOf(r.text));
    const next = /Go on: (records\(.*\))$/m.exec(r.text);
    if (!next) break;
    call = next[1];
  }
  assert.deepEqual(seen, Array.from({ length: TOTAL }, (_, i) => i + 1));
});

test('it stops at a sign-in page, a refusal, a rate limit and a redirect away, and says where', async () => {
  const at = async (path: string) => (await run(`records(urls='${base}/${path}?offset={0..100..5}', delay=0)`)).text;
  assert.match(await at('wall'), /10 records from 2 pages[^]*stopped at page 3 of 21, \S+offset=10: the site asks to sign in \(.*\/login\)\. Go on: .*from=3\)/);
  assert.match(await at('busy'), /stopped at page 2 .*rate limiting.*60 s.*from=2\)/);
  assert.match(await at('forbidden'), /stopped at page 2 .*HTTP 403.*from=2\)/);
  assert.match(await at('away'), /stopped at page 2 .*redirects to/);
  assert.match(await at('gone'), /HTTP 404, so the list ends before it$/m);
  assert.match(await at('clamp'), /stopped at page 3 .*only repeats/);
  assert.deepEqual(rowsOf(await at('moved')).length, TOTAL);
});

test('a page whose items are not recognised as a list is no end of the list', async () => {
  const r = await run(`records(urls='${base}/prose?offset={0..100..5}', delay=0)`);
  assert.match(r.text, /print number 6/);
  assert.match(r.text, /no list recognised on page 2:/);
  assert.match(r.text, /stopped at page 6 of 21/);
  const c = (await run(`collect(name='link', urls='${base}/prose?offset={0..100..5}', delay=0, evidence=1)`, 20000)).text;
  const j = JSON.parse(c.slice(c.indexOf('{"schema"')));
  assert.deepEqual(j.coverage.unrecognized, [2]);
  assert.equal(j.coverage.complete, false);
  assert.equal(j.rows.length, TOTAL - 5);
});

test('collect over a range: typed rows, coverage, how to go on', async () => {
  const json = (t: string) => JSON.parse(t.slice(t.indexOf('{"schema"')));
  const all = json((await run(`open('${base}/list'); collect(name='link', price='money', urls='?offset={0..100..5}', delay=0, evidence=1)`, 20000)).text);
  assert.equal(all.rows.length, TOTAL);
  assert.equal(all.rows[22].values.price, 23);
  assert.equal(all.rows[22].source.url, `${base}/list?offset=20`);
  assert.equal(all.coverage.complete, true);
  assert.equal(all.coverage.stop, 'empty');
  assert.equal(all.coverage.next, null);
  const part = json((await run(`collect(name='link', pages='${base}/list?offset={0..100..5}', max=1, delay=0, evidence=1)`)).text);
  assert.equal(part.coverage.complete, false);
  assert.equal(part.coverage.stop, 'page_limit');
  assert.equal(part.coverage.next.from, 2);
  assert.equal(json((await run(part.coverage.next.run)).text).rows[0].values.name, 'Print 6 ink');
  const small = json((await run(`collect(name='link', urls='${base}/list?offset={0..100..5}', delay=0, evidence=1)`, 1200)).text);
  assert.equal(small.coverage.stop, 'budget');
  assert.equal(small.rows.length % 5, 0);
});

test('delay= is kept between pages; open() of a range says what to use', async () => {
  const t0 = Date.now();
  await run(`records(urls='${base}/list?offset={0..10..5}', delay=0.3)`);
  assert.ok(Date.now() - t0 >= 590);
  const r = await run(`open('${base}/list?offset={0..10..5}')`);
  assert.equal(r.ok, false);
  assert.match(r.text, /records\(urls=/);
  assert.equal(hits.length, 0);
});
