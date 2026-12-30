import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { openEncoder, probeEncoder } from '../src/capture/encoder.ts';
import { narrationArgs, narrationTrack } from '../src/capture/narration.ts';

const bin = process.env.AGENTSURF_FFMPEG || 'ffmpeg';
const encoders = spawnSync(bin, ['-hide_banner', '-loglevel', 'error', '-encoders'], { encoding: 'utf8', timeout: 5000 }).stdout ?? '';
const supported = /^\s*V\S*\s+libx264\s/m.test(encoders) && /^\s*A\S*\s+aac\s/m.test(encoders);
const inspect = spawnSync('ffprobe', ['-version'], { stdio: 'ignore', timeout: 5000 }).status === 0;
const mp3 = /^\s*A\S*\s+libmp3lame\s/m.test(encoders);
const dimensions = { width: 64, height: 48 };

function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'voice track '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Untagged 16-bit mono PCM silence at 22.05 kHz exercises the resampling step.
function silence(samples: number) {
  const b = Buffer.alloc(44 + samples * 2);
  b.write('RIFF');
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(22050, 24);
  b.writeUInt32LE(44100, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(samples * 2, 40);
  return b;
}

function ffmpeg(...args: string[]) {
  return execFileSync(bin, ['-hide_banner', '-loglevel', 'error', ...args], { timeout: 10000 });
}

function frame() {
  return ffmpeg('-f', 'lavfi', '-i', 'color=c=blue:s=64x48', '-frames:v', '1', '-c:v', 'mjpeg', '-threads', '1', '-f', 'image2pipe', 'pipe:1');
}

async function encode(out: string, track: string, frames: number, fps: number, duration = frames / fps) {
  const jpeg = frame();
  const encoder = await openEncoder({ ...dimensions, out, fps, narration: narrationTrack(track, duration) });
  try {
    for (let i = 0; i < frames; i++) await encoder.write(jpeg);
    await encoder.finish();
  } finally {
    await encoder.abort();
  }
}

function verify(out: string, frames: number, fps: number) {
  const metadata = execFileSync('ffprobe', ['-loglevel', 'error', '-of', 'json', '-show_streams', '-show_format', out], { encoding: 'utf8', timeout: 5000 });
  assert.doesNotMatch(metadata, /do-not-copy|sensitive-input/);
  const { streams } = JSON.parse(metadata);
  assert.equal(streams.length, 2);
  const [video, audio] = streams;
  assert.equal(video.codec_name, 'h264');
  assert.equal(Number(video.nb_frames), frames);
  assert.equal(Number(video.start_time), 0);
  assert.ok(Math.abs(Number(video.duration) - frames / fps) < 1e-6);
  assert.equal(audio.codec_name, 'aac');
  assert.equal(Number(audio.start_time), 0);
  assert.equal(audio.time_base, '1/48000');
  assert.equal(audio.duration_ts, Math.round(frames / fps * 48000));
  assert.equal(audio.channels, 2);
}

test('narration accepts only local WAV and MP3 files and never uses automatic format detection', t => {
  const dir = folder(t);
  const path = join(dir, '-voice & memo.WAV');
  writeFileSync(path, silence(120));
  const track = narrationTrack(path, 2);
  assert.deepEqual(track, { path, format: 'wav', duration: 2 });
  assert.deepEqual(narrationArgs(), ['-an']);
  const args = narrationArgs(track);
  assert.equal(args[args.indexOf('-protocol_whitelist') + 1], 'file');
  assert.equal(args[args.indexOf('-f') + 1], 'wav');
  assert.equal(args[args.indexOf('-i') + 1], path);
  for (const file of ['https://invalid.example/file.wav', 'file:///voice.mp3', 'pipe:input.wav', '//server/voice.wav', 'play.m3u8']) {
    assert.throws(() => narrationTrack(file, 2), /local/);
  }
  assert.throws(() => narrationArgs({ ...track, path: 'https://invalid.example/input.wav' }), /local/);
  assert.throws(() => narrationTrack(join(dir, 'missing.wav'), 2), /Cannot read --narration/);
  assert.throws(() => narrationTrack(path, Infinity), /duration/);
  const folderPath = join(dir, 'folder.mp3');
  mkdirSync(folderPath);
  assert.throws(() => narrationTrack(folderPath, 1), /regular file/);
  truncateSync(path, 256 * 1024 * 1024 + 1);
  assert.throws(() => narrationTrack(path, 1), /256 MiB/);
});

test('mismatched extensions, playlists, empty files and tags without audio are rejected', t => {
  const dir = folder(t);
  const wav = join(dir, 'fake.wav');
  const mp3 = join(dir, 'fake.mp3');
  for (const [file, bytes] of [
    [wav, Buffer.alloc(0)], [wav, Buffer.from('RIFF....WAVE')], [mp3, silence(80)],
    [mp3, Buffer.from('#EXTM3U\nclip.mp3')], [mp3, Buffer.from('494433040000000000020000', 'hex')],
    [mp3, Buffer.alloc(128, 255)],
  ] as const) {
    writeFileSync(file, bytes);
    assert.throws(() => narrationTrack(file, 1), /valid (WAV|MP3)/);
  }
});

test('missing AAC is actionable for narration and does not disable silent capture', { skip: process.platform === 'win32' }, async t => {
  const dir = folder(t);
  const path = join(dir, 'voice.wav');
  const tool = join(dir, 'encoder');
  const out = join(dir, 'video.mp4');
  writeFileSync(path, silence(80));
  writeFileSync(tool, "#!/usr/bin/env node\nconsole.log(' V....D libx264 H.264\\n A..... aac_alt Alternative');\n", { mode: 0o700 });
  const old = process.env.AGENTSURF_FFMPEG;
  process.env.AGENTSURF_FFMPEG = tool;
  t.after(() => {
    if (old === undefined) delete process.env.AGENTSURF_FFMPEG;
    else process.env.AGENTSURF_FFMPEG = old;
  });
  assert.deepEqual(await probeEncoder(), { available: true });
  await assert.rejects(openEncoder({ ...dimensions, out, fps: 24, narration: narrationTrack(path, 1) }), /AAC.*--narration/);
  assert.deepEqual(readdirSync(dir).sort(), [basename(tool), basename(path)]);
});

test('silent PCM is padded or trimmed to the exact video clock, down to one frame', { skip: !supported || !inspect }, async t => {
  const dir = folder(t);
  for (const [samples, frames, fps] of [[200, 13, 24], [44100, 17, 59], [22050, 1, 60]]) {
    const track = join(dir, 'sensitive-input.wav');
    const out = join(dir, frames + '.mp4');
    writeFileSync(track, silence(samples));
    await encode(out, track, frames, fps);
    verify(out, frames, fps);
  }
});

test('a tagged silent MP3 contributes only its audio, without cover art or private tags', { skip: !supported || !inspect || !mp3 }, async t => {
  const dir = folder(t);
  const wav = join(dir, 'silence.wav');
  const art = join(dir, 'cover.jpg');
  const track = join(dir, 'sensitive-input.mp3');
  const out = join(dir, 'film.mp4');
  writeFileSync(wav, silence(44100));
  writeFileSync(art, frame());
  ffmpeg('-i', wav, '-i', art, '-map', '0:a', '-map', '1:v', '-c:a', 'libmp3lame', '-c:v', 'copy',
    '-disposition:v', 'attached_pic', '-metadata', 'title=do-not-copy', '-metadata', 'artist=do-not-copy', track);
  await encode(out, track, 11, 7);
  verify(out, 11, 7);
});

test('an untagged MP3 without a seek header can be padded to the last frame', { skip: !supported || !inspect || !mp3 }, async t => {
  const dir = folder(t);
  const wav = join(dir, 'silence.wav');
  const track = join(dir, 'untagged.mp3');
  const out = join(dir, 'film.mp4');
  writeFileSync(wav, silence(2205));
  ffmpeg('-i', wav, '-c:a', 'libmp3lame', '-id3v2_version', '0', '-write_xing', '0', track);
  await encode(out, track, 13, 24);
  verify(out, 13, 24);
});

test('corrupt narration and an interrupted timeline cannot publish partial videos', { skip: !supported }, async t => {
  const dir = folder(t);
  const path = join(dir, 'track.wav');
  const out = join(dir, 'video.mp4');
  const bad = silence(2000);
  bad.write('oops', 12);
  writeFileSync(path, bad);
  await assert.rejects(encode(out, path, 1, 24), /--narration/);
  assert.equal(existsSync(out), false);
  writeFileSync(path, silence(2000));
  await assert.rejects(encode(out, path, 1, 24, 1), /frame count/);
  assert.deepEqual(readdirSync(dir), [basename(path)]);
});
