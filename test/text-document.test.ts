import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAgentsurf } from '../src/index.ts';
import { createSurf } from '../src/native.ts';
import { createWireEngine } from '../src/net/http.ts';
import { findBrowser } from '../src/engines/chrome/launch.ts';
import { html, makeCtx, serve, TestGuard, textOf } from './ghost.helpers.ts';

const target = '<p id="stock">Loading</p>';
const js = `fetch('./items').then(r => r.json()).then(x => {
  document.querySelector('#stock').textContent = "Stock " + x.items[0].name;
  document.getElementById("count").textContent = x.count + 1 + ' items';
})`;
const app = html(`<main>${target}<span id="count"></span><script>${js}</script></main>`);
const body = (name: string) => JSON.stringify({ items: [{ name }], count: 2, unused: 'not for display' });
const config = { store: 'memory:', env: { AGENTSURF_ALLOW_PRIVATE: '1' }, atlas: false };
const interactive = { interactive: true };

test('a read consumes the whole script before discovering any driver, per session and per fresh response', async t => {
  let serial = 0;
  const site = await serve({
    '/member': (_, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'account=demo; Path=/; HttpOnly' }).end(app);
    },
    '/guest': app,
    '/items': (req, res) => {
      const member = req.headers.cookie?.includes('account=demo');
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600',
        'set-cookie': 'visited=yes; Path=/; HttpOnly' }).end(body((member ? 'Member' : 'Guest') + ++serial));
    },
    '/check': (req, res) => { res.writeHead(200, { 'content-type': 'text/html' }).end(html(req.headers.cookie?.includes('visited=yes') ? 'Updated' : 'Missing')); },
  });
  t.after(site.close);
  const rt = await createAgentsurf(config);
  t.after(() => rt.close());
  let probes = 0;
  for (const engine of Object.values(rt.deps.engines)) {
    if (engine.tier !== 'wire') engine.available = async () => { probes++; return false; };
  }
  for (const [id, name] of [['member', 'Member1'], ['guest', 'Guest2'], ['member', 'Member3']]) {
    const r = await rt.run(id, `open('${site.url}/${id}', fresh=1); expect('Stock ${name}')`, interactive);
    assert.ok(r.ok, r.text);
    assert.equal(r.stats.tier, 'wire');
    assert.match(r.text, /3 items/);
    assert.doesNotMatch(r.text, /Loading|not for display/);
  }
  assert.equal(probes, 0);
  const miss = await rt.run('member', "expect('missing item')", interactive);
  assert.equal(miss.ok, false);
  assert.deepEqual(site.hits, ['GET /member', 'GET /items', 'GET /guest', 'GET /items', 'GET /member', 'GET /items']);
  assert.equal(rt.metrics().wire_textScripts, 3);
  assert.equal(rt.metrics().wire_textRequests, 3);
  assert.match((await rt.run('guest', `open('${site.url}/check')`, interactive)).text, /Updated/);
});

test('native auto handles literal and text responses as text, pinned wire never requests data', async t => {
  const site = await serve({
    '/literal': html(target + `<script>document.getElementById('stock').textContent = 'Complete';</script>`),
    '/page': html(target + `<script>fetch('/label').then(r=>r.text()).then(s=>document.querySelector('#stock').textContent=s)</script>`),
    '/label': '<button>Fresh</button>',
  });
  t.after(site.close);
  const pool = await createSurf({ allowPrivate: true });
  t.after(pool.close);
  const session = pool.newSession();
  assert.match(await session.surf(`open('${site.url}/literal')`), /Complete/);
  const result = await session.run(`open('${site.url}/page'); expect('Fresh')`);
  assert.ok(result.ok, result.text);
  assert.equal(result.stats.tier, 'wire');
  assert.match(await session.surf('view()'), /<button>Fresh<\/button>/);
  const wire = await createSurf({ allowPrivate: true, engine: 'wire' });
  t.after(wire.close);
  assert.match(await wire.newSession().surf(`open('${site.url}/page')`), /Loading/);
  assert.deepEqual(site.hits, ['GET /literal', 'GET /page', 'GET /label', 'GET /page']);
});

