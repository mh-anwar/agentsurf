import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertCaptureEnabled, captureUrl, openCapturePage } from '../src/capture/page.ts';
import { findBrowser } from '../src/engines/chrome/launch.ts';
import { pictureInfo } from '../src/pictures/files.ts';
import { serve } from './ghost.helpers.ts';

const viewport = { width: 362, height: 204, preload: '' };
function sanitized(expected: RegExp) {
  return (error: Error) => {
    assert.match(error.message, expected);
    assert.doesNotMatch(error.message, /https?:|127\.0\.0\.1|private|token|\.js|\.css|\.html/i);
    return true;
  };
}
const chrome = { skip: !findBrowser() };
try {
  assertCaptureEnabled();
} catch {
  chrome.skip = true;
}

test('capture only accepts loopback HTTP(S) pages without credentials', () => {
  for (const url of ['http://localhost:1234/', 'https://127.0.0.2/', 'http://[::1]:8080/']) {
    assert.equal(captureUrl(url).href, url);
  }
  for (const url of ['file:///demo.html', 'about:blank', 'https://localhost.example/', 'http://127.example/',
    'http://user@localhost/', 'http://127.0.0.1:80@other.invalid/', 'http://0.0.0.0/', '//localhost/', '']) {
    assert.throws(() => captureUrl(url), /loopback/);
  }
});

test('capture checks cancellation and disabled browser settings before launch', async t => {
  const opt = { ...viewport, url: 'http://localhost/' };
  await assert.rejects(openCapturePage({ ...opt, signal: AbortSignal.abort(new Error('cancelled')) }), /cancelled/);
  for (const key of ['AGENTSURF_NO_BROWSER', 'AGENTSURF_CHROME_ENGINE']) {
    const old = process.env[key];
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
    process.env[key] = key === 'AGENTSURF_NO_BROWSER' ? 'yes' : 'off';
    await assert.rejects(openCapturePage(opt), new RegExp(key));
    delete process.env[key];
  }
});

test('preload precedes page scripts, held keys and trusted clicks change viewport JPEGs', chrome, async t => {
  const site = await serve({
    '/': `<!doctype html><style>body { margin: 0; background: red; height: 200vh }</style>
    <script>
      const boot = [window.start, innerWidth, innerHeight, devicePixelRatio];
      window.events = [];
      for (const type of ['keydown', 'keyup']) addEventListener(type, e => {
        events.push([e.type, e.code, e.key, e.shiftKey, e.isTrusted]);
        e.preventDefault();
      });
      addEventListener('click', e => {
        events.push(['click', e.clientX, e.clientY, e.shiftKey, e.isTrusted]);
        document.body.style.background = 'blue';
      });
    </script>`,
  });
  t.after(site.close);
  const page = await openCapturePage({ ...viewport, url: site.url, preload: 'window.start = 17' });
  t.after(page.close);
  assert.deepEqual(await page.evaluate('Promise.resolve(boot)'), [17, viewport.width, viewport.height, 1]);
  assert.equal(await page.evaluate('document.fonts.status'), 'loaded');
  const first = await page.frame();
  assert.deepEqual(pictureInfo(first), { type: 'image/jpeg', w: viewport.width, h: viewport.height });
  await page.key('ArrowRight', true);
  assert.deepEqual(await page.evaluate('events'), [['keydown', 'ArrowRight', 'ArrowRight', false, true]]);
  await page.key('ArrowRight', false);
  await page.key('Shift', true);
  await page.key('a', true);
  await page.key('a', false);
  await page.click(21, 32);
  await page.key('Shift', false);
  await page.key('Space', true);
  await page.key('Space', false);
  assert.deepEqual(await page.evaluate('events.slice(1)'), [
    ['keyup', 'ArrowRight', 'ArrowRight', false, true],
    ['keydown', 'ShiftLeft', 'Shift', true, true],
    ['keydown', 'KeyA', 'A', true, true],
    ['keyup', 'KeyA', 'A', true, true],
    ['click', 21, 32, true, true],
    ['keyup', 'ShiftLeft', 'Shift', false, true],
    ['keydown', 'Space', ' ', false, true],
    ['keyup', 'Space', ' ', false, true],
  ]);
  assert.notDeepEqual(await page.frame(), first);
  await assert.rejects(page.click(viewport.width, 0), /outside/);
  await assert.rejects(page.key('Shift+a', true), /one key/);
  await assert.rejects(page.evaluate('Promise.reject(new Error("private token"))'), sanitized(/JavaScript/));
  await page.close();
  await assert.rejects(page.frame(), /closed/);
});

test('direct page resources and redirects are restricted to the exact loopback origin', chrome, async t => {
  const other = await serve({ '*': 'unexpected' });
  t.after(other.close);
  const site = await serve({
    '/': `<!doctype html><link rel="icon" href="/missing.ico"><img src="${other.url}/pixel"><script src="/local.js"></script>
      <iframe srcdoc="<script>throw new Error('embedded frame')</script>"></iframe>`,
    '/local.js': 'console.error("private"); console.warn("private"); window.localLoaded = true',
    '/redirect': (_, res) => { res.writeHead(302, { location: other.url + '/end' }); res.end(); },
  });
  t.after(site.close);
  const page = await openCapturePage({ ...viewport, url: site.url });
  t.after(page.close);
  assert.equal(await page.evaluate('window.localLoaded'), true);
  for (const url of [other.url + '/direct', '/redirect']) {
    assert.equal(await page.evaluate(`fetch('${url}', {mode:'no-cors'}).then(() => 'loaded', () => 'blocked')`), 'blocked');
  }
  assert.ok(site.hits.includes('GET /redirect'));
  assert.deepEqual(other.hits, []);
  await assert.rejects(page.evaluate(`location.href = '${other.url}/next'; new Promise(() => {})`), /origin/);
  await assert.rejects(page.frame(), /origin/);
  await page.close();
  await assert.rejects(openCapturePage({ ...viewport, url: site.url + '/redirect' }), /origin/);
  assert.deepEqual(other.hits, []);
});

