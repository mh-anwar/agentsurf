// open('file:///home/me/mockup.html'): a page from this machine's disk. The engines and the guard only speak http, so
// the folder is served on the loopback address for as long as this process runs, under a random path nobody can guess.
// The same rule as for drop(): files under the working directory, the downloads folder or AGENTSURF_FILES, never
// through a hidden folder or file.

import { randomBytes } from 'node:crypto';
import { createReadStream, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AwError } from './types.ts';

const TYPES: Record<string, string> = {
  html: 'text/html', htm: 'text/html', xhtml: 'application/xhtml+xml', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf',
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', xml: 'application/xml', pdf: 'application/pdf', wasm: 'application/wasm', mp4: 'video/mp4', webm: 'video/webm',
  wav: 'audio/wav', mp3: 'audio/mpeg', vtt: 'text/vtt',
};

/** `real` is inside `root` and no part of the way there is hidden */
export function inside(root: string, real: string): boolean {
  const rel = relative(root, real);
  return !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).some((s) => s.startsWith('.'));
}

const servers = new Map<string, Promise<string>>();
const origins = new Set<string>();

/** Only origins bound by this process for local files, never an arbitrary loopback server. */
export function isFileOrigin(origin: string | URL | undefined): boolean {
  return !!origin && origins.has(typeof origin === 'string' ? origin : origin.origin);
}

function serve(root: string, only?: string): Promise<string> {
  const scope = only ? 'file:' + only : 'folder:' + root;
  let up = servers.get(scope);
  if (!up) {
    const key = randomBytes(12).toString('hex');
    up = new Promise<string>((resolve, reject) => {
      const srv = createServer((req, res) => {
        const no = (status: number) => res.writeHead(status, { 'content-type': 'text/plain' }).end(status === 404 ? 'no such file' : 'refused');
        try {
          const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
          if (!path.startsWith(`/${key}/`) || (req.method !== 'GET' && req.method !== 'HEAD')) return void no(403);
          const requested = path.slice(key.length + 2);
          if (only && requested !== basename(only)) return void no(404);
          const real = realpathSync(join(root, requested));
          if (only && real !== only) return void no(404);
          const st = statSync(real);
          if (!inside(root, real) || !st.isFile()) return void no(404);
          const type = TYPES[real.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream';
          res.writeHead(200, { 'content-type': /^text\/|javascript|json|xml/.test(type) ? `${type}; charset=utf-8` : type, 'content-length': st.size, 'cache-control': 'no-store' });
          if (req.method === 'HEAD') return void res.end();
          createReadStream(real).on('error', () => res.destroy()).pipe(res);
        } catch {
          no(404);
        }
      });
      srv.on('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const origin = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
        origins.add(origin);
        resolve(`${origin}/${key}/`);
      });
      srv.unref();
    });
    servers.set(scope, up);
    up.catch(() => servers.delete(scope));
  }
  return up;
}

/** file:./page.html is relative to an .aw file in a suite and to the working directory elsewhere. */
export function relativePage(url: string, from = 'program.aw'): string | undefined {
  if (/^file:\.{1,2}\//i.test(url)) return new URL(url.slice(5), pathToFileURL(from)).href;
}

/** CLI-only, in a one-shot process. Never add this folder to the page, upload, drop or HAR roots. */
export async function singlePage(file: string): Promise<string> {
  const path = resolve(file);
  let real: string;
  try {
    real = realpathSync(path);
    if (!statSync(real).isFile()) throw new Error();
  } catch {
    throw new AwError('bad_request', '--open-file needs an existing regular file');
  }
  const visible = (p: string) => inside(process.cwd(), p) || inside(parse(p).root, p);
  if (!visible(path) || !visible(real)) throw new AwError('policy', '--open-file cannot open hidden files or folders');
  return (await serve(dirname(real), real)) + encodeURIComponent(basename(real));
}

/** The loopback address of a file: URL, or an error that says which folders pages can be opened from. */
export async function localPage(url: string, roots: string[]): Promise<string> {
  let real: string;
  const u = new URL(url);
  try {
    real = realpathSync(fileURLToPath(u));
  } catch {
    throw new AwError('bad_request', `no such file: ${url.slice(0, 160)}`, "a file: URL has the full path: open('file:///home/me/page.html')");
  }
  const root = roots.find((r) => r !== sep && inside(r, real));
  if (!root) throw new AwError('policy', `${url.slice(0, 160)} is outside the folders pages can be opened from`, 'for one file use agentsurf run --open-file PATH, or set AGENTSURF_FILES=/absolute/path/to/folder before starting agentsurf, or use the working directory or downloads folder (hidden files are never read)');
  return (await serve(root)) + relative(root, real).split(sep).map(encodeURIComponent).join('/') + u.search + u.hash;
}
