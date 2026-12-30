import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { chromium, firefox, webkit } from '../src/test/browsers.ts';
import { findBrowser } from '../src/engines/chrome/launch.ts';
import { createSurfTest } from '../src/test/session.ts';

for (const type of [chromium, firefox, webkit]) {
  const executablePath = type === chromium ? findBrowser() : process.env['AGENTSURF_' + type.name().toUpperCase()] || type.executablePath();
  test(`js and peek run on the attached ${type.name()} test page`, { skip: !executablePath || !existsSync(executablePath) }, async t => {
    const browser = await type.launch({ executablePath });
    t.after(() => browser.close());
    const { page, surf, close } = await createSurfTest(browser);
    t.after(close);
    await page.setContent('<title>Example</title><main>Demo</main>');
    assert.equal(await surf("js('document.title')"), 'Example');
    assert.equal(await surf("peek('document.querySelector(\"main\")')"), '<main>Demo</main>');
    assert.equal(await surf("peek('async () => ({ score: 7 })')"), '{"score":7}');
    assert.equal(await surf("peek('const score = 3; score + 2')"), '5');
    assert.equal(await surf("peek('return await Promise.resolve(42)')"), '42');
    assert.equal(await surf("peek('await Promise.resolve(7)')"), '7');
    await surf(`js('document.querySelector("main").textContent = "Changed"'); expect('Changed')`);
    assert.equal(await page.locator('main').innerText(), 'Changed');
    await assert.rejects(surf(`js('document.querySelector("main").append("!"); throw new SyntaxError("example failure")')`), /example failure/);
    assert.equal(await surf("peek('document.querySelector(\"main\").textContent')"), 'Changed!');
  });
}
