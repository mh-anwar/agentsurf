import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advanceSource, clockSource, seekSource } from '../src/capture/clock.ts';
import { findBrowser, launch } from '../src/engines/chrome/launch.ts';

test('capture clock delivers animation events and advances child documents', { skip: !findBrowser() }, async t => {
  const browser = await launch({ noSandbox: false });
  t.after(() => browser.close());
  const { cdp } = browser;
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = cdp.session(sessionId);
  await page.send('Page.enable');
  await page.send('Animation.enable');
  await page.send('Animation.setPlaybackRate', { playbackRate: 0 });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: clockSource(12) });

  async function load(html: string) {
    const loaded = page.once('Page.loadEventFired', { timeoutMs: 5000 });
    await page.send('Page.navigate', { url: 'data:text/html,' + encodeURIComponent(html) });
    await loaded;
  }
  async function evaluate(expression: string) {
    const { result, exceptionDetails } = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  await t.test('settles the original finished promise and fires finish exactly once before frame callbacks', async () => {
    await load(`<div id="box"></div><script>
      window.events = [];
      const move = box.animate([{opacity: 0}, {opacity: 1}], {duration: 250, fill: 'forwards'});
      move.finished.then(() => events.push(['promise', performance.now()]));
      move.onfinish = e => events.push([e.type, performance.now(), e.currentTime]);
      requestAnimationFrame(function draw(ms) {
        if (ms < 250) requestAnimationFrame(draw);
        else events.push(['frame', ms, move.playState]);
      });
    </script>`);
    await evaluate(advanceSource(0));
    await evaluate(advanceSource(249));
    assert.deepEqual(await evaluate('events'), []);
    await evaluate(advanceSource(250));
    const expected = [['promise', 250], ['finish', 250, 250], ['frame', 250, 'finished']];
    assert.deepEqual(await evaluate('events'), expected);
    await evaluate(advanceSource(500));
    assert.deepEqual(await evaluate('events'), expected);
    assert.equal(await evaluate('move.currentTime'), 250);
  });

  await t.test('freezes CSS before the first step and delivers animationend without screenshots', async () => {
    await load(`<style>
      @keyframes fade { from { opacity: 0 } to { opacity: 1 } }
      #box { animation: fade 400ms linear }
    </style><div id="box"></div><script>
      window.events = [];
      box.addEventListener('animationend', e => events.push([e.animationName, performance.now()]));
    </script>`);
    // Simulate a page held up by a slow resource before the first evaluation.
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.equal(await evaluate('getComputedStyle(box).opacity'), '0');
    for (let ms = 0; ms < 400; ms += 20) await evaluate(advanceSource(ms));
    assert.deepEqual(await evaluate('events'), []);
    await evaluate(advanceSource(400));
    assert.deepEqual(await evaluate('events'), [['fade', 400]]);
    await evaluate(advanceSource(420));
    assert.deepEqual(await evaluate('events'), [['fade', 400]]);
  });

  await t.test('dispatches delayed CSS starts and iterations at the same steps with and without screenshots', async () => {
    for (const screenshots of [false, true]) {
      await load(`<style>
        @keyframes fade { from { opacity: 0 } to { opacity: 1 } }
        div { animation: fade 125ms linear 125ms 2 both }
      </style><div></div><script>
        window.events = [];
        for (const name of ['animationstart', 'animationiteration', 'animationend']) {
          addEventListener(name, () => events.push([name, performance.now()]));
        }
      </script>`);
      for (const ms of [0, 125, 250, 375]) {
        await evaluate(advanceSource(ms));
        if (screenshots) await page.send('Page.captureScreenshot');
      }
      assert.deepEqual(await evaluate('events'), [['animationstart', 125], ['animationiteration', 250], ['animationend', 375]]);
    }
  });

  await t.test('shares timer order and frame timestamps across documents and drops removed frames', async () => {
    await load(`<script>
      window.events = [];
      setTimeout(() => events.push(['outer', performance.now(), frames[0].performance.now()]), 20);
    </script><iframe srcdoc="<div id='box'></div><script>
      const fade = box.animate([{opacity: 0}, {opacity: 1}], {duration: 25});
      fade.onfinish = () => parent.events.push(['finish', performance.now()]);
      setTimeout(() => {
        parent.events.push(['child', performance.now(), parent.performance.now()]);
        parent.setTimeout(() => parent.events.push(['nested', performance.now()]), 2);
      }, 10);
      requestAnimationFrame(function draw(ms) {
        parent.events.push(['frame', this === window, ms, parent.performance.now()]);
        requestAnimationFrame(draw);
      });
      setTimeout(() => parent.events.push('stale'), 30);
    </script>"></iframe>`);
    await evaluate(seekSource(20));
    const timers = [['child', 10, 10], ['nested', 12], ['outer', 20, 20]];
    assert.deepEqual(await evaluate('events'), timers);
    await evaluate(advanceSource(25));
    const expected = [...timers, ['finish', 25], ['frame', true, 25, 25]];
    assert.deepEqual(await evaluate('events'), expected);
    await evaluate('document.querySelector("iframe").remove()');
    await evaluate(advanceSource(50));
    assert.deepEqual(await evaluate('events'), expected);
  });
});
