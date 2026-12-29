// The first open of a page that ends in a script engine: the site is asked for the page once, an empty shell's
// stylesheets are left alone, a bot wall goes straight to the real browser, and a browser that hangs while starting does
// not hold the open up.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';
import { chromeArgs, findBrowser, launch } from '../src/engines/chrome/launch.ts';
import { createChromeEngine } from '../src/engines/chrome/index.ts';
import { needsBrowser } from '../src/atlas/prior.ts';
import { createAtlas } from '../src/atlas/index.ts';
import { createRuntime, type RuntimeImpl, type RuntimeOptions } from '../src/runtime.ts';
import { createJar, createWireEngine, encodeForm } from '../src/net/index.ts';
import { createGuard, defaultPolicy } from '../src/guard/index.ts';
import { MemoryStore } from '../src/store/index.ts';
import { parseHtml } from '../src/parse.ts';
import type { Engine, Loaded, NavRequest, Tier } from '../src/types.ts';

const SHELL = (js: string) =>
  `<!doctype html><html><head><title>App</title><link rel="stylesheet" href="/slow.css"></head><body><div id="root"></div><script>${js}</script></body></html>`;
const DRAW = `document.cookie='seen=1';document.getElementById('root').innerHTML='<main><h1>Orders</h1><p>'+'drawn by its script '.repeat(20)+'</p></main>'`;

let srv: http.Server;
let base = '';
const hits: string[] = [];
const count = (path: string) => hits.filter((h) => h === path).length;

