import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { openEncoder, probeEncoder } from '../src/capture/encoder.ts';

const options = { fps: 12, width: 64, height: 48 };
const bin = process.env.AGENTSURF_FFMPEG || 'ffmpeg';
const supported = (await probeEncoder()).available;
const inspect = spawnSync('ffprobe', ['-version'], { stdio: 'ignore', timeout: 5000 }).status === 0;

function output(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'capture test '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'my clip & preview.mp4');
}

function override(t: TestContext, file: string) {
  const old = process.env.AGENTSURF_FFMPEG;
  process.env.AGENTSURF_FFMPEG = file;
  t.after(() => {
    if (old === undefined) delete process.env.AGENTSURF_FFMPEG;
    else process.env.AGENTSURF_FFMPEG = old;
  });
}

function jpeg(color: string) {
  return execFileSync(bin, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=' + color + ':s=64x48',
    '-frames:v', '1', '-c:v', 'mjpeg', '-threads', '1', '-f', 'image2pipe', 'pipe:1'], { timeout: 5000 });
}

test('the optional MP4 encoder reports a missing binary without starting the capture', async t => {
  const out = output(t);
  override(t, join(dirname(out), 'no such encoder'));
  const result = await probeEncoder();
  assert.equal(result.available, false);
  assert.match(result.hint!, /FFmpeg.*AGENTSURF_FFMPEG/);
  await assert.rejects(openEncoder({ ...options, out }), /AGENTSURF_FFMPEG/);
  assert.deepEqual(readdirSync(dirname(out)), []);
});