test('capture aborts during navigation without waiting for a document response', chrome, async t => {
  const controller = new AbortController();
  const site = await serve({ '/': () => controller.abort(new Error('cancelled while loading')) });
  t.after(site.close);
  await assert.rejects(openCapturePage({ ...viewport, url: site.url, signal: controller.signal }), /cancelled while loading/);
});

test('each capture starts in an empty profile, even on the same origin', chrome, async t => {
  const site = await serve({
    '/': (_, res) => { res.writeHead(302, { location: '/game' }); res.end(); },
    '/game': '<main>test</main>',
  });
  t.after(site.close);
  for (let i = 0; i < 2; i++) {
    const page = await openCapturePage({ ...viewport, url: site.url });
    t.after(page.close);
    assert.deepEqual(await page.evaluate('[location.pathname, localStorage.length, document.cookie]'), ['/game', 0, '']);
    await page.evaluate('localStorage.score = 40; document.cookie = "level=2"');
    assert.deepEqual(await page.evaluate('[localStorage.score, document.cookie]'), ['40', 'level=2']);
    await page.close();
  }
});

test('abort interrupts an in-flight page promise and leaves close idempotent', chrome, async t => {
  const controller = new AbortController();
  const site = await serve({
    '/': '<main>test</main>',
    '/pending': () => controller.abort(new Error('capture cancelled')),
  });
  t.after(site.close);
  const page = await openCapturePage({ ...viewport, url: site.url, signal: controller.signal });
  t.after(page.close);
  await assert.rejects(page.evaluate("fetch('/pending')"), /capture cancelled/);
  await assert.rejects(page.frame(), /capture cancelled/);
  await Promise.all([page.close(), page.close()]);
});

test('capture fails on HTTP errors instead of recording the error body', chrome, async t => {
  const site = await serve({});
  t.after(site.close);
  await assert.rejects(openCapturePage({ ...viewport, url: site.url }), /HTTP 404/);
});

test('missing or blocked scripts and stylesheets report the resource type without URLs', chrome, async t => {
  const other = await serve({ '*': 'unexpected' });
  t.after(other.close);
  const site = await serve({
    '/script': '<script src="/private.js?token=abc"></script>',
    '/style': '<link rel="stylesheet" href="/private.css?token=abc">',
    '/module': '<script type="module" src="/fallback"></script>',
    '/fallback': '<main>private HTML fallback</main>',
    '/dropped': '<script src="/broken.js"></script>',
    '/broken.js': (_, res) => { res.destroy(); },
    '/blocked-script': `<script src="${other.url}/private.js"></script>`,
    '/blocked-style': `<link rel="stylesheet" href="${other.url}/private.css">`,
  });
  t.after(site.close);
  for (const [path, message] of [
    ['/script', /script.*HTTP 404/], ['/style', /stylesheet.*HTTP 404/],
    ['/module', /script failed to load/], ['/dropped', /script failed to load/],
    ['/blocked-script', /cross-origin script/], ['/blocked-style', /cross-origin stylesheet/],
  ] as const) {
    await assert.rejects(openCapturePage({ ...viewport, url: site.url + path }), sanitized(message));
  }
  assert.deepEqual(other.hits, []);
});

test('uncaught load and input errors stop capture without leaking messages or stack traces', chrome, async t => {
  const site = await serve({
    '/private.html': '<script src="/private.js?token=abc"></script>',
    '/private.js': 'throw new TypeError("private token")',
    '/input': `<script>
      addEventListener('keydown', async () => { await Promise.resolve(); throw new RangeError('private token') });
      addEventListener('click', () => { throw new Error('private token') });
    </script>`,
  });
  t.after(site.close);
  await assert.rejects(openCapturePage({ ...viewport, url: site.url + '/private.html' }), sanitized(/JavaScript TypeError at line 1/));
  for (const keyboard of [true, false]) {
    const page = await openCapturePage({ ...viewport, url: site.url + '/input' });
    t.after(page.close);
    const expected = sanitized(keyboard ? /JavaScript RangeError/ : /JavaScript Error/);
    await assert.rejects(keyboard ? page.key('Space', true) : page.click(20, 30), expected);
    await assert.rejects(page.frame(), expected);
    await page.close();
  }
});

test('hash and history updates keep the clock, replacing the document stops capture', chrome, async t => {
  const site = await serve({ '/': '<main>Page</main>', '/next': '<main>Other</main>' });
  t.after(site.close);
  const page = await openCapturePage({ ...viewport, url: site.url });
  t.after(page.close);
  assert.equal(await page.evaluate('typeof window.captureAssetFailure'), 'undefined');
  assert.equal(await page.evaluate(`location.hash = 'step'; history.pushState(null, '', '/part');
    history.replaceState(null, '', '/current'); location.pathname`), '/current');
  assert.ok((await page.frame()).length > 0);
  await assert.rejects(page.evaluate("location.assign('/next'); new Promise(() => {})"), /clock/);
  await assert.rejects(page.frame(), /clock/);
  assert.ok(!site.hits.includes('GET /next'));
  await page.close();
  for (const replace of ['location.reload()', 'document.open(); document.write("new"); document.close()']) {
    const fresh = await openCapturePage({ ...viewport, url: site.url });
    t.after(fresh.close);
    await assert.rejects(fresh.evaluate(`${replace}; new Promise(() => {})`), /clock/);
    await fresh.close();
  }
});
