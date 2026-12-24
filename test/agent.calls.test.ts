// What agents did wrong in a live benchmark, and what the tool now does about it: search() on a site whose search form
// has a dropdown or no URL form, web results that passed for the site's own, wait(timeout=N) that did not wait, waits for
// text that never comes, re-opening the page already showing, parallel calls on one session, and click targets that
// are the same link twice or digits meant as text.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRuntime, pauseMs, type RuntimeImpl } from '../src/runtime.ts';
import { createJar, createWireEngine, encodeForm } from '../src/net/index.ts';
import { createGuard, defaultPolicy } from '../src/guard/index.ts';
import { MemoryStore } from '../src/store/index.ts';
import { readBody, mineEmbedded } from '../src/readers/index.ts';
import { toBlocks } from '../src/search/index.ts';
import { destKey } from '../src/session.ts';
import { McpCore } from '../src/server/index.ts';
import { createAgentsurf } from '../src/index.ts';
import type { Step } from '../src/dsl.ts';

const page = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;

const PAGES: Record<string, string> = {
  // a department dropdown beside a box named field-keywords
  '/shop': page('Shop', `<form method="get" action="/s/ref=nb"><select name="url"><option value="search-alias=all" selected>All</option><option value="search-alias=books">Books</option></select><input type="text" name="field-keywords" aria-label="Search Shop"><input type="submit" value="Go"></form><p>Welcome</p>`),
  // a search box whose form posts: no URL can be made from it
  '/post': page('Catalog', `<form method="post" action="/find"><input name="term" aria-label="Search the catalog"><button>Go</button></form><p>Browse the catalog</p>`),
  // an advanced search as arXiv has it: submit above and below the fields, a "Search" link in the header, dates refused
  '/advanced': page('Advanced Search', `<div role="alert">Whoops! Something went wrong. Please correct errors in the form below.</div><a href="/search">Search</a><form method="get" action="/count"><input name="term" aria-label="Term"><button>Search</button><input name="from" aria-label="From"><button>Search</button></form>`),
  '/table': page('Table', `<nav>${Array.from({ length: 4 }, (_, i) => `<a href="/n${i}">Section ${i}</a>`).join(' ')}</nav><table><tr><td>3 <a href="/hibs">Hibernian</a></td><td>18</td></tr></table>`),
  '/about': page('About', `<p>We make widgets.</p><a href="/count">Counter</a>`),
  '/dupes': page(
    'Results',
    `<ul><li><a href="/sspa/click?spc=abc&url=%2FWidget-Pro%2Fdp%2FB01%2Fref%3Dsr_1_1_sspa%3Fqid%3D9">Widget Pro</a> sponsored</li>` +
      `<li><a href="/Widget-Pro/dp/B01/ref=sr_1_2?qid=9&sr=8-2">Widget Pro</a></li>` +
      `<li><a href="/Widget-Pro/dp/B01?utm_source=list">Widget Pro</a></li>` +
      `<li><a href="/item?id=1">reply</a></li><li><a href="/item?id=2">reply</a></li></ul>`,
  ),
  '/pager': page('Pager', `<p>Pages:</p><a href="/count?p=1">Page 1</a> <a href="/count?p=2">Page 2</a> <a href="/count?p=3">Page 3</a>`),
};

let hits = 0;
let server: Server;
let base = '';
let rt: RuntimeImpl;
let n = 0;