test('invalid dimensions, output and cancellation are checked before starting a process', async t => {
  const out = output(t);
  await assert.rejects(openEncoder({ ...options, out, height: 47 }), /even/);
  await assert.rejects(openEncoder({ ...options, out, fps: 0 }), /frame rate/);
  await assert.rejects(openEncoder({ ...options, out: out + '.gif' }), /mp4/);
  await assert.rejects(openEncoder({ ...options, out, signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.deepEqual(readdirSync(dirname(out)), []);
});

test('outputs never replace an existing file or a dangling link', async t => {
  const out = output(t);
  writeFileSync(out, 'existing file');
  await assert.rejects(openEncoder({ ...options, out }), /already exists/);
  assert.equal(readFileSync(out, 'utf8'), 'existing file');
  if (process.platform !== 'win32') {
    const alias = out + '.mp4';
    symlinkSync(out + '.missing', alias);
    await assert.rejects(openEncoder({ ...options, out: alias }), /already exists/);
    assert.equal(existsSync(out + '.missing'), false);
  }
});

test('one JPEG per frame produces a seekable silent H.264 MP4 on the exact clock', { skip: !supported || !inspect }, async t => {
  const out = join(dirname(output(t)), 'new folder', 'two colours.mp4');
  const encoder = await openEncoder({ ...options, out });
  t.after(encoder.abort);
  const red = jpeg('red');
  const blue = jpeg('blue');
  for (let i = 0; i < 18; i++) {
    await encoder.write(i < 9 ? red : blue);
    assert.equal(existsSync(out), false);
  }
  const result = await encoder.finish();
  assert.equal(result.path, out);
  assert.equal(result.bytes, statSync(out).size);
  assert.deepEqual(readdirSync(dirname(out)), [basename(out)]);
  const bytes = readFileSync(out);
  assert.ok(bytes.indexOf('moov') > 0 && bytes.indexOf('moov') < bytes.indexOf('mdat'), 'fast start');
  const meta = JSON.parse(execFileSync('ffprobe', ['-loglevel', 'error', '-of', 'json', '-show_streams', '-show_frames', out], { encoding: 'utf8', timeout: 5000 }));
  assert.equal(meta.streams.length, 1);
  const [stream] = meta.streams;
  assert.equal(stream.codec_name, 'h264');
  assert.equal(stream.pix_fmt, 'yuv420p');
  assert.equal(stream.width, options.width);
  assert.equal(stream.height, options.height);
  assert.equal(stream.avg_frame_rate, '12/1');
  assert.equal(Number(stream.duration), 1.5);
  assert.equal(meta.frames.length, 18);
  const rgb = execFileSync(bin, ['-loglevel', 'error', '-threads', '1', '-i', out, '-filter_threads', '1',
    '-pix_fmt', 'rgb24', '-threads', '1', '-f', 'rawvideo', 'pipe:1'], { timeout: 5000 });
  const stride = options.width * options.height * 3;
  assert.equal(rgb.length, meta.frames.length * stride);
  for (const [i, frame] of meta.frames.entries()) {
    assert.ok(Math.abs(Number(frame.pts_time) - i / options.fps) < 1e-6);
    const pixel = rgb.subarray(i * stride, i * stride + 3);
    assert.ok(pixel[i < 9 ? 0 : 2] > 220 && pixel[i < 9 ? 2 : 0] < 30, `frame ${i} had RGB ${[...pixel]}`);
  }
  await assert.rejects(encoder.write(red), /finished/);
  await assert.rejects(encoder.finish(), /finished/);
  await encoder.abort();
  assert.equal(statSync(out).size, result.bytes);
});

test('a competing writer wins without a partial output or leftover working files', { skip: !supported }, async t => {
  const out = output(t);
  const encoder = await openEncoder({ ...options, out });
  t.after(encoder.abort);
  await encoder.write(jpeg('blue'));
  writeFileSync(out, 'external');
  await assert.rejects(encoder.finish(), /already exists/);
  assert.equal(readFileSync(out, 'utf8'), 'external');
  assert.deepEqual(readdirSync(dirname(out)), [basename(out)]);
});

test('invalid frames, empty streams and abort release the encoder and discard partial output', { skip: !supported }, async t => {
  const out = output(t);
  const frame = jpeg('red');
  for (const action of ['empty', 'invalid', 'abort', 'signal']) {
    const controller = new AbortController();
    const encoder = await openEncoder({ ...options, out, signal: controller.signal });
    t.after(encoder.abort);
    if (action === 'empty') await assert.rejects(encoder.finish(), /without frames/);
    else {
      await encoder.write(frame);
      if (action === 'invalid') await assert.rejects(encoder.write(frame.subarray(0, -2)), /Frame 2.*JPEG/);
      if (action === 'abort') await encoder.abort();
      if (action === 'signal') controller.abort();
      await assert.rejects(encoder.finish(), /cancelled|Frame 2/);
    }
    await encoder.abort();
    assert.deepEqual(readdirSync(dirname(out)), []);
  }
});

test('an encoder with no H.264 support is identified before recording', { skip: process.platform === 'win32' }, async t => {
  const out = output(t);
  const tool = join(dirname(out), 'fake ffmpeg');
  writeFileSync(tool, "#!/usr/bin/env node\nconsole.log(' V....D libx264rgb RGB only');\n", { mode: 0o700 });
  override(t, tool);
  assert.match((await probeEncoder()).hint!, /lacks libx264/);
  await assert.rejects(openEncoder({ ...options, out }), /lacks libx264/);
  assert.deepEqual(readdirSync(dirname(out)), [basename(tool)]);
});

test('an encoder disappearing after the probe releases its working directory', { skip: process.platform === 'win32' }, async t => {
  const out = output(t);
  const tool = join(dirname(out), 'fake ffmpeg');
  writeFileSync(tool, `#!/usr/bin/env node
require('node:fs').unlinkSync(__filename);
console.log(' V....D libx264 H.264');
`, { mode: 0o700 });
  override(t, tool);
  await assert.rejects(openEncoder({ ...options, out }), /Could not start FFmpeg/);
  assert.deepEqual(readdirSync(dirname(out)), []);
});

test('an encoder exiting with an error cannot publish its partial file', { skip: process.platform === 'win32' || !supported }, async t => {
  const out = output(t);
  const tool = join(dirname(out), 'fake ffmpeg');
  writeFileSync(tool, `#!/usr/bin/env node
if (process.argv.includes('-encoders')) console.log(' V....D libx264 H.264');
else {
  require('node:fs').writeFileSync(process.argv.at(-1), 'partial');
  process.stdin.resume();
  process.stdin.on('end', () => {
    process.stderr.write('x'.repeat(5000) + 'encoder fault');
    process.exitCode = 1;
  });
}
`, { mode: 0o700 });
  override(t, tool);
  const encoder = await openEncoder({ ...options, out });
  t.after(encoder.abort);
  await encoder.write(jpeg('blue'));
  await assert.rejects(encoder.finish(), (error: Error) => /encoder fault/.test(error.message) && error.message.length < 1800);
  assert.deepEqual(readdirSync(dirname(out)), [basename(tool)]);
});

test('a stalled encoder takes only one frame and cancellation interrupts the pending write', { skip: process.platform === 'win32' || !supported, timeout: 12_000 }, async t => {
  const out = output(t);
  const tool = join(dirname(out), 'fake ffmpeg');
  writeFileSync(tool, `#!/usr/bin/env node
if (process.argv.includes('-encoders')) console.log(' V....D libx264 H.264');
else setInterval(() => {}, 1000); // Never read stdin.
`, { mode: 0o700 });
  override(t, tool);
  const controller = new AbortController();
  const encoder = await openEncoder({ ...options, out, signal: controller.signal });
  t.after(encoder.abort);
  const frame = jpeg('red');
  // Pad with JPEG comment segments, enough to fill the pipe even on a busy machine.
  const comment = Buffer.alloc(65537);
  comment.writeUInt32BE(0xfffeffff);
  const large = Buffer.concat([frame.subarray(0, 2), ...Array(48).fill(comment), frame.subarray(2)]);
  const pending = encoder.write(large);
  await assert.rejects(encoder.write(frame), /previous frame/);
  await assert.rejects(encoder.finish(), /previous frame/);
  controller.abort();
  await assert.rejects(pending, /cancelled/);
  await encoder.abort();
  assert.deepEqual(readdirSync(dirname(out)), [basename(tool)]);
});
