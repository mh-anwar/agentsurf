// Record and replay of the network (src/har.ts): route(har=…, update=1) and route(har=…) on the wire tier, in ghost and in
// real Chromium, and `agentsurf test --har`. Replays run with the site switched off, so nothing can come from it.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createAgentsurf } from '../src/index.ts';
import { harStep } from '../src/test/runner.ts';
import { lookup, maskHeaders, maskText, maskUrl, postKey, type HarControl } from '../src/har.ts';
import { parseTestFile } from '../src/test/parse.ts';
import { testCommand } from '../src/test/cli.ts';

const SHOP = `<title>Shop</title><h1>Shop</h1><button onclick="add()">Add</button><button onclick="late()">Other</button><div id=o>cart: ?</div><div id=p></div>
<form method=post action="/order"><input name=item value=hub aria-label=Item><input name=password id=w type=hidden><button>Order</button></form>
<a href="/old">Old address</a>
<script>
w.value='pw-in'+'-form';
const show=(id,t)=>{document.getElementById(id).textContent=t};
const cart=()=>fetch('/api/cart?b=2&a=1',{headers:{authorization:'Bearer tok-'+'live-1'}}).then(r=>r.json()).then(j=>show('o','cart: '+j.n));
const add=()=>fetch('/api/add',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({item:'hub',n:1})}).then(r=>r.json()).then(j=>{show('p','added '+j.item);return cart()});
const late=()=>fetch('/api/add',{method:'POST',body:JSON.stringify({item:'other'})}).then(r=>r.text()).then(t=>show('p','late '+t)).catch(e=>show('p','late failed'));
cart();
</script>`;

let server: Server;
let base = '';
let dir = '';
let up = true;
let hits = 0;
let cart = 0;
const env = () => ({ ...process.env, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_DOWNLOADS: dir, AGENTSURF_NO_SANDBOX: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0', AGENTSURF_CONFIRM: 'never', AGENTSURF_SECRET_PIN: 'pin-9731-x', AGENTSURF_SECRET_PIN_ORIGINS: base });

async function site(q: IncomingMessage, s: ServerResponse): Promise<void> {
  hits++;
  if (!up) return void q.socket.destroy();
  let body = '';
  for await (const c of q) body += c;
  const u = new URL(q.url ?? '/', base);
  const html = (t: string, h: Record<string, string | string[]> = {}) => void s.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...h }).end(t);
  const json = (v: unknown) => void s.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
  if (u.pathname === '/plain') {
    const page = gzipSync(`<title>Plain</title><link rel=stylesheet href="/s.css"><h1>Plain café</h1><p class=gone>hidden words</p><p>visit</p>`);
    return void s.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-encoding': 'gzip', 'set-cookie': ['sid=cookie-secret-1; Path=/; HttpOnly', 'seen=yes-secret-2; Path=/'] }).end(page);
  }
  if (u.pathname === '/s.css') return void s.writeHead(200, { 'content-type': 'text/css' }).end('.gone{display:none}');
  if (u.pathname === '/old') return void s.writeHead(302, { location: '/new?token=hop-secret-3' }).end();
  if (u.pathname === '/new') return html('<title>New</title><h1>New address</h1>');
  if (u.pathname === '/order') return html(`<title>Ordered</title><h1>Ordered ${new URLSearchParams(body).get('item')}</h1>`);
  if (u.pathname === '/api/cart') return json({ n: cart, access_token: 'json-secret-4' });
  if (u.pathname === '/api/add') {
    cart++;
    return json({ item: JSON.parse(body).item });
  }
  if (u.pathname === '/big') return void s.writeHead(200, { 'content-type': 'text/plain' }).end('x'.repeat(2.5 * 1024 * 1024));
  if (u.pathname === '/pin') return html(`<title>Pin</title><p>your pin is pin-9731-x</p>`);
  if (u.pathname === '/shop') return html(SHOP);
  html(`<title>Other</title><h1>${u.pathname}</h1>`);
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'aw-har-'));
  server = createServer((q, s) => void site(q, s));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

