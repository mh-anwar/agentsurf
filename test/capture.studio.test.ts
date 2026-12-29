import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { advanceSource, clockSource } from '../src/capture/clock.ts';
import { exampleHtml, exampleTimeline } from '../src/capture/example.ts';
import { studioHtml } from '../src/capture/studio.ts';
import { parseTimeline, settings } from '../src/capture/timeline.ts';
import { findBrowser, launch } from '../src/engines/chrome/launch.ts';

test('the studio is a self-contained file for the Lantern Reef starter', () => {
  const source = studioHtml();
  assert.match(source, /<title>Lantern Reef/);
  assert.match(source, /agentsurf capture index.html --timeline take.json --out take.mp4/);
  assert.doesNotMatch(source, /<(?:iframe|link|script[^>]+src)|https?:\/\/|getUserMedia|\bfetch\(/i);
});

test('record, review and download a take from the bundled studio offline', { skip: !findBrowser() }, async t => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../src/capture/studio.ts', import.meta.url))],
    format: 'esm', platform: 'node', target: 'node22', write: false, bundle: true, minify: true,
  });
  const bundled = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text));
  const dir = mkdtempSync(join(tmpdir(), 'surf-studio-'));
  const file = join(dir, 'studio.html');
  writeFileSync(file, bundled.studioHtml());
  const browser = await launch({ noSandbox: false });
  t.after(async () => {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { cdp } = browser;
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: dir, eventsEnabled: true });
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = cdp.session(sessionId);
  const errors: string[] = [];
  page.on('Runtime.exceptionThrown', ({ exceptionDetails: d }) => errors.push(d.exception?.description ?? d.text));
  await page.send('Runtime.enable');
  await page.send('Page.enable');
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: clockSource(1) });
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  const resize = (width: number, height = 900) => page.send('Emulation.setDeviceMetricsOverride',
    { width, height, deviceScaleFactor: 1, mobile: false });
  await resize(1280);
  await Promise.all([
    page.once('Page.loadEventFired', { timeoutMs: 10_000 }),
    page.send('Page.navigate', { url: pathToFileURL(file).href }),
  ]);
  async function read(expression: string) {
    const { result, exceptionDetails } = await page.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true, userGesture: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  const step = (ms: number) => read(advanceSource(ms));
  const click = (id: string) => read(`document.getElementById("${id}").click()`);
  const key = (code: string, down: boolean) => page.send('Input.dispatchKeyEvent', {
    type: down ? 'rawKeyDown' : 'keyUp', code, key: code === 'Space' ? ' ' : code,
  });
  async function save() {
    const [start, done] = await Promise.all([
      cdp.once('Browser.downloadWillBegin', { timeoutMs: 5000 }),
      cdp.once('Browser.downloadProgress', { timeoutMs: 5000, where: e => e.state !== 'inProgress' }),
      click('save'),
    ]);
    assert.equal(start.suggestedFilename, 'take.json');
    assert.equal(done.state, 'completed');
    const take = JSON.parse(readFileSync(join(dir, done.guid), 'utf8'));
    parseTimeline(take, settings({}));
    return take;
  }

  await step(0);
  await step(38 * 1000 / 24);
  assert.deepEqual(errors, []);
  assert.equal(await read('time.textContent'), '0:01.58');
  await click('play');
  await read('window.still = document.querySelector("canvas").toDataURL(); void 0');
  const [width, preview] = await read('[document.querySelector("canvas").width, still]');
  await step(2100);
  assert.equal(await read('time.textContent'), '0:01.58');
  await click('restart');
  assert.equal(await read('time.textContent'), '0:00.00');
  assert.equal(await read('still === document.querySelector("canvas").toDataURL()'), false);
  await read('seek.value = 38; seek.dispatchEvent(new Event("input"))');
  assert.equal(await read('still === document.querySelector("canvas").toDataURL()'), true);
  await click('play');
  await step(7100);
  assert.equal(await read('playLabel.textContent'), 'Replay');
  await click('play');
  await step(7200);
  assert.equal(await read('time.textContent'), '0:00.10');

  await click('record');
  assert.equal(await read('save.disabled && seek.disabled'), true);
  await key('ArrowRight', true);
  await step(7450);
  await key('Space', true);
  await key('Space', false);
  await step(7600);
  await key('ArrowRight', false);
  await step(13200);
  const recorded = [{ at: 0, down: 'ArrowRight' }, { at: 0.25, press: 'Space' }, { at: 0.416, up: 'ArrowRight' }];
  assert.deepEqual(await save(), recorded);
  await click('record');
  await click('sonar');
  await click('cancel');
  assert.deepEqual(await save(), recorded);

  await resize(1280, 720);
  assert.equal(await read('document.querySelector(".editor").getBoundingClientRect().bottom <= innerHeight'), true);
  for (const width of [320, 390, 768, 900]) {
    await resize(width);
    assert.equal(await read('document.documentElement.scrollWidth'), width);
  }
  await resize(390);
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  const touch = async (...buttons: string[]) => {
    const touchPoints = await Promise.all(buttons.map((button, id) =>
      read(`(() => { const r = ${button}.getBoundingClientRect(); return { id: ${id}, x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)));
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
  };
  const release = () => page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await touch('boost');
  await step(13450);
  await touch('boost', 'sonar');
  await step(13700);
  await release();
  await touch('sonar');
  await release();
  await step(13900);
  await click('record');
  assert.deepEqual(await save(), [
    { at: 0, down: 'ArrowRight' }, { at: 0.25, press: 'Space' },
    { at: 0.5, up: 'ArrowRight' }, { at: 0.5, press: 'Space' },
  ]);

  await key('ArrowRight', true);
  await step(19900);
  await key('ArrowRight', false);
  assert.deepEqual(await save(), [{ at: 0, down: 'ArrowRight' }, { at: 5.958, up: 'ArrowRight' }]);
  await click('reset');
  assert.deepEqual(await save(), JSON.parse(exampleTimeline));

  // Compare the studio's seek against the unmodified starter using capture's
  // clock and real keyboard events at the same canvas resolution.
  const starter = join(dir, 'index.html');
  writeFileSync(starter, exampleHtml);
  await page.send('Emulation.setDeviceMetricsOverride', {
    width, height: Math.ceil(width * 9 / 16), deviceScaleFactor: 1, mobile: false,
  });
  await Promise.all([
    page.once('Page.loadEventFired', { timeoutMs: 10_000 }),
    page.send('Page.navigate', { url: pathToFileURL(starter).href }),
  ]);
  await step(0);
  await key('ArrowRight', true);
  await step(500);
  await key('Space', true);
  await key('Space', false);
  await step(34 * 1000 / 24);
  await step(38 * 1000 / 24);
  assert.ok(await read('document.querySelector("canvas").toDataURL()') === preview);
  assert.deepEqual(errors, []);
});
