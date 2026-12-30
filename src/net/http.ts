// The wire engine: plain HTTP, no JavaScript. Serves most agent traffic without a browser.
//
//  open() = for each hop: guard.checkUrl → (shared cache | single-flight) → politeness slot →
//           undici request with cookies → bounded streaming decompression → Set-Cookie into the
//           jar → manual redirect. The final hop is decoded, sniffed and parsed.
//  An HTML page's linked stylesheets (and what they @import) are fetched too, in parallel, each through the
//  guard and the politeness slots, bounded in number and time and kept by URL for a while: the parser reads
//  them for what hides text, so the wire tier hides what a browser hides (src/style.ts).
//
// DNS-rebinding defence: `checkAddress` runs inside the socket's DNS lookup (and on IP-literal
// hosts before connecting), so the address that is checked is the address that is connected to.

import dns from 'node:dns';
import net from 'node:net';
import { unescape as percentDecode } from 'node:querystring';
import { pipeline } from 'node:stream/promises';
import { Transform, type Readable } from 'node:stream';
import zlib from 'node:zlib';
import { Agent, ProxyAgent, buildConnector, type Dispatcher } from 'undici';
import { isFileOrigin } from '../localfiles.ts';
import { resolveText } from '../engines/text/document.ts';
import { parseDom, parseHtml, parsePlainHtml } from '../parse.ts';
import { domHost, walkPictures } from '../pictures/find.ts';
import { importsOf, parseSheet, styleSources, type Sheet } from '../style.ts';
import { hash } from '../tree.ts';
import type { Engine, Loaded, NavRequest, SessionCtx, Store } from '../types.ts';
import { AwError, BLANK } from '../types.ts';
import { detectBotWall } from './botwall.ts';
import { createPageCache, type CacheOptions, type PageCache, type RawHop } from './cache.ts';
import { decodeBody, isHtml, isTextual, parseContentType, sniff } from './decode.ts';
import { createLimiter, type Limiter, type LimiterOptions } from './polite.ts';
import { replayHop } from '../har.ts';
import { sending } from '../writes/index.ts';
import { basicChallenge, basicFor, mayAnswer, preemptiveBasic, rememberChallenge, sessionHeaders } from '../netcontrol.ts';

export type Resolver = (host: string) => Promise<{ address: string; family: 4 | 6 }[]>;

export interface WireOptions {
  /** connect-time address policy (SSRF / DNS rebinding). Return false to refuse. */
  checkAddress?: (ip: string, host: string) => boolean;
  /** custom DNS (tests, DoH); default dns.lookup with all addresses */
  resolve?: Resolver;
  /** DNS cache lifetime (default 30 s; 0 disables) */
  dnsCacheMs?: number;
  /** max decoded body bytes (default 8 MB) */
  maxBodyBytes?: number;
  maxRedirects?: number;
  acceptLanguage?: string;
  /** shared page cache, or a Store to build one on */
  cache?: PageCache | Store;
  cacheOptions?: CacheOptions;
  /** politeness limiter or its options; false disables (default: per-origin 6) */
  polite?: Limiter | LimiterOptions | false;
  /** longest Retry-After the engine will wait for its one retry (default 3000 ms) */
  retryAfterCapMs?: number;
  connectTimeoutMs?: number;
  /** keep-alive idle time for pooled sockets (default 10 s) */
  keepAliveMs?: number;
  /** TLS options for the connector (tests: a private CA) */
  tls?: { ca?: string | Buffer; rejectUnauthorized?: boolean };
  /** Configured browser for a certificate-chain hint. Never launches a browser. */
  tlsBrowser?: () => 'chrome' | 'firefox' | 'webkit' | undefined;
  /** default timeout when ctx.timeoutMs is 0 / missing (default 30 s) */
  defaultTimeoutMs?: number;
  /** send web requests through this HTTP(S) proxy (the proxy resolves host names, so the DNS check does not apply) */
  proxy?: string;
}

export const ACCEPT_READ = 'text/markdown, text/html;q=0.9, application/json;q=0.8, */*;q=0.5';
export const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const ACCEPT_ENCODING = typeof zlib.createZstdDecompress === 'function' ? 'gzip, deflate, br, zstd' : 'gzip, deflate, br';
const DEFAULT_UA = 'agentsurf/0.1 (+https://github.com/agentsurf)';
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const DROP_REQ = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'upgrade', 'te', 'trailer', 'expect']);
const MB = 1024 * 1024;

interface NetStats {
  opens: number;
  textScripts: number;
  textRequests: number;
  hops: number;
  redirects: number;
  originRequests: number;
  bytesIn: number;
  errors: number;
  botWalls: number;
  rateLimited: number;
  retries: number;
  truncated: number;
  addressRefused: number;
  dnsHits: number;
  dnsMisses: number;
  sheets: number;
  sheetHits: number;
  /** pages whose stylesheets were left alone: an empty shell on its way to a script engine */
  sheetSkips: number;
  sheetFails: number;
  sheetBytes: number;
}

/** linked stylesheets fetched for one page, imports included */
const MAX_SHEETS = 24;
/** how long a page waits for its stylesheets (they are fetched in parallel) */
const SHEET_WAIT_MS = 2500;
const SHEET_TTL_MS = 10 * 60_000;
/** an empty sheet: what a browser applies for a sheet it gets no CSS for (an error status, another type) */
const NO_SHEET: Sheet = { items: [], layers: [], bytes: 0 };

export interface WireEngine extends Engine {
  readonly cache?: PageCache;
  readonly limiter?: Limiter;
  /** the connection pool with the DNS-rebinding check; other engines send their requests through it */
  readonly dispatcher: Dispatcher;
  stats(): Record<string, number>;
}

