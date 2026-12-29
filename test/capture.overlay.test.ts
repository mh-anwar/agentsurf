import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import { advanceSource, clockSource } from '../src/capture/clock.ts';
import { overlayFrame } from '../src/capture/overlay.ts';
import { openCapturePage } from '../src/capture/page.ts';
import type { Input } from '../src/capture/timeline.ts';
import { findBrowser } from '../src/engines/chrome/launch.ts';
import { serve } from './ghost.helpers.ts';

test('input cues normalize aliases and serialize only the fields needed for drawing', () => {
  const inputs: Input[] = [
    { at: 0, action: 'down', key: 'ctrl' }, { at: 0, action: 'up', key: 'Control' },
    { at: 0, action: 'down', key: 'Left' }, { at: 0, action: 'up', key: 'ArrowLeft' },
    { at: 0, action: 'press', key: 'Spacebar' }, { at: 0, action: 'click', x: 23.5, y: 12 },
  ];
  Object.assign(inputs[0], { note: 'unrelated data' });
  const source = overlayFrame(125, inputs);
  assert.doesNotMatch(source, /unrelated data/);
  const window = { __agentsurfDrawInputs: (ms: number, cues: unknown) => JSON.stringify([ms, cues]) };
  assert.deepEqual(JSON.parse(runInNewContext(source, { window })), [125, [
    ['down', 'ControlLeft', 'Ctrl'], ['up', 'ControlLeft', 'Ctrl'],
    ['down', 'ArrowLeft', '←'], ['up', 'ArrowLeft', '←'],
    ['press', 'Space', 'Space'], ['click', 23.5, 12],
  ]]);
  const punctuation = ['"', "'", '\\', '+', '<', '`', '$'];
  const escaped = overlayFrame(0, punctuation.map(key => ({ at: 0, action: 'press', key })));
  assert.ok(!escaped.includes('<'));
  assert.deepEqual(JSON.parse(runInNewContext(escaped, { window }))[1].map((cue: string[]) => cue[2]), punctuation);
  assert.throws(() => overlayFrame(NaN, []), RangeError);
});

test('the bundled input overlay is deterministic and click-through in sandboxed Chrome', { skip: !findBrowser() }, async t => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../src/capture/overlay.ts', import.meta.url))],
    format: 'esm', platform: 'node', target: 'node22', write: false, bundle: true, minify: true,
  });
  const overlay = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text));
  const site = await serve({ '/': `<!doctype html><style>
    body { margin:0 }
    button { position:fixed; inset:0; border:0; outline:none; background:#f4f3ea }
    html>div, canvas { display:none!important; pointer-events:auto!important; opacity:0!important }
  </style><button id="pad">Play</button><script>
    window.clicks = 0;
    pad.onclick = () => clicks++;
  </script>` });
  t.after(site.close);
  const page = await openCapturePage({ url: site.url, width: 640, height: 360, preload: clockSource(1) });
  t.after(() => page.close());
  const plain = await page.frame();
  await page.evaluate(overlay.overlaySource());
  async function frame(ms: number, inputs: Input[] = []) {
    await page.evaluate(advanceSource(ms));
    await page.evaluate(overlay.overlayFrame(ms, inputs));
    return page.frame();
  }

  // Real page input alone should never appear. Only the timeline drives the overlay.
  await page.key('s', true);
  await page.key('s', false);
  assert.ok(plain.equals(await frame(0)));
  const held = await frame(10, [{ at: 0.01, action: 'down', key: 'Right' }]);
  assert.ok(!held.equals(plain));
  assert.equal(await page.evaluate('document.querySelector("canvas") === null && document.documentElement.lastElementChild.shadowRoot === null'), true);
  assert.equal(await page.evaluate('document.elementFromPoint(320, 328).id'), 'pad');
  await page.click(320, 328);
  assert.equal(await page.evaluate('clicks'), 1);
  assert.ok(held.equals(await frame(700)));
  const released = await frame(710, [{ at: 0.71, action: 'up', key: 'ArrowRight' }]);
  assert.ok(!released.equals(held));
  assert.ok(!released.equals(await frame(800)));
  assert.ok(plain.equals(await frame(900)));

  const click: Input = { at: 1, action: 'click', x: 108, y: 88 };
  const ring = await frame(1000, [click]);
  assert.ok(!ring.equals(plain));
  const expanding = await frame(1250);
  assert.ok(!expanding.equals(plain) && !expanding.equals(ring));
  assert.ok(plain.equals(await frame(1520)));
  assert.ok(ring.equals(await frame(1600, [{ ...click, at: 1.6 }])));
  assert.ok(plain.equals(await frame(2150)));

  // A short tap between two low-fps samples must still be visible.
  const tap = await frame(3000, [{ at: 2.2, action: 'press', key: 'Space' }]);
  assert.ok(!tap.equals(plain));
  assert.ok(tap.equals(await frame(3200)));
  const fading = await frame(3360);
  assert.ok(!fading.equals(plain) && !fading.equals(tap));
  assert.ok(plain.equals(await frame(3440)));
});
