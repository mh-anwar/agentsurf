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
    await page.getByLabel('Name').fill('Example');
    await surf("expect(role='main'); expect(role='link', name='/home/i'); click('Save'); expect('Example')");
    assert.equal(await page.locator('p').innerText(), 'Example');
    await page.evaluate(() => { localStorage.setItem('member', 'true'); document.querySelector('p')!.textContent = 'Changed'; });
    await page.evaluate(() => document.querySelector('main')!.append('x'.repeat(500) + 'End of region'));
    await surf("expect('End of region', in='main'); expect('Changed'); fill('Name', 'River')");
    assert.equal(await page.getByLabel('Name').inputValue(), 'River');
    await assert.rejects(surf("expect(not='End of region', in='main', timeout=0)"), /End of region/);
    await assert.rejects(surf("expect('Missing', timeout=0)"), /Missing/);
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