before(async () => {
  srv = http.createServer((req, res) => {
    const path = new URL(req.url!, 'http://x').pathname;
    hits.push(path);
    const html = (body: string, status = 200, headers: Record<string, string> = {}) => void res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(body);
    if (path === '/slow.css') return void setTimeout(() => res.writeHead(200, { 'content-type': 'text/css' }).end('b{color:red}'), 1200);
    if (path === '/ticket') return html(`<!doctype html><main><h1>${count(path) === 1 ? 'Ticket available' : 'Ticket expired'}</h1><p>Keep this page open for inspection.</p></main>`);
    if (path === '/ephemeral') return html(`<main>Old balance</main><script>setTimeout(() => document.querySelector('main').textContent = 'Current balance', 150); document.currentScript.remove()</script>`);
    if (path === '/app') return html(SHELL(DRAW), 200, { 'set-cookie': `sid=${count('/app')}; HttpOnly` });
    if (path === '/moved') return void res.writeHead(302, { location: '/app2' }).end();
    if (path === '/app2') return html(SHELL(DRAW));
    if (path === '/again') return html(SHELL(count('/again') === 1 ? 'location.reload()' : DRAW));
    if (path === '/read') return html(`<!doctype html><title>Read</title><link rel="stylesheet" href="/hide.css"><script src="/x.js"></script><main><h1>Short</h1><p>${'plain words here '.repeat(20)}</p><p class="s">hidden offer</p></main>`);
    if (path === '/hash') {
      if (req.headers['if-none-match'] === '"h"') return void res.writeHead(304, { etag: '"h"' }).end();
      return html(SHELL(`document.getElementById('root').innerHTML='<main><h1>Route '+location.hash.slice(2)+'</h1><p>'+'drawn by its script '.repeat(20)+'</p></main>'`), 200, { etag: '"h"', 'cache-control': 'max-age=60' });
    }
    if (path === '/hide.css') return void res.writeHead(200, { 'content-type': 'text/css' }).end('.s{display:none}');
    if (path === '/wall') return html('<!doctype html><title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/x.js"></script><p>Checking</p>', 403, { server: 'cloudflare', 'cf-mitigated': 'challenge' });
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
after(() => void srv.close());

const browser = findBrowser();
const boot = (o: object = {}): Promise<RuntimeImpl> => createAgentsurf({ store: 'memory:', atlas: false, firefox: false, webkit: false, lightpanda: false, ...o });

for (const [engine, o] of [['ghost', { chrome: false }], ['chrome', { ghost: false }]] as const) {
  test(`an empty shell opens in ${engine} from the HTML already fetched: one request, no stylesheet for the plain read`, { skip: engine === 'chrome' && !browser }, async () => {
    const rt = await boot(o);
    try {
      hits.length = 0;
      const r = await rt.run('a', `open('${base}/app')`, { interactive: true });
      assert.equal(r.stats.tier, engine, r.text);
      assert.match(r.text, /Orders/);
      assert.equal(count('/app'), 1, 'the site is asked for the page once');
      assert.ok(count('/slow.css') <= 1, 'only the script engine may load the stylesheet');
      assert.equal(rt.metrics().wire_sheets, 0);
      assert.equal(rt.metrics().wire_sheetSkips, 1);
      // the cookie of that one answer and the one the page's script set are both the session's
      const jar = (await rt.run('a', 'cookies()', { interactive: true })).text;
      assert.match(jar, /sid/);
      assert.match(jar, /seen/);
      // after a redirect, too, the page behind it is asked for once
      const m = await rt.run('b', `open('${base}/moved')`, { interactive: true });
      assert.match(m.text, /Orders/);
      assert.equal(m.stats.url, `${base}/app2`);
      assert.equal(count('/app2'), 1);
      // a page that loads itself again gets the site's new answer, not the old bytes
      const g = await rt.run('c', `open('${base}/again')`, { interactive: true });
      assert.match(g.text, /Orders/);
      assert.equal(count('/again'), 2);
    } finally {
      await rt.close();
    }
  });
}

test('an ordinary page still gets its stylesheets, so what they hide stays hidden', async () => {
  const rt = await boot({ chrome: false });
  try {
    const r = await rt.run('a', `open('${base}/read')`, { interactive: true });
    assert.equal(r.stats.tier, 'wire');
    assert.match(r.text, /plain words here/);
    assert.doesNotMatch(r.text, /hidden offer/);
  } finally {
    await rt.close();
  }
});

test('a bot wall is not tried in the light engine; the real browser asks the site itself', { skip: !browser }, async () => {
  const rt = await boot();
  try {
    hits.length = 0;
    await rt.run('a', `open('${base}/wall')`, { interactive: true });
    assert.equal(rt.metrics().ghost_opens, 0);
    assert.equal(rt.metrics().chrome_opens, 1);
    assert.equal(count('/wall'), 2, 'a refused page is never replayed into the browser');
  } finally {
    await rt.close();
  }
});

test('an app routed by #fragment opens on the route asked for, also when its HTML is shared between sessions', { skip: !browser }, async () => {
  const rt = await boot({ ghost: false });
  try {
    const a = await rt.run('a', `open('${base}/hash#/orders')`, { interactive: true });
    assert.match(a.text, /Route orders/);
    const b = await rt.run('b', `open('${base}/hash#/users')`, { interactive: true });
    assert.match(b.text, /Route users/);
    assert.equal(b.stats.url, `${base}/hash#/users`);
  } finally {
    await rt.close();
  }
});

test('load times are the site\'s own: a program that measures loads from the site, and a replayed page says it has none', { skip: !browser }, async () => {
  const rt = await boot({ ghost: false });
  try {
    hits.length = 0;
    const a = await rt.run('a', `open('${base}/app'); perf()`, { interactive: true });
    assert.equal(count('/app'), 1, a.text);
    assert.match(a.text, /TTFB \d/);
    await rt.run('b', `open('${base}/app')`, { interactive: true });
    const later = (await rt.run('b', 'perf()', { interactive: true })).text;
    assert.match(later, /not available: TTFB.*reload\(\) measures it/);
    assert.match((await rt.run('b', 'reload(); perf()', { interactive: true })).text, /TTFB \d/);
  } finally {
    await rt.close();
  }
});

// ── which engine a script-built page goes to (recorded by stand-in engines) ──

type Opened = { tier: Tier; have: boolean };
function stubbed(o: { crowded?: boolean; noBrowser?: boolean; options?: RuntimeOptions; blankFromHave?: boolean } = {}): { rt: RuntimeImpl; opened: Opened[] } {
  const opened: Opened[] = [];
  const eng = (tier: Tier): Engine => ({
    tier,
    available: async () => !(o.noBrowser && tier === 'chrome'),
    async open(_ctx, req: NavRequest): Promise<Loaded> {
      opened.push({ tier, have: !!req.have });
      const html = o.blankFromHave && req.have ? '<!doctype html><script src="/a.js"></script>' : `<!doctype html><title>T</title><main><h1>Read by ${tier}</h1><p>${'content '.repeat(60)}</p></main>`;
      return { url: req.url, status: 200, method: 'GET', contentType: 'text/html', doc: parseHtml(html), bytes: 1, ms: 5 };
    },
    live: () => true,
    crowded: () => !!o.crowded,
    release: async () => {},
    close: async () => {},
  });
  const policy = defaultPolicy('local');
  const rt = createRuntime({ store: new MemoryStore(), engines: { wire: createWireEngine({ polite: false }), ghost: eng('ghost'), chrome: eng('chrome') }, createJar, createGuard: (s) => createGuard(policy, s), encodeForm, options: o.options });
  return { rt, opened };
}

for (const [name, o, interactive, want] of [
  ["an agent's read of a script-built page goes from plain HTTP to our own page engine", {}, true, ['ghost']],
  ['with no browser installed the light engine reads it', { noBrowser: true }, true, ['ghost']],
  ['with the browser near its limit of pages the light engine takes it', { crowded: true }, true, ['ghost']],
  ['a light engine that was asked for keeps its place', { options: { light: 'ghost' } }, true, ['ghost']],
  ["the user's own browser is not given every page", { options: { userBrowser: true } }, true, ['ghost']],
  ['a test step keeps the whole ladder', {}, false, ['ghost']],
] as const) {
  test(name, async () => {
    const { rt, opened } = stubbed(o as Parameters<typeof stubbed>[0]);
    const r = await rt.run('a', `open('${base}/app')`, { interactive });
    assert.equal(r.ok, true, r.text);
    assert.deepEqual(opened.map((x) => x.tier), want);
    await rt.close();
  });
}

test('a page that comes out blank from the fetched HTML is asked for by the browser itself, once', async () => {
  const { rt, opened } = stubbed({ blankFromHave: true });
  const r = await rt.run('a', `open('${base}/app')`, { interactive: true });
  assert.match(r.text, /Read by chrome/);
  assert.deepEqual(opened, [{ tier: 'ghost', have: true }, { tier: 'chrome', have: true }, { tier: 'chrome', have: false }]);
  await rt.close();
});

test('the browser gets ready while plain HTTP is asked only for a site that probably needs it', async () => {
  const { rt, opened } = stubbed();
  let ahead = 0;
  rt.deps.engines.chrome!.prewarm = async () => void ahead++;
  rt.deps.engines.chrome!.live = () => false;
  rt.deps.atlas = createAtlas(rt.deps.store, { flushEveryMs: 0 });
  await rt.run('a', `open('${base}/read')`, { interactive: true });
  assert.equal(ahead, 0, 'nothing is known of the site: a reader of static pages never starts a browser');
  // (a program of reads alone would use the light engine, and start no browser at all)
  await rt.run('b', `open('${base}/app'); expect(not='zzz')`, { interactive: true });
  assert.equal(ahead, 0);
  assert.equal(opened.length, 1);
  await rt.run('c', `open('${base}/app'); expect(not='zzz')`, { interactive: true });
  assert.equal(ahead, 1, 'its last visit needed the browser');
  await rt.run('d', `open('${base}/read')`, { interactive: true });
  assert.equal(ahead, 1, 'another page of the site read without one before');
  await rt.close();
  assert.ok(needsBrowser('https://www.youtube.com/watch?v=1') && needsBrowser('https://bsky.app/'));
  assert.ok(!needsBrowser('https://notreddit.com/') && !needsBrowser('https://example.com/?u=youtube.com') && !needsBrowser('not a url'));
});

test('a browser started ahead and not needed is taken down again', { skip: !browser }, async () => {
  const e = createChromeEngine({ idleMs: 1000 });
  try {
    await e.prewarm!(1, 300);
    assert.equal(e.stats!().spares, 1);
    for (let i = 0; i < 60 && e.browser(); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(e.browser(), undefined);
    assert.equal(e.stats!().spares, 0);
  } finally {
    await e.close();
  }
});

/** A stand-in for Chrome: writes down that it started; the first `deaf` of them never answer. */
function fakeBrowser(deaf: number): { exe: string; starts: () => string[]; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'agentsurf-fake-'));
  const log = join(dir, 'starts');
  writeFileSync(log, '');
  writeFileSync(join(dir, 'package.json'), '{"type":"commonjs"}'); // whatever a package.json further up says
  const exe = join(dir, 'chrome');
  writeFileSync(
    exe,
    `#!${process.execPath}
const fs = require('fs');
fs.appendFileSync(${JSON.stringify(log)}, process.argv.find((a) => a.startsWith('--user-data-dir=')) + '\\n');
const nth = fs.readFileSync(${JSON.stringify(log)}, 'utf8').trim().split('\\n').length;
setInterval(() => {}, 1000);
if (nth > ${deaf}) {
  const inp = fs.createReadStream('', { fd: 3 });
  inp.on('data', (d) => { for (const m of String(d).split('\\0').filter(Boolean)) fs.writeSync(4, JSON.stringify({ id: JSON.parse(m).id, result: { product: 'HeadlessChrome/' + nth, userAgent: 'x' } }) + '\\0'); });
}
`,
  );
  chmodSync(exe, 0o755);
  return { exe, starts: () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean), done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('a browser that never answers gets a second one with a new profile, long before the start-up limit', { skip: process.platform === 'win32' }, async () => {
  const f = fakeBrowser(1);
  try {
    const t0 = Date.now();
    const b = await launch({ executable: f.exe, noSandbox: true, secondTryMs: 1500 });
    assert.ok(Date.now() - t0 < 10_000);
    assert.equal(b.product, 'HeadlessChrome/2');
    assert.equal(new Set(f.starts()).size, 2, 'two starts, two profiles');
    assert.equal(b.alive(), true, 'taking the silent one down leaves the one in use alone');
    await b.close();
  } finally {
    f.done();
  }
});

test('a browser that answers in time is started once, and one that never does still ends in an error', { skip: process.platform === 'win32' }, async () => {
  const ok = fakeBrowser(0);
  const never = fakeBrowser(99);
  try {
    const b = await launch({ executable: ok.exe, noSandbox: true });
    await b.close();
    assert.equal(ok.starts().length, 1);
    await assert.rejects(launch({ executable: never.exe, noSandbox: true, secondTryMs: 500, launchTimeoutMs: 1500 }), /Chromium did not start/);
    assert.equal(never.starts().length, 2);
  } finally {
    ok.done();
    never.done();
  }
});

test('full Chrome keeps its crash handler: told to do without, it starts and then never loads a page', () => {
  assert.ok(!chromeArgs('/tmp/x', {}).includes('--disable-crashpad-for-testing'));
});

test('a page started from the fetched HTML has its cookies (also HttpOnly) and keeps its security headers', { skip: !browser }, async () => {
  const seen: string[] = [];
  const s = http.createServer((q, r) => {
    seen.push(`${q.url} ${q.headers.cookie ?? '-'}`);
    if (q.url === '/api') return void r.writeHead(200, { 'content-type': 'text/plain' }).end(/sid=abc/.test(q.headers.cookie ?? '') ? 'signed in as Ada' : 'nobody');
    if (q.url === '/app.js') return void r.writeHead(200, { 'content-type': 'text/javascript' }).end("fetch('/api').then(r=>r.text()).then(t=>{document.getElementById('root').textContent=t+', inline '+(window.inline?'ran':'refused')+', sees '+(document.cookie||'nothing')})");
    r.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "script-src 'self'", 'set-cookie': ['sid=abc; HttpOnly; Path=/', 'theme=dark; Path=/'] });
    r.end('<!doctype html><title>App</title><div id="root"></div><script>window.inline=1</script><script src="/app.js"></script>');
  });
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  const rt = await boot({ env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1' } });
  try {
    const r = await rt.run('cookies', `open('http://127.0.0.1:${(s.address() as AddressInfo).port}/'); wait('inline')`, { interactive: true });
    assert.match(r.text, /signed in as Ada, inline refused, sees theme=dark/, r.text);
    assert.equal(seen.filter((x) => x.startsWith('/ ')).length, 1, `the page is asked for once: ${seen.join(' | ')}`);
  } finally {
    await rt.close();
    s.close();
  }
});

test('a script that removes itself can still update a subsequent read on the same origin', { skip: !browser }, async (t) => {
  const rt = await boot({ ghost: false });
  t.after(() => rt.close());
  const run = (path: string) => rt.run('delayed', `open('${base}${path}')`, { interactive: true });
  assert.equal((await run('/app')).stats.tier, 'chrome');
  const r = await run('/ephemeral');
  assert.equal(r.stats.tier, 'chrome');
  assert.match(r.text, /Current balance/);
  assert.doesNotMatch(r.text, /Old balance/);
});

test('a screenshot uses the first document and teaches no browser requirement to text reads', { skip: !browser }, async (t) => {
  const rt = await boot({ ghost: false, cache: false, atlas: true });
  t.after(() => rt.close());
  hits.length = 0;
  const run = (src: string) => rt.run('ticket', src, { interactive: true });
  const shot = await run(`open('${base}/ticket'); expect('Ticket available'); shot(); expect('Ticket available', timeout=0)`);
  assert.ok(shot.ok, shot.text);
  assert.ok(shot.images?.[0]?.data);
  assert.equal(count('/ticket'), 1);
  assert.equal(rt.metrics().planned_pixels, 1);
  const read = await run(`open('${base}/ticket', fresh=1); expect('Ticket expired')`);
  assert.ok(read.ok, read.text);
  assert.equal(read.stats.tier, 'wire');
  assert.equal(count('/ticket'), 2);
});

test('only the open whose page needs layout goes to Chrome, including delayed script results', { skip: !browser }, async (t) => {
  const rt = await boot({ ghost: false, cache: false });
  t.after(() => rt.close());
  hits.length = 0;
  const r = await rt.run('two', `open('${base}/read'); expect('Short'); open('${base}/ephemeral'); overflow(); expect('Current balance', timeout=0)`, { interactive: true });
  assert.ok(r.ok, r.text);
  assert.equal(rt.metrics().chrome_opens, 1);
  assert.equal(rt.metrics().planned_layout, 1);
  assert.equal(count('/ephemeral'), 1);
  assert.equal(count('/read'), 1);
});

test('a browser plan respects engine pins and still checks the destination before dispatch', async (t) => {
  const { rt, opened } = stubbed({});
  t.after(() => rt.close());
  const pinned = await rt.run('pin', `engine('wire'); open('${base}/read'); expect('Missing', timeout=0); shot()`);
  assert.equal(pinned.ok, false);
  assert.equal(pinned.stats.tier, 'wire');
  assert.deepEqual(opened, []);
  const make = rt.deps.createGuard;
  rt.deps.createGuard = (...args) => ({
    ...make(...args),
    checkStep: async () => ({ ok: false, reason: 'blocked by fixture policy' }),
  });
  const denied = await rt.run('deny', `open('${base}/ticket'); shot()`);
  assert.match(denied.text, /blocked by fixture policy/);
  assert.equal(denied.ok, false);
  assert.deepEqual(opened, []);
});
