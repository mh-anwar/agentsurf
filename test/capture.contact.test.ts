import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { test, type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { createContact } from '../src/capture/contact.ts';

type Options = Parameters<typeof createContact>[0];

function setup(t: TestContext): Options {
  const dir = mkdtempSync(join(tmpdir(), 'private capture '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return {
    path: join(dir, 'review.html'), video: join(dir, 'ride #1 & 2.mp4'),
    frames: 24, fps: 6, width: 640, height: 480, seed: 42, inputs: [],
  };
}

// The encoder validates JPEGs. Give each frame a distinct binary payload here to check sampling.
const payload = (i: number) => Buffer.from([0xff, 0xd8, i >> 8, i & 255, 0xff, 0xd9]);
function fill(options: Options) {
  const report = createContact(options);
  for (let i = 0; i < options.frames; i++) report.sample(i, payload(i));
  return report;
}

async function read(t: TestContext, options: Options) {
  const path = await fill(options).save();
  assert.equal(path, options.path);
  const html = readFileSync(path, 'utf8');
  const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'file:///synthetic/review.html' });
  t.after(() => dom.window.close());
  return { html, doc: dom.window.document };
}

test('a portable contact sheet samples a long capture evenly, including both endpoints', async t => {
  const options = setup(t);
  options.frames = 18000;
  options.fps = 60;
  options.path = join(dirname(options.path), 'nested', 'sheet.html');
  const { html, doc } = await read(t, options);
  const tiles = [...doc.querySelectorAll<HTMLImageElement>('.tile img')];
  assert.equal(tiles.length, 12);
  assert.equal(html.match(/data:image\/jpeg;base64,/g)?.length, 12, 'no second copy for the viewer');
  for (const [i, tile] of tiles.entries()) {
    const frame = Math.round(17999 * i / 11);
    assert.equal(tile.src, 'data:image/jpeg;base64,' + payload(frame).toString('base64'));
    assert.ok(tile.alt.startsWith('Frame ' + frame + ' at '));
  }
  assert.match(tiles.at(-1)!.alt, /04:59\.983/);
  assert.equal(doc.querySelector('#video'), null);
  assert.ok(!html.includes(basename(options.video)) && !html.includes(dirname(options.video)));
  assert.match(doc.querySelector('header')!.textContent!, /640 × 480 · 60 fps · 18000 frames · Seed 42/);
  assert.deepEqual(readdirSync(dirname(options.path)), [basename(options.path)]);
});

test('timeline markers, scrubber, tiles and buttons keep a local MP4 seek link in sync', async t => {
  const options = setup(t);
  options.video = relative(process.cwd(), options.video);
  options.inputs = [
    { at: 1, action: 'down', key: 'ArrowRight' },
    { at: 1.001, action: 'press', key: 'Space' },
    { at: 1.125, action: 'up', key: 'ArrowRight' },
    { at: 3.8, action: 'click', x: 100, y: 80 },
  ];
  const { doc } = await read(t, options);
  const scrub = doc.querySelector<HTMLInputElement>('#scrub')!;
  const prev = doc.querySelector<HTMLButtonElement>('#prev')!;
  const next = doc.querySelector<HTMLButtonElement>('#next')!;
  const position = () => doc.querySelector('#position')!.textContent;
  const video = () => doc.querySelector('#video')!.getAttribute('href');
  const events = [...doc.querySelectorAll<HTMLAnchorElement>('.event')];
  assert.equal(video(), './ride%20%231%20%26%202.mp4#t=0');
  assert.equal(prev.disabled, true);
  assert.equal(events.length, 4);
  events[0].click();
  assert.equal(position(), 'Frame 6 at 00:01.000');
  assert.equal(video(), './ride%20%231%20%26%202.mp4#t=1');
  events[1].click();
  assert.equal(position(), 'Frame 8 at 00:01.333');
  assert.equal(doc.querySelectorAll('.event.active').length, 2);
  assert.equal(doc.querySelectorAll('.dot').length, 3);
  events[3].click();
  assert.equal(position(), 'Frame 23 at 00:03.833');
  assert.equal(next.disabled, true);
  prev.click();
  assert.equal(scrub.value, '10');
  next.click();
  assert.equal(scrub.value, '11');
  scrub.value = '2';
  scrub.dispatchEvent(new doc.defaultView!.Event('input'));
  assert.equal(position(), 'Frame 4 at 00:00.667');
  assert.equal(scrub.getAttribute('aria-valuetext'), position());
  const current = doc.querySelector<HTMLImageElement>('.tile[aria-current=true] img')!;
  assert.equal(doc.querySelector<HTMLImageElement>('#preview')!.src, current.src);
  doc.querySelector<HTMLAnchorElement>('.tile')!.click();
  assert.equal(position(), 'Frame 0 at 00:00.000');
});

test('a single frame is displayed once with navigation disabled and no invented inputs', async t => {
  const { doc } = await read(t, { ...setup(t), frames: 1 });
  assert.equal(doc.querySelectorAll('.tile').length, 1);
  assert.equal(doc.querySelectorAll('.controls :disabled').length, 3);
  assert.equal(doc.querySelector('#position')!.textContent, 'Frame 0 at 00:00.000');
  assert.match(doc.querySelector('aside')!.textContent!, /No inputs/);
});

test('report data cannot introduce HTML, executable links, typed keys or local directories', async t => {
  const options = setup(t);
  options.video = join(dirname(options.path), 'javascript:alert(42).mp4');
  options.inputs = [
    { at: 0, action: 'press', key: '<img id="sensitive">' },
    { at: 0, action: 'click', x: 335.123456, y: 216.456789 },
  ];
  const { html, doc } = await read(t, options);
  assert.ok(!html.includes(dirname(options.path)));
  assert.doesNotMatch(html, /sensitive|alert\(42\)|335\.123456|216\.456789/);
  assert.equal(doc.querySelector('#video'), null);
  assert.ok([...doc.querySelectorAll('a')].every(a => a.getAttribute('href')!.startsWith('#s')));
  const policy = doc.querySelector('meta[http-equiv]')!.getAttribute('content')!;
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /img-src data:/);
  for (const tag of ['style', 'script']) {
    const digest = createHash('sha256').update(doc.querySelector(tag)!.textContent!).digest('base64');
    assert.ok(policy.includes(`${tag}-src 'sha256-${digest}'`));
  }
});

