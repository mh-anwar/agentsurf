// Files on this machine: where download() may write, what a file from the web may be called, what it really is
// (read from its first bytes), and keeping it without ever replacing something else.

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { copyFileSync, constants, createReadStream, existsSync, linkSync, lstatSync, mkdirSync, realpathSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { AwError } from '../types.ts';

type Env = Record<string, string | undefined>;

/** The downloads folder, as the browser engine has it; undefined when AGENTSURF_DOWNLOADS turns downloads off. */
export function downloadRoot(env: Env): string | undefined {
  const d = env.AGENTSURF_DOWNLOADS;
  if (d === 'off' || d === '0') return undefined;
  return d || join(env.AGENTSURF_HOME ?? join(homedir(), '.agentsurf'), 'downloads');
}

/** `path` lies in `root`, and not through a hidden folder of it (.git, .ssh) */
function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).some((s) => s.startsWith('.'));
}

/** The real path of a folder that may not exist yet: links in the part that does are followed. */
function realish(path: string): string {
  let at = path;
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(at), ...rest);
    } catch {
      const up = dirname(at);
      if (up === at) return path;
      rest.unshift(basename(at));
      at = up;
    }
  }
}

/**
 * The folder to save in, made if need be: the session's own in the downloads folder, or `to`, which is taken from the
 * working directory and must stay inside it or the downloads folder (links followed; hidden folders refused).
 */
export function targetDir(env: Env, session: string, to?: string): string {
  const root = downloadRoot(env);
  if (!root) throw new AwError('policy', 'downloads are turned off here (AGENTSURF_DOWNLOADS=off)');
  // the browser names a session's folder the same way (engines/chrome/page.ts)
  const own = join(root, session.replace(/[^\w.-]+/g, '_').replace(/^\.+/, '_').slice(0, 64) || 'session');
  let dir = own;
  if (to) {
    // a server started in / has no working directory of its own to speak of
    const cwd = process.cwd();
    const bare = dirname(cwd) === cwd;
    dir = isAbsolute(to) ? resolve(to) : resolve(bare ? own : cwd, to);
    const real = realish(dir);
    const roots = [realish(resolve(root)), ...(bare ? [] : [realpathSync(cwd)])];
    if (!roots.some((r) => inside(r, real))) throw new AwError('policy', `${to.slice(0, 120)} is outside the folders files can be saved in`, `allowed: ${bare ? '' : `${cwd} (the working directory) and `}${root}, and folders in them that are not hidden`);
    dir = real;
  }
  try {
    mkdirSync(dir, { recursive: true });
    return realpathSync(dir);
  } catch (e) {
    throw new AwError('bad_request', `cannot make the folder ${dir}: ${(e as NodeJS.ErrnoException).code ?? 'error'}`);
  }
}

// ───────────────────────────── what a file is ─────────────────────────────

export interface FileInfo {
  /** mime type by magic bytes; undefined when they say nothing */
  type?: string;
  w?: number;
  h?: number;
}

/** Type and pixel size of a picture from the start of its file. */
export function pictureInfo(b: Buffer): FileInfo {
  const at = (s: string, i = 0) => b.length >= i + s.length && b.toString('latin1', i, i + s.length) === s;
  if (at('\x89PNG\r\n\x1a\n')) return b.length >= 24 && at('IHDR', 12) ? { type: 'image/png', w: b.readUInt32BE(16), h: b.readUInt32BE(20) } : { type: 'image/png' };
  if (at('GIF87a') || at('GIF89a')) return b.length >= 10 ? { type: 'image/gif', w: b.readUInt16LE(6), h: b.readUInt16LE(8) } : { type: 'image/gif' };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) break;
      const m = b[i + 1];
      if (m === 0xff) {
        i++; // fill byte
        continue;
      }
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) {
        i += 2;
        continue;
      }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { type: 'image/jpeg', w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
      if (m === 0xda || m === 0xd9) break;
      i += 2 + b.readUInt16BE(i + 2);
    }
    return { type: 'image/jpeg' };
  }
  if (at('RIFF') && at('WEBP', 8)) {
    const type = 'image/webp';
    if (b.length < 30) return { type };
    if (at('VP8X', 12)) return { type, w: b.readUIntLE(24, 3) + 1, h: b.readUIntLE(27, 3) + 1 };
    if (at('VP8L', 12) && b[20] === 0x2f) {
      const v = b.readUInt32LE(21);
      return { type, w: (v & 0x3fff) + 1, h: ((v >>> 14) & 0x3fff) + 1 };
    }
    if (at('VP8 ', 12) && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return { type, w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
    return { type };
  }
  if (at('ftyp', 4)) {
    const brand = b.toString('latin1', 8, 12);
    if (/^avi[fs]$/.test(brand)) return { type: 'image/avif' };
    if (/^(?:hei[cxms]|mif1|msf1)$/.test(brand)) return { type: 'image/heic' };
  }
  if (at('\xff\x0a') || at('\x00\x00\x00\x0cJXL ')) return { type: 'image/jxl' };
  if (at('BM') && b.length > 14 && b.readUInt32LE(6) === 0) return { type: 'image/bmp' };
  if (at('II*\0') || at('MM\0*')) return { type: 'image/tiff' };
  if (at('\0\0\x01\0')) return { type: 'image/x-icon' };
  if (/^(?:\ufeff|ï»¿)?\s*(?:<\?xml[^>]*>\s*)?(?:<!--[^]*?-->\s*)*(?:<!doctype svg[^>]*>\s*)?<svg[\s>]/i.test(b.toString('latin1', 0, 2048))) return { type: 'image/svg+xml' };
  return {};
}

// ───────────────────────────── names ─────────────────────────────

const EXT: Record<string, string> = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/avif': '.avif', 'image/heic': '.heic',
  'image/jxl': '.jxl', 'image/bmp': '.bmp', 'image/tiff': '.tif', 'image/x-icon': '.ico', 'image/svg+xml': '.svg',
  'application/pdf': '.pdf', 'application/zip': '.zip', 'application/json': '.json', 'text/csv': '.csv', 'text/plain': '.txt',
};
const SAME_EXT: Record<string, RegExp> = { 'image/jpeg': /^\.(?:jpe?g|jfif|jpe)$/i, 'image/tiff': /^\.tiff?$/i, 'image/heic': /^\.hei[cf]$/i };
const PICTURE_EXT = /^\.(?:jpe?g|jfif|jpe|png|gif|webp|avif|hei[cf]|jxl|bmp|tiff?|ico|svg|php|aspx?|ashx|cgi|jsp|image|img)$/i;

