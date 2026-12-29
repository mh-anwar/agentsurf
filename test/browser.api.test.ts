import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { chromium, devices, firefox, playwrightVersion, webkit, type Browser, type BrowserContext, type BrowserContextOptions, type Locator, type Page } from '../src/test/browsers.ts';
import { findBrowser } from '../src/engines/chrome/launch.ts';

test('test launchers and Docker version are available before the driver loads', async () => {
  const load = createRequire(import.meta.url);
  assert.equal(playwrightVersion, load('playwright-core/package.json').version);
  assert.deepEqual([chromium.name(), firefox.name(), webkit.name()], ['chromium', 'firefox', 'webkit']);
  for (const options of [{ chromiumSandbox: false }, { args: ['--no-sandbox'] }, { args: ['--disable-setuid-sandbox'] }]) {
    await assert.rejects(chromium.launch(options), /requires the Chromium sandbox/);
  }
  assert.equal(load.cache[load.resolve('playwright-core')], undefined);
  assert.ok('iPhone 15' in devices);
  assert.ok(Object.keys(devices).includes('iPhone 15'));
  assert.deepEqual(devices['iPhone 15'], load('playwright-core').devices['iPhone 15']);
});

for (const launcher of [chromium, firefox, webkit]) {
  test(`launch a sandboxed test browser with ${launcher.name()}`, async (t) => {
    const executablePath = launcher === chromium ? findBrowser() : launcher.executablePath();
    if (!executablePath || !existsSync(executablePath)) return t.skip('browser unavailable');
    const browser: Browser = await launcher.launch({ executablePath, args: launcher === chromium ? ['--enable-automation'] : [] });
    t.after(() => browser.close());
    if (launcher === chromium) {
      const client = await browser.newBrowserCDPSession();
      const result = await client.send('Browser.getBrowserCommandLine');
      assert.ok(!result.arguments.includes('--no-sandbox'));
      await client.detach();
    }
    const options: BrowserContextOptions = launcher === webkit ? { ...devices['iPhone 15'] } : {};
    const context: BrowserContext = await browser.newContext(options);
    const page: Page = await context.newPage();
    await page.setContent('<main>Welcome</main>');
    const main: Locator = page.getByRole('main');
    assert.equal(await main.innerText(), 'Welcome');
    if (launcher === webkit) assert.deepEqual(page.viewportSize(), devices['iPhone 15'].viewport);
  });
}