before(async () => {
  server = createServer((q, s) => {
    const url = q.url ?? '/';
    const path = url.split('?')[0];
    if (path === '/sspa/click') return void s.writeHead(302, { location: new URL(url, 'http://x').searchParams.get('url')! }).end();
    if (path === '/cookie') s.setHeader('set-cookie', 'sid=s3cr3t; Max-Age=3600; HttpOnly');
    if (path === '/gone') return void s.writeHead(302, { location: '/' }).end();
    s.writeHead(200, { 'content-type': 'text/html' });
    if (path === '/count') return void s.end(page('Counter', `<p>hit ${++hits}</p><form method="get" action="/count"><input name="note" aria-label="Note"></form>`));
    if (path.startsWith('/s/')) return void s.end(page('Shop results', `<p>results for ${new URL(url, 'http://x').searchParams.get('field-keywords')} in ${new URL(url, 'http://x').searchParams.get('url')}</p>`));
    if (path === '/find' && q.method === 'POST') {
      let body = '';
      q.on('data', (c) => (body += c));
      q.on('end', () => s.end(page('Found', `<p>catalog results for ${new URLSearchParams(body).get('term')}</p>`)));
      return;
    }
    if (path.startsWith('/Widget-Pro/dp/B01')) return void s.end(page('Widget Pro', '<p>the product</p>'));
    s.end(PAGES[path] ?? page('Home', '<p>home</p>'));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const policy = defaultPolicy('local');
  rt = createRuntime({
    store: new MemoryStore(),
    engines: { wire: createWireEngine({ polite: false }) },
    createJar,
    createGuard: (st) => createGuard(policy, st),
    encodeForm,
    readBody,
    mineEmbedded,
    search: async () => ({ results: [{ title: 'Widgets elsewhere', url: 'https://other.example/w', snippet: 'a web result', source: 'bing' }], used: ['bing'], failed: [] }),
    searchBlocks: (rs, q) => toBlocks(rs, q),
  });
});

after(async () => {
  await rt.close();
  server.close();
});

const agent = (session: string, program: string) => rt.run(session, program.replaceAll('$U', base), { interactive: true });

describe('search() on the site', () => {
  it('keeps a dropdown at its value and finds a field named field-keywords', async () => {
    const r = await agent('s' + ++n, "open('$U/shop'); search('usb hub')");
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /results for usb hub in search-alias=all/);
    assert.match(r.text, /searched this site/);
  });

  it('types into a search box that posts, and says so', async () => {
    const r = await agent('s' + ++n, "open('$U/post'); search('gears')");
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /catalog results for gears/);
    assert.match(r.text, /typed into this site's search box/);
  });

  it('says when the results are the web, not the site', async () => {
    const r = await agent('s' + ++n, "open('$U/about'); search('widgets')");
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /note: no search box found on 127\.0\.0\.1:\d+; these are web results/);
    assert.match(r.text, /Widgets elsewhere/);
    // asked for: no note
    const w = await agent('s' + ++n, "open('$U/about'); search('widgets', site='web')");
    assert.doesNotMatch(w.text, /no search box/);
    // a search engine is the web, not a site to scope: site:google.com would drop every other result
    const g = await agent('s' + ++n, "open('$U/about'); search('widgets', site='https://www.google.com')");
    assert.equal(g.ok, true, g.text);
    assert.match(g.text, /Widgets elsewhere/);
    assert.doesNotMatch(g.text, /site:google/);
  });
});

describe('what an agent is told about where it landed', () => {
  it('a page that sends the visitor to the front page says so, also when it is opened again', async () => {
    const s = 's' + ++n;
    assert.match((await agent(s, "open('$U/gone')")).text, /note: http:\S+\/gone redirects to http:\S+\/: that page is not there/);
    assert.match((await agent(s, "open('$U/gone')")).text, /already on http:\S+\/, where http:\S+\/gone redirects/);
    assert.doesNotMatch((await agent(s, "open('$U/about')")).text, /redirects/);
  });

  it('cookies() lists names and hosts, never a value', async () => {
    const s = 's' + ++n;
    const r = await agent(s, "open('$U/cookie'); cookies()");
    assert.match(r.text, /1 cookie \(values are never shown\):\nsid · 127\.0\.0\.1 · 60 min · httpOnly/);
    assert.doesNotMatch(r.text, /s3cr3t/);
    assert.match((await agent(s, "cookies('other')")).text, /no cookies match 'other'/);
  });

  it('a quoted phrase no result shows is said to be missing', async () => {
    assert.match((await agent('s' + ++n, `search('"Fjord_kettle_v2.swf" OR "larch_toaster.swf"')`)).text, /no result shows "Fjord_kettle_v2\.swf" or "larch_toaster\.swf"/);
    assert.doesNotMatch((await agent('s' + ++n, `search('"widgets elsewhere"')`)).text, /no result shows/);
  });
});