/** run with the site up, or cut off: the replay must not ask it anything */
async function withSite<T>(on: boolean, fn: () => Promise<T>): Promise<T> {
  up = on;
  const h0 = hits;
  try {
    const v = await fn();
    if (!on) assert.equal(hits - h0, 0, 'the replay made no request to the site');
    return v;
  } finally {
    up = true;
  }
}

const SECRETS = /tok-live-1|cookie-secret|yes-secret|hop-secret|json-secret|pw-in-form|pin-9731/;

describe('matching and masking', () => {
  const ctl = (file: string, o: Partial<HarControl> = {}): HarControl => ({ file, id: `t${Math.random()}`, ...o });
  const entry = (method: string, url: string, text: string | undefined, o: Record<string, unknown> = {}) => ({ request: { method, url, headers: [], ...(o.post !== undefined ? { postData: { mimeType: 'application/json', text: o.post } } : {}) }, response: { status: 200, headers: [{ name: 'content-encoding', value: 'br' }, { name: ':status', value: '200' }, { name: 'X-A', value: '1' }], content: { size: 9, mimeType: 'text/plain', text, ...(o.enc ? { encoding: o.enc } : {}) } }, ...(o.scope ? { _scope: o.scope } : {}) });
  const write = (name: string, entries: unknown[]) => {
    const p = join(dir, name);
    writeFileSync(p, JSON.stringify({ log: { version: '1.2', entries } }));
    return p;
  };
  const text = (r: ReturnType<typeof lookup>) => r.answer?.body.toString('utf8') ?? r.miss;

  it('repeats go in order, then the last; the query order does not matter; another tool\'s decoded body loses its encoding header', () => {
    const c = ctl(write('m1.har', [entry('GET', 'http://x/a?p=1&q=2', 'one'), entry('GET', 'http://x/a?q=2&p=1', 'two'), entry('GET', 'http://x/img', Buffer.from('bytes').toString('base64'), { enc: 'base64' })]));
    const get = () => text(lookup(c, { url: 'http://x/a?q=2&p=1#frag', method: 'GET', post: '' }));
    assert.deepEqual([get(), get(), get()], ['one', 'two', 'two']);
    const a = lookup(c, { url: 'http://x/img', method: 'GET', post: '' }).answer!;
    assert.equal(a.body.toString(), 'bytes');
    assert.deepEqual(a.headers, [['X-A', '1'], ['Content-Type', 'text/plain']]);
    // the position is kept in the session's record too: another process goes on from there
    assert.equal(text(lookup({ ...c, id: 'elsewhere' }, { url: 'http://x/a?p=1&q=2', method: 'GET', post: '' })), 'two');
    assert.match(text(lookup(c, { url: 'http://x/a?p=1', method: 'GET', post: '' }))!, /not in m1\.har: GET http:\/\/x\/a\?p=1/);
    assert.equal(text(lookup(ctl(c.file, { match: 'path' }), { url: 'http://x/a?p=9', method: 'GET', post: '' })), 'one');
  });

  it('a POST matches by its body, whatever the order of its keys; match=url ignores it', () => {
    const f = write('m2.har', [entry('POST', 'http://x/a', 'A', { post: '{"a":1,"b":{"c":2,"d":3}}' }), entry('POST', 'http://x/a', 'B', { post: '{"a":2}' })]);
    const post = (c: HarControl, body: string) => text(lookup(c, { url: 'http://x/a', method: 'POST', post: body, mime: 'application/json' }));
    assert.equal(post(ctl(f), '{"a":2}'), 'B');
    assert.equal(post(ctl(f), '{"b":{"d":3,"c":2},"a":1}'), 'A');
    assert.match(post(ctl(f), '{"a":3}')!, /not in m2\.har: POST http:\/\/x\/a with this body/);
    assert.equal(post(ctl(f, { match: 'url' }), '{"a":3}'), 'A');
    assert.equal(postKey('--AB\r\nx\r\n--AB--', 'multipart/form-data; boundary=AB'), postKey('--CD\r\nx\r\n--CD--', 'multipart/form-data; boundary=CD'));
  });

  it("a test's own recording goes before the others'; an answer saved without its body says so", () => {
    const f = write('m3.har', [entry('GET', 'http://x/a', 'first test', { scope: 'one' }), entry('GET', 'http://x/a', 'second test', { scope: 'two' }), entry('GET', 'http://x/b', undefined)]);
    assert.equal(text(lookup(ctl(f, { scope: 'two' }), { url: 'http://x/a', method: 'GET', post: '' })), 'second test');
    assert.equal(text(lookup(ctl(f, { scope: 'new' }), { url: 'http://x/a', method: 'GET', post: '' })), 'first test');
    assert.match(text(lookup(ctl(f), { url: 'http://x/b', method: 'GET', post: '' }))!, /saved without bodies/);
  });

  it('masks credentials by header, field and parameter name, and leaves the rest', () => {
    assert.equal(maskUrl('http://u:p@x/a?access_token=abc&page=2#f'), 'http://x/a?access_token=***&page=2');
    assert.equal(maskUrl('http://x/a?nextPageToken=abc'), 'http://x/a?nextPageToken=abc');
    assert.equal(maskText('{"password": "a\\"b", "name":"n", "refresh_token":"r"}'), '{"password": "***", "name":"n", "refresh_token":"***"}');
    assert.equal(maskText('user=a&password=b', 'application/x-www-form-urlencoded'), 'user=a&password=***');
    assert.deepEqual(maskHeaders({ Authorization: 'Bearer x', Cookie: 'a=b', 'Set-Cookie': 'a=b; Path=/\nc=d', Location: '/n?token=x&a=1', Accept: '*/*' }), [
      ['Authorization', '***'], ['Cookie', '***'], ['Set-Cookie', 'a=***; Path=/'], ['Set-Cookie', 'c=***'], ['Location', '/n?token=***&a=1'], ['Accept', '*/*'],
    ]);
  });
});

