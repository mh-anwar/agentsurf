import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { findBrowser } from '../src/engines/chrome/launch.ts';
import { chromium } from '../src/test/browsers.ts';
import { createSurfTest } from '../src/test/session.ts';
import { serve } from './ghost.helpers.ts';

test('typed fixtures reject every rehearsal before any action, including through a saved program', { skip: !findBrowser() }, async t => {
  const site = await serve({
    '/': `<main><button onclick="this.textContent='Changed';fetch('/record',{method:'POST'})">Record</button></main>`,
    'POST /record': 'Recorded',
  });
  t.after(site.close);
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  // The typed adapter only uses the default program directory. Isolate it.
  const home = mkdtempSync(join(tmpdir(), 'fixture-rehearse-'));
  const key = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  const previous = process.env[key];
  process.env[key] = home;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
    rmSync(home, { recursive: true, force: true });
  });

  for (const options of [{ allowPrivate: true }, { trustedTestOrigin: site.url }]) {
    const fixture = await createSurfTest(browser, options);
    t.after(fixture.close);
    const { surf, page } = fixture;
    await surf(`open('${site.url}/')`);
    await surf(`program('preview', save="click('Record', rehearse={enabled})")`);
    await surf(`program('outer', save="click('Record'); program('preview', enabled=1)")`);
    for (const source of [
      "rehearse(); click('Record')",
      "click('Record', rehearse=true)",
      "click('Record'); rehearse()",
      "click('Record'); program('outer')",
      `program('inline', save="rehearse(); click('Record')"); program('inline')`,
    ]) {
      await assert.rejects(surf(source), /fixtures cannot rehearse/);
      assert.equal(await page.locator('button').textContent(), 'Record');
    }
    await surf("expect('Record', rehearse=0)");
    await fixture.close();
  }
  assert.deepEqual(site.hits.filter(h => h.startsWith('POST')), []);
});