class AddressRefused extends Error {
  code = 'EAW_ADDRESS';
  host: string;
  ip: string;
  constructor(host: string, ip: string) {
    super(`address ${ip} not allowed for ${host}`);
    this.host = host;
    this.ip = ip;
  }
}

export function createWireEngine(opts: WireOptions = {}): WireEngine {
  const maxBody = opts.maxBodyBytes ?? 8 * MB;
  const maxRedirects = opts.maxRedirects ?? 10;
  const acceptLanguage = opts.acceptLanguage ?? 'en-US,en;q=0.9';
  const retryCap = opts.retryAfterCapMs ?? 3000;
  const dnsTtl = opts.dnsCacheMs ?? 30_000;
  const st: NetStats = { opens: 0, textScripts: 0, textRequests: 0, hops: 0, redirects: 0, originRequests: 0, bytesIn: 0, errors: 0, botWalls: 0, rateLimited: 0, retries: 0, truncated: 0, addressRefused: 0, dnsHits: 0, dnsMisses: 0, sheets: 0, sheetHits: 0, sheetSkips: 0, sheetFails: 0, sheetBytes: 0 };

  const cache: PageCache | undefined = !opts.cache ? undefined : 'fetch' in opts.cache && 'key' in opts.cache ? (opts.cache as PageCache) : createPageCache(opts.cache as Store, opts.cacheOptions);
  const limiter: Limiter | undefined = opts.polite === false ? undefined : opts.polite && 'acquire' in opts.polite ? (opts.polite as Limiter) : createLimiter((opts.polite as LimiterOptions) ?? {});

  // ── DNS with a small positive cache and in-flight dedupe ──
  const dnsCache = new Map<string, { at: number; addrs: { address: string; family: 4 | 6 }[] }>();
  const dnsFlight = new Map<string, Promise<{ address: string; family: 4 | 6 }[]>>();
  const sysResolve: Resolver = (host) =>
    new Promise((resolve, reject) =>
      dns.lookup(host, { all: true, verbatim: true }, (err, addrs) => (err ? reject(err) : resolve(addrs.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }))))),
    );
  const resolver = opts.resolve ?? sysResolve;
  function resolveHost(host: string): Promise<{ address: string; family: 4 | 6 }[]> {
    const c = dnsTtl > 0 ? dnsCache.get(host) : undefined;
    if (c && Date.now() - c.at < dnsTtl) { st.dnsHits++; return Promise.resolve(c.addrs); }
    let p = dnsFlight.get(host);
    if (p) return p;
    st.dnsMisses++;
    p = resolver(host).then(
      (addrs) => {
        dnsFlight.delete(host);
        if (!addrs.length) throw Object.assign(new Error(`no addresses for ${host}`), { code: 'ENOTFOUND' });
        if (dnsTtl > 0) {
          if (dnsCache.size > 10_000) dnsCache.delete(dnsCache.keys().next().value!);
          dnsCache.set(host, { at: Date.now(), addrs });
        }
        return addrs;
      },
      (e) => { dnsFlight.delete(host); throw e; },
    );
    dnsFlight.set(host, p);
    return p;
  }

  const lookup = (hostname: string, options: { all?: boolean; family?: number }, cb: (...a: any[]) => void) => {
    resolveHost(hostname).then(
      (addrs) => {
        let ok = opts.checkAddress ? addrs.filter((a) => opts.checkAddress!(a.address, hostname)) : addrs;
        if (!ok.length) { st.addressRefused++; return cb(new AddressRefused(hostname, addrs[0].address)); }
        if (options.family === 4 || options.family === 6) {
          const fam = ok.filter((a) => a.family === options.family);
          if (fam.length) ok = fam;
        }
        if (options.all) cb(null, ok);
        else cb(null, ok[0].address, ok[0].family);
      },
      (e) => cb(e),
    );
  };

  const baseConnect = buildConnector({ lookup, timeout: opts.connectTimeoutMs ?? 10_000, ...(opts.tls ?? {}) } as any);
  const connect = (o: any, cb: any) => {
    const h = String(o.hostname ?? '').replace(/^\[|\]$/g, '');
    if (net.isIP(h) && opts.checkAddress && !opts.checkAddress(h, h)) {
      st.addressRefused++;
      cb(new AddressRefused(h, h), null);
      return;
    }
    return baseConnect(o, cb);
  };
  const keepAlive = { keepAliveTimeout: opts.keepAliveMs ?? 10_000, keepAliveMaxTimeout: 60_000 };
  const direct = new Agent({ ...keepAlive, connect, pipelining: 1 });
  const proxy = opts.proxy ? new ProxyAgent({ ...keepAlive, uri: opts.proxy }) : undefined;
  // Both wire and Ghost use this dispatcher. Never send the random local file URL
  // to a proxy. All ordinary web requests (even other loopback ports) still go through it.
  const agent = proxy ? direct.compose(dispatch => (request, handler) =>
    isFileOrigin(request.origin) ? dispatch(request, handler) : proxy.dispatch(request, handler)) : direct;

  // ── one origin request (with the Retry-After retry) ──
  async function originRequest(ctx: SessionCtx, url: URL, method: string, headers: Record<string, string>, body: string | Uint8Array | undefined, signal: AbortSignal, ownCookie?: string): Promise<RawHop> {
    let carried: string[] = [];
    for (let attempt = 0; ; attempt++) {
      const release = limiter ? await limiter.acquire(url.origin, signal) : undefined;
      let hop: RawHop;
      try {
        st.originRequests++;
        hop = await request(url, method, headers, body, signal);
      } finally {
        release?.();
      }
      if (carried.length) hop.setCookie = [...carried, ...hop.setCookie];
      if (attempt === 0 && (hop.status === 429 || hop.status === 503) && method === 'GET') {
        const wait = retryAfterMs(hop.headers['retry-after']);
        if (wait !== undefined && wait <= retryCap) {
          st.retries++;
          // a challenge cookie set on the 429 must go out on the retry
          if (hop.setCookie.length) {
            ctx.jar.setFromHeaders(url.href, hop.setCookie);
            carried = hop.setCookie;
            // …next to the Cookie the request brought itself
            const jar = ctx.jar.header(url.href);
            const c = jar && ownCookie ? `${jar}; ${ownCookie}` : jar || ownCookie;
            if (c) headers = { ...headers, cookie: c };
          }
          await sleep(wait, signal);
          continue;
        }
      }
      return hop;
    }
  }

  async function request(url: URL, method: string, headers: Record<string, string>, body: string | Uint8Array | undefined, signal: AbortSignal, limit = maxBody): Promise<RawHop> {
    const res = await agent.request({
      origin: url.origin,
      path: url.pathname + url.search,
      method: method as any,
      headers,
      body,
      signal,
      headersTimeout: 0,
      bodyTimeout: 0,
    });
    const h: Record<string, string> = {};
    let setCookie: string[] = [];
    for (const [k, v] of Object.entries(res.headers)) {
      if (v === undefined) continue;
      const key = k.toLowerCase();
      if (key === 'set-cookie') { setCookie = Array.isArray(v) ? v : [v]; continue; }
      h[key] = Array.isArray(v) ? v.join(', ') : v;
    }
    const status = res.statusCode;
    const hop: RawHop = { url: url.href, status, headers: h, setCookie, body: new Uint8Array(0) };
    if (method === 'HEAD' || status === 204 || status === 304 || (status >= 100 && status < 200)) {
      res.body.resume();
      return hop;
    }
    if (REDIRECTS.has(status) && h.location) {
      // redirect bodies are noise; read a little so the socket can be reused, then drop it
      const r = await readBody(res.body, [], 64 * 1024);
      hop.body = r.buf;
      return hop;
    }
    const declared = parseContentType(h['content-type']).mime;
    const len = Number(h['content-length']);
    if (Number.isFinite(len) && len > limit && declared && !isHtml(declared) && declared !== 'application/octet-stream' && !(h['content-encoding'] ?? '').trim()) {
      res.body.destroy();
      throw new AwError('too_large', `${declared} body is ${fmtBytes(len)} (limit ${fmtBytes(limit)})`);
    }
    const encs = (h['content-encoding'] ?? '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => s && s !== 'identity');
    const r = await readBody(res.body, encs, limit);
    if (signal.aborted) throw signal.reason; // a timeout mid-body is a timeout, not a short page
    hop.body = r.buf;
    if (r.truncated) hop.truncated = true;
    if (r.error) hop.error = r.error;
    st.bytesIn += r.buf.length;
    return hop;
  }

  // ── open ──
  async function open(ctx: SessionCtx, req: NavRequest): Promise<Loaded> {
    const t0 = performance.now();
    st.opens++;
    const timeoutMs = ctx.timeoutMs > 0 ? ctx.timeoutMs : (opts.defaultTimeoutMs ?? 30_000);
    const timer = AbortSignal.timeout(timeoutMs);
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, timer]) : timer;
    let url: URL;
    try {
      url = new URL(req.url);
    } catch {
      throw new AwError('bad_request', `invalid URL: ${req.url.slice(0, 200)}`);
    }
    if (req.url === BLANK) return { url: BLANK, status: 200, method: 'GET', contentType: 'text/html', bytes: 0, ms: 0, doc: parseHtml('', { url: BLANK }) };
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new AwError('unsupported', `the wire tier only loads http(s) URLs, not ${url.protocol}`);
    let method: 'GET' | 'POST' = req.method === 'POST' ? 'POST' : 'GET';
    let body = method === 'POST' ? req.body : undefined;
    let contentType = method === 'POST' ? req.contentType : undefined;
    let referer = req.referer;
    // headers() of the session first: a request's own headers win over them
    const extra: Record<string, string> = sessionHeaders(ctx.net);
    for (const [k, v] of Object.entries(req.headers ?? {})) {
      const key = k.toLowerCase();
      if (!DROP_REQ.has(key) && typeof v === 'string') extra[key] = v;
    }
    const events: string[] = [];
    const seen = new Set<string>();
    let cached = false;
    let auth: string | undefined;
    let answered = false;

    try {
      for (let hopNo = 0; ; hopNo++) {
        if (url.username || url.password) {
          // WHATWG percent-decode: a stray '%' (a password like 100%) is literal, never a URIError
          auth = 'Basic ' + Buffer.from(`${percentDecode(url.username)}:${percentDecode(url.password)}`).toString('base64');
          url.username = '';
          url.password = '';
        }
        const v = await ctx.guard.checkUrl(url.href, hopNo === 0 ? 'open' : 'redirect');
        if (!v.ok) throw new AwError('policy', v.reason);
        if (v.warn) events.push(v.warn);
        // an origin that has asked for credentials before gets them at once, as a browser would send them
        if (!auth) auth = preemptiveBasic(ctx, url.origin);
        if (signal.aborted) throw signal.reason;
        st.hops++;

        const headers: Record<string, string> = {
          'user-agent': ctx.userAgent || DEFAULT_UA,
          accept: req.read ? ACCEPT_READ : ACCEPT_HTML,
          'accept-language': acceptLanguage,
          'accept-encoding': ACCEPT_ENCODING,
        };
        const ref = refererFor(referer, url);
        if (ref) headers.referer = ref;
        if (body !== undefined && contentType) headers['content-type'] = contentType;
        if (auth) headers.authorization = auth;
        Object.assign(headers, extra);
        const cookie = ctx.jar.header(url.href);
        if (cookie) headers.cookie = extra.cookie ? `${cookie}; ${extra.cookie}` : cookie;

        let hop: RawHop;
        // (a recording needs the site's own answers, and a replayed one is not the site's: neither goes through the cache)
        const cacheable = cache && !ctx.net?.har && method === 'GET' && !headers.cookie && !headers.authorization && body === undefined;
        if (cacheable) {
          const variant = variantOf(headers.accept, headers['accept-language'], extra);
          // Navigation always checks the origin: GET links may perform actions, or reflect a
          // previous mutation. Reuse a body only when the origin confirms its validator.
          const r = await cache.fetch(cache.key(url.href, variant), (cond) => originRequest(ctx, url, method, { ...headers, ...cond }, undefined, signal), signal, !req.read);
          // (the shared answer names the address its first reader asked for, with that reader's #fragment)
          hop = r.hop.url === url.href ? r.hop : { ...r.hop, url: url.href };
          cached = r.via !== 'miss';
          if (r.via === 'revalidated') events.push('304 Not Modified'); // cached is set: the page notes add 'from shared cache'
        } else {
          const to = url;
          hop = await replayHop(ctx, { url: to.href, method, headers, body }, () => sending(ctx, { method, url: to.href, body, contentType, nav: true, direct: true }, () => originRequest(ctx, to, method, headers, body, signal, extra.cookie)));
          cached = false;
        }
        if (hop.setCookie.length) ctx.jar.setFromHeaders(url.href, hop.setCookie);
        // RFC 9111 §4.4: a successful POST invalidates what the shared cache holds for its URL and a
        // same-origin Location / Content-Location, so a read() right after it sees the change
        if (cache?.drop && method === 'POST' && hop.status < 400) {
          const targets = [url.href];
          for (const h of [utf8Header(hop.headers.location), hop.headers['content-location']]) {
            if (!h) continue;
            try { const t = new URL(h, url); if (t.origin === url.origin) targets.push(t.href); } catch { /* not a URL */ }
          }
          const lang = extra['accept-language'] ?? acceptLanguage;
          const accepts = extra.accept ? [extra.accept] : [ACCEPT_READ, ACCEPT_HTML];
          await Promise.all(targets.flatMap((t) => accepts.map((a) => cache.drop!(cache.key(t, variantOf(a, lang, extra))))));
        }

        // auth(): answer a basic-auth challenge once, for the page's own origin
        if (hop.status === 401 && ctx.net?.auth) {
          if (!auth && !answered && basicChallenge(hop.headers['www-authenticate']) && mayAnswer(ctx.net, url.origin, url.origin)) {
            auth = basicFor(ctx, url.origin);
            rememberChallenge(ctx.net, url.origin);
            answered = true;
            hopNo--; // the same request again, with credentials
            continue;
          }
          if (answered) events.push(`${url.host} rejected the credentials from auth()`);
        }

        const loc = utf8Header(hop.headers.location);
        if (REDIRECTS.has(hop.status) && loc) {
          let next: URL;
          try {
            next = new URL(loc, url);
          } catch {
            events.push(`ignored bad redirect Location: ${loc.slice(0, 120)}`);
            return await finish(ctx, signal, hop, method, events, cached, t0, req);
          }
          if (next.protocol !== 'http:' && next.protocol !== 'https:') throw new AwError('unsupported', `redirect to a ${next.protocol} URL`, 'open it with an app that handles that scheme');
          if (!next.hash && url.hash) next.hash = url.hash;
          if (hopNo + 1 > maxRedirects) throw new AwError('net', `too many redirects (more than ${maxRedirects})`);
          if (hop.status === 303 || ((hop.status === 301 || hop.status === 302) && method === 'POST')) {
            method = 'GET';
            body = undefined;
            contentType = undefined;
          }
          if (next.origin !== url.origin) {
            delete extra.authorization;
            delete extra.cookie;
            delete extra['proxy-authorization'];
            auth = undefined;
          }
          const loopKey = `${method} ${next.href} ${ctx.jar.header(next.href)}`;
          seen.add(`${method} ${url.href} ${cookie}`);
          if (seen.has(loopKey)) throw new AwError('net', `redirect loop at ${next.href.slice(0, 200)}`);
          st.redirects++;
          referer = url.href;
          url = next;
          continue;
        }
        return await finish(ctx, signal, hop, method, events, cached, t0, req);
      }
    } catch (e) {
      st.errors++;
      throw mapError(e, url, signal, ctx, timeoutMs, req);
    }
  }

  // ── stylesheets ──
  const sheetCache = new Map<string, { at: number; ttl: number; sheet: Sheet | null }>();
  const sheetFlight = new Map<string, Promise<Sheet | null>>();

  /**
   * The linked sheets of a page and what they @import, by URL: null for one that could not be read in time. Sheets a
   * guard refuses come back empty (a browser behind the same guard gets nothing for them either).
   */
  async function loadSheets(ctx: SessionCtx, hrefs: string[], page: string, signal: AbortSignal): Promise<Map<string, Sheet | null>> {
    const out = new Map<string, Sheet | null>();
    if (!hrefs.length) return out;
    const wait = AbortSignal.any([signal, AbortSignal.timeout(SHEET_WAIT_MS)]);
    const go = async (href: string, referer: string): Promise<void> => {
      if (out.has(href)) return;
      if (out.size >= MAX_SHEETS) {
        out.set(href, null);
        return;
      }
      out.set(href, null);
      const sheet = await loadSheet(ctx, href, referer, wait);
      out.set(href, sheet);
      if (sheet) await Promise.all(importsOf(sheet).map((h) => go(h, href)));
    };
    await Promise.all(hrefs.map((h) => go(h, page)));
    if (signal.aborted) throw signal.reason;
    return out;
  }

  async function loadSheet(ctx: SessionCtx, href: string, referer: string, signal: AbortSignal): Promise<Sheet | null> {
    let url: URL;
    try {
      url = new URL(href);
    } catch {
      return NO_SHEET;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return NO_SHEET;
    const v = await ctx.guard.checkUrl(url.href, 'sub');
    if (!v.ok) return NO_SHEET;
    if (ctx.net?.har) return fetchSheet(ctx, url, referer, signal);
    const hit = sheetCache.get(url.href);
    if (hit && Date.now() - hit.at < hit.ttl) {
      st.sheetHits++;
      sheetCache.delete(url.href);
      sheetCache.set(url.href, hit);
      return hit.sheet;
    }
    let p = sheetFlight.get(url.href);
    if (!p) {
      p = fetchSheet(ctx, url, referer, signal).finally(() => sheetFlight.delete(url.href));
      sheetFlight.set(url.href, p);
    }
    return p;
  }

  async function fetchSheet(ctx: SessionCtx, url: URL, referer: string, signal: AbortSignal): Promise<Sheet | null> {
    const key = url.href;
    const keep = (sheet: Sheet | null, ttl: number) => {
      if (ctx.net?.har) return sheet; // this session's own: not for the others
      sheetCache.set(key, { at: Date.now(), ttl, sheet });
      let bytes = 0;
      for (const e of sheetCache.values()) bytes += e.sheet?.bytes ?? 0;
      for (const [k, e] of sheetCache) {
        if (sheetCache.size <= 400 && bytes <= 64 * MB) break;
        sheetCache.delete(k);
        bytes -= e.sheet?.bytes ?? 0;
      }
      return sheet;
    };
    try {
      for (let hopNo = 0; hopNo < 5; hopNo++) {
        if (hopNo > 0) {
          const v = await ctx.guard.checkUrl(url.href, 'sub');
          if (!v.ok) return NO_SHEET;
        }
        const headers: Record<string, string> = {
          'user-agent': ctx.userAgent || DEFAULT_UA,
          accept: 'text/css,*/*;q=0.1',
          'accept-language': acceptLanguage,
          'accept-encoding': ACCEPT_ENCODING,
        };
        const ref = refererFor(referer, url);
        if (ref) headers.referer = ref;
        const cookie = ctx.jar.header(url.href);
        if (cookie) headers.cookie = cookie;
        st.sheets++;
        // the shared cache keeps a sheet across processes (sheets are long-lived and their URLs fingerprinted)
        const u = url;
        const hop = cache && !cookie && !ctx.net?.har
          ? (await cache.fetch(cache.key(u.href, 'text/css'), (cond) => originRequest(ctx, u, 'GET', { ...headers, ...cond }, undefined, signal), signal, false)).hop
          : await replayHop(ctx, { url: u.href, method: 'GET', headers }, () => originRequest(ctx, u, 'GET', headers, undefined, signal));
        if (hop.setCookie.length) ctx.jar.setFromHeaders(url.href, hop.setCookie);
        const loc = utf8Header(hop.headers.location);
        if (REDIRECTS.has(hop.status) && loc) {
          url = new URL(loc, url);
          if (url.protocol !== 'http:' && url.protocol !== 'https:') return NO_SHEET;
          continue;
        }
        // a browser applies no CSS from an error page, nor from a response that says it is something else
        const mime = parseContentType(hop.headers['content-type']).mime;
        if (hop.status >= 400 || (mime && mime !== 'text/css')) return keep(NO_SHEET, 60_000);
        if (hop.truncated || hop.error) {
          st.sheetFails++;
          return keep(null, 60_000);
        }
        const text = decodeBody(hop.body, parseContentType(hop.headers['content-type']).charset, false).text;
        st.sheetBytes += text.length;
        return keep(parseSheet(text, url.href), SHEET_TTL_MS);
      }
      return NO_SHEET;
    } catch {
      // too slow or unreachable: the page is read without it (and says so)
      st.sheetFails++;
      return keep(null, 30_000);
    }
  }

  // One page-initiated GET through the existing connection pool. No shared
  // response cache, retry or redirect. The document and its data share a deadline.
  async function textRequest(ctx: SessionCtx, url: URL, page: string, signal: AbortSignal): Promise<Uint8Array> {
    const verdict = await ctx.guard.checkUrl(url.href, 'sub');
    if (!verdict.ok) throw new AwError('policy', verdict.reason);
    const headers: Record<string, string> = {
      accept: '*/*', 'accept-language': acceptLanguage, 'accept-encoding': ACCEPT_ENCODING,
      'user-agent': ctx.userAgent || DEFAULT_UA, referer: refererFor(page, url)!,
    };
    const cookie = ctx.jar.header(url.href);
    if (cookie) headers.cookie = cookie;
    const hop = await sending(ctx, { method: 'GET', url: url.href, own: false }, async () => {
      const release = await limiter?.acquire(url.origin, signal);
      try {
        signal.throwIfAborted();
        st.originRequests++;
        st.textRequests++;
        return await request(url, 'GET', headers, undefined, signal, Math.min(maxBody, MB));
      } finally {
        release?.();
      }
    });
    if (hop.setCookie.length) ctx.jar.setFromHeaders(url.href, hop.setCookie);
    if (hop.error) throw hop.error;
    if (hop.truncated) throw new AwError('too_large', 'The page data exceeded the text reader’s limit');
    if (hop.status !== 200) throw new AwError('net', `The page data request returned HTTP ${hop.status}`, "Use engine('chrome') to open it in a browser");
    return hop.body;
  }

  async function finish(ctx: SessionCtx, signal: AbortSignal, hop: RawHop, method: 'GET' | 'POST', events: string[], cached: boolean, t0: number, req: NavRequest): Promise<Loaded> {
    const ct = parseContentType(hop.headers['content-type']);
    const mime = sniff(ct.mime, hop.body, hop.url);
    const html = isHtml(mime);
    if (hop.error && (!html || hop.body.length === 0)) throw hop.error;
    if (hop.error) events.push(`${hop.error.message}; showing the first ${fmtBytes(hop.body.length)}`);
    if (hop.truncated) {
      if (!html) throw new AwError('too_large', `${mime} body is larger than ${fmtBytes(maxBody)}`);
      st.truncated++;
      events.push(`page truncated at ${fmtBytes(maxBody)}`);
    }
    const out: Loaded = {
      url: hop.url,
      status: hop.status,
      method,
      contentType: mime,
      bytes: hop.body.length,
      ms: 0,
      headers: { ...hop.headers }, // coalesced waiters share one hop: never hand out the same object
    };
    if (cached) out.cached = true;
    let text: string | undefined;
    let candidate: Parameters<typeof resolveText>[0] | undefined;
    if (html) {
      text = decodeBody(hop.body, ct.charset, true).text;
      if (method === 'GET' && !hop.truncated && !hop.error) out.fetched = { url: hop.url, status: hop.status, headers: out.headers!, bytes: hop.body };
      const plain = parsePlainHtml(text);
      if (plain) {
        out.doc = plain;
        out.pictures = () => ({ base: hop.url, items: [] });
      } else {
        const dom = parseDom(text);
        const sources = styleSources(dom, hop.url);
        const hrefs = sources.sources.flatMap((x) => (x.href ? [x.href] : []));
        // an empty shell goes on to a script engine: its stylesheets (seconds, on some sites) would be read for nothing
        const bare = req.hollow && hrefs.length && thinText(dom) ? parseHtml(text, { dom, url: hop.url, sheets: new Map(), sources }) : undefined;
        if (bare && await req.hollow!(bare, hop.status)) {
          st.sheetSkips++;
          out.doc = bare;
        } else {
          const sheets = await loadSheets(ctx, hrefs, hop.url, signal);
          let unread = 0;
          for (const v of sheets.values()) if (!v) unread++;
          if (unread) events.push(`${unread} stylesheet${unread > 1 ? 's' : ''} could not be read: text only ${unread > 1 ? 'they hide' : 'it hides'} may show here`);
          out.doc = parseHtml(text, { dom, url: hop.url, sheets, sources });
        }
        out.pictures = () => walkPictures(domHost(dom, hop.url));
        // An automatic read can consume one inline text script. Explicit engine
        // choices, partial responses, external styles and policy decisions stay
        // on the normal route. Never use a redirected page to restore a profile.
        if (req.resolveText && out.fetched && hop.status === 200 && method === 'GET' && new URL(req.url).href === hop.url &&
            ct.mime === 'text/html' && text.length <= 128 * 1024 && /^\s*<!doctype\s+html\s*>/i.test(text) &&
            text.includes('textContent') && !text.includes('\0') && !sources.sources.length && out.doc.meta.scripts === 1 &&
            (out.doc.meta.jsBytes ?? 0) <= 8192 && !ctx.net && !ctx.own && !ctx.emulate &&
            !Object.keys(ctx.storage[new URL(hop.url).origin] ?? {}).length &&
            !['content-security-policy', 'referrer-policy', 'refresh', 'content-disposition'].some(k => k in hop.headers)) candidate = dom;
      }
    } else if (isTextual(mime)) {
      text = decodeBody(hop.body, ct.charset, mime.includes('xml')).text;
      out.body = { text };
    } else {
      out.body = { bytes: hop.body };
    }
    const wall = detectBotWall({ status: hop.status, headers: hop.setCookie.length ? { ...hop.headers, 'set-cookie': hop.setCookie.join('\n') } : hop.headers, text: text ?? '', mime });
    // a 402 is reported from the status: escalating would launch a browser the site refuses the same way
    if (wall && wall !== '402 blocked') {
      st.botWalls++;
      out.escalate = `bot wall (${wall})`;
    } else if (!wall && hop.status === 429) {
      // rate limiting, not a wall: a browser would only be refused the same way, so it is reported, not escalated
      // (a short Retry-After was already waited for once, in originRequest)
      st.rateLimited++;
      events.push(rateLimitNote(hop.headers['retry-after']));
    }
    if (!wall && candidate && out.doc && req.resolveText!(out.doc, hop.status)) {
      if (await resolveText(candidate, out.doc, hop.url, url => textRequest(ctx, url, hop.url, signal))) st.textScripts++;
    }
    if (events.length) out.events = events;
    out.ms = Math.round(performance.now() - t0);
    return out;
  }

  function mapError(e: unknown, url: URL, signal: AbortSignal, ctx: SessionCtx, timeoutMs: number, req: NavRequest): AwError {
    if (signal.aborted) {
      if (ctx.signal?.aborted) {
        const r = ctx.signal.reason;
        return r instanceof AwError ? r : new AwError('timeout', `aborted while loading ${url.host}`);
      }
      return new AwError('timeout', `timed out after ${timeoutMs} ms loading ${url.host}`, 'retry, or raise the timeout');
    }
    if (e instanceof AwError) return e;
    return netError(e, url, undefined, req.method === 'POST' ? undefined : opts.tlsBrowser);
  }

  return {
    tier: 'wire',
    cache,
    limiter,
    dispatcher: agent,
    async available() { return true; },
    open,
    async release() {},
    async close() {
      await direct.close().catch(() => direct.destroy());
      if (proxy) await proxy.close().catch(() => proxy.destroy());
    },
    stats(): Record<string, number> {
      const out: Record<string, number> = { ...st };
      if (cache) for (const [k, v] of Object.entries(cache.stats())) out[`cache_${k}`] = v;
      if (limiter) for (const [k, v] of Object.entries(limiter.stats())) out[`polite_${k}`] = v;
      return out;
    },
  };
}

