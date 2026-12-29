import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clockSource } from '../src/capture/clock.ts';
import { openCapturePage } from '../src/capture/page.ts';
import { chordEvents, parseChord } from '../src/engines/chrome/keys.ts';
import { findBrowser } from '../src/engines/chrome/launch.ts';
import { serve } from './ghost.helpers.ts';

test('explicit Shift and shifted symbols name the same physical US keys', () => {
  const plain = "1234567890-=[]\\;',./`";
  const shifted = '!@#$%^&*()_+{}|:"<>?~';
  assert.equal(plain.length, shifted.length);
  for (let i = 0; i < plain.length; i++) {
    const base = parseChord(plain[i]);
    const chord = parseChord('Shift+' + plain[i]);
    assert.equal(base.key.text, plain[i]);
    assert.equal(chord.key.text, shifted[i]);
    assert.equal(chord.key.code, base.key.code);
    assert.equal(chord.key.keyCode, base.key.keyCode);
    assert.deepEqual(chord, parseChord(shifted[i]));
    assert.deepEqual(chord, parseChord('Shift+' + shifted[i]));
  }
  assert.deepEqual(parseChord('Shift+a'), parseChord('A'));
  assert.equal(parseChord('Shift+Enter').key.key, 'Enter');
  assert.equal(parseChord('Shift+Tab').key.key, 'Tab');
  assert.equal(parseChord('Shift+é').key.key, 'é');
  const shortcut = chordEvents(parseChord('Control+Shift+/'))[2];
  assert.equal(shortcut.key, '?');
  assert.equal(shortcut.type, 'rawKeyDown');
  assert.equal(shortcut.text, undefined);
});

test('capture types shifted digits and punctuation until Shift is released', { skip: !findBrowser() }, async t => {
  const site = await serve({ '/': `<input id="field"><script>
    field.focus();
    window.events = [];
    field.onkeydown = e => events.push([e.key, e.code, e.shiftKey]);
  </script>` });
  t.after(site.close);
  const page = await openCapturePage({ url: site.url, width: 640, height: 360, preload: clockSource(1) });
  t.after(() => page.close());
  const tap = async (key: string) => {
    await page.key(key, true);
    await page.key(key, false);
  };
  await page.key('Shift', true);
  for (const key of ['1', '/', 'a']) await tap(key);
  await page.key('Shift', false);
  for (const key of ['1', '/']) await tap(key);
  assert.equal(await page.evaluate('field.value'), '!?A1/');
  assert.deepEqual(await page.evaluate('events'), [
    ['Shift', 'ShiftLeft', true], ['!', 'Digit1', true], ['?', 'Slash', true],
    ['A', 'KeyA', true], ['1', 'Digit1', false], ['/', 'Slash', false],
  ]);
});
