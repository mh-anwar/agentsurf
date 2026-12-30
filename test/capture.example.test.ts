import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { exampleHtml, exampleTimeline } from '../src/capture/example.ts';
import { findBrowser } from '../src/engines/chrome/launch.ts';
import { chordEvents, launch, parseChord } from '../src/engines/chrome/index.ts';

type Cue = { at: number; down?: string; up?: string; press?: string };
const cues: Cue[] = JSON.parse(exampleTimeline);

test('the six-second example has ordered, balanced keyboard input', () => {
  const held = new Set<string>();
  let last = 0;
  for (const cue of cues) {
    assert.ok(cue.at >= last && cue.at < 6);
    assert.equal([cue.down, cue.up, cue.press].filter(Boolean).length, 1);
    if (cue.down) {
      assert.ok(!held.has(cue.down));
      held.add(cue.down);
    }
    if (cue.up) assert.ok(held.delete(cue.up));
    last = cue.at;
  }
  assert.equal(held.size, 0);
  assert.ok(cues.some(c => c.down === 'ArrowRight'));
  assert.ok(cues.some(c => c.press === 'Space'));
});

test('the standalone page replays the same pixels across frame cadences and responds to both keys', { skip: !findBrowser() }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agentsurf-example-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'example.html');
  writeFileSync(file, exampleHtml);
  const browser = await launch({ noSandbox: false });
  t.after(() => browser.close());
  const { cdp } = browser;
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = cdp.session(sessionId);
  await page.send('Page.enable');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 360, deviceScaleFactor: 1, mobile: false });
  await page.send('Page.addScriptToEvaluateOnNewDocument', {
    source: 'window.framesToRun = []; window.requestAnimationFrame = callback => window.framesToRun.push(callback)',
  });

  async function evaluate(expression: string) {
    const { result, exceptionDetails } = await page.send('Runtime.evaluate', { expression });
    assert.ok(!exceptionDetails, exceptionDetails?.exception?.description);
    return result.value;
  }
  const draw = (ms: number) => evaluate(`window.framesToRun.shift()(${ms})`);
  const snapshot = (): Promise<string> => evaluate('document.querySelector("canvas").toDataURL()');

  async function replay(skip?: 'down' | 'up' | 'press', extraFrames = false) {
    const loaded = page.once('Page.loadEventFired', { timeoutMs: 5000 });
    await page.send('Page.navigate', { url: pathToFileURL(file).href });
    await loaded;
    const start = extraFrames ? 12000 : 0;
    await draw(start);
    assert.ok(await evaluate(`(() => {
      const canvas = document.querySelector('canvas');
      const pixels = canvas.getContext('2d').getImageData(0, 0, 640, 360);
      return canvas.width === 640 && canvas.height === 360 && new Set(new Uint32Array(pixels.data.buffer)).size > 1;
    })()`), 'first frame fills the viewport and is not blank');
    const first = await snapshot();
    let last = start;
    let ping;
    for (const cue of cues) {
      const ms = start + 1000 * cue.at;
      if (extraFrames) await draw((last + ms) / 2);
      const key = cue.down ?? cue.up ?? cue.press!;
      if (!skip || !cue[skip]) {
        const [down, up] = chordEvents(parseChord(key));
        if (!cue.up) await page.send('Input.dispatchKeyEvent', down);
        if (!cue.down) await page.send('Input.dispatchKeyEvent', up);
      }
      await draw(ms);
      last = ms;
      if (cue.press && !ping) {
        last += 400;
        await draw(last);
        ping = await snapshot();
      }
    }
    await draw(start + 6000);
    return { first, ping, end: await snapshot() };
  }

  const movie = await replay();
  const dense = await replay(undefined, true);
  assert.ok(movie.first === dense.first && movie.ping === dense.ping && movie.end === dense.end);
  assert.ok(movie.first !== movie.end, 'the scene moves');
  assert.ok(movie.end !== (await replay('down')).end, 'boost changes distance');
  assert.ok(movie.end !== (await replay('up')).end, 'releasing the arrow slows the submarine');
  assert.ok(movie.ping !== (await replay('press')).ping, 'sonar changes the reef');
});