describe('wait() as a pause', () => {
  it('reads a bare number, timeout=, seconds= and ms= as a pause of at most 30 s', () => {
    const st = (args: Step['args'], opts: Step['opts'] = {}): Step => ({ verb: 'wait', args, opts, src: 'wait()' });
    assert.equal(pauseMs(st([3])), 3000);
    assert.equal(pauseMs(st([1500])), 1500);
    assert.equal(pauseMs(st([], { timeout: 5 })), 5000);
    assert.equal(pauseMs(st([], { seconds: 2 })), 2000);
    assert.equal(pauseMs(st([], { ms: 400 })), 400);
    assert.equal(pauseMs(st([], { timeout: 300 })), 30_000);
    assert.equal(pauseMs(st([])), undefined);
  });

  it('wait(timeout=1) waits', async () => {
    const s = 's' + ++n;
    await agent(s, "open('$U/about')");
    const t0 = Date.now();
    const r = await agent(s, 'wait(timeout=1)');
    assert.equal(r.ok, true, r.text);
    assert.ok(Date.now() - t0 >= 950, `took ${Date.now() - t0} ms`);
  });
});

describe('open() of the page already showing', () => {
  it("keeps it in an agent's call, with a note; a test step and reload=1 fetch it", async () => {
    const s = 's' + ++n;
    const h0 = hits;
    await agent(s, "open('$U/count')");
    const again = await agent(s, "open('$U/count'); find('hit')");
    assert.equal(again.ok, true, again.text);
    assert.match(again.text, /note: already on this page; reload\(\) fetches it again/);
    assert.match(again.text, new RegExp(`hit ${h0 + 1}`));
    assert.equal(hits, h0 + 1);
    // reload=1 says to fetch
    await agent(s, "open('$U/count', reload=1)");
    assert.equal(hits, h0 + 2);
    // a test run (no interactive flag) always starts fresh
    await rt.run(s, `open('${base}/count')`);
    assert.equal(hits, h0 + 3);
  });

  it('fetches again once something was typed into the page', async () => {
    const s = 's' + ++n;
    const h0 = hits;
    await agent(s, "open('$U/count'); fill('Note', 'x')");
    const r = await agent(s, "open('$U/count')");
    assert.doesNotMatch(r.text, /already on this page/);
    assert.equal(hits, h0 + 2);
  });

  it('a different page is opened as always', async () => {
    const s = 's' + ++n;
    await agent(s, "open('$U/count')");
    const r = await agent(s, "open('$U/about')");
    assert.doesNotMatch(r.text, /already on this page/);
    assert.match(r.text, /We make widgets/);
  });
});

describe('click targets', () => {
  it('several links to the same page (a sponsored copy, tracking parameters) are one target', async () => {
    const r = await agent('s' + ++n, "open('$U/dupes'); click('Widget Pro')");
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /the product/);
  });

  it('links to different pages stay ambiguous', async () => {
    const r = await agent('s' + ++n, "open('$U/dupes'); click('reply')");
    assert.equal(r.ok, false);
    assert.match(r.text, /matches 2 things/);
  });

  it('destKey drops wrappers, parameter segments and tracking, keeps what differs', () => {
    assert.equal(destKey('https://a.example/x/dp/B1/ref=sr_1?qid=3&utm_source=z'), 'https://a.example/x/dp/B1');
    assert.equal(destKey('https://a.example/click?spc=1&url=%2Fx%2Fdp%2FB1%3Fsr%3D2'), 'https://a.example/x/dp/B1');
    assert.notEqual(destKey('https://a.example/item?id=1'), destKey('https://a.example/item?id=2'));
  });

  it("a form's submit shown twice is one target once the form is being filled in; the header's link is not it", async () => {
    const r = await agent('s' + ++n, "open('$U/advanced'); fill('Term', 'autonomous vehicles'); click('Search')");
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /count\?term=autonomous/);
  });

  it('a bare number that is also a row number says which control it was', async () => {
    const s = 's' + ++n;
    await agent(s, "open('$U/table'); view()");
    const r = await agent(s, 'click(3)');
    assert.match(r.text, /number 3 is \[Section 2\]; for the row "3 Hibernian" click\(\d+\)/);
  });

  it('find() passes on what the page complains about, once', async () => {
    const s = 's' + ++n;
    assert.match((await agent(s, "open('$U/advanced'); find('Term')")).text, /note: the page says: Whoops! Something went wrong/);
    assert.doesNotMatch((await agent(s, "find('From')")).text, /the page says/);
  });

  it("click('1') whose number is gone from the page means the text 1", async () => {
    const s = 's' + ++n;
    await agent(s, "open('$U/about')"); // [Counter] gets an early number
    const r = await agent(s, "open('$U/pager'); click('1')");
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /is not a number on this page; took the control that reads "Page 1"/);
    assert.match(r.text, /count\?p=1/);
    // bare, the number of a link from an earlier page still opens it
    const b = await agent(s, "open('$U/pager'); click(1)");
    assert.equal(b.ok, true, b.text);
    assert.doesNotMatch(b.text, /is not a number/);
  });
});

