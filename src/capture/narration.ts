// The voice track is an explicit local file. Never let FFmpeg guess a playlist or URL protocol.
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { extname, isAbsolute, resolve } from 'node:path';

export interface Narration {
  path: string;
  format: 'wav' | 'mp3';
  duration: number;
}

const rate = 48_000;
const localFile = '--narration needs a local .wav or .mp3 file';
const remote = (path: string) => /^[/\\]{2}/.test(path) || (!isAbsolute(path) && /^[a-z][a-z0-9+.-]*:/i.test(path));

function sampleCount(duration: number) {
  const samples = Math.round(duration * rate);
  if (!Number.isSafeInteger(samples) || samples < 1) throw new Error('Invalid --narration duration');
  return samples;
}

function looksLikeMp3(b: Buffer, size: number) {
  if (b.toString('latin1', 0, 3) === 'ID3') {
    // The four ID3v2 size octets each encode seven bits. Reject tags with no following audio.
    const bytes = b.subarray(6, 10);
    return b[3] >= 2 && b[3] <= 4 && bytes.every(n => n < 128) &&
      10 + bytes.reduce((n, v) => n * 128 + v, 0) < size;
  }
  // Untagged Layer III frame: sync, MPEG version, layer, bitrate and sample rate.
  return b[0] === 0xff && (b[1] & 0xe6) === 0xe2 && (b[1] & 0x18) !== 0x08 &&
    (b[2] & 0xf0) !== 0xf0 && (b[2] & 0x0c) !== 0x0c;
}

export function narrationTrack(path: string, duration: number): Narration {
  const format = extname(path).slice(1).toLowerCase();
  if ((format !== 'wav' && format !== 'mp3') || remote(path)) throw new Error(localFile);
  sampleCount(duration);
  const file = resolve(path);
  const header = Buffer.alloc(12);
  try {
    const info = statSync(file);
    if (!info.isFile() || info.size > 256 * 1024 * 1024) throw new Error('--narration needs a regular file of at most 256 MiB');
    const fd = openSync(file, 'r');
    try {
      const length = readSync(fd, header);
      const wave = info.size > 44 && header.toString('latin1', 0, 4) === 'RIFF' && header.toString('latin1', 8, 12) === 'WAVE';
      if (length < 12 || !(format === 'wav' ? wave : looksLikeMp3(header, info.size))) {
        throw new Error(`--narration does not look like a valid ${format.toUpperCase()} file`);
      }
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!code) throw error;
    throw new Error(`Cannot read --narration (${code}). Check the file path and permissions.`, { cause: error });
  }
  return { path: file, format, duration };
}

export function narrationArgs(track?: Narration): string[] {
  if (!track) return ['-an'];
  if (!isAbsolute(track.path) || remote(track.path) || !['wav', 'mp3'].includes(track.format)) throw new Error(localFile);
  const samples = sampleCount(track.duration);
  return [
    '-protocol_whitelist', 'file', '-f', track.format, '-vn', '-sn', '-dn', '-i', track.path,
    '-map', '0:v:0', '-map', '1:a:0', '-map_metadata', '-1', '-map_metadata:s', '-1', '-map_chapters', '-1',
    // Resample before counting so even low-rate WAV and gapless MP3 inputs end on the requested sample.
    '-af', `aresample=${rate},asetpts=N/SR/TB,apad=whole_len=${samples},atrim=end_sample=${samples}`,
    '-c:a', 'aac', '-ar', String(rate), '-ac', '2', '-b:a', '160k', '-movie_timescale', String(rate),
  ];
}