// ───────────────────────────── body reading ─────────────────────────────

export function decoder(enc: string): Transform {
  const lenient = { finishFlush: zlib.constants.Z_SYNC_FLUSH };
  switch (enc) {
    case 'gzip':
    case 'x-gzip':
      return zlib.createGunzip(lenient);
    case 'deflate':
      return autoInflate();
    case 'br':
      return zlib.createBrotliDecompress({ finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH });
    case 'zstd':
      if (typeof zlib.createZstdDecompress === 'function') return zlib.createZstdDecompress() as unknown as Transform;
    // fall through
    default:
      throw new AwError('net', `unsupported content-encoding: ${enc}`);
  }
}

/** "deflate" is zlib-wrapped per the RFC, but many servers send raw deflate: decide on the first bytes. */
function autoInflate(): Transform {
  // zlib header: CM=8 and (CMF*256 + FLG) % 31 == 0
  let inner: zlib.Inflate | zlib.InflateRaw | undefined;
  const t = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      if (!inner) {
        const zl = chunk.length >= 2 && (chunk[0] & 0x0f) === 8 && ((chunk[0] << 8) | chunk[1]) % 31 === 0;
        inner = zl ? zlib.createInflate({ finishFlush: zlib.constants.Z_SYNC_FLUSH }) : zlib.createInflateRaw({ finishFlush: zlib.constants.Z_SYNC_FLUSH });
        inner.on('data', (d: Buffer) => t.push(d));
        inner.on('error', (e: Error) => t.destroy(e));
      }
      inner.write(chunk, () => cb());
    },
    flush(cb) {
      if (!inner) return cb();
      inner.once('end', () => cb());
      inner.end();
    },
  });
  return t;
}