describe('parallel calls on one session (MCP)', () => {
  it('the second runs in a copy of the session under a new name, and says so', async () => {
    const core = new McpCore(rt);
    const ctx = { conn: 'c', sessionId: (x: string) => `p/${x}`, forkId: (x: string) => `p/${x}` };
    const call = (id: number, run: string, session?: string) =>
      core.handle({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'web', arguments: { run: run.replaceAll('$U', base), ...(session ? { session } : {}) } } }, ctx) as Promise<any>;
    await call(1, "open('$U/about')");
    const [a, b] = await Promise.all([call(2, 'wait(1); find(\'widgets\')'), call(3, "find('widgets')")]);
    assert.equal(a.result.isError, undefined, a.result.content[0].text);
    assert.doesNotMatch(a.result.content[0].text, /was busy/);
    const tb = b.result.content[0].text;
    assert.match(tb, /^note: session 'default' was busy with another call, so this ran in a copy of it, session='default-2'/);
    // the copy has the page the session had
    assert.match(tb, /We make widgets/);
    // one at a time: no note
    const c = await call(4, "find('widgets')");
    assert.doesNotMatch(c.result.content[0].text, /was busy/);
  });
});

describe('waiting for text in a real browser', () => {
  let chrome: Awaited<ReturnType<typeof createAgentsurf>>;
  let srv: Server;
  let url = '';
  before(async () => {
    srv = createServer((q, s) => {
      s.writeHead(200, { 'content-type': 'text/html' });
      s.end(q.url === '/late' ? page('Late', `<div id=s></div><script>setTimeout(()=>{s.textContent='Saved'},1200)</script>`) : page('Still', '<p>Loading</p>'));
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    chrome = await createAgentsurf({ store: 'memory:', ghost: false, env: { AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_NO_SANDBOX: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0' } });
  });
  after(async () => {
    await chrome.close?.();
    srv.close();
  });
  const go = (s: string, p: string) => chrome.run(s, p.replaceAll('$U', url), { interactive: true });

  it('text that is not coming: stops early even where "Loading" stays for ever, not at the timeout', async () => {
    await go('c1', "open('$U/'); engine('chrome')");
    let t0 = Date.now();
    const r = await go('c1', "wait('results')");
    assert.equal(r.ok, false);
    assert.match(r.text, /"results" did not appear, and nothing more is on its way/);
    assert.match(r.text, /wait\('results', timeout=30\) waits the full time/);
    assert.ok(Date.now() - t0 < 9000, `took ${Date.now() - t0} ms`);
    t0 = Date.now();
    const g = await go('c1', "wait(gone='Loading')");
    assert.equal(g.ok, false);
    assert.match(g.text, /nothing more is on its way/);
    assert.ok(Date.now() - t0 < 9000, `took ${Date.now() - t0} ms`);
  });

  it('text that comes late is still waited for; an explicit timeout is waited out', async () => {
    const r = await go('c2', "open('$U/late'); engine('chrome'); wait('Saved')");
    assert.equal(r.ok, true, r.text);
    const t0 = Date.now();
    const t = await go('c2', "wait('nothing', timeout=5)");
    assert.equal(t.ok, false);
    assert.ok(Date.now() - t0 >= 4500, `took ${Date.now() - t0} ms`);
  });

  it('wait(timeout=2) pauses on a live page', async () => {
    await go('c3', "open('$U/'); engine('chrome')");
    const t0 = Date.now();
    const r = await go('c3', 'wait(timeout=2)');
    assert.equal(r.ok, true, r.text);
    assert.ok(Date.now() - t0 >= 1900, `took ${Date.now() - t0} ms`);
  });
});
