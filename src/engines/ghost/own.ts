// The host's half of the built-in DOM (dom/*): it makes the page's V8 context, evaluates the parts
// of the DOM inside it, and gives them the few things a page cannot do by itself.
//
// The page's global is a plain V8 global (vm.constants.DONT_CONTEXTIFY), so its scripts reach their
// globals at full speed. Everything the page touches is made in its own realm. What crosses here is
// primitives, byte arrays that are copied at once, and callbacks of the DOM's own closures. That keeps
// host objects, and with them the host's Function constructor, out of the page's hands; harden() takes
// the constructor away as well, for an exception V8 makes in this realm (a stack overflow in a host
// function). The process itself still runs under Node's permission model: this is one layer of several.

import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { randomFillSync, randomUUID } from 'node:crypto';
import { decodeHTML, decodeHTMLAttribute } from 'entities';
import { ActError } from './actions.ts';
import { pageErrorBridge } from './page-error.ts';
import { bindLineage } from './clock.ts';
import { installSurface } from './surface.ts';
import { installEvents } from './dom/events.ts';
import { installNodes } from './dom/nodes.ts';
import { installSelectors } from './dom/select.ts';
import { installParser } from './dom/parse.ts';
import { installCss } from './dom/css.ts';
import { installHtml } from './dom/html.ts';
import { installForms } from './dom/forms.ts';
import { installWindow } from './dom/window.ts';
import { installXPath } from './dom/xpath.ts';
import { installPage } from './dom/page.ts';
import type { LoadMsg, View, ViewHost } from './view.ts';

let hardened = false;
function harden(): void {
  if (hardened) return;
  hardened = true;
  // x.constructor.constructor('return process')(): there is nothing to call at the end of that chain
  for (const f of [function () {}, async function () {}, function* () {}, async function* () {}]) {
    try {
      Object.defineProperty(Object.getPrototypeOf(f), 'constructor', { value: undefined, writable: false, configurable: false });
    } catch {}
  }
}

const PARTS = ['href', 'origin', 'protocol', 'username', 'password', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'] as const;
const flat = (u: URL): string => PARTS.map((k) => (k === 'origin' && u.origin === 'null' ? 'null' : u[k])).join('\n');
const utf8 = new TextEncoder();
const decoders = new Map<string, TextDecoder>();
const text = (v: unknown): string => String((v as any)?.message ?? v).slice(0, 300);

export function decodeHtml(msg: Pick<LoadMsg, 'html' | 'contentType'>): string {
  const b = Buffer.from(msg.html.buffer, msg.html.byteOffset, msg.html.byteLength);
  let label = /charset\s*=\s*"?([^";\s]+)/i.exec(msg.contentType)?.[1];
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) label = 'utf-8';
  else if (b[0] === 0xff && b[1] === 0xfe) label = 'utf-16le';
  else if (b[0] === 0xfe && b[1] === 0xff) label = 'utf-16be';
  label ??= /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(b.toString('latin1', 0, 1024))?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(label).decode(b);
  } catch {
    return new TextDecoder().decode(b);
  }
}

let source: vm.Script | undefined;
/** compiled once per process: the page process is started ahead of need, so a page does not wait for this */
export function prepare(): void {
  harden();
  const parts = [installEvents, installNodes, installSelectors, installParser, installCss, installHtml, installForms, installWindow, installXPath, installPage, installSurface];
  source ??= new vm.Script(`[${parts.map((f) => '(' + f.toString() + ')').join(',\n')}]`, { filename: 'agentsurf:dom' });
}

/** a context with the whole DOM in it, waiting for a page */
interface Blank {
  win: any;
  K: any;
  hooks: any;
  safeError(e: unknown): unknown;
  bind(msg: LoadMsg, host: ViewHost): void;
}

let spare: Blank | undefined;
/** build the next page's context now, while nobody waits for it */
export function warm(): void {
  spare ??= blank();
}