describe('wire and ghost', { concurrency: false }, () => {
  let rt: Awaited<ReturnType<typeof createAgentsurf>>;
  before(async () => {
    rt = await createAgentsurf({ store: 'memory:', chrome: false, env: env() });
  });
  after(() => rt.close());
  const go = (s: string, p: string) => rt.run(s, p).then((r) => r.text);

  it('records a plain page with its stylesheet, cookies and redirect masked, and replays it with the site gone', async () => {
    const f = join(dir, 'wire.har');
    const t = await withSite(true, () => go('w1', `route(har='${f}', update=1); open('${base}/plain'); open('${base}/old'); open('${base}/pin'); route(har='${f}', off=1)`));
    assert.match(t, /recording requests to wire\.har/);
    assert.match(t, /saved HAR: \S+wire\.har \(5 requests\)/);
    const raw = readFileSync(f, 'utf8');
    assert.doesNotMatch(raw, SECRETS);
    const har = JSON.parse(raw);
    assert.deepEqual(har.log.entries.map((e: any) => [e.request.url.slice(base.length), e.response.status]), [['/plain', 200], ['/s.css', 200], ['/old', 302], ['/new?token=***', 200], ['/pin', 200]]);
    assert.match(har.log.entries[0].response.content.text, /Plain café/);
    await withSite(false, async () => {
      const r = await go('w2', `route(har='${f}'); open('${base}/plain')`);
      assert.match(r, /requests are answered from wire\.har \(5 recorded\); what is not in it is refused/);
      assert.match(r, /# Plain café/);
      assert.doesNotMatch(r, /hidden words/);
      const rec = await rt.deps.store.get<{ cookies: { name: string; value: string }[] }>('session', 'w2');
      assert.deepEqual(rec?.cookies.map((c) => `${c.name}=${c.value}`), ['sid=***', 'seen=***']);
      assert.match(await go('w2', `open('${base}/old')`), /# New address/);
      const miss = await go('w2', `open('${base}/nowhere'); find('x')`);
      assert.match(miss, /✗ open\(.*\) — not in wire\.har: GET http:\S+\/nowhere\. Record again .*missing='pass'/);
      assert.match(miss, /not run: find\('x'\)[\s\S]*# New address/);
    });
    const pass = await withSite(true, () => go('w2', `route(har='${f}', missing='pass'); open('${base}/nowhere')`));
    assert.match(pass, /# \/nowhere/);
  });

  it('replayed pages do not get into the shared cache, nor does the cache answer a recording', async () => {
    const f = join(dir, 'cache.har');
    writeFileSync(f, JSON.stringify({ log: { entries: [{ request: { method: 'GET', url: `${base}/other`, headers: [] }, response: { status: 200, headers: [{ name: 'cache-control', value: 'max-age=600' }], content: { mimeType: 'text/html', text: '<h1>From the file</h1>' } } }] } }));
    assert.match(await go('ca1', `route(har='${f}'); open('${base}/other')`), /From the file/);
    assert.match(await go('ca2', `open('${base}/other')`), /# \/other/);
  });

  it('ghost asks the file for the page, its scripts and their requests', async () => {
    const f = join(dir, 'ghost.har');
    cart = 4;
    const p = `engine('ghost'); open('${base}/shop'); click('Add'); wait('added hub'); find('cart:')`;
    assert.match(await withSite(true, () => go('g1', `route(har='${f}', update=1); ${p}; route(off=1)`)), /cart: 5/);
    assert.doesNotMatch(readFileSync(f, 'utf8'), SECRETS);
    await withSite(false, async () => {
      assert.match(await go('g2', `route(har='${f}'); ${p}`), /cart: 5/);
      assert.match(await go('g2', "click('Other'); view()"), /late failed/);
    });
  });

  it('refuses what it cannot do: other engines, options of a mock, a file outside the folders or that is no HAR', async () => {
    writeFileSync(join(dir, 'no.har'), 'hello');
    assert.match(await go('e1', `route(har='${join(dir, 'no.har')}')`), /not a HAR file/);
    assert.match(await go('e1', `route(har='${join(dir, 'missing.har')}')`), /no such file[\s\S]*update=1/);
    assert.match(await go('e1', `route(har='/etc/x.har', update=1)`), /outside the folders/);
    assert.match(await go('e1', `route(har='x.har', status=500)`), /does not take status=/);
  });
});

describe('chrome', { concurrency: false }, () => {
  let rt: Awaited<ReturnType<typeof createAgentsurf>>;
  before(async () => {
    rt = await createAgentsurf({ store: 'memory:', ghost: false, env: env() });
  });
  after(() => rt.close());
  const go = (s: string, p: string) => rt.run(s, p).then((r) => r.text);
  const story = () => `engine('chrome'); open('${base}/shop'); wait('cart: 0'); click('Add'); wait('cart: 1'); click('Add'); wait('cart: 2')`;

  it('replays a session: a sequence of answers, a JSON POST, a form POST, a redirect; what is missing is named', async () => {
    const f = join(dir, 'chrome.har');
    cart = 0;
    const t = await withSite(true, () => go('c1', `route(har='${f}', update=1); ${story()}; click('Order'); expect('Ordered hub'); open('${base}/shop'); click('Old address'); expect('New address'); route(off=1)`));
    assert.match(t, /saved HAR/, t);
    const raw = readFileSync(f, 'utf8');
    assert.doesNotMatch(raw, SECRETS);
    const list = JSON.parse(raw).log.entries.map((e: any) => `${e.request.method} ${e.request.url.slice(base.length)} ${e.response.status}`);
    assert.ok(list.includes('POST /order 200'), list.join('\n'));
    assert.ok(list.includes('GET /old 302') && list.includes('GET /new?token=*** 200'), list.join('\n'));
    await withSite(false, async () => {
      const r = await go('c2', `route(har='${f}'); ${story()}; click('Order'); expect('Ordered hub'); open('${base}/shop'); click('Old address'); expect('New address'); js('location.pathname')`);
      assert.match(r, /^ok:[\s\S]*\n\/new$/, r);
      const miss = await go('c2', `open('${base}/shop'); click('Other'); wait('late failed'); view()`);
      assert.match(miss, /not in chrome\.har: POST \S+\/api\/add with this body/);
      const nav = await go('c2', `open('${base}/nowhere'); click('Add')`);
      assert.match(nav, /✗ open\(.*— not in chrome\.har: GET \S+\/nowhere/);
      assert.match(nav, /not run: click\('Add'\)[\s\S]*# Shop/);
      // the page is still there to work with
      assert.match(await go('c2', "click('Add'); view()"), /added hub/);
      assert.match(await go('c2', `js('new Promise(r=>{const w=new WebSocket("${base.replace('http', 'ws')}/ws");w.onerror=()=>r("ws refused")})')`), /ws refused/);
    });
  });

  it('a mock and a fault of the session go before the file, and routes() lists both', async () => {
    const f = join(dir, 'chrome.har');
    await withSite(false, async () => {
      const t = await go('c3', `route(har='${f}'); route('*/api/cart*', json='{"n":77}', nth=1); engine('chrome'); open('${base}/shop'); wait('cart: 77'); click('Add'); wait('cart: 0'); routes()`);
      assert.match(t, /HAR: every request → answered from chrome\.har, else refused/);
      assert.match(t, /request 1 only · 1 hit of 2 matching/);
    });
  });

  it('answers a cross-origin request with a preflight', async () => {
    const other = base.replace('127.0.0.1', 'localhost');
    const f = join(dir, 'cors.har');
    writeFileSync(f, JSON.stringify({ log: { entries: [
      { request: { method: 'GET', url: `${base}/other`, headers: [] }, response: { status: 200, headers: [], content: { mimeType: 'text/html', text: '<title>P</title><h1>P</h1>' } } },
      { request: { method: 'PUT', url: `${other}/api`, headers: [], postData: { mimeType: 'application/json', text: '{}' } }, response: { status: 201, headers: [{ name: 'Access-Control-Allow-Origin', value: '*' }], content: { mimeType: 'text/plain', text: 'put it' } } },
      { request: { method: 'GET', url: `${other}/down`, headers: [] }, response: { status: 0, headers: [], content: {}, _error: 'net::ERR_CONNECTION_REFUSED' } },
    ] } }));
    await withSite(false, async () => {
      const t = await go('c4', `route(har='${f}'); engine('chrome'); open('${base}/other'); js('const r=await fetch("${other}/api",{method:"PUT",headers:{"content-type":"application/json","x-t":"1"},body:"{}"}); return r.status+" "+await r.text()'); js('fetch("${other}/down").catch(e=>"down: "+e.message)')`);
      assert.match(t, /201 put it/);
      assert.match(t, /down: Failed to fetch/);
      assert.match(await go('c4', 'network(failed=1)'), /ERR_CONNECTION_REFUSED/);
    });
  });

  it('only= some addresses, and a body too large for the file', async () => {
    const f = join(dir, 'api.har');
    cart = 3;
    await withSite(true, () => go('c5', `route('*/api/*', har='${f}', update=1); engine('chrome'); open('${base}/shop'); wait('cart: 3'); js('fetch("/big").then(r=>r.text()).then(t=>t.length)'); route(off=1)`));
    assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')).log.entries.map((e: any) => e.request.url), [`${base}/api/cart?b=2&a=1`]);
    cart = 8;
    assert.match(await withSite(true, () => go('c6', `route('*/api/*', har='${f}'); engine('chrome'); open('${base}/shop'); wait('cart:'); find('cart:')`)), /cart: 3/);
    const g = join(dir, 'big.har');
    const t = await withSite(true, () => go('c7', `route(har='${g}', update=1); engine('chrome'); open('${base}/other'); js('fetch("/big").then(r=>r.text()).then(t=>t.length)'); route(off=1)`));
    assert.match(t, /2621440/);
    assert.match(readFileSync(g, 'utf8'), /body left out: over the limit of 2 MB/);
  });

  it("network(har=, body=1) saves the open page's log with bodies: it can be replayed; without body=1 it says why not", async () => {
    cart = 6;
    const t = await withSite(true, () => go('n1', `engine('chrome'); open('${base}/shop'); wait('cart: 6'); network(har='page', body=1); network(har='bare')`));
    const [full, bare] = [...t.matchAll(/saved HAR \(\d+ requests?\): (\S+\.har)/g)].map((m) => m[1]);
    assert.doesNotMatch(readFileSync(full, 'utf8'), SECRETS);
    assert.doesNotMatch(readFileSync(bare, 'utf8'), SECRETS);
    await withSite(false, async () => {
      assert.match(await go('n2', `route(har='${full}'); engine('chrome'); open('${base}/shop'); wait('cart: 6'); find('cart:')`), /cart: 6/);
      assert.match(await go('n3', `route(har='${bare}'); engine('chrome'); open('${base}/shop')`), /saved without bodies/);
    });
  });
});

describe('agentsurf test --har', { concurrency: false }, () => {
  it('--har-update records each test under its name, and a run without the site passes from the file', async () => {
    const tests = join(dir, 'suite');
    mkdirSync(tests, { recursive: true });
    const aw = join(tests, 'shop.aw');
    writeFileSync(aw, `# har: shop.har\n# base: ${base}\n## cart fills\nopen('/shop'); expect('cart: 0'); click('Add'); expect('added hub'); expect('cart: 1')\n## fuller cart\nopen('/shop'); expect('cart: 1'); click('Add'); expect('cart: 2'); js('document.title', as='t'); expect(title='\${t}')\n## plain page\nopen('/plain'); expect('Plain'); request('/api/cart', has='"n"')\n`);
    const run = async (...args: string[]) => {
      let out = '';
      const old = { ...process.env };
      Object.assign(process.env, { AGENTSURF_NO_SANDBOX: '1', AGENTSURF_TEST_MEMORY: '0' });
      try {
        const code = await testCommand([aw, '--workers', '1', '--quiet', ...args], { out: (s) => (out += s + '\n'), err: (s) => (out += s + '\n') });
        return { code, out };
      } finally {
        process.env = old;
      }
    };
    cart = 0;
    const rec = await withSite(true, () => run('--har-update'));
    assert.equal(rec.code, 0, rec.out);
    assert.match(rec.out, /har: wrote \S*shop\.har \(\d+ requests\)/);
    assert.ok(existsSync(join(tests, 'shop.har')));
    const scopes = new Set(JSON.parse(readFileSync(join(tests, 'shop.har'), 'utf8')).log.entries.map((e: any) => e._scope));
    assert.deepEqual([...scopes], ['shop: cart fills', 'shop: fuller cart', 'shop: plain page']);
    await withSite(false, async () => {
      const r = await run();
      assert.equal(r.code, 0, r.out);
      const one = await run('--grep', 'fuller', '--har', join(tests, 'shop.har'));
      assert.equal(one.code, 0, one.out);
    });
    // recording one test again keeps the others' part
    cart = 1;
    await withSite(true, () => run('--har-update', '--grep', 'fuller'));
    assert.equal(new Set(JSON.parse(readFileSync(join(tests, 'shop.har'), 'utf8')).log.entries.map((e: any) => e._scope)).size, 3);
    writeFileSync(aw, readFileSync(aw, 'utf8').replace("open('/plain')", "open('/gone')"));
    await withSite(false, async () => {
      const r = await run('--grep', 'plain page');
      assert.equal(r.code, 1);
      assert.match(r.out, /not in shop\.har: GET \S+\/gone/);
    });
  });

  it('the header and the flags', () => {
    const tc = { file: '/t/a.aw', name: 'x', har: 'n.har, missing=pass' };
    assert.equal(harStep(tc, {}), 'route(har="/t/n.har", missing="pass", scope="a: x")');
    assert.equal(harStep(tc, { har: { file: '/o.har', update: true } }), 'route(har="/o.har", missing="pass", update="1", scope="a: x")');
    assert.equal(harStep({ ...tc, har: 'off' }, {}), undefined);
    assert.equal(parseTestFile('# har: a.har, match=url\n## t\nopen(1)', 'x.aw')[0].har, 'a.har, match=url');
    assert.throws(() => parseTestFile('# har: a.har, nope=1\n## t\nopen(1)', 'x.aw'), /missing=pass/);
  });
});