test('declines unsupported documents before any data request', async t => {
  const variants = [
    app.replace('<script>', '<script type="module">'), app.replace('<script>', '<script nomodule>'),
    app.replace('<main>', '<main onload="run()">'), app.replace('<main>', '<main hidden>'),
    app.replace('<main>', '<main style="display:none">'), app.replace('<main>', '<main><style>p{opacity:0}</style>'),
    app.replace('<main>', '<main><template>'), app.replace('<main>', '<main><noscript>'),
    app.replace('<main>', '<main><form name="querySelector"></form>'),
    app.replace('<head>', '<head><base href="/">'), app.replace('<head>', '<head><meta http-equiv="Content-Security-Policy" content="default-src none">'),
    app.replace(target, target + target), app.replace(target, ''), app.replace('Loading', '<span>Loading</span>'),
    app.replace(target, '').replace('</script>', '</script>' + target), app.replace('<script>', '<script>other()</script><script>'),
    app.replace('./items', '//other.example/items'), app.replace('./items', 'data:text/plain,foo'),
    app.replace('./items', '/delete/item'), app.replace('<!doctype html>', ''),
  ];
  const site = await serve({
    '/': (req, res) => {
      const n = Number(req.url!.slice(2));
      res.writeHead(200, { 'content-type': 'text/html', ...(n === variants.length ? { 'content-security-policy': "script-src 'none'" } : {}) }).end(variants[n] ?? app);
    },
  });
  t.after(site.close);
  const wire = createWireEngine();
  t.after(() => wire.close());
  for (let i = 0; i <= variants.length; i++) {
    const r = await wire.open(makeCtx(), { url: site.url + '/?' + i, resolveText: () => true });
    assert.ok(!textOf(r.doc!.root).includes('Stock '), String(i));
  }
  assert.equal(site.hits.length, variants.length + 1);
  assert.equal(wire.stats().textRequests, 0);
});

test('a denied subrequest fails before sending and cannot escalate to another engine', async t => {
  const site = await serve({ '/page': app });
  t.after(site.close);
  const guard = new TestGuard();
  guard.deny = /items/;
  const wire = createWireEngine();
  t.after(() => wire.close());
  await assert.rejects(wire.open(makeCtx({ guard }), { url: site.url + '/page', resolveText: () => true }), /denied by test policy/);
  assert.deepEqual(guard.seen.map(s => s.why), ['open', 'sub']);
  assert.deepEqual(site.hits, ['GET /page']);
});

test('a failed projection or data request never causes a replay or partial result', async t => {
  const site = await serve({
    '/page': app,
    '/items': (_, res) => {
      const [status, value] = responses.shift()!;
      res.writeHead(status, { 'content-type': 'application/json', 'retry-after': '0', location: '/other' }).end(value);
    },
  });
  const responses: [number, string][] = [
    [200, '{"items":[{"name":"private partial"}]}'], [200, 'bad json'], [302, ''], [503, ''], [200, body('x'.repeat(1024 * 1024))],
  ];
  t.after(site.close);
  const rt = await createAgentsurf(config);
  t.after(() => rt.close());
  const cases = responses.length;
  for (let i = 0; i < cases; i++) {
    site.hits.length = 0;
    const r = await rt.run('case' + i, `open('${site.url}/page')`, interactive);
    assert.equal(r.ok, false, r.text);
    assert.doesNotMatch(r.text, /private partial|bad json/);
    assert.deepEqual(site.hits, ['GET /page', 'GET /items']);
  }
});

test('a script outside the grammar falls back with the original document, and pinned Chrome agrees on supported data', async t => {
  if (!findBrowser()) return t.skip('Chrome unavailable');
  const site = await serve({
    '/supported': app,
    '/extra': app.replace('</script>', `;document.title = "Browser ran";</script>`),
    '/items': (_, res) => { res.writeHead(200, { 'content-type': 'application/json' }).end(body('Peach')); },
  });
  t.after(site.close);
  const rt = await createAgentsurf({ ...config, requireSandbox: true, lightpanda: false, env: { ...config.env, PATH: process.env.PATH, AGENTSURF_CHROME: process.env.AGENTSURF_CHROME } });
  t.after(() => rt.close());
  for (const [id, path, tier] of [['auto', 'supported', 'wire'], ['extra', 'extra', 'chrome'], ['pinned', 'supported', 'chrome']]) {
    if (id === 'pinned') await rt.run(id, "engine('chrome')", interactive);
    const r = await rt.run(id, `open('${site.url}/${path}'); expect('Stock Peach')`, interactive);
    assert.ok(r.ok, r.text);
    assert.equal(r.stats.tier, tier);
    assert.match(r.text, /3 items/);
    if (id === 'extra') assert.match(r.text, /Browser ran/);
  }
  assert.deepEqual(site.hits.filter(h => !h.includes('favicon')), ['GET /supported', 'GET /items', 'GET /extra', 'GET /items', 'GET /supported', 'GET /items']);
});