function blank(): Blank {
  prepare();
  const ctx = vm.createContext((vm as any).constants.DONT_CONTEXTIFY) as any;
  const win = ctx;
  let msg!: LoadMsg;
  let host!: ViewHost;
  let clock!: ViewHost['clock'];
  const safeError = pageErrorBridge(ctx);
  const PageSyntaxError = win.SyntaxError;
  let K: any;

  // ───────────── running page code ─────────────
  const importer = (file: string) => ((spec: string, _s: unknown, attrs: unknown) => host.dynamicImport(spec, file, attrs)) as any;
  const run = (code: string, file: string, failed: (e: unknown) => void): void => {
    let script: vm.Script;
    try {
      script = new vm.Script(code, { filename: file, importModuleDynamically: importer(file) });
    } catch (e: any) {
      return failed(new PageSyntaxError(text(e)));
    }
    try {
      script.runInContext(ctx, { displayErrors: false, timeout: host.cpuMs });
    } catch (e: any) {
      if (e && e.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') host.cpuKilled();
      else failed(safeError(e));
    }
  };

  // ───────────── loads the DOM makes itself ─────────────
  const load = (kind: string, url: string, cb: (e: string | null, text: string, url: string, status: number) => void): void => {
    if (kind === 'style' && !msg.styles) return void clock.add('port', 0, () => cb(null, '', url, 200));
    if (/^data:/i.test(url)) {
      const m = /^data:([^,]*?)(;base64)?,([\s\S]*)$/i.exec(url);
      let body = '';
      try {
        if (m) body = m[2] ? Buffer.from(decodeURIComponent(m[3]), 'base64').toString('utf8') : decodeURIComponent(m[3]);
      } catch {}
      return void clock.add('port', 0, () => cb(m ? null : 'malformed data: URL', body, url, 200));
    }
    const doc = kind === 'frame';
    host.request({ kind: doc ? 'xhr' : kind, url, method: 'GET', headers: doc ? [['accept', 'text/html,application/xhtml+xml,*/*;q=0.8']] : [], body: null, credentials: doc ? 'same-origin' : 'include', mode: doc ? 'same-origin' : 'no-cors' }, (err, r) => {
      if (err) return cb(String(err), '', url, 0);
      const type = ((r.headers || []).find((h: string[]) => h[0].toLowerCase() === 'content-type') || ['', ''])[1];
      if (doc && !/html/i.test(type)) return cb('not a page', '', url, 0);
      cb(null, decodeHtml({ html: r.body, contentType: type }), String(r.url || url), +r.status || 0);
    });
  };

  // ───────────── crypto.subtle: the keys stay here ─────────────
  const keys: CryptoKey[] = [];
  const isKey = (v: any): v is CryptoKey => v instanceof (globalThis as any).CryptoKey;
  const keyJson = (k: CryptoKey) => {
    if (keys.length >= 2048) throw new RangeError('too many Web Crypto keys in this page');
    keys.push(k);
    const alg: any = { ...k.algorithm };
    if (alg.publicExponent) alg.publicExponent = [...alg.publicExponent];
    return { id: keys.length - 1, type: k.type, extractable: k.extractable, algorithm: alg, usages: k.usages };
  };
  const subtle = (m: string, json: string, bytes: Uint8Array[], ids: number[], cb: (e: string | null, kind?: string, v?: any, n?: number) => void): void => {
    const data = Array.from(bytes, (b) => Uint8Array.from(b));
    const held = Array.from(ids, (i) => keys[i]);
    const unpack = (v: any): any => {
      if (!v || typeof v !== 'object') return v;
      if (typeof v.$bytes === 'number') return data[v.$bytes];
      if (typeof v.$key === 'number') return held[v.$key];
      if (Array.isArray(v)) return v.map(unpack);
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unpack(x)]));
    };
    host.busy(1);
    const done = bindLineage((e: string | null, kind?: string, v?: any, n?: number) => {
      clock.add('port', 0, () => cb(e, kind, v, n));
      host.busy(-1);
    });
    Promise.resolve()
      .then(() => (webcrypto.subtle as any)[m](...unpack(JSON.parse(json))))
      .then((v: any) => {
        if (v instanceof ArrayBuffer) done(null, 'bytes', new Uint8Array(v), v.byteLength);
        else if (isKey(v)) done(null, 'key', JSON.stringify(keyJson(v)));
        else if (v && isKey(v.publicKey)) done(null, 'pair', JSON.stringify([keyJson(v.publicKey), keyJson(v.privateKey)]));
        else done(null, 'json', JSON.stringify(v ?? null));
      })
      .catch((e: unknown) => done(text(e)));
  };

  // ───────────── the way out ─────────────
  const raw: Record<string, (...a: any[]) => any> = {
    // (asked while the context is built, before there is a page)
    perf: () => (clock ? clock.now() : 0),
    now: () => (clock ? clock.dateNow() : Date.now()),
    error: (s: string) => host.error(s),
    console: (s: string) => host.consoleError([s]),
    note: (kind: string, s: string) => host.note(kind, s),
    timer: (kind: any, delay: number, fn: () => void, repeat: boolean) => clock.add(kind, delay, fn, repeat),
    cancel: (id: number, kind: any) => clock.cancel(id, kind),
    url: (u: string, base?: string) => {
      const x = URL.parse(u, base);
      return x ? flat(x) : undefined;
    },
    urlSet: (u: string, k: (typeof PARTS)[number], v: string) => {
      const x = URL.parse(u);
      if (!x) return undefined;
      if (k === 'href' && !URL.canParse(v)) return undefined;
      (x as any)[k] = v;
      return flat(x);
    },
    entities: (s: string, inAttribute: boolean) => (s.includes('&') ? (inAttribute ? decodeHTMLAttribute(s) : decodeHTML(s)) : s),
    unescape: (s: string) => {
      const out: number[] = [];
      const b = utf8.encode(s);
      for (let i = 0; i < b.length; i++) {
        const n = b[i] === 37 ? parseInt(String.fromCharCode(b[i + 1], b[i + 2]), 16) : NaN;
        if (n === n && /^[0-9a-f]{2}$/i.test(String.fromCharCode(b[i + 1], b[i + 2]))) {
          out.push(n);
          i += 2;
        } else out.push(b[i]);
      }
      return new TextDecoder().decode(Uint8Array.from(out));
    },
    utf8: (s: string, to: Uint8Array) => utf8.encodeInto(s, new Uint8Array(to.buffer, to.byteOffset, to.byteLength)).written,
    encoding: (label: string) => {
      try {
        return new TextDecoder(label).encoding;
      } catch {
        return undefined;
      }
    },
    decode: (label: string, b: Uint8Array, fatal: boolean, ignoreBOM: boolean) => {
      const key = label + fatal + ignoreBOM;
      let d = decoders.get(key);
      if (!d) {
        d = new TextDecoder(label, { fatal, ignoreBOM });
        if (decoders.size < 128) decoders.set(key, d);
      }
      return d.decode(new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
    },
    btoa: (s: string) => Buffer.from(s, 'latin1').toString('base64'),
    atob: (s: string) => Buffer.from(s, 'base64').toString('latin1'),
    base64: (b: Uint8Array) => Buffer.from(b.buffer as ArrayBuffer, b.byteOffset, b.byteLength).toString('base64'),
    random: (b: Uint8Array) => void randomFillSync(new Uint8Array(b.buffer, b.byteOffset, b.byteLength)),
    uuid: () => randomUUID(),
    copy: (from: Uint8Array, to: Uint8Array) => void new Uint8Array(to.buffer, to.byteOffset, to.byteLength).set(from),
    subtle,
    load,
    run,
    navigate: (url: string, method: 'GET' | 'POST', why: any, replace: boolean, body?: string, contentType?: string, delta?: number) =>
      host.navigate({ url, method, why, replace: !!replace, ...(body !== undefined ? { body: utf8.encode(body), contentType } : {}), ...(delta ? { delta } : {}) }),
    importMap: (s: string) => host.importMap(s),
    preload: (url: string) => host.modules().preload(url),
    module: (el: any, inline: string | null, src: string | null, base: string, then: () => void) => {
      host.busy(1);
      void host.modules().runScript(el, inline, src, base).finally(() => {
        clock.add('port', 0, then);
        host.busy(-1);
      });
    },
    getCookie: () => host.getCookie(),
    setCookie: (v: string) => host.setCookie(v),
    fetch: (spec: any, cb: any) => {
      const answer = K.answer(cb);
      return host.request(spec, (err, r) => {
        if (err) return answer(String(err));
        const b = r.body instanceof Uint8Array ? r.body : new Uint8Array(0);
        answer(null, String(r.url), +r.status, String(r.statusText || ''), (r.headers || []).map((h: string[]) => h[0] + '\n' + String(h[1]).replace(/\n/g, ' ')).join('\n'), b, b.length, !!r.redirected);
      });
    },
    abort: (rid: number) => host.abort(rid),
  };
  // no exception of this realm reaches the page
  const api: any = Object.create(null);
  for (const k of Object.keys(raw)) {
    const f = raw[k];
    api[k] = (...a: any[]) => {
      try {
        // Object payloads go through explicit callback adapters in this file.
        const value = f(...a);
        return value === null || (typeof value !== 'object' && typeof value !== 'function') ? value : undefined;
      } catch {
        return undefined;
      }
    };
  }

  // ───────────── putting it together ─────────────
  const [events, nodes, selectors, parser, css, html, forms, window, xpath, page, surface] = source!.runInContext(ctx) as any[];
  K = events(win, api);
  nodes(win, api, K);
  selectors(win, api, K);
  parser(win, api, K);
  css(win, api, K);
  html(win, api, K);
  forms(win, api, K);
  window(win, api, K);
  xpath(win, api, K);
  page(win, api, K);
  const hooks = surface(win, api, { idBase: 1, streams: {} });
  return {
    win,
    K,
    hooks,
    safeError,
    bind(m, h) {
      msg = m;
      host = h;
      clock = h.clock;
    },
  };
}

