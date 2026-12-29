import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { findBrowser } from '../src/engines/chrome/launch.ts';
import { expect as base } from '../src/test/assertions.ts';
import { createSurfTest } from '../src/test/session.ts';

const expect = base.configure({ timeout: 1500 });

test('values check synchronously, poll awaits fresh values and bounds even a stalled read', async () => {
  expect({ state: { ready: true }, count: 3 }).toMatchObject({ state: { ready: true } });
  expect({ items: [{ count: 2 }] }).toHaveProperty('items.0.count', 2);
  expect([1, 2]).not.toEqual([2, 1]);
  assert.throws(() => expect('sensitive value', 'identity check').toBe('other'), error => {
    assert.match(String(error), /identity check.*toBe/);
    assert.doesNotMatch(String(error), /sensitive value/);
    return true;
  });
  let attempts = 0;
  await expect.poll(async () => ({ n: ++attempts }), { intervals: [1], message: 'ready' }).toEqual({ n: 3 });
  assert.equal(attempts, 3);
  await expect.poll(() => attempts).not.toBeLessThan(3);
  await assert.rejects(expect.poll(() => { throw new Error('callback failed'); }).not.toBe(3), /callback failed/);
  const fast = expect.configure({ timeout: 40 });
  await assert.rejects(fast.poll(() => new Promise(() => {}), { message: 'server ready' }).toBeTruthy(), /server ready.*40ms/);
  await assert.rejects(fast.poll(() => 4, { timeout: 20 }).toBeGreaterThan(4), /20ms/);
  await assert.rejects(fast.poll(() => 1, { intervals: [] }).toBe(1), /intervals/);
});

const executablePath = findBrowser();
test('typed assertions observe the live page, reject ambiguous or wrong targets and follow viewport changes', { skip: !executablePath }, async t => {
  const browser = await chromium.launch({ executablePath, chromiumSandbox: true });
  t.after(() => browser.close());
  const { page, close } = await createSurfTest(browser, { context: { viewport: { width: 800, height: 500 } } });
  t.after(close);
  await page.setContent(`<title>Draft</title><div id="wrap"><button aria-labelledby="label" disabled>Confirm</button></div>
    <span id="label">Save changes</span><input type="checkbox" checked>
    <ul><li>One</li><li> Two   words </li><li>Three</li></ul>
    <p style="position:absolute; top:2400px">End</p>`);
  const button = page.getByRole('button');
  await expect(page).toHaveURL('about:blank');
  await expect(page).not.toHaveTitle('Submitted');
  await expect(button).toHaveAccessibleName(/save changes/i);
  await expect(page.locator('#wrap')).not.toHaveAccessibleName('Save changes');
  await expect(button).toBeDisabled();
  await expect(page.getByRole('checkbox')).toBeChecked();
  await expect(page.locator('li')).toHaveText(['One', 'Two words', /Three/]);
  await expect(page.locator('li')).toContainText(['On', 'ree']);
  await assert.rejects(expect(page.locator('li')).not.toHaveText('missing'), /requires one element/);
  await assert.rejects(expect(page.locator('li')).toContainText(['Three', 'One'], { timeout: 60 }), /timed out/);
  await page.evaluate(() => setTimeout(() => {
    const button = document.querySelector('button')!;
    button.disabled = false;
    Object.assign(button, { state: { ids: [1, 2] } });
    document.title = 'Ready';
  }, 90));
  await expect(button).not.toBeDisabled();
  await expect(button).toHaveJSProperty('state', { ids: [1, 2] });
  await expect(page).toHaveTitle(/ready/i);
  await expect(button).toBeInViewport({ ratio: 1 });
  const end = page.getByText('End');
  await expect(end).not.toBeInViewport();
  await assert.rejects(expect(end).toBeInViewport({ timeout: 100 }), /toBeInViewport/);
  await page.evaluate(() => setTimeout(() => document.querySelector('p')!.scrollIntoView(), 100));
  await expect(end).toBeInViewport({ ratio: 0.9 });
  await expect(button).not.toBeInViewport();
  await button.evaluate(el => el.remove());
  await expect(button).toBeHidden();
  await assert.rejects(expect(button).toBeVisible({ timeout: 50 }), /toBeVisible/);
  await close();
  await assert.rejects(expect(button).not.toBeVisible(), /closed/i);
});
