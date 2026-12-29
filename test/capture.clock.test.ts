import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { advanceSource, clockSource, seekSource } from '../src/capture/clock.ts';
import { CdpSession } from '../src/engines/chrome/cdp.ts';
import { findBrowser, launch } from '../src/engines/chrome/launch.ts';

test('capture clock validates numbers before constructing scripts', () => {
  for (const value of [Infinity, NaN, -Infinity]) assert.throws(() => clockSource(value), RangeError);
  for (const value of [Infinity, NaN, -1]) {
    assert.throws(() => advanceSource(value), RangeError);
    assert.throws(() => seekSource(value), RangeError);
  }
});

test('capture clock drives a sandboxed Chrome page before its first script', { skip: !findBrowser() }, async t => {
  const browser = await launch({ noSandbox: false });
  t.after(() => browser.close());
  const { cdp } = browser;
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = new CdpSession(cdp, sessionId);
  await page.send('Page.enable');
  async function evaluate(expression: string) {
    const { result, exceptionDetails } = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  async function load(html: string, source = clockSource(12)) {
    const { identifier } = await page.send('Page.addScriptToEvaluateOnNewDocument', { source });
    const loaded = page.once('Page.loadEventFired');
    await page.send('Page.navigate', { url: 'data:text/html,' + encodeURIComponent(html) });
    await loaded;
    await page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  }

  await t.test('replays identical dates, fractional times and seeds with minified code too', async () => {
    const html = `<script>
      window.start = [performance.now(), Date.now() - performance.timeOrigin,
        Date() === new Date().toString(), Number(new Date(0)), new Date() instanceof Date,
        new (class extends Date {})().constructor !== Date, Date.UTC(1970, 0, 1)];
      window.draws = [Math.random(), Math.random(), Math.random()];
    </script>`;
    await load(html);
    assert.deepEqual(await evaluate('start'), [0, 0, true, 0, true, true, 0]);
    const draws = await evaluate('draws');
    assert.ok(draws.every((n: number) => n >= 0 && n < 1));
    assert.equal(new Set(draws).size, 3);
    await evaluate(advanceSource(10.25));
    assert.deepEqual(await evaluate('[performance.now(), Date.now() - performance.timeOrigin, +new Date() - performance.timeOrigin]'), [10.25, 10, 10]);

    const file = readFileSync(new URL('../src/capture/clock.ts', import.meta.url), 'utf8');
    const { code } = transformSync(file, { loader: 'ts', format: 'esm', target: 'node22', minify: true });
    const built = await import('data:text/javascript,' + encodeURIComponent(code));
    await load(html, built.clockSource(12));
    assert.deepEqual(await evaluate('draws'), draws);
    await evaluate(built.advanceSource(5));
    assert.equal(await evaluate('performance.now()'), 5);
    await load(html, clockSource(13));
    assert.notDeepEqual(await evaluate('draws'), draws);
  });

  await t.test('drains timers in order, including promise chains and cancellation', async () => {
    await load(`<script>
      window.events = [];
      function add(label) { events.push(label + '@' + performance.now()) }
      const loop = setInterval(function(label) {
        add(this === window ? label : 'bad receiver');
        if (performance.now() === 10) clearTimeout(loop);
      }, 5, 'interval');
      const cancelled = setTimeout(add, 6, 'cancelled');
      setTimeout(async () => {
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
        clearInterval(String(cancelled));
        setTimeout(add, 2, 'nested');
        add('promise');
        await new Promise(resolve => setTimeout(resolve, 4));
        add('resumed');
      }, 4);
      setTimeout(add, 5, 'timeout');
      setTimeout(() => requestAnimationFrame(() => add('frame')), 7);
    </script>`);
    await evaluate(seekSource(0));
    await evaluate(seekSource(12));
    assert.deepEqual(await evaluate('events'), ['promise@4', 'interval@5', 'timeout@5', 'nested@6', 'resumed@8', 'interval@10']);
    await evaluate(advanceSource(12));
    assert.equal(await evaluate('events.at(-1)'), 'frame@12');
    await assert.rejects(evaluate(seekSource(11)), /monotonic/);
  });

  await t.test('runs exactly one animation frame batch per render, including at time zero', async () => {
    await load(`<script>
      window.events = [];
      requestAnimationFrame(function first(ms) {
        events.push([ms, this === window, performance.now()]);
        requestAnimationFrame(first);
        queueMicrotask(() => cancelAnimationFrame(cancelled));
      });
      const cancelled = requestAnimationFrame(() => events.push('cancelled'));
      requestAnimationFrame(() => Promise.resolve().then(() => events.push('microtask')));
    </script>`);
    await evaluate(seekSource(0));
    assert.deepEqual(await evaluate('events'), []);
    await evaluate(advanceSource(0));
    assert.deepEqual(await evaluate('events'), [[0, true, 0], 'microtask']);
    await evaluate(advanceSource(16.5));
    assert.deepEqual(await evaluate('events'), [[0, true, 0], 'microtask', [16.5, true, 16.5]]);
  });

  await t.test('retains simulated input times between frames', async () => {
    await load(`<button>Play</button><script>
      window.events = [];
      for (const type of ['keydown', 'pointerdown', 'click']) {
        addEventListener(type, e => events.push([e, performance.now(), document.timeline.currentTime]));
      }
    </script>`);
    await evaluate(seekSource(33.5));
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA' });
    await evaluate(seekSource(46));
    for (const type of ['mousePressed', 'mouseReleased']) {
      await page.send('Input.dispatchMouseEvent', { type, x: 15, y: 15, button: 'left', clickCount: 1 });
    }
    await evaluate(advanceSource(50));
    assert.deepEqual(await evaluate('events.map(([e, now, timeline]) => [e.type, e.timeStamp, now, timeline])'),
      [['keydown', 33.5, 33.5, 33.5], ['pointerdown', 46, 46, 46], ['click', 46, 46, 46]]);
  });

  await t.test('samples document animations at simulation time and preserves authored pauses', async () => {
    await load(`<style>
      @keyframes fade { from { opacity: 0 } to { opacity: 1 } }
      div { animation: fade 1s linear both }
      #paused { animation-play-state: paused }
    </style><div id="moving"></div><div id="paused"></div>`);
    const opacity = '[moving,paused].map(el => Number(getComputedStyle(el).opacity))';
    await evaluate(advanceSource(0));
    assert.deepEqual(await evaluate(opacity), [0, 0]);
    await evaluate(advanceSource(250));
    assert.deepEqual(await evaluate(opacity), [0.25, 0]);
    await evaluate(advanceSource(1000));
    assert.deepEqual(await evaluate(opacity), [1, 0]);
  });

  await t.test('replays a canvas game with identical pixels at every sampled frame', async () => {
    async function replay() {
      await load(`<canvas width="80" height="40"></canvas><script>
        const ctx = document.querySelector('canvas').getContext('2d');
        let y = 0;
        addEventListener('keydown', e => { y = Math.floor(e.timeStamp / 2) });
        setInterval(() => { y++ }, 10);
        requestAnimationFrame(function draw(ms) {
          ctx.clearRect(0, 0, 80, 40);
          ctx.fillStyle = Math.random() < 0.5 ? 'orange' : 'indigo';
          ctx.fillRect(Math.floor(ms), y, 8, 8);
          requestAnimationFrame(draw);
        });
      </script>`);
      const pixels = [];
      for (const ms of [0, 16, 32, 48, 64]) {
        if (ms === 32) {
          await evaluate(seekSource(25));
          await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA' });
          await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA' });
        }
        await evaluate(advanceSource(ms));
        pixels.push(await evaluate('document.querySelector("canvas").toDataURL()'));
      }
      return pixels;
    }
    const first = await replay();
    assert.equal(new Set(first).size, first.length);
    assert.deepEqual(await replay(), first);
  });

  await t.test('fails fast on unbounded timer recursion and surfaces callback errors', async () => {
    await load('<script>setTimeout(function repeat() { setTimeout(repeat, 0) }, 0)</script>');
    await assert.rejects(evaluate(advanceSource(0)), /timer limit/);
    await load('<script>requestAnimationFrame(() => { throw new Error("broken frame") })</script>');
    await assert.rejects(evaluate(advanceSource(0)), /broken frame/);
    await evaluate(advanceSource(1));
  });
});