async function readBody(body: Readable, encs: string[], limit: number): Promise<{ buf: Uint8Array; truncated: boolean; error?: AwError }> {
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  const sink = async function (source: AsyncIterable<Buffer>) {
    for await (const c of source) {
      if (size + c.length > limit) {
        chunks.push(c.subarray(0, limit - size));
        size = limit;
        truncated = true;
        return;
      }
      chunks.push(c);
      size += c.length;
    }
  };
  let error: AwError | undefined;
  try {
    if (!encs.length) await sink(body);
    else {
      const stages = encs.slice().reverse().map(decoder);
      await (pipeline as any)(body, ...stages, sink);
    }
  } catch (e) {
    if (!truncated) {
      const code = errCode(e);
      if (code.startsWith('Z_') || /incorrect header|invalid|unexpected end|decompress/i.test(String((e as Error)?.message))) {
        error = new AwError('net', `corrupt ${encs.join('+') || 'body'} encoding`);
      } else if (e instanceof AwError) {
        error = e;
      } else {
        error = netError(e, undefined, 'connection closed mid-body');
      }
    }
  } finally {
    if (truncated || error) body.destroy();
  }
  const buf = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size);
  return { buf: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), truncated, error };
}

// ───────────────────────────── helpers ─────────────────────────────

/** Little enough text outside scripts and styles that the page may be an empty shell (a cheap look, before judging it). */
function thinText(dom: any): boolean {
  let left = 4000;
  (function scan(nodes: any[], depth: number) {
    for (const n of nodes) {
      if (left <= 0) return;
      if (n.type === 'text') left -= n.data.trim().length;
      else if (n.type === 'tag' && n.name !== 'noscript' && n.name !== 'svg' && n.name !== 'template' && depth < 400) scan(n.children ?? [], depth + 1);
    }
  })(dom.children ?? [], 0);
  return left > 0;
}

