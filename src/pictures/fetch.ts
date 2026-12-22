// One file from the web to disk, over the wire engine's connections (its address check, proxy and politeness slots),
// as this session: its cookies, user agent and headers(), the page as referer. Every hop is asked of the guard.
// The body goes to a temporary file as it arrives, so a large one costs no memory, and is only kept when it is what
// was asked for: an error page or a sign-in page is never saved under a picture's name.

import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { downloadName } from '../engines/chrome/page.ts';
import { decoder, netError, rateLimitNote, refererFor, type WireEngine } from '../net/http.ts';
import { isHtml, parseContentType, sniff } from '../net/decode.ts';
import { preemptiveBasic, sessionHeaders } from '../netcontrol.ts';
import type { RunCtx } from '../runtime.ts';
import { AwError } from '../types.ts';
import { formatBytes, pictureInfo, safeName, settle } from './files.ts';

/** as the browser engine's downloads (maxDownloadBytes) */
export const MAX_FILE = 250 * 1024 * 1024;
const HEAD = 1024 * 1024;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** set by the connection itself, or not the business of a plain download */
const NOT_OURS = new Set(['host', 'connection', 'content-length', 'content-type', 'transfer-encoding', 'expect', 'upgrade', 'te', 'trailer', 'keep-alive', 'range', 'accept-encoding', 'if-none-match', 'if-modified-since']);

export interface FetchFile {
  url: string;
  /** the page the file is on */
  referer?: string;
  dir: string;
  /** only a picture will do */
  picture: boolean;
  userAgent: string;
  maxBytes?: number;
}

export interface SavedFile {
  path: string;
  bytes: number;
  type: string;
  w?: number;
  h?: number;
  /** the same bytes were in the folder already */
  had: boolean;
}

/** The site asks for a pause: nothing more should be asked of it in this call. */
export class RateLimited extends AwError {}

const quietly = (body: Readable) => {
  body.on('error', () => {});
  body.destroy();
};

export async function fetchFile(rc: RunCtx, f: FetchFile): Promise<SavedFile> {
  const wire = rc.engine('wire') as WireEngine;
  if (!wire.dispatcher) throw new AwError('unsupported', 'this build cannot download files');
  const max = f.maxBytes ?? MAX_FILE;
  const { ctx } = rc;
  const pageOrigin = f.referer ? new URL(f.referer).origin : '';
  const extra = sessionHeaders(ctx.net);
  for (const k of Object.keys(extra)) if (NOT_OURS.has(k)) delete extra[k];
  let url = new URL(f.url);
  let referer = f.referer;
  for (let hop = 0; ; hop++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new AwError('unsupported', `not a web address: ${url.protocol}`);
    url.username = '';
    url.password = '';
    url.hash = '';
    const v = await ctx.guard.checkUrl(url.href, hop ? 'redirect' : 'open');
    if (!v.ok) throw new AwError('policy', v.reason);
    // credentials the user set for the page's site are not for the host its pictures come from
    if (url.origin !== pageOrigin) {
      delete extra.authorization;
      delete extra.cookie;
      delete extra['proxy-authorization'];
    }
    const headers: Record<string, string> = { 'user-agent': f.userAgent, accept: f.picture ? 'image/*,*/*;q=0.8' : '*/*', 'accept-language': 'en-US,en;q=0.9', 'accept-encoding': 'identity' };
    const ref = refererFor(referer, url);
    if (ref) headers.referer = ref;
    const auth = preemptiveBasic(ctx, url.origin);
    if (auth) headers.authorization = auth;
    Object.assign(headers, extra);
    const cookie = ctx.jar.header(url.href);
    if (cookie) headers.cookie = extra.cookie ? `${cookie}; ${extra.cookie}` : cookie;

    const release = await wire.limiter?.acquire(url.origin, ctx.signal);
    try {
      const res = await wire.dispatcher.request({ origin: url.origin, path: url.pathname + url.search, method: 'GET', headers, signal: ctx.signal, headersTimeout: ctx.timeoutMs, bodyTimeout: ctx.timeoutMs }).catch((e) => {
        if (ctx.signal?.aborted) throw new AwError('timeout', 'the call ran out of time');
        throw netError(e, url);
      });
      rc.fetches++;
      const h = (k: string): string => {
        const x = res.headers[k];
        return Array.isArray(x) ? x.join(', ') : x ?? '';
      };
      const set = res.headers['set-cookie'];
      if (set) ctx.jar.setFromHeaders(url.href, Array.isArray(set) ? set : [set]);
      const to = h('location');
      if (REDIRECTS.has(res.statusCode) && to) {
        quietly(res.body);
        if (hop >= 8) throw new AwError('net', 'too many redirects');
        referer = url.href;
        try {
          url = new URL(to, url);
        } catch {
          throw new AwError('net', 'a redirect to an address that is not one');
        }
        continue;
      }
      if (res.statusCode !== 200) {
        quietly(res.body);
        if (res.statusCode === 429) throw new RateLimited('blocked', rateLimitNote(h('retry-after') || undefined));
        throw new AwError(res.statusCode === 401 || res.statusCode === 403 ? 'blocked' : 'net', `HTTP ${res.statusCode}`);
      }
      const length = Number(h('content-length'));
      if (length > max) {
        quietly(res.body);
        throw new AwError('too_large', `${formatBytes(length)}, over the limit of ${formatBytes(max)}`);
      }
      return await keep(res.body, { h, url, max, f, signal: ctx.signal });
    } finally {
      release?.();
    }
  }
}