/**
 * A name safe to write, from one a page or server chose: the last path segment, without control or
 * direction-changing characters, characters some system reserves, or leading dots; at most 120 characters. A picture
 * gets the extension of what it is.
 */
export function safeName(raw: string, type?: string): string {
  let n = raw.normalize('NFC').replace(/\\/g, '/').split('/').pop() ?? '';
  n = n.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, '').replace(/[<>:"|?*]/g, '_').replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '');
  const dot = n.lastIndexOf('.');
  let stem = dot > 0 ? n.slice(0, dot) : n;
  let ext = dot > 0 && n.length - dot <= 11 ? n.slice(dot) : '';
  if (!ext) stem = n;
  const want = type ? EXT[type] : undefined;
  if (want && !(SAME_EXT[type!]?.test(ext) ?? ext.toLowerCase() === want)) {
    if (!type!.startsWith('image/')) ext ||= want;
    else {
      if (ext && !PICTURE_EXT.test(ext)) stem += ext;
      ext = want;
    }
  }
  if (/^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(stem)) stem = '_' + stem;
  // file systems count bytes: 255 of them for a name
  let cut = [...stem].slice(0, 120 - ext.length);
  while (Buffer.byteLength(cut.join('')) > 200) cut = cut.slice(0, -1);
  return (cut.join('').replace(/[.\s]+$/, '') || 'file') + ext;
}

// ───────────────────────────── keeping it ─────────────────────────────

async function sha256(path: string): Promise<string> {
  const h = createHash('sha256');
  await pipeline(createReadStream(path), h);
  return h.digest('hex');
}

export interface SettledFile {
  path: string;
  had: boolean;
}

// A run can capture several files, even if a later width fails. Keep concurrent runs' receipts separate.
let receipts: AsyncLocalStorage<SettledFile[]> | undefined;

export function trackFiles<T>(files: SettledFile[], run: () => Promise<T>): Promise<T> {
  return (receipts ??= new AsyncLocalStorage<SettledFile[]>()).run(files, run);
}

function settled(path: string, had: boolean): SettledFile {
  const file = { path, had };
  receipts?.getStore()?.push(file);
  return file;
}

/**
 * Give a finished temporary file its name in `dir`. A file of that name is never replaced: the same bytes are the file
 * already there, anything else gets the next free "name (1).ext".
 */
export async function settle(tmp: string, dir: string, name: string, bytes: number, digest: string): Promise<SettledFile> {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  try {
    for (let i = 0; i < 1000; i++) {
      const path = join(dir, i ? `${stem} (${i})${ext}` : name);
      try {
        const st = lstatSync(path);
        if (st.isFile() && st.size === bytes && (await sha256(path)) === digest) return settled(path, true);
        continue;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
      try {
        linkSync(tmp, path); // fails when something took the name meanwhile, where rename would replace it
        return settled(path, false);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
      }
      try {
        copyFileSync(tmp, path, constants.COPYFILE_EXCL); // a file system without hard links
        return settled(path, false);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
  } catch (e) {
    throw new AwError('internal', `could not write ${name}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
  throw new AwError('internal', `there are too many files called ${name}`);
}

export function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${+(n / 1024 / 1024).toFixed(1)} MB`;
  return n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;
}