function errCode(e: unknown): string {
  return String((e as { code?: string })?.code ?? '');
}

function allCodes(e: unknown, out: string[] = [], depth = 0): string[] {
  if (!e || typeof e !== 'object' || depth > 4) return out;
  const c = (e as { code?: unknown }).code;
  if (typeof c === 'string') out.push(c);
  const errs = (e as { errors?: unknown[] }).errors;
  if (Array.isArray(errs)) for (const x of errs) allCodes(x, out, depth + 1);
  allCodes((e as { cause?: unknown }).cause, out, depth + 1);
  return out;
}

/** Map a socket / undici error to a short agent-facing AwError. */
export function netError(e: unknown, url: URL | undefined, fallback = 'request failed', tlsBrowser?: WireOptions['tlsBrowser']): AwError {
  const host = url?.host ?? 'the server';
  const codes = allCodes(e);
  const has = (...c: string[]) => codes.some((x) => c.includes(x));
  const msg = String((e as Error)?.message ?? e);
  if (has('EAW_ADDRESS')) {
    const ae = findAddr(e);
    return new AwError('policy', `blocked: ${ae?.host ?? host} resolves to a disallowed address (${ae?.ip ?? '?'})`);
  }
  if (has('ENOTFOUND', 'EAI_NONAME', 'EAI_NODATA', 'EAI_FAIL')) return new AwError('net', `DNS lookup failed for ${url?.hostname ?? host}`, 'check the domain name');
  if (has('EAI_AGAIN')) return new AwError('net', `DNS temporarily failing for ${url?.hostname ?? host}`, 'retry shortly');
  if (has('ECONNREFUSED')) return new AwError('net', `connection refused by ${host}`);
  if (has('UND_ERR_CONNECT_TIMEOUT', 'ETIMEDOUT')) return new AwError('timeout', `connect to ${host} timed out`);
  if (has('UND_ERR_HEADERS_TIMEOUT')) return new AwError('timeout', `${host} sent no response headers in time`);
  if (has('UND_ERR_BODY_TIMEOUT')) return new AwError('timeout', `${host} stalled while sending the body`);
  if (has('EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL')) return new AwError('net', `${host} is unreachable`);
  const tls = codes.find((c) => /CERT|SSL|TLS|ERR_OSSL|SELF_SIGNED|UNABLE_TO_(?:VERIFY|GET)/.test(c));
  if (tls || /certificate|ssl|tls/i.test(msg)) return tlsError(host, codes, tls, msg, tlsBrowser);
  if (has('ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'ECONNABORTED')) return new AwError('net', `connection reset by ${host}${fallback === 'request failed' ? '' : ' (' + fallback + ')'}`);
  if (codes.some((c) => c.startsWith('HPE_')) || has('UND_ERR_INFO')) return new AwError('net', `${host} sent a malformed HTTP response`);
  if (has('UND_ERR_RES_CONTENT_LENGTH_MISMATCH', 'UND_ERR_REQ_CONTENT_LENGTH_MISMATCH')) return new AwError('net', `${host} sent a body that does not match its Content-Length`);
  if (has('UND_ERR_INVALID_ARG')) return new AwError('bad_request', `invalid request: ${msg.slice(0, 120)}`);
  if (has('UND_ERR_ABORTED', 'ABORT_ERR') || (e as Error)?.name === 'AbortError') return new AwError('timeout', `request to ${host} aborted`);
  return new AwError('net', `${fallback}: ${msg.slice(0, 120)}`);
}

function findAddr(e: unknown, depth = 0): AddressRefused | undefined {
  if (!e || typeof e !== 'object' || depth > 4) return undefined;
  if (e instanceof AddressRefused) return e;
  const errs = (e as { errors?: unknown[] }).errors;
  if (Array.isArray(errs)) for (const x of errs) { const f = findAddr(x, depth + 1); if (f) return f; }
  return findAddr((e as { cause?: unknown }).cause, depth + 1);
}

function tlsError(host: string, codes: string[], code: string | undefined, msg: string, tlsBrowser?: WireOptions['tlsBrowser']): AwError {
  const fail = (reason: string, hint?: string) => new AwError('net', `TLS error with ${host}: ${reason}`, hint);
  // A specific certificate failure takes precedence over any missing issuer in an aggregate error.
  if (codes.includes('CERT_HAS_EXPIRED')) return fail('certificate expired', 'Check your clock. If it is correct, ask the site owner to renew the certificate.');
  if (codes.includes('CERT_NOT_YET_VALID')) return fail('certificate not yet valid');
  if (codes.includes('CERT_REVOKED')) return fail('certificate revoked');
  if (codes.includes('ERR_TLS_CERT_ALTNAME_INVALID')) return fail('certificate does not match the host name');
  if (codes.includes('DEPTH_ZERO_SELF_SIGNED_CERT') || codes.includes('SELF_SIGNED_CERT_IN_CHAIN')) return fail('self-signed certificate');
  if (codes.includes('UNABLE_TO_VERIFY_LEAF_SIGNATURE') || codes.includes('UNABLE_TO_GET_ISSUER_CERT_LOCALLY') ||
      codes.includes('UNABLE_TO_GET_ISSUER_CERT') || codes.includes('CERT_UNTRUSTED')) {
    const browser = tlsBrowser?.();
    return fail('untrusted certificate chain', browser
      ? `A browser may trust a different chain. If available, try engine('${browser}') then open the URL again.`
      : 'Check that the server sends the full certificate chain and Node trusts the issuer.');
  }
  return fail(code ? code.toLowerCase().replace(/_/g, ' ') : msg.slice(0, 80));
}

/** the cache variant of a request: what besides the URL changes the response */
function variantOf(accept: string, lang: string, extra: Record<string, string>): string {
  return hash(`${accept}\n${lang}\n${Object.entries(extra).filter(([k]) => k !== 'referer' && k !== 'user-agent').sort().join('\n')}`);
}

/**
 * undici hands header values over as latin-1, but servers often put raw UTF-8 in Location and browsers
 * read it as UTF-8: `/café` must not become `/cafÃ©`. Bytes that are not valid UTF-8 stay as they are.
 */
function utf8Header(v: string | undefined): string | undefined {
  if (!v || !/[\x80-\xff]/.test(v) || /[^\x00-\xff]/.test(v)) return v;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(v, 'latin1'));
  } catch {
    return v;
  }
}