export function openOwn(msg: LoadMsg, host: ViewHost): View {
  const { win, K, hooks, safeError, bind } = spare ?? blank();
  spare = undefined;
  bind(msg, host);
  K.begin(msg.url, msg.referrer, msg.idBase);
  for (const [k, v] of [['userAgent', msg.userAgent], ['appVersion', msg.userAgent.replace(/^Mozilla\//, '')]]) Object.defineProperty(win.navigator, k, { get: win.Function(`return ${JSON.stringify(v)}`), configurable: true });
  for (const [store, data] of [['localStorage', msg.local], ['sessionStorage', msg.session]] as const) for (const k of Object.keys(data || {})) win[store].setItem(k, String(data[k]));
  host.ready(win, win);

  return {
    win,
    ctx: win,
    hooks,
    start() {
      try {
        K.start(decodeHtml(msg));
      } catch (e: any) {
        if (e?.name === 'QuotaExceededError') throw new ActError('too_large', 'the page exceeded its HTML parser limits');
        throw e;
      }
    },
    listens: (el) => K.listens(el),
    hover(el) {
      if (K.hovered === el) return;
      K.hovered = el;
      K.ver++;
    },
    report: (e, url) => K.report(safeError(e), url),
    rejected: (e) => K.rejected(safeError(e)),
    back() {
      if (K.at < 1) return false;
      win.history.back();
      return true;
    },
    travelling: () => false,
    styles: (fn) => fn(),
    close() {},
  };
}
