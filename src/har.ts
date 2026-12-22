// Record and replay of a session's network: route(har='trace.har', update=1) writes every request with its answer,
// route(har='trace.har') answers requests from the file, so a program or a test does not need the live site.
//
// The switch is `rec.net.har` in the session record; every engine that makes requests asks here: the wire tier per hop
// (replayHop), ghost per request (replayFetch), Chrome per paused request (page.ts: lookup() and record()). The file is
// HAR 1.2, so traces saved by other tools can be replayed too. Credentials are masked before anything is written, and
// what a page asks for is masked the same way before it is compared, so a masked token still matches itself.

import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { Arg, Step } from './dsl.ts';
import type { RawHop } from './net/cache.ts';
import { abortReason, buildHarLog, fileRoots, globToRegExp, harEntry, normalizePattern, SENSITIVE, type HarRow } from './netcontrol.ts';
import type { RunCtx } from './runtime.ts';
import { hash } from './tree.ts';
import { AwError, type NetControl, type SessionCtx, type Tier } from './types.ts';
import { VERSION } from './version.ts';

export type HarControl = NonNullable<NetControl['har']>;
type Pairs = [string, string][];

/** largest body kept in the file, and what one file may hold; a request past them is written without its body */
export const MAX_HAR_BODY = 2 * 1024 * 1024;
const MAX_HAR_TOTAL = 64 * 1024 * 1024;
const MAX_ENTRIES = 5000;
const MAX_FILE = 200 * 1024 * 1024;
const MAX_POST = 256 * 1024;
const MASK = '***';

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const off = (v: Arg | undefined) => v === undefined || v === false || v === 0 || /^(0|no|false|off)$/i.test(String(v));
const nameOf = (file: string) => file.replace(/^.*[\\/]/, '');

// ───────────────────────────── masking ─────────────────────────────

