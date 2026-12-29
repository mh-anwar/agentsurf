import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, firefox, webkit } from 'playwright-core';
import { existsSync } from 'node:fs';
import { findBrowser } from '../src/engines/chrome/launch.ts';
import { createSurfTest } from '../src/test/session.ts';
import { serve } from './ghost.helpers.ts';

for (const type of [chromium, firefox, webkit]) {
  const executablePath = type === chromium ? findBrowser() : process.env['AGENTSURF_' + type.name().toUpperCase()] || type.executablePath();
  test(`typed test page and surf share one isolated context in ${type.name()}`, { skip: !executablePath || !existsSync(executablePath) }, async (t) => {
    const server = await serve({
      '/': '<main><a href="/">Home</a><label>Name<input></label><button onclick="document.querySelector(\'p\').textContent=document.querySelector(\'input\').value">Save</button><p>Ready</p><a download="a.txt" href="data:text/plain,sample">Export</a></main>',
    });
    t.after(server.close);
    const browser = await type.launch({ executablePath, chromiumSandbox: type === chromium });
    t.after(() => browser.close());
    const f = await createSurfTest(browser, { allowPrivate: true });
    t.after(f.close);
    const { page, surf } = f;
    await page.goto(server.url);
    const view = await surf('view()');
    const save = /\[Save\](\d+)/.exec(view)?.[1];
    assert.ok(save, view);
    // Changing a property directly does not notify a DOM mutation observer.
    await page.evaluate(() => { document.querySelector('input')!.value = 'Draft'; });
    assert.equal(await surf("expect(label='Name', value='Draft', timeout=0)"), 'ok');
    await surf(`click(${save})`);
    assert.equal(await page.locator('p').innerText(), 'Draft');
    await page.evaluate(() => { document.querySelector('input')!.value = 'New draft'; });
    await assert.rejects(surf("expect(label='Name', value='Draft', timeout=0)"), /New draft/);
    assert.match(await surf("expect(role='main'); view()"), /Save/);
    await page.getByLabel('Name').fill('Example');
    await surf("expect(role='main'); expect(role='link', name='/home/i'); click('Save'); expect('Example')");
    assert.equal(await page.locator('p').innerText(), 'Example');
    await page.evaluate(() => { localStorage.setItem('member', 'true'); document.querySelector('p')!.textContent = 'Changed'; });
    await page.evaluate(() => document.querySelector('main')!.append('x'.repeat(500) + 'End of region'));
    await surf("expect('End of region', in='main'); expect('Changed'); fill('Name', 'River')");
    assert.equal(await page.getByLabel('Name').inputValue(), 'River');
    await assert.rejects(surf("expect(not='End of region', in='main', timeout=0)"), /End of region/);
    assert.equal(await surf("expect(role='main')"), 'ok');
    assert.equal(await surf("expect('Changed', timeout=0)"), 'ok');
    await assert.rejects(surf("expect('Missing', timeout=0)"), /Missing/);
    // Assertion-only calls still wait for the same quiet window as a normal page read.
    await page.getByRole('button').evaluate(el => {
      el.setAttribute('data-pending', '1');
      setTimeout(() => el.remove(), 10);
    });
    await assert.rejects(surf("expect(role='button', name='Save', timeout=0)"), /River/);
    const download = page.waitForEvent('download', { timeout: 5000 });
    await page.getByText('Export').click();
    assert.equal(await (await download).failure(), null);
    const guest = await createSurfTest(browser, { allowPrivate: true });
    t.after(guest.close);
    await guest.page.route('**/mock', route => route.fulfill({ contentType: 'text/html', body: '<main>Guest</main>' }));
    await guest.surf(`open('${server.url}/mock'); expect('Guest')`);
    assert.equal(await guest.page.evaluate(() => localStorage.getItem('member')), null);
    await guest.close();
    assert.equal(page.isClosed(), false);
    await assert.rejects(guest.surf('view()'), /closed/);
    await f.close();
    assert.equal(browser.contexts().length, 0);
    assert.ok(browser.isConnected());
  });
}

for (const type of [chromium, firefox, webkit]) {
  const executablePath = type === chromium ? findBrowser() : type.executablePath();
  test(`axe runs on the typed ${type.name()} page and reports critical violations at serious threshold`,
    { skip: !executablePath || !existsSync(executablePath) }, async (t) => {
      const browser = await type.launch({ executablePath, chromiumSandbox: type === chromium });
      t.after(() => browser.close());
      const { page, surf, close } = await createSurfTest(browser);
      t.after(close);
      await page.setContent('<!doctype html><html lang="en"><title>Example</title><main><h1>Home</h1><button>Save</button></main></html>');
      await page.evaluate(() => { Object.assign(window, { axe: { version: 'original' } }); });
      const check = "expect(axe=0, tags='wcag2a,wcag2aa,wcag21aa,wcag22aa', impact='serious')";
      await surf("expect(role='main')");
      await surf(check);
      await page.locator('button').evaluate(b => { b.textContent = ''; });
      await assert.rejects(surf(check), /button-name \(critical\)/);
      await surf("expect(axe=0, disable='button-name', impact='serious')");
      assert.equal(await page.evaluate('window.axe.version'), 'original');
    });
}

test('two parallel fixtures can restore a test account and isolate storage, routes, and offline mode', { skip: !findBrowser() }, async (t) => {
  const site = await serve({
    '/': '<main><h1>Account</h1><p id="name"></p><script>document.getElementById("name").textContent = localStorage.getItem("name") || "Guest"</script></main>',
    '/health': 'Online',
  });
  t.after(site.close);
  const browser = await chromium.launch({ executablePath: findBrowser(), chromiumSandbox: true });
  t.after(() => browser.close());
  const storageState = { cookies: [], origins: [{ origin: site.url, localStorage: [{ name: 'name', value: 'Test member' }] }] };
  const [member, guest] = await Promise.all([
    createSurfTest(browser, { allowPrivate: true, context: { storageState } }),
    createSurfTest(browser, { allowPrivate: true }),
  ]);
  t.after(member.close);
  t.after(guest.close);
  await member.context.grantPermissions(['geolocation'], { origin: site.url });
  await member.context.route('**/health', route => route.fulfill({ body: 'Member route' }));
  await Promise.all([member.page.goto(site.url), guest.page.goto(site.url)]);
  await Promise.all([member.surf("expect('Test member', in='main')"), guest.surf("expect('Guest', in='main')")]);
  const health = (page: typeof guest.page) => page.evaluate(() => fetch('/health').then(r => r.text()).catch(() => 'Offline'));
  const response = member.page.waitForResponse('**/health', { timeout: 5000 });
  assert.equal(await health(member.page), 'Member route');
  assert.equal((await response).status(), 200);
  assert.equal(await health(guest.page), 'Online');
  await guest.context.setOffline(true);
  assert.equal(await health(guest.page), 'Offline');
  assert.equal(await health(member.page), 'Member route');
  await guest.context.setOffline(false);
  assert.equal(await health(guest.page), 'Online');
});
