// search() on a site: where its search is, going there without drawing the page that is only passed through, and what
// is remembered of a search that worked. Whatever does not lead to results falls back to the page itself.

import type { Atlas } from '../src/types.ts';
import { oneVisitors } from '../src/atlas/index.ts';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { compile, createAgentsurf, parseHtml, type Runtime } from '../src/index.ts';
import { actionTemplate, knowsSearch, openSearchTemplate, speaksOf, templateFrom } from '../src/sitesearch.ts';

const at = 'https://shop.example/';
const page = (body: string, url = at) => compile(parseHtml(`<!doctype html><title>t</title>${body}`), url, { tier: 'wire' });

describe('where a site says its search is', () => {
  const ld = (target: unknown) => [{ id: '', type: 'application/ld+json', text: JSON.stringify({ '@graph': [{ '@type': 'WebSite', potentialAction: { '@type': 'SearchAction', target } }] }) }];
  it('schema.org SearchAction', () => {
    assert.equal(actionTemplate(ld('https://shop.example/s?k={search_term_string}'), at), 'https://shop.example/s?k={q}');
    assert.equal(actionTemplate(ld({ '@type': 'EntryPoint', urlTemplate: 'https://www.shop.example/s/{term}' }), at), 'https://www.shop.example/s/{q}');
    assert.equal(actionTemplate(ld('https://other.example/s?k={q}'), at), undefined, 'another site');
    assert.equal(actionTemplate(ld('https://shop.example/s?k={q}&c={category}'), at), undefined, 'something else to fill in');
  });
  it('OpenSearch', () => {
    const xml = (url: string) => `<?xml version="1.0"?><OpenSearchDescription><Url type="application/json" template="https://shop.example/x?q={searchTerms}"/>${url}</OpenSearchDescription>`;
    assert.equal(openSearchTemplate(xml('<Url type="text/html" method="get" template="https://shop.example/s?a=1&amp;q={searchTerms}&amp;p={startPage?}"/>'), at), 'https://shop.example/s?a=1&q={q}&p=1');
    assert.equal(openSearchTemplate(xml("<Url template='https://evil.example/?q={searchTerms}' type='text/html'/>"), at), undefined);
    assert.equal(openSearchTemplate(xml('<Url type="text/html" method="POST" template="https://shop.example/s?q={searchTerms}"/>'), at), undefined);
  });
  it('a form that leads to its own page is not believed where scripts run', () => {
    const form = (action: string) => `<form action="${action}"><input type=search name=q></form>`;
    assert.equal(knowsSearch(page(form('/s') + '<script>1</script>')), true);
    assert.equal(knowsSearch(page(form('/') + '<script>1</script>')), false);
    assert.equal(knowsSearch(page('<p>nothing</p>')), false);
  });
  it('the address a typed search led to, unless it holds more than the words', () => {
    assert.equal(templateFrom('https://shop.example/search?query=red%20shoes', 'red shoes'), 'https://shop.example/search?query={q}');
    assert.equal(templateFrom('https://shop.example/search?query=red+shoes&sort=best', 'red shoes'), 'https://shop.example/search?query={q}&sort=best');
    assert.equal(templateFrom('https://shop.example/s/shoes', 'shoes'), 'https://shop.example/s/{q}');
    assert.equal(templateFrom('https://shop.example/search?query=shoes&sid=8f3aa91c77', 'shoes'), undefined);
    assert.equal(templateFrom('https://shop.example/u/19283746/search?query=shoes', 'shoes'), undefined);
    assert.equal(templateFrom('https://shop.example/results', 'shoes'), undefined);
  });
  it('results speak of the words; a search box that holds them does not count', () => {
    assert.equal(speaksOf(page('<main><p>3 museums near you</p></main>'), 'museum in boston'), true);
    assert.equal(speaksOf(page('<main><form><input name=q value="museum in boston"></form><p>Try again</p></main>'), 'museum in boston'), false);
  });
});

const filler = Array.from({ length: 12 }, (_, i) => `<p>Offer ${i} of the week</p>`).join('');
const results = (q: string) => `<title>Results</title><main><h1>Results for ${q}</h1><p>${q} one</p><p>${q} two</p></main>`;
let hits: string[] = [];
let broken = false;
let srv: Server;
let base = '';
let rt: Runtime & { deps: { atlas?: { flush(): Promise<void> } } };