/** strict-origin-when-cross-origin, the browser default */
export function refererFor(from: string | undefined, to: URL): string | undefined {
  if (!from) return undefined;
  let f: URL;
  try { f = new URL(from); } catch { return undefined; }
  if (f.protocol !== 'http:' && f.protocol !== 'https:') return undefined;
  if (f.protocol === 'https:' && to.protocol === 'http:') return undefined;
  f.hash = '';
  f.username = '';
  f.password = '';
  if (f.origin === to.origin) return f.href;
  return f.origin + '/';
}

/** What the agent is told about a 429: it is rate limiting, and how long the site asks to wait if it says. */
export function rateLimitNote(retryAfter: string | undefined, now = Date.now()): string {
  const ms = retryAfterMs(retryAfter, now);
  const s = ms === undefined ? undefined : Math.ceil(ms / 1000);
  const wait = s === undefined ? 'wait a while before trying again' : s < 120 ? `it asks to wait ${s} s before trying again` : `it asks to wait ${Math.round(s / 60)} min before trying again`;
  return `the site is rate limiting requests (HTTP 429); ${wait}`;
}

/** Retry-After as ms (delta-seconds or HTTP-date), undefined if absent/unparseable. */
export function retryAfterMs(v: string | undefined, now = Date.now()): number | undefined {
  if (!v) return undefined;
  const s = v.trim();
  if (/^\d+$/.test(s)) return Number(s) * 1000;
  const t = Date.parse(s);
  return Number.isFinite(t) ? Math.max(0, t - now) : undefined;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(signal.reason); };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function fmtBytes(n: number): string {
  if (n >= MB) return `${+(n / MB).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}