const CRED = '(?:access|refresh|id|auth|bearer|session|csrf|xsrf|api)[-_]?token|token|passw(?:or)?d|pwd|passphrase|(?:client[-_]?)?secret|api[-_]?key|authorization|jwt';
const CRED_NAME = new RegExp(`^(?:${CRED})$`, 'i');
const CRED_JSON = new RegExp(`("(?:${CRED})"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, 'gi');
const CRED_PART = new RegExp(`(name="(?:${CRED})"\\r?\\n\\r?\\n)[^\\r\\n]*`, 'gi');

export function maskUrl(url: string): string {
  try {
    const u = new URL(url);
    if (!u.username && !u.password && !u.search && !u.hash) return url;
    u.username = u.password = u.hash = '';
    if (![...u.searchParams.keys()].some((k) => CRED_NAME.test(k))) return u.href;
    for (const k of new Set(u.searchParams.keys())) if (CRED_NAME.test(k)) u.searchParams.set(k, MASK);
    return u.href;
  } catch {
    return url;
  }
}

/** Passwords and tokens by the name of their field, in JSON, a form or a multipart body. */
export function maskText(text: string, mime = ''): string {
  if (/x-www-form-urlencoded/i.test(mime)) return text.split('&').map((p) => (CRED_NAME.test(decode(p.split('=')[0])) ? `${p.split('=')[0]}=${MASK}` : p)).join('&');
  if (/multipart/i.test(mime)) return text.replace(CRED_PART, `$1${MASK}`);
  return text.replace(CRED_JSON, `$1"${MASK}"`);
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

/** Header values that carry a credential become `***`; a cookie keeps its name and attributes, so a page that looks for it finds one. */
export function maskHeaders(h: Record<string, string> | Pairs | undefined): Pairs {
  const out: Pairs = [];
  for (const [k, raw] of Array.isArray(h) ? h : Object.entries(h ?? {})) {
    const name = k.toLowerCase();
    // CDP joins repeated headers with a line break
    for (const v of String(raw).split('\n')) {
      if (name === 'set-cookie') out.push([k, v.replace(/^([^=;]*=)[^;]*/, `$1${MASK}`)]);
      else if (name === 'location' || name === 'referer' || name === 'content-location') out.push([k, maskQuery(v)]);
      else out.push([k, SENSITIVE.test(name) ? MASK : v]);
    }
  }
  return out;
}

const maskQuery = (v: string) => v.replace(/([?&])([^=&#]+)=([^&#]*)/g, (m, sep1: string, k: string) => (CRED_NAME.test(decode(k)) ? `${sep1}${k}=${MASK}` : m));

/** A row as it may be written: known secret values replaced, then credentials masked by name. */
export function maskRow(r: HarRow, redact: (s: string) => string): HarRow {
  const clean = (h: HarRow['reqHeaders']) => maskHeaders(h).map(([k, v]) => [k, redact(v)] as [string, string]);
  const ctype = headerIn(r.reqHeaders, 'content-type');
  return {
    ...r,
    url: maskUrl(redact(r.url)),
    reqHeaders: clean(r.reqHeaders),
    resHeaders: clean(r.resHeaders),
    ...(r.post !== undefined ? { post: maskText(redact(r.post), ctype) } : {}),
    ...(r.body && !r.body.base64 ? { body: { text: maskText(redact(r.body.text)) } } : {}),
  };
}

function headerIn(h: HarRow['reqHeaders'], name: string): string {
  return (Array.isArray(h) ? h : Object.entries(h ?? {})).find(([k]) => k.toLowerCase() === name)?.[1] ?? '';
}

/** Response bytes as the file keeps them: text when they are UTF-8 text, else base64; `note` when left out. */
export function harBody(bytes: Uint8Array | undefined, mime: string, truncated = false): Pick<HarRow, 'body' | 'note'> {
  if (!bytes) return { note: 'body left out' };
  if (truncated || bytes.length > MAX_HAR_BODY) return { note: `body left out: over the limit of ${MAX_HAR_BODY / 1024 / 1024} MB` };
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!/^(?:image\/(?!svg)|audio|video|font)/i.test(mime)) {
    const text = buf.toString('utf8');
    if (Buffer.from(text, 'utf8').equals(buf)) return { body: { text } };
  }
  return { body: { text: buf.toString('base64'), base64: true } };
}

// ───────────────────────────── the file, read ─────────────────────────────

/** One recorded exchange, ready to serve. */
export interface HarAnswer {
  status: number;
  headers: Pairs;
  body: Buffer;
  mime: string;
  /** the request failed when it was recorded */
  failed?: string;
  /** the file has the exchange but not its body */
  bodyless?: string;
  /** what the body must be to match; undefined: any (it was not kept) */
  post?: string;
  scope?: string;
}

interface HarFile {
  mtime: number;
  size: number;
  checked: number;
  n: number;
  byKey: Map<string, HarAnswer[]>;
  byPath: Map<string, HarAnswer[]>;
}

/** Method and address with the query in a fixed order; `bare`: without the query. */
function keyOf(method: string, url: string, bare = false): string {
  try {
    const u = new URL(maskUrl(url));
    const q = bare ? '' : [...u.searchParams].map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).sort().join('&');
    return `${method.toUpperCase()} ${u.origin}${u.pathname}${q ? '?' + q : ''}`;
  } catch {
    return `${method.toUpperCase()} ${url}`;
  }
}

/** A request body in a form that does not depend on key order, a multipart boundary or a masked value. */
export function postKey(text: string, mime = ''): string {
  let t = maskText(text, mime).trim();
  if (/multipart/i.test(mime)) {
    const b = /boundary="?([^";]+)/i.exec(mime)?.[1];
    return b ? t.split(b).join('boundary') : t;
  }
  if (/x-www-form-urlencoded/i.test(mime)) return t.split('&').sort().join('&');
  if (/^[[{]/.test(t)) {
    try {
      t = JSON.stringify(JSON.parse(t), (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
    } catch {}
  }
  return t;
}

// bodies are kept decoded and whole; HTTP/2 pseudo headers of other tools' files are not headers
const NOT_SERVED = /^(?::|(?:content-encoding|content-length|transfer-encoding|connection|keep-alive|alt-svc|strict-transport-security)$)/i;

function answerOf(e: any): HarAnswer {
  const res = e.response ?? {};
  const c = res.content ?? {};
  const headers: Pairs = [];
  for (const h of res.headers ?? []) {
    const name = String(h?.name ?? '');
    const value = String(h?.value ?? '');
    if (!name || NOT_SERVED.test(name) || (value === MASK && name.toLowerCase() !== 'set-cookie')) continue;
    // text in a HAR is Unicode and served as UTF-8, whatever the site sent it in
    const v = name.toLowerCase() === 'content-type' && c.encoding !== 'base64' ? value.replace(/(;\s*charset=)[^;]+/i, '$1utf-8') : value;
    for (const one of v.split('\n')) headers.push([name, one]);
  }
  if (c.mimeType && !headers.some(([k]) => k.toLowerCase() === 'content-type')) headers.push(['Content-Type', String(c.mimeType)]);
  const status = Number(res.status) || 0;
  const text = typeof c.text === 'string' ? c.text : undefined;
  const p = e.request?.postData;
  const mime = String(p?.mimeType || (e.request?.headers ?? []).find((h: any) => /^content-type$/i.test(h?.name))?.value || '');
  const post = typeof p?.text === 'string' ? p.text : Array.isArray(p?.params) && p.params.length ? new URLSearchParams(p.params.map((x: any) => [String(x.name), String(x.value ?? '')])).toString() : '';
  const redirect = status >= 300 && status < 400;
  return {
    status,
    headers,
    body: Buffer.from(text ?? '', c.encoding === 'base64' ? 'base64' : 'utf8'),
    mime: String(c.mimeType ?? ''),
    ...(status ? {} : { failed: String(e._error ?? res._error ?? res.statusText ?? '') || 'failed' }),
    ...(text === undefined && !redirect && (c.comment || Number(c.size) > 0) ? { bodyless: String(c.comment || 'the file was saved without bodies') } : {}),
    ...(p?.comment ? {} : { post: postKey(post, mime) }),
    ...(typeof e._scope === 'string' ? { scope: e._scope } : {}),
  };
}

const files = new Map<string, HarFile>();

function readLog(path: string): any[] {
  if (statSync(path).size > MAX_FILE) throw new AwError('too_large', `${nameOf(path)} is over ${MAX_FILE / 1024 / 1024} MB`);
  let j: any;
  try {
    j = JSON.parse(readFileSync(path, 'utf8').replace(/^\ufeff/, ''));
  } catch {
    throw new AwError('bad_request', `${nameOf(path)} is not a HAR file (it is not JSON)`);
  }
  if (!Array.isArray(j?.log?.entries)) throw new AwError('bad_request', `${nameOf(path)} is not a HAR file (it has no log.entries)`);
  return j.log.entries;
}

function load(path: string): HarFile {
  const have = files.get(path);
  if (have && Date.now() - have.checked < 1000) return have;
  let st: { mtimeMs: number; size: number };
  try {
    st = statSync(path);
  } catch {
    files.delete(path);
    throw new AwError('bad_request', `no such file: ${path}`, "record it first: route(har='trace.har', update=1), or agentsurf test --har-update");
  }
  if (have && have.mtime === st.mtimeMs && have.size === st.size) {
    have.checked = Date.now();
    return have;
  }
  const f: HarFile = { mtime: st.mtimeMs, size: st.size, checked: Date.now(), n: 0, byKey: new Map(), byPath: new Map() };
  for (const e of readLog(path)) {
    if (!/^https?:/i.test(String(e?.request?.url ?? ''))) continue;
    const a = answerOf(e);
    // "not modified" only means something to the cache it was recorded with
    if (a.status === 304) continue;
    f.n++;
    const m = String(e.request.method ?? 'GET');
    for (const [map, key] of [[f.byKey, keyOf(m, e.request.url)], [f.byPath, keyOf(m, e.request.url, true)]] as const) {
      const l = map.get(key);
      if (l) l.push(a);
      else map.set(key, [a]);
    }
  }
  files.delete(path);
  files.set(path, f);
  if (files.size > 8) files.delete(files.keys().next().value!);
  return f;
}

// ───────────────────────────── replay ─────────────────────────────

/** How far each session is in each address's answers: in the process, and in its record for the next one (as syncRoute does). */
const cursors = new Map<string, Map<string, number>>();

function step(ctl: HarControl, key: string, peek: boolean): number {
  let m = cursors.get(ctl.id);
  if (!m) {
    cursors.set(ctl.id, (m = new Map()));
    if (cursors.size > 1000) cursors.delete(cursors.keys().next().value!);
  }
  const at = (ctl.at ??= {});
  const n = Math.max(m.get(key) ?? 0, at[key] ?? 0);
  if (!peek) {
    m.set(key, n + 1);
    if (key in at || Object.keys(at).length < 500) at[key] = n + 1;
  }
  return n;
}

export interface HarRequest {
  url: string;
  method: string;
  /** undefined: it has a body that could not be read here (any recorded one matches) */
  post?: string;
  mime?: string;
}

/** Does this session's HAR speak for this address (route('*\/api/*', har=…) names some)? */
export function harCovers(ctl: HarControl | undefined, url: string): ctl is HarControl {
  return !!ctl && /^https?:/i.test(url) && (!ctl.only || globToRegExp(normalizePattern(ctl.only)).test(url.split('#')[0]));
}

/**
 * The recorded answer to a request, or why there is none. The same request again gets the next recorded answer, and the
 * last one from then on. What the session's own test recorded (`scope`) goes before what others did.
 */
export function lookup(ctl: HarControl, req: HarRequest, redact: (s: string) => string = (s) => s, peek = false): { answer?: HarAnswer; miss?: string } {
  const f = load(ctl.file);
  const method = req.method.toUpperCase();
  const key = keyOf(method, redact(req.url), ctl.match === 'path');
  const all = (ctl.match === 'path' ? f.byPath : f.byKey).get(key) ?? [];
  const miss = (why = '') => ({ miss: `not in ${nameOf(ctl.file)}: ${method} ${clip(maskUrl(req.url), 200)}${why}` });
  if (!all.length) return miss();
  const mine = all.filter((a) => a.scope !== undefined && a.scope === ctl.scope);
  let pool = mine.length ? mine : all;
  let seq = key;
  if (!ctl.match && method !== 'GET' && method !== 'HEAD' && req.post !== undefined) {
    const want = postKey(redact(req.post), req.mime);
    const same = (l: HarAnswer[]) => l.filter((a) => a.post === undefined || a.post === want);
    pool = same(pool).length ? same(pool) : same(all);
    if (!pool.length) return miss(" with this body (it was recorded with another one; match='url' ignores bodies)");
    seq += '\n' + want;
  }
  const answer = pool[Math.min(step(ctl, hash(seq), peek), pool.length - 1)];
  if (answer.bodyless) return miss(` (${answer.bodyless})`);
  return { answer };
}

/** An engine's event that says so: it goes with the run, since the page it came with may be read again before it is shown. */
export const HAR_MISS = /\bnot in [^\n]+?: [A-Z]+ https?:/;

/** What a refused request is told, wherever it is refused. */
export const missText = (miss: string) => `${miss}. Record again (update=1, agentsurf test --har-update), or missing='pass' lets it through`;

/** The CDP error name for a request that failed when it was recorded. */
export function failureOf(a: HarAnswer): string {
  return abortReason((a.failed ?? '').replace(/^net::/, '')) ?? 'Failed';
}

function postText(body: unknown): string | undefined {
  if (body === undefined || body === null) return '';
  if (typeof body === 'string') return body;
  if (body instanceof Uint8Array) {
    const buf = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
    const t = buf.toString('utf8');
    return Buffer.from(t, 'utf8').equals(buf) ? t : undefined;
  }
  return undefined;
}

interface PlainRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
}

function replay(ctx: Pick<SessionCtx, 'net' | 'guard'>, ctl: HarControl, req: PlainRequest): HarAnswer | undefined {
  const r = lookup(ctl, { url: req.url, method: req.method, post: postText(req.body), mime: headerIn(req.headers, 'content-type') }, (s) => ctx.guard.redact(s));
  if (r.miss) {
    if (ctl.missing === 'pass') return undefined;
    throw new AwError('policy', missText(r.miss));
  }
  if (r.answer!.failed) throw new AwError('net', `could not load ${clip(req.url, 120)}: ${r.answer!.failed} (as recorded in ${nameOf(ctl.file)})`);
  return r.answer;
}

function rowOf(req: PlainRequest, type: string, t0: number): HarRow {
  const post = postText(req.body);
  return { method: req.method, url: req.url, type, status: 0, failed: '', wall: t0, ms: Date.now() - t0, reqHeaders: req.headers, ...(post === undefined || post.length > MAX_POST ? { postNote: 'body left out' } : post ? { post } : {}) };
}

async function recorded<T>(ctx: Pick<SessionCtx, 'net' | 'guard' | 'signal'>, ctl: HarControl, req: PlainRequest, type: string, real: () => Promise<T>, fill: (v: T, r: HarRow) => void | Promise<void>): Promise<T> {
  const t0 = Date.now();
  let v: T;
  try {
    v = await real();
  } catch (e) {
    // a run that was cancelled says nothing about the site
    if (!ctx.signal?.aborted) record(ctx, ctl, { ...rowOf(req, type, t0), failed: String((e as { cause?: { code?: string } })?.cause?.code ?? (e as { code?: string })?.code ?? 'failed') });
    throw e;
  }
  const row = rowOf(req, type, t0);
  await fill(v, row);
  record(ctx, ctl, row);
  return v;
}

/** One request of the wire tier: from the file, or made and recorded, or simply made. */
export async function replayHop(ctx: SessionCtx, req: PlainRequest, real: () => Promise<RawHop>): Promise<RawHop> {
  const ctl = ctx.net?.har;
  if (!harCovers(ctl, req.url)) return real();
  if (ctl.update) {
    return recorded(ctx, ctl, req, 'document', real, (hop, row) => {
      const mime = (hop.headers['content-type'] ?? '').split(';')[0].trim();
      if (mime === 'text/css') row.type = 'stylesheet';
      Object.assign(row, { status: hop.status, mime, size: hop.body.length, resHeaders: [...Object.entries(hop.headers), ...hop.setCookie.map((c) => ['set-cookie', c] as [string, string])], ...harBody(hop.body, mime, !!hop.truncated || !!hop.error) });
    });
  }
  const a = replay(ctx, ctl, req);
  if (!a) return real();
  const headers: Record<string, string> = {};
  const setCookie: string[] = [];
  for (const [k, v] of a.headers) {
    const name = k.toLowerCase();
    if (name === 'set-cookie') setCookie.push(v);
    else headers[name] = headers[name] !== undefined ? `${headers[name]}, ${v}` : v;
  }
  return { url: req.url, status: a.status, headers, setCookie, body: new Uint8Array(a.body) };
}

/** The same for a tier that makes its requests with fetch() (ghost, request() in a test file). */
export async function replayFetch(ctx: Pick<SessionCtx, 'net' | 'guard' | 'signal'>, req: PlainRequest, type: string, real: () => Promise<Response>): Promise<Response> {
  const ctl = ctx.net?.har;
  if (!harCovers(ctl, req.url)) return real();
  if (ctl.update) {
    return recorded(ctx, ctl, req, type, real, async (res, row) => {
      const mime = (res.headers.get('content-type') ?? '').split(';')[0].trim();
      const headers = [...res.headers].filter(([k]) => k !== 'set-cookie').concat(res.headers.getSetCookie().map((c) => ['set-cookie', c] as [string, string])) as Pairs;
      Object.assign(row, { status: res.status, statusText: res.statusText, mime, resHeaders: headers });
      const big = Number(res.headers.get('content-length') ?? 0) > MAX_HAR_BODY;
      const bytes = big ? undefined : await firstBytes(res.clone(), MAX_HAR_BODY + 1);
      Object.assign(row, { size: bytes?.length ?? 0 }, harBody(bytes, mime));
    });
  }
  const a = replay(ctx, ctl, req);
  if (!a) return real();
  const h = new Headers();
  for (const [k, v] of a.headers) {
    try {
      h.append(k, v);
    } catch {} // a header fetch() cannot hold (odd characters in another tool's file)
  }
  return new Response([204, 205, 304].includes(a.status) || req.method === 'HEAD' ? null : new Uint8Array(a.body), { status: a.status, headers: h });
}

async function firstBytes(res: Response, max: number): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let n = 0;
  const reader = res.body?.getReader();
  while (reader && n < max) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    n += value.byteLength;
  }
  if (n >= max) void reader?.cancel().catch(() => {});
  return Buffer.concat(parts);
}

// ───────────────────────────── recording ─────────────────────────────

interface Recorder {
  path: string;
  rows: { scope?: string; entry: object }[];
  bytes: number;
  /** bodies left out because the file was full, and requests not written at all */
  bare: number;
  dropped: number;
  dirty: boolean;
  /** the session whose recording of a scope counts: a retry starts its test's part over */
  owner: Map<string, string>;
  timer?: NodeJS.Timeout;
  /** how long the last write took: a large file is written less often */
  cost: number;
}

const recorders = new Map<string, Recorder>();
/** captures still being read from a browser: a file is written after them */
const pending = new Set<Promise<unknown>>();
let onExit = false;

export function track<T>(p: Promise<T>): Promise<T> {
  const q = p.catch(() => {}).finally(() => pending.delete(q));
  pending.add(q);
  return p;
}

function recorder(path: string): Recorder {
  let r = recorders.get(path);
  if (!r) {
    r = { path, rows: [], bytes: 0, bare: 0, dropped: 0, dirty: false, owner: new Map(), cost: 0 };
    if (existsSync(path)) for (const e of readLog(path)) r.rows.push({ entry: e, ...(typeof e._scope === 'string' ? { scope: e._scope } : {}) });
    recorders.set(path, r);
    if (!onExit) {
      onExit = true;
      process.once('exit', () => {
        for (const x of recorders.values()) write(x);
      });
    }
  }
  return r;
}

/** Start a recording: it replaces what the same scope (a test, or no test at all) recorded before and keeps the rest. */
function startRecording(ctl: HarControl): void {
  const r = recorder(ctl.file);
  r.rows = r.rows.filter((x) => x.scope !== ctl.scope);
  r.owner.set(ctl.scope ?? '', ctl.id);
  r.dirty = true;
}

/** Add one exchange to the session's recording (masked). Written shortly after, and at flushHars(). */
export function record(ctx: Pick<SessionCtx, 'guard'>, ctl: HarControl, row: HarRow): void {
  const r = recorder(ctl.file);
  const scope = ctl.scope ?? '';
  // the first one from a session of an earlier process owns its scope again
  if (!r.owner.has(scope)) r.owner.set(scope, ctl.id);
  if (r.owner.get(scope) !== ctl.id) return;
  if (r.rows.length >= MAX_ENTRIES) return void r.dropped++;
  const m = maskRow(row, (s) => ctx.guard.redact(s));
  const size = m.body?.text.length ?? 0;
  if (r.bytes + size > MAX_HAR_TOTAL) {
    delete m.body;
    m.note = 'body left out: the file is full';
    r.bare++;
  } else r.bytes += size;
  r.rows.push({ entry: { ...harEntry(m), ...(ctl.scope !== undefined ? { _scope: ctl.scope } : {}) }, ...(ctl.scope !== undefined ? { scope: ctl.scope } : {}) });
  r.dirty = true;
  r.timer ??= setTimeout(() => {
    r.timer = undefined;
    write(r);
  }, Math.max(500, r.cost * 20)).unref();
}

function write(r: Recorder): void {
  if (!r.dirty) return;
  const t0 = performance.now();
  r.dirty = false;
  try {
    mkdirSync(dirname(r.path), { recursive: true });
    const tmp = `${r.path}.${process.pid}.tmp`;
    writeFileSync(tmp, buildHarLog(r.rows.map((x) => x.entry), VERSION), { mode: 0o600 });
    renameSync(tmp, r.path);
    files.delete(r.path);
  } catch (e) {
    process.stderr.write(`agentsurf: could not write ${r.path}: ${(e as Error).message}\n`);
  }
  r.cost = performance.now() - t0;
}

/** Write what has been recorded, after the captures under way (at most 2 s). Returns a line per file (or for `path`). */
export async function flushHars(path?: string): Promise<string[]> {
  if (pending.size) await Promise.race([Promise.allSettled([...pending]), new Promise((ok) => setTimeout(ok, 2000).unref())]);
  const out: string[] = [];
  for (const r of recorders.values()) {
    if (path && r.path !== path) continue;
    write(r);
    out.push(`${r.path} (${r.rows.length} request${r.rows.length === 1 ? '' : 's'}${r.bare ? `, ${r.bare} without their bodies: the file is full` : ''}${r.dropped ? `, ${r.dropped} more left out` : ''})`);
  }
  return out;
}

// ───────────────────────────── route(har=…) ─────────────────────────────

/** Only these make their requests where a HAR can answer them. */
export function needHarEngine(har: boolean, tier: Tier): void {
  if (har && (tier === 'firefox' || tier === 'webkit' || tier === 'lightpanda')) throw new AwError('unsupported', `${tier} cannot record or replay a HAR`, "engine('auto') or engine('chrome'), or route(har='…', off=1) first");
}

/** Where a HAR may be read and written: the folders drop() takes files from; anywhere in a test run (the person's own files). */
function harPath(rc: RunCtx, name: string, write: boolean): string {
  let p = resolve(process.cwd(), name);
  if (!extname(p) || (write && !/\.har$/i.test(p))) p += '.har';
  if (rc.rt.opts.profileFiles) return p;
  let real = p;
  // the folder decides for a file that is not there yet; a link is followed to where it leads
  for (let up = p; ; up = dirname(up)) {
    if (existsSync(up)) {
      real = resolve(realpathSync(up), relative(up, p));
      break;
    }
    if (dirname(up) === up) break;
  }
  const inside = fileRoots(rc).some((r) => {
    const rel = relative(r, real);
    return !!rel && !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).some((s) => s.startsWith('.'));
  });
  if (!inside) throw new AwError('policy', `${clip(name, 120)} is outside the folders HAR files are kept in`, 'use a file in the working directory or the downloads folder; AGENTSURF_FILES adds more folders');
  return real;
}

let ids = 0;

/**
 * route(har='trace.har') answers this session's requests from the file · route(har='trace.har', update=1) records them ·
 * route('*\/api/*', har='api.har') only those · missing='pass' lets what is not in the file through · match='url' ignores
 * request bodies, match='path' the query too · route(har='trace.har', off=1) ends it.
 */
export async function harRoute(rc: RunCtx, st: Step, net: () => NetControl): Promise<void> {
  const o = st.opts;
  const bad = Object.keys(o).find((k) => !['har', 'update', 'missing', 'match', 'scope'].includes(k));
  if (bad) throw new AwError('bad_request', `route(har=…) does not take ${bad}=`, "a route of its own goes before the file: route('*/api/*', status=500, nth=2)");
  const update = !off(o.update);
  const missing = o.missing === undefined ? undefined : String(o.missing).toLowerCase();
  if (missing !== undefined && missing !== 'pass' && missing !== 'refuse') throw new AwError('bad_request', `missing is 'refuse' (the default) or 'pass', not '${missing}'`);
  const match = o.match === undefined ? undefined : String(o.match).toLowerCase();
  if (match !== undefined && match !== 'url' && match !== 'path') throw new AwError('bad_request', `match is 'url' (ignores request bodies) or 'path' (ignores the query too), not '${match}'`);
  const file = harPath(rc, String(o.har), update);
  const engine = rc.rec.engine;
  if (engine) needHarEngine(true, engine);
  const before = rc.rec.net?.har;
  if (before?.update) await flushHars(before.file);
  const ctl: HarControl = {
    file,
    id: `${process.pid}.${Date.now().toString(36)}.${++ids}`,
    ...(update ? { update: true } : {}),
    ...(missing === 'pass' ? { missing } : {}),
    ...(match ? { match: match as 'url' | 'path' } : {}),
    ...(st.args.length ? { only: String(st.args[0]) } : {}),
    ...(o.scope !== undefined ? { scope: String(o.scope) } : {}),
  };
  if (update) startRecording(ctl);
  const n = update ? 0 : load(file).n;
  net().har = ctl;
  // the open page was not loaded under this: the next open() of it fetches again
  rc.rec.opened = undefined;
  const only = ctl.only ? ` to ${ctl.only}` : '';
  rc.note(update ? `recording requests${only} to ${nameOf(file)} from the next open() or reload() on; route(har='${nameOf(file)}', off=1) ends it` : `requests${only} are answered from ${nameOf(file)} (${n} recorded); what is not in it is ${missing === 'pass' ? 'let through' : 'refused'}`);
}

/** route(har=…, off=1), and route(off=1): stop, and write what was recorded. */
export async function harOff(rc: RunCtx): Promise<boolean> {
  const net = rc.rec.net;
  const h = net?.har;
  if (!h) return false;
  net.har = undefined;
  rc.rec.opened = undefined;
  if (h.update) recorder(h.file); // (recorded by an earlier process: counted from the file)
  const wrote = h.update ? await flushHars(h.file) : [];
  recorders.delete(h.file); // written: another session still recording to it goes on from the file
  rc.note(h.update ? `saved HAR: ${wrote[0] ?? h.file}` : `requests are no longer answered from ${nameOf(h.file)}`);
  return true;
}

export function describeHar(h: HarControl): string {
  return `${h.only ?? 'every request'} → ${h.update ? `recorded to ${nameOf(h.file)}` : `answered from ${nameOf(h.file)}, else ${h.missing === 'pass' ? 'let through' : 'refused'}`}`;
}
