import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { chromium, firefox, webkit } from '../src/test/browsers.ts';
import { findBrowser } from '../src/engines/chrome/launch.ts';
import { createSurfTest } from '../src/test/session.ts';
import { serve } from './ghost.helpers.ts';

for (const type of [chromium, firefox, webkit]) {
  const executablePath = type === chromium ? findBrowser() : process.env['AGENTSURF_' + type.name().toUpperCase()] || type.executablePath();
  test(`fork isolates two devices using one account in ${type.name()}`, { skip: !executablePath || !existsSync(executablePath) }, async t => {
    const site = await serve({
      '/join': (_, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.setHeader('Set-Cookie', 'session=member; HttpOnly; Path=/');
        res.end(`<main>Signed in</main><button onclick="localStorage.team='South'">Switch team</button>
          <script>localStorage.team="North";sessionStorage.tab="first"</script>`);
      },
      '/home': (req, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.end(`<main>${req.headers.cookie === 'session=member' ? 'Member' : 'Guest'}</main>
          <script>document.querySelector('main').append(' ' + localStorage.team + ' ' + (sessionStorage.tab || 'fresh'))</script>`);
      },
    });
    t.after(site.close);
    const browser = await type.launch({ executablePath });
    t.after(() => browser.close());
    const parent = await createSurfTest(browser, { allowPrivate: true, context: { baseURL: site.url } });
    t.after(parent.close);
    await parent.context.route('**/home', route => route.fulfill({ body: 'Parent route' }));
    const [, phone] = await Promise.all([
      parent.surf(`open('${site.url}/join'); expect('Signed in')`),
      parent.fork({ allowPrivate: true, context: { viewport: { width: 390, height: 800 } } }),
      parent.surf("click('Switch team')"),
    ]);
    t.after(phone.close);
    assert.equal(phone.page.url(), 'about:blank');
    assert.deepEqual(phone.page.viewportSize(), { width: 390, height: 800 });
    assert.equal(browser.contexts().length, 2);
    await Promise.all([phone.page.goto('/home'), parent.surf("expect('Signed in')")]);
    await phone.surf("expect('Member North fresh')");
    await phone.context.clearCookies();
    await phone.page.evaluate(() => localStorage.team = 'West');
    assert.equal(await parent.page.evaluate(() => localStorage.team), 'South');
    assert.equal((await parent.context.cookies())[0]?.value, 'member');
    await parent.close();
    await assert.rejects(parent.fork(), /closed/);
    await phone.surf("reload(); expect('Guest West fresh')");
    await phone.close();
    assert.equal(browser.contexts().length, 0);
    assert.ok(browser.isConnected());
  });
}

test('fork includes IndexedDB only on request and drains before close after a failed assertion', { skip: !findBrowser() }, async t => {
  const site = await serve({ '/': '<main>Account</main>' });
  t.after(site.close);
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const parent = await createSurfTest(browser, { allowPrivate: true });
  t.after(parent.close);
  await parent.page.goto(site.url);
  await parent.page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('account', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('members').put('North', 'team');
    open.onsuccess = () => { open.result.close(); resolve(); };
    open.onerror = () => reject(open.error);
  }));
  await assert.rejects(parent.surf("expect('Missing', timeout=0)"), /Missing/);
  const [restricted, plain, full] = await Promise.all([
    parent.fork(), parent.fork({ allowPrivate: true }), parent.fork({ allowPrivate: true, indexedDB: true }), parent.close(),
  ]);
  t.after(restricted.close);
  t.after(plain.close);
  t.after(full.close);
  assert.equal(parent.page.isClosed(), true);
  // Local network access is fixture-specific even when the sign-in is copied.
  await assert.rejects(restricted.surf(`open('${site.url}/')`), /loopback|private address/i);
  assert.equal(restricted.page.url(), 'about:blank');
  await Promise.all([plain.page.goto(site.url), full.page.goto(site.url)]);
  assert.deepEqual(await plain.page.evaluate(() => indexedDB.databases()), []);
  assert.equal(await full.page.evaluate(() => new Promise<string>((resolve, reject) => {
    const open = indexedDB.open('account');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      if (!open.result.objectStoreNames.contains('members')) return reject(new Error('missing members store'));
      const read = open.result.transaction('members').objectStore('members').get('team');
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(read.error);
    };
  })), 'North');
});
