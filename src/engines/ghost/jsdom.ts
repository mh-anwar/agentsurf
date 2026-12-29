// The page process on jsdom, for comparisons (AGENTSURF_GHOST_DOM=jsdom). Our own DOM (own.ts) is the default.

import { jsdom, idl, reportException, installPatches, register } from './patches.ts';
import { installSurface } from './surface.ts';
import type { LoadMsg, View, ViewHost } from './view.ts';

export function openJsdom(msg: LoadMsg, host: ViewHost): View {
  installPatches();
  const { clock } = host;
  let win: any;
  let hooks: any;
  let backFrom = -1;

  const jsdomError = (e: any): void => {
    const type = e && e.type;
    const text = String((e && e.message) || e);
    if (type === 'unhandled-exception') {
      const detail = e.cause || e.detail;
      host.error(detail && detail.message ? `${detail.name || 'Error'}: ${detail.message}` : text);
    } else if (type === 'resource-loading') {
      const url = e.url || (text.match(/https?:\/\/\S+/) || [''])[0];
      if (url) host.error('could not load ' + url + (e.cause && e.cause.message ? ' (' + e.cause.message + ')' : ''));
    }
  };

  /** jsdom's own loads (scripts, stylesheets, frames) */
  const intercept = async (req: Request, element: any): Promise<Response> => {
    const tag = element && element.localName ? String(element.localName) : '';
    let kind = '';
    if (tag === 'script') kind = 'script';
    else if (tag === 'link' && msg.styles && /(^|\s)stylesheet(\s|$)/i.test(String(element.getAttribute && element.getAttribute('rel')))) kind = 'style';
    if (!kind) {
      // images, fonts, media, frames: never fetched
      if (tag === 'iframe' || tag === 'frame') return new Response('<!doctype html><title></title>', { headers: { 'content-type': 'text/html' } });
      if (tag === 'link') return new Response('', { headers: { 'content-type': 'text/css' } });
      if (!tag) throw new TypeError('this request is not available in the ghost engine');
      return new Response(null, { status: 204 });
    }
    const body = req.method !== 'GET' && req.method !== 'HEAD' ? new Uint8Array(await req.arrayBuffer()) : null;
    const headers: [string, string][] = [];
    req.headers.forEach((v, k) => headers.push([k, v]));
    const r = await new Promise<any>((resolve) => {
      host.request({ kind, url: req.url, method: req.method, headers, body, credentials: 'include', mode: 'no-cors' }, (err, res) => resolve(err ? { error: err } : res));
    });
    if (r.error) throw new TypeError(r.error);
    const status = r.status && r.status >= 200 && r.status <= 599 ? r.status : 502;
    return new Response(status === 204 || status === 205 || status === 304 ? null : r.body, { status, headers: (r.headers || []).filter(([k]: string[]) => k !== 'content-encoding' && k !== 'content-length') });
  };

  const moduleScript = (elImpl: any, parserInserted: boolean): void => {
    const el = idl.wrapperForImpl(elImpl);
    const docImpl = elImpl._ownerDocument;
    const base = String(win.document.baseURI);
    const srcAttr = el.getAttribute('src');
    let src: string | null = null;
    if (srcAttr !== null) {
      try {
        src = new URL(srcAttr, base).href;
      } catch {
        return;
      }
    }
    const inline = src === null ? el.textContent : null;
    const run = () => host.modules().runScript(el, inline, src, base);
    if (parserInserted && !el.hasAttribute('async') && Array.isArray(docImpl._scriptsToExecuteAfterParsing)) {
      // deferred like the spec says: in document order, after parsing, before DOMContentLoaded
      host.busy(1);
      // module scripts run one after the other, but their fetching need not
      if (src !== null) host.modules().preload(src);
      docImpl._scriptsToExecuteAfterParsing.push({ ready: null, execute: () => run().finally(() => host.busy(-1)) });
    } else {
      const release = typeof docImpl._delayLoadEvent === 'function' ? docImpl._delayLoadEvent() : () => {};
      run().finally(release);
    }
  };

  /** before the parser runs: surface, storage, identity, hooks */
  const boot = (w: any): void => {
    win = w; // the window handed to beforeParse is the contextified global
    const streams: Record<string, unknown> = {};
    for (const k of ['ReadableStream', 'WritableStream', 'TransformStream', 'TextEncoderStream', 'TextDecoderStream', 'CompressionStream', 'DecompressionStream', 'ByteLengthQueuingStrategy', 'CountQueuingStrategy'])
      if ((globalThis as any)[k]) streams[k] = (globalThis as any)[k];
    const lent = {
      timer: (kind: any, delay: number, fn: () => void, repeat: boolean) => clock.add(kind, delay, fn, repeat),
      cancel: (id: number, kind: any) => clock.cancel(id, kind),
      now: () => clock.dateNow(),
      perf: () => clock.now(),
      note: host.note,
      getCookie: host.getCookie,
      setCookie: host.setCookie,
      fetch: host.request,
      abort: host.abort,
      json: (v: unknown) => JSON.stringify(v),
      subtle: (m: string, args: any[], cb: (err: string | null, v?: any) => void) => {
        host.busy(1);
        const done = (e: string | null, v?: any) => {
          clock.add('port', 0, () => cb(e, v));
          host.busy(-1);
        };
        Promise.resolve()
          .then(() => (globalThis.crypto as any).subtle[m](...args))
          .then((v: any) => done(null, v), (e: any) => done(String((e && e.message) || e)));
      },
    };
    hooks = win.eval('(' + installSurface.toString() + ')')(win, lent, { idBase: msg.idBase, streams });
    try {
      Object.defineProperty(win.navigator, 'userAgent', { get: () => msg.userAgent, configurable: true });
      Object.defineProperty(win.navigator, 'appVersion', { get: () => msg.userAgent.replace(/^Mozilla\//, ''), configurable: true });
    } catch {}
    for (const [store, data] of [['localStorage', msg.local], ['sessionStorage', msg.session]] as const)
      for (const k of Object.keys(data || {}))
        try {
          win[store].setItem(k, String(data[k])); // (about:blank has none: reading it throws there, as in a browser)
        } catch {}
    host.ready(win, win);
    register({ win, cpuMs: host.cpuMs, navigate: host.navigate, note: host.note, cpuKilled: host.cpuKilled, dynamicImport: host.dynamicImport, moduleScript, importMap: host.importMap }, win);
  };

  const vc = new jsdom.VirtualConsole();
  vc.on('jsdomError', jsdomError);
  vc.on('error', (...a: unknown[]) => host.consoleError(a));
  const contentType = /charset=/i.test(msg.contentType) ? msg.contentType : 'text/html';
  new jsdom.JSDOM(Buffer.from(msg.html.buffer, msg.html.byteOffset, msg.html.byteLength), {
    url: msg.url,
    referrer: msg.referrer || undefined,
    contentType: /xhtml|\+xml/i.test(contentType) ? contentType : contentType.replace(/^[^;]*/, 'text/html'),
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    storageQuota: 5_000_000,
    virtualConsole: vc,
    resources: { interceptors: [jsdom.requestInterceptor((req: Request, info: { element: any }) => intercept(req, info.element))] },
    beforeParse: boot,
  });

  return {
    win,
    ctx: win,
    hooks,
    start() {}, // the constructor has parsed the document
    listens(el) {
      const ls = idl.implForWrapper(el)?._eventListeners;
      return !!ls && ['click', 'mousedown', 'pointerdown', 'mouseup'].some((t) => ls[t] && ls[t].length);
    },
    hover() {},
    report: (e, url) => reportException(win, e, url),
    rejected: () => false,
    back() {
      const sh = win._sessionHistory;
      if (!sh || sh._currentIndex <= 0) return false;
      backFrom = sh._currentIndex;
      win.history.back();
      return true;
    },
    travelling() {
      if (backFrom < 0) return false;
      const sh = win._sessionHistory;
      if (sh && sh._currentIndex === backFrom) return true;
      backFrom = -1;
      return false;
    },
    styles(fn) {
      // jsdom caches the full cascade of every element it resolves (~8 KB each) and the extractor
      // resolves all of them: drop the cache every few thousand elements so the peak stays bounded
      const docImpl = idl.implForWrapper(win.document);
      const gcs = win.getComputedStyle;
      let calls = 0;
      win.getComputedStyle = function (el: any, pseudo?: any) {
        if (++calls % 2000 === 0 && docImpl._styleCache) docImpl._styleCache.elements = null;
        return gcs.call(win, el, pseudo);
      };
      try {
        fn();
      } finally {
        win.getComputedStyle = gcs;
        if (docImpl._styleCache) docImpl._styleCache.elements = null;
      }
    },
    close() {
      win.close();
    },
  };
}