async function keep(body: Readable, o: { h: (k: string) => string; url: URL; max: number; f: FetchFile; signal?: AbortSignal }): Promise<SavedFile> {
  const { f, url } = o;
  const tmp = join(f.dir, `.agentsurf-${randomBytes(6).toString('hex')}.part`);
  const digest = createHash('sha256');
  const head: Buffer[] = [];
  let headBytes = 0;
  let bytes = 0;
  const watch = new Transform({
    transform(c: Buffer, _enc, cb) {
      bytes += c.length;
      if (bytes > o.max) return cb(new AwError('too_large', `over the limit of ${formatBytes(o.max)}`));
      if (headBytes < HEAD) {
        head.push(c);
        headBytes += c.length;
      }
      digest.update(c);
      cb(null, c);
    },
  });
  let kept = false;
  try {
    // asked for as it is, but some servers compress all the same
    const codings = o.h('content-encoding').split(',').map((s) => s.trim().toLowerCase()).filter((s) => s && s !== 'identity');
    try {
      await (pipeline as any)(body, ...codings.reverse().map(decoder), watch, createWriteStream(tmp, { flags: 'wx' }), { signal: o.signal });
    } catch (e) {
      if (e instanceof AwError) throw e;
      if (o.signal?.aborted) throw new AwError('timeout', 'the call ran out of time');
      const code = (e as NodeJS.ErrnoException).code ?? '';
      if (/^E(?:NOSPC|ACCES|ROFS|DQUOT|PERM|IO)$/.test(code)) throw new AwError('internal', `cannot write to ${f.dir}: ${code}`);
      throw netError(e, url, 'connection closed before the end of the file');
    }
    const start = Buffer.concat(head);
    if (!bytes) throw new AwError('net', 'an empty file');
    const said = parseContentType(o.h('content-type')).mime;
    const info = pictureInfo(start);
    // what the bytes show wins over what the server says: an error page is often sent as image/jpeg
    const looks = sniff('', start.subarray(0, 4096), 'x:/');
    const type = info.type ?? (isHtml(looks) || (said.startsWith('image/') && !/octet-stream$/.test(looks)) ? looks : sniff(said, start.subarray(0, 4096), url.href));
    if (isHtml(type) && (f.picture || !/\.x?html?$/i.test(url.pathname))) throw new AwError('blocked', `a web page came back, not a file${said.startsWith('image/') ? ` (sent as ${said})` : ''}`);
    if (f.picture && !type.startsWith('image/')) throw new AwError('blocked', `not a picture (${type})`);
    const name = safeName(downloadName(o.h('content-disposition'), url.href), type);
    const at = await settle(tmp, f.dir, name, bytes, digest.digest('hex'));
    kept = true;
    return { path: at.path, bytes, type, w: info.w, h: info.h, had: at.had };
  } finally {
    if (!kept) rmSync(tmp, { force: true });
  }
}
