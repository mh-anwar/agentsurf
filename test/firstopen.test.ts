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
import type { RuntimeImpl } from '../src/runtime.ts';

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
    if (path === '/app') return html(SHELL(DRAW), 200, { 'set-cookie': `sid=${count('/app')}; HttpOnly` });
    if (path === '/moved') return void res.writeHead(302, { location: '/app2' }).end();
    if (path === '/app2') return html(SHELL(DRAW));
    if (path === '/again') return html(SHELL(count('/again') === 1 ? 'location.reload()' : DRAW));
    if (path === '/read') return html(`<!doctype html><title>Read</title><link rel="stylesheet" href="/hide.css"><script src="/x.js"></script><main><h1>Short</h1><p>${'plain words here '.repeat(20)}</p><p class="s">hidden offer</p></main>`);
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

/** A stand-in for Chrome: writes down that it started; the first `deaf` of them never answer. */
function fakeBrowser(deaf: number): { exe: string; starts: () => string[]; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'agentsurf-fake-'));
  const log = join(dir, 'starts');
  writeFileSync(log, '');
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