test('dense timelines are grouped into bounded markup', async t => {
  const options = setup(t);
  options.frames = 10000;
  options.fps = 60;
  options.inputs = Array.from({ length: 10000 }, (_, i) => ({ at: i / 60, action: 'press', key: 'A' }));
  const { doc } = await read(t, options);
  assert.equal(doc.querySelectorAll('.event').length, 12);
  assert.equal(doc.querySelector('.counter')!.textContent, '10000');
  assert.match(doc.querySelector('aside')!.textContent!, /Grouped by sample/);
});

test('incomplete captures and competing files or symlinks never leave a partial report', async t => {
  const options = setup(t);
  assert.throws(() => createContact({ ...options, path: options.video }), /\.html/);
  const incomplete = createContact(options);
  incomplete.sample(0, payload(0));
  await assert.rejects(incomplete.save(), /missing samples/);
  assert.deepEqual(readdirSync(dirname(options.path)), []);
  const complete = fill(options);
  writeFileSync(options.path, 'already here');
  await assert.rejects(complete.save(), /already exists/);
  assert.throws(() => createContact(options), /already exists/);
  assert.equal(readFileSync(options.path, 'utf8'), 'already here');
  assert.deepEqual(readdirSync(dirname(options.path)), [basename(options.path)]);
  if (process.platform !== 'win32') {
    const path = options.path + '.html';
    symlinkSync(options.path + '.missing', path);
    assert.throws(() => createContact({ ...options, path }), /already exists/);
  }
});
