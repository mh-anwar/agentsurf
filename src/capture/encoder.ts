// Stream one Chrome JPEG per frame. Only a complete, seekable MP4 gets a public name.
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { linkSync, lstatSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { narrationArgs, type Narration } from './narration.ts';
import { pictureInfo } from '../pictures/files.ts';

const run = promisify(execFile);
const executable = () => process.env.AGENTSURF_FFMPEG || 'ffmpeg';
const install = 'Install FFmpeg with libx264 or set AGENTSURF_FFMPEG to its executable.';
type Probe = { available: boolean; hint?: string };

async function inspect(bin: string, signal?: AbortSignal, audio = false): Promise<Probe> {
  try {
    const { stdout } = await run(bin, ['-hide_banner', '-loglevel', 'error', '-encoders'], {
      signal, timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 512 * 1024, windowsHide: true,
    });
    if (!/^\s*V\S*\s+libx264\s/m.test(stdout)) return { available: false, hint: 'This FFmpeg build lacks libx264. ' + install };
    if (audio && !/^\s*A\S*\s+aac\s/m.test(stdout)) {
      return { available: false, hint: 'This FFmpeg build lacks the AAC encoder. Install FFmpeg with AAC and libx264 or omit --narration.' };
    }
    return { available: true };
  } catch {
    signal?.throwIfAborted();
    return { available: false, hint: 'Could not run FFmpeg. ' + install };
  }
}

export async function probeEncoder(): Promise<Probe> {
  return inspect(executable());
}

interface Options {
  out: string;
  fps: number;
  width: number;
  height: number;
  signal?: AbortSignal;
  narration?: Narration;
}

interface Encoder {
  write(jpeg: Buffer): Promise<void>;
  finish(): Promise<{ path: string; bytes: number }>;
  abort(): Promise<void>;
}

export async function openEncoder({ out, fps, width, height, signal, narration }: Options): Promise<Encoder> {
  signal?.throwIfAborted();
  if (!/\.mp4$/i.test(out)) throw new Error('Choose an output filename ending in .mp4');
  if (!Number.isFinite(fps) || fps <= 0) throw new Error('The frame rate must be positive');
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n % 2 === 0)) {
    throw new Error('MP4 width and height must be positive even integers');
  }
  const path = resolve(out);
  const exists = () => new Error(`Output already exists: ${path}. Choose another filename.`);
  if (lstatSync(path, { throwIfNoEntry: false })) throw exists();
  const bin = executable();
  const status = await inspect(bin, signal, !!narration);
  signal?.throwIfAborted();
  if (!status.available) throw new Error(status.hint);

  mkdirSync(dirname(path), { recursive: true });
  const dir = mkdtempSync(join(dirname(path), '.agentsurf-capture-'));
  const tmp = join(dir, 'video.mp4');
  const cleanup = () => rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  const launch = () => spawn(bin, [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror', '-n',
    '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-threads', '1', '-i', 'pipe:0',
    ...narrationArgs(narration), '-filter_threads', '1', '-vf', 'scale=in_range=full:out_range=tv', '-color_range', 'tv',
    '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', '18',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-f', 'mp4', tmp,
  ], { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  let child: ReturnType<typeof launch>;
  try {
    child = launch();
  } catch (error) {
    cleanup();
    throw error;
  }

  let sent = 0;
  let writing = false;
  let finishing = false;
  let closed = false;
  let failure: Error | undefined;
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-1500); });
  child.on('error', error => { failure ??= new Error('Could not start FFmpeg. ' + install, { cause: error }); });
  // An encoder that exits early can report EPIPE both here and to a pending write callback.
  child.stdin.on('error', error => { failure ??= new Error('FFmpeg stopped accepting frames', { cause: error }); });

  function stop(error: Error) {
    if (closed) return;
    failure ??= error;
    child.stdin.destroy();
    child.kill('SIGKILL');
  }
  const cancel = () => stop(new Error('Capture cancelled'));
  signal?.addEventListener('abort', cancel, { once: true });
  // Never leave an unobserved rejected promise if the child exits between frames.
  const done = new Promise<void>(resolve => {
    child.once('close', (code, reason) => {
      closed = true;
      signal?.removeEventListener('abort', cancel);
      if (code !== 0 || !finishing) failure ??= new Error(`FFmpeg stopped unexpectedly (${reason ?? code})`);
      if (failure) {
        try { cleanup(); } catch (error) { failure = error as Error; }
      }
      resolve();
    });
  });

  function check() {
    if (failure) {
      const detail = stderr.trim().replace(/\s+/g, ' ');
      if (narration && /Error opening input|Invalid data found|Error while decoding|matches no streams|could not find codec parameters/i.test(detail)) {
        throw new Error('FFmpeg could not read --narration. Check that the file is a playable WAV or MP3.', { cause: failure });
      }
      throw detail ? new Error(`${failure.message}: ${detail}`, { cause: failure }) : failure;
    }
    if (finishing || closed) throw new Error('The recording has finished');
    if (writing) throw new Error('Wait for the previous frame before writing or finishing');
  }

  // An executable can disappear or lose permission between the probe and spawn.
  // Wait for close on a failed spawn so the private directory is gone before we reject.
  await once(child, 'spawn').catch(() => done);
  check();
  return {
    async write(jpeg) {
      check();
      const info = pictureInfo(jpeg);
      if (info.type !== 'image/jpeg' || info.w !== width || info.h !== height || jpeg.at(-2) !== 0xff || jpeg.at(-1) !== 0xd9) {
        stop(new Error(`Frame ${sent + 1} must be a complete ${width}x${height} JPEG`));
        await done;
        check();
      }
      writing = true;
      const timer = setTimeout(() => stop(new Error('FFmpeg timed out receiving a frame')), 30_000);
      try {
        // Await actual consumption by the pipe. Slow encoders cannot accumulate a queue of screenshots.
        await new Promise<void>((resolve, reject) => {
          child.stdin.write(jpeg, error => error ? reject(error) : resolve());
        });
        sent++;
      } catch (error) {
        stop(new Error('FFmpeg stopped accepting frames', { cause: error }));
        await done;
      } finally {
        clearTimeout(timer);
        writing = false;
      }
      check();
    },
    async finish() {
      check();
      if (!sent) stop(new Error('Cannot save a recording without frames'));
      else if (narration && Math.abs(sent - narration.duration * fps) > 1e-6) {
        stop(new Error('The frame count does not match the planned --narration duration'));
      }
      finishing = true;
      const timer = setTimeout(() => stop(new Error('FFmpeg timed out finalizing the MP4')), 60_000);
      child.stdin.end();
      await done;
      clearTimeout(timer);
      if (failure) check();
      try {
        signal?.throwIfAborted();
        const bytes = statSync(tmp).size;
        if (!bytes) throw new Error('FFmpeg produced an empty recording');
        // rename() would replace a file created by someone else during the recording.
        linkSync(tmp, path);
        return { path, bytes };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw exists();
        throw error;
      } finally {
        cleanup();
      }
    },
    async abort() {
      cancel();
      await done;
    },
  };
}