before(async () => {
  srv = createServer((q, s) => {
    const u = new URL(q.url!, 'http://x');
    if (!/favicon|\.js$/.test(u.pathname)) hits.push(u.pathname + u.search);
    s.setHeader('content-type', 'text/html');
    const words = u.searchParams.get('q') ?? '';
    // drawn by its script, and its form is in the HTML
    if (u.pathname === '/shell/') return void s.end(`<title>Shop</title><form action="/shell/find"><input type=search name=q></form><div id=a></div><script>fetch('/slow').then(()=>{a.innerHTML='drawn'})</script>`);
    if (u.pathname === '/slow') return void setTimeout(() => s.end('ok'), 1500);
    if (u.pathname === '/shell/find') return void s.end(broken ? `<title>Oops</title><main><p>Nothing here any more</p></main>` : results(words));
    // the search is the script's: its form leads back to the page
    if (u.pathname === '/typed/') return void s.end(`<title>School</title><main><form id=f><input type=search name=q></form>${filler}</main><script>f.onsubmit=(e)=>{e.preventDefault();location.href='/typed/results?q='+encodeURIComponent(f.q.value)}</script>`);
    if (u.pathname === '/typed/results') return void s.end(results(words));
    // no box, but the page publishes the address
    if (u.pathname === '/says/') return void s.end(`<title>News</title><script type="application/ld+json">{"@type":"WebSite","potentialAction":{"@type":"SearchAction","target":"${base}/says/s?q={search_term_string}"}}</script><main>${filler}</main>`);
    // …drawn 1.2 s after the page has come
    if (u.pathname === '/says/s') return void s.end(`<title>Search</title><main><p>Search</p><div id=a></div>${'<p>About us and this site.</p>'.repeat(10)}</main><script>setTimeout(()=>{a.innerHTML='<h2>Results</h2><p>${words} one</p>'},1200)</script>`);
    // front page that a visitor needs scripts for: its cookie opens the search
    if (u.pathname === '/gate/') return void s.end(`<title>Gate</title><form action="/gate/s"><input type=search name=q></form><div id=a></div><script>document.cookie='ok=1;path=/';a.innerHTML='<p>Welcome to the shop behind the gate</p>'</script>`);
    if (u.pathname === '/gate/s') return void (/ok=1/.test(q.headers.cookie ?? '') ? s.end(results(words)) : ((s.statusCode = 403), s.end('<title>No</title><p>no</p>')));
    // a form with a hidden token made for this visit
    if (u.pathname === '/token/') return void s.end(`<title>Bank</title><form action="/token/s"><input type=hidden name=csrf value="t0k3n-of-visit-${hits.length}"><input type=search name=q></form><main>${filler}</main>`);
    if (u.pathname === '/token/s') return void s.end(results(words));
    s.end('<title>Other</title><p>other</p>');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  rt = (await createAgentsurf({ store: 'memory:', cache: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1' } })) as typeof rt;
});
after(async () => {
  await rt.close();
  srv.close();
});
beforeEach(() => {
  hits = [];
});
let n = 0;
const ask = async (path: string, q: string, o = {}) => (await rt.run(`s${n++}`, `open('${base}${path}'); search('${q}')`, { interactive: true, ...o })).text;

describe("an agent's open(url); search(words)", () => {
  it('leaves for the results as soon as the HTML says where they are', async () => {
    const t0 = Date.now();
    assert.match(await ask('/shell/', 'kettle'), /Results for kettle/);
    assert.ok(Date.now() - t0 < 1400, `took ${Date.now() - t0} ms`);
    assert.deepEqual(hits, ['/shell/', '/shell/find?q=kettle']);
  });
  it('the next time goes there at once, says so, and back() leads to the page', async () => {
    const t = await ask('/shell/', 'red mug');
    assert.match(t, /went straight to this site's search, without loading/);
    assert.match(t, /Results for red mug/);
    assert.deepEqual(hits, ['/shell/find?q=red%20mug']);
    assert.match((await rt.run(`s${n - 1}`, 'back()', { interactive: true })).text, /Shop/);
  });
  it('when that no longer gives results, the page is opened as ever', async () => {
    broken = true;
    await ask('/shell/', 'lamp');
    assert.equal(hits[0], '/shell/find?q=lamp');
    assert.ok(hits.includes('/shell/'), hits.join(' '));
    broken = false;
    hits = [];
    await ask('/shell/', 'desk');
    assert.equal(hits[0], '/shell/', 'what was known is forgotten');
  });
  it('a search typed into a script-only box is remembered by the address it led to', async () => {
    assert.match(await ask('/typed/', 'algebra'), /typed into this site's search box[\s\S]*Results for algebra/);
    hits = [];
    assert.match(await ask('/typed/', 'set theory'), /Results for set theory/);
    assert.deepEqual(hits, ['/typed/results?q=set%20theory']);
  });
  it('a site without a box that publishes its search is searched there, also when the results come late', async () => {
    const t = await ask('/says/', 'comet');
    assert.match(t, /searched this site/);
    assert.match(t, /comet one/);
  });
  it('a search refused to a visitor who skipped the page is made again from the page', async () => {
    assert.match(await ask('/gate/', 'rope'), /Results for rope/);
  });
  it('a test step opens the page it names', async () => {
    await ask('/shell/', 'cup');
    hits = [];
    await ask('/shell/', 'cup', { interactive: false });
    assert.equal(hits[0], '/shell/');
  });
  it('keeps nothing of one visitor: neither the address searched from nor a token in the form', async () => {
    assert.match(await ask('/token/', 'loan'), /Results for loan/);
    hits = [];
    await ask('/token/', 'card');
    assert.equal(hits[0], '/token/', 'the page is opened for its own token');
    await ask('/shell/?invite=s3cret-of-ada', 'bowl');
    const known = await (rt.deps.atlas as unknown as Atlas).site(base);
    assert.ok(known?.found, 'the search is remembered');
    assert.doesNotMatch(JSON.stringify(known), /s3cret|t0k3n/);
  });
});

it('oneVisitors: ordinary search settings are not one visitor\'s, tokens and ids are', () => {
  for (const t of ['https://x.example/s?k={q}', 'https://x.example/s?q={q}&ie=UTF-8&ref=nb_sb_noss_2&tab=all', 'https://x.example/s?utf8=%E2%9C%93&q={q}', 'https://x.example/s?q={q}&page=1&year=2026']) assert.equal(oneVisitors(t), false, t);
  for (const t of ['https://x.example/s?q={q}&csrf=ab', 'https://x.example/s?q={q}&x=9f8e7d6c5b4a39281706', 'https://x.example/s?q={q}&u=ada@x.example', 'https://x.example/s;jsessionid=1?q={q}', 'https://x.example/s?q={q}&authenticity_token=q']) assert.equal(oneVisitors(t), true, t);
});
