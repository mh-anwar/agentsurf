import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTimeline, settings, stillFrame } from '../src/capture/timeline.ts';

const defaults = settings({});

test('captures sample frame zero and round up to a whole number of frames', () => {
  assert.deepEqual(defaults, { width: 1280, height: 720, seed: 1, frames: 144, fps: 24 });
  assert.equal(settings({ duration: '1.01', fps: '25' }).frames, 26);
  assert.equal(settings({ duration: '1.1', fps: '50' }).frames, 55);
  assert.equal(settings({ duration: '300', fps: '60' }).frames, 18000);
  assert.equal(settings({ duration: '0.0001' }).frames, 1);
  assert.equal(stillFrame('0.999', defaults), 23);
  assert.equal(stillFrame('1', defaults), 24);
  assert.throws(() => stillFrame('6', defaults), /inside/);
  assert.throws(() => stillFrame('-0.001', defaults), /inside/);
});

test('capture bounds include portrait frames and reject ambiguous settings', () => {
  assert.equal(settings({ size: '2160x3840', seed: '0' }).seed, 0);
  for (const size of ['0x2', '5x10', '1920x1081', '16 x 9', '3840x3840', '4096x2']) {
    assert.throws(() => settings({ size }), /--size/);
  }
  for (const fps of ['0', 'Infinity', '61', '24.5']) assert.throws(() => settings({ fps }), /--fps/);
  for (const duration of ['0', '-1', '301', '1s']) assert.throws(() => settings({ duration }), /--duration/);
  for (const seed of ['-1', '3.14', '4294967296']) assert.throws(() => settings({ seed }), /--seed/);
});

test('held keys can overlap, aliases release a key and events at the same time stay ordered', () => {
  const list = parseTimeline([
    { at: 0, down: 'Shift' }, { at: 0, down: 'Right' },
    { at: 0.5, press: 'z' }, { at: 0.5, click: [15, 8] },
    { at: 0.8, up: 'ArrowRight' }, { at: 143 / 24, up: 'Shift' },
  ], defaults);
  assert.deepEqual(list.map(x => x.action), ['down', 'down', 'press', 'click', 'up', 'up']);
  assert.deepEqual(list[3], { at: 0.5, action: 'click', x: 15, y: 8 });
  // Holding a key through the end needs no release in the disposable page.
  assert.equal(parseTimeline([{ at: 0, down: 'a' }], defaults).length, 1);
});

test('every invalid event is identified by position before any page is opened', () => {
  const first = { at: 1, down: 'Space' };
  assert.throws(() => parseTimeline({}, defaults), /array/);
  assert.throws(() => parseTimeline(new Array(10_001), defaults), /10000/);
  for (const event of [
    null, [], { down: 'a' }, { at: '2', up: 'Space' }, { at: Infinity, press: 'a' },
    { at: 0, up: 'Space' }, { at: 5.99, click: [0, 0] }, { at: 2, click: [-1, 0] },
    { at: 2, click: [1280, 0] }, { at: 2, click: [0, 720] }, { at: 2, click: [1, null] },
    { at: 2, press: 'A', down: 'b' }, { at: 2, press: 'a', extra: 4 },
    { at: 2, down: 'Spacebar' }, { at: 2, press: 'Space' }, { at: 2, up: 'a' },
    { at: 2, press: 'Ctrl+x' }, { at: 2, press: 'unknown' }, { at: 2, press: 'constructor' },
  ]) {
    assert.throws(() => parseTimeline([first, event], defaults), /Timeline event 2:/, JSON.stringify(event));
  }
});
