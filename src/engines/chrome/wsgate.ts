// WebSocket connections under the session guard (Chrome and Lightpanda). The Fetch domain never pauses a WebSocket
// handshake, in Chrome or in Lightpanda, so the URL policy that page.ts enforces on every other request would not see
// them. Two layers close that:
//
//   1. The gate (wsGate below, an init script in every document of the page, and in Chrome every dedicated worker):
//      `new WebSocket(url)` first asks Node, with a synchronous same-origin XHR to a secret path that the engine
//      pauses and answers itself (it never reaches the site). Node puts the URL to the guard (as the http(s) URL the
//      handshake is) and answers ok or no; a refused socket fails the way an unreachable server does (error, then close
//      1006), and the server never sees it. A shared worker gets the gate too; a service worker cannot ask (it has no
//      synchronous XHR) and is left to the backstop.
//   2. Chrome only, the network-level backstop: while the guard enforces anything, every ws:// and wss:// connection of
//      the page and its workers (dedicated, shared and service) is cut off (Network.emulateNetworkConditionsByRule,
//      offline), except the origins the gate approved. Page code that gets hold of an unwrapped WebSocket still cannot
//      reach a refused host.
//
// In Chrome, shared and service workers are attached paused at the browser (pool.ts) and handed to the page of the
// context they run in, which pauses their requests like its own (page.ts adoptWorker). Only in the user's own browser
// (shared mode, the default context of the user's profile) can a worker not be told to belong to a session: there the
// gate refuses `new SharedWorker()` and `navigator.serviceWorker.register()` while the guard enforces anything.
//
// Lightpanda has no per-URL network control (no emulateNetworkConditionsByRule, and its --block-urls does not apply to
// WebSockets), so there the gate is the enforcement. It captures every built-in it uses before any page script runs,
// so a page that patches XMLHttpRequest, URL, String or Reflect later cannot change its answer; the answer itself
// comes from Node over the network stack. Lightpanda 1.0.7 runs the init script in iframes and in windows the page
// opens, and does not run worker scripts at all.

/** what one ByRule entry carries (CDP Network.NetworkConditions) */
export interface NetRule {
  urlPattern: string;
  offline: boolean;
  latency: number;
  downloadThroughput: number;
  uploadThroughput: number;
}

/** the session's emulated network (emulate(offline=, throttle=)), which the rules must keep */
export interface NetCond {
  offline: boolean;
  latency: number;
  down: number;
  up: number;
}


/** The http(s) URL a WebSocket handshake is (ws -> http, wss -> https), or '' when it is not a WebSocket URL. */
export function wsHttpUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol === 'ws:') u.protocol = 'http:';
    else if (u.protocol === 'wss:') u.protocol = 'https:';
    else return '';
    return u.href;
  } catch {
    return '';
  }
}

/** The URLPattern (constructor string syntax) of every WebSocket URL of the origin of `url` (ws: or wss:), or ''. */
export function wsOriginPattern(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return '';
  }
  if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return '';
  // a host may carry characters URLPattern reads as syntax (`*`, `+`, `(`...): escape them; IPv6 brackets stay
  const host = u.hostname.replace(/[\\:*?+(){}]/g, '\\$&');
  return `${u.protocol}//${host}${u.port ? ':' + u.port : ''}/*`;
}

/**
 * The Network.emulateNetworkConditionsByRule list for a page whose guard enforces: the approved WebSocket origins
 * pass, every other ws:// and wss:// URL is offline (the first matching entry wins), and the session's emulated
 * network applies to everything else (an entry with an empty pattern), as Network.emulateNetworkConditions would.
 */
export function wsRules(approved: Iterable<string>, cond?: NetCond): NetRule[] {
  const base = { latency: cond?.latency ?? 0, downloadThroughput: cond?.down ?? -1, uploadThroughput: cond?.up ?? -1 };
  const out: NetRule[] = [];
  for (const urlPattern of new Set(approved)) if (urlPattern) out.push({ urlPattern, offline: !!cond?.offline, ...base });
  for (const urlPattern of ['ws://*:*/*', 'wss://*:*/*']) out.push({ urlPattern, offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  if (cond && (cond.offline || cond.latency || cond.down >= 0 || cond.up >= 0)) out.push({ urlPattern: '', offline: cond.offline, ...base });
  return out;
}

/**
 * The same list for a shared or service worker (and the workers it starts), with every web origin offline until the
 * guard has approved it. Chrome may resume such a worker before its request interception has reached it; a first
 * request that nobody asked about then ends here. `origins`: approved, as `https://host:port`.
 */
export function fencedRules(rules: NetRule[], origins: Iterable<string>, cond?: NetCond): NetRule[] {
  const base = { latency: cond?.latency ?? 0, downloadThroughput: cond?.down ?? -1, uploadThroughput: cond?.up ?? -1 };
  const out: NetRule[] = [];
  for (const o of origins) out.push({ urlPattern: `${o.replace(/^(https?:\/\/)(.*?)(:\d+)?$/, (_, scheme, host, port) => scheme + (host.startsWith('[') ? host : host.replace(/[\\:*?+(){}]/g, '\\$&')) + (port ?? ''))}/*`, offline: !!cond?.offline, ...base });
  for (const urlPattern of ['http://*:*/*', 'https://*:*/*']) out.push({ urlPattern, offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  return [...out, ...rules];
}

/** the gate's script for one document or worker: `path` is the page's secret check path, see wsGate */
export function wsGateSource(path: string, failOpen: boolean, refuseWorkers: boolean): string {
  return `(()=>{var __name=(f)=>f;(${wsGate.toString()})(self,${JSON.stringify(path)},${failOpen ? 'true' : 'false'},${refuseWorkers ? 'true' : 'false'})})()`;
}

/**
 * Runs in the page (main world, before any page script) or in a worker. Nothing here may reference anything outside
 * its own body: it is injected with toString().
 *
 * `path` is the secret same-origin path the engine answers (`?k=ws&u=<url>` or `?k=worker`) with `ok` or `no`.
 * `failOpen`: when the question cannot be asked (an opaque origin, sync XHR forbidden by the page's Permissions
 * Policy, a CSP that refuses the path), connect anyway and let the network-level backstop decide (Chrome); otherwise
 * the socket is refused (Lightpanda, popups).
 * `refuseWorkers`: shared and service workers ask first (k=worker) and are refused unless the engine says ok (Chrome
 * in the user's own browser, where they cannot be put under the guard).
 */
export function wsGate(g: any, path: string, failOpen: boolean, refuseWorkers: boolean): void {
  // built-ins the page cannot change from here on: captured before any page script runs
  const R = g.Reflect;
  const apply = R.apply;
  const construct = R.construct;
  const defineProperty = g.Object.defineProperty;
  const gopd = g.Object.getOwnPropertyDescriptor;
  const strSlice = g.String.prototype.slice;
  const strIndexOf = g.String.prototype.indexOf;
  // descriptors without a prototype: a page that puts `get` or `value` on Object.prototype cannot bend them
  const desc = (o: any): any => ({ __proto__: null, ...o });

  const install = (w: any, open: boolean): void => {
    if (!w || gopd(w, path)) return;
    defineProperty(w, path, desc({ value: true }));
    const Native = w.WebSocket;
    const XHR = w.XMLHttpRequest;
    const ET = w.EventTarget;
    if (typeof Native !== 'function' || typeof XHR !== 'function' || typeof ET !== 'function') return;
    const xOpen = XHR.prototype.open;
    const xSend = XHR.prototype.send;
    const xStatus = gopd(XHR.prototype, 'status').get;
    const xText = gopd(XHR.prototype, 'responseText').get;
    const URLc = w.URL;
    const href = gopd(URLc.prototype, 'href').get;
    const protocolGet = gopd(URLc.prototype, 'protocol').get;
    const protocolSet = gopd(URLc.prototype, 'protocol').set;
    const enc = w.encodeURIComponent;
    const Str = w.String;
    const DOMExc = w.DOMException;
    const TypeErr = w.TypeError;
    const Ev = w.Event;
    const CloseEv = w.CloseEvent || w.Event;
    const later = w.setTimeout;
    const addListener = ET.prototype.addEventListener;
    const dispatch = ET.prototype.dispatchEvent;
    const PromiseC = w.Promise;
    const reject = PromiseC.reject;
    const doc = w.document;
    const baseGet = doc ? gopd(w.Node.prototype, 'baseURI').get : null;
    // The location is fixed for the life of this global (a navigation makes a new one). A worker still paused before
    // its script has none yet (reading it then blocks): its getters are taken now and read at the first question.
    let origin = '';
    let here = '';
    let located = false;
    const WLP = !doc && w.WorkerLocation ? w.WorkerLocation.prototype : null;
    const wLoc = WLP && w.WorkerGlobalScope ? gopd(w.WorkerGlobalScope.prototype, 'location') : null;
    const wOrigin = WLP ? gopd(WLP, 'origin') : null;
    const wHref = WLP ? gopd(WLP, 'href') : null;
    const locate = (): void => {
      if (located) return;
      located = true;
      try {
        if (doc) {
          origin = Str(w.location.origin);
          here = Str(w.location.href);
        } else if (wLoc && wOrigin && wHref) {
          const l = apply(wLoc.get, w, []);
          origin = Str(apply(wOrigin.get, l, []));
          here = Str(apply(wHref.get, l, []));
        }
      } catch {}
    };
    if (doc) locate();

    /** 'ok' or 'no' from the engine, '' when the question could not be asked */
    const ask = (k: string, u: string): string => {
      locate();
      if (apply(strSlice, origin, [0, 7]) !== 'http://' && apply(strSlice, origin, [0, 8]) !== 'https://') return '';
      try {
        const x = construct(XHR, []);
        apply(xOpen, x, ['GET', origin + path + '?k=' + k + '&u=' + enc(u), false]);
        apply(xSend, x, []);
        return apply(xStatus, x, []) === 200 ? Str(apply(xText, x, [])) : '';
      } catch {
        return '';
      }
    };
    const syntax = (msg: string) => new DOMExc("Failed to construct 'WebSocket': " + msg, 'SyntaxError');

    /** a socket that fails as an unreachable server does: error, then close 1006 */
    const refused = (u: string, nt: any): any => {
      const ws = construct(ET, [], nt);
      let state = 0;
      let binary = 'blob';
      const handlers: Record<string, any> = {};
      const prop = (k: string, get: () => any, set?: (v: any) => void) => defineProperty(ws, k, desc({ get, set, configurable: true, enumerable: true }));
      prop('url', () => u);
      prop('readyState', () => state);
      prop('bufferedAmount', () => 0);
      prop('extensions', () => '');
      prop('protocol', () => '');
      prop('binaryType', () => binary, (v) => {
        if (v === 'blob' || v === 'arraybuffer') binary = v;
      });
      const types = ['open', 'message', 'error', 'close'];
      for (let i = 0; i < types.length; i++) {
        const t = types[i];
        prop('on' + t, () => handlers[t] ?? null, (v) => void (handlers[t] = typeof v === 'function' || (v && typeof v === 'object') ? v : null));
        apply(addListener, ws, [
          t,
          function (this: any, e: any) {
            const h = handlers[t];
            if (typeof h === 'function') apply(h, ws, [e]);
          },
        ]);
      }
      defineProperty(
        ws,
        'send',
        desc({
          value: function send() {
            if (state === 0) throw new DOMExc("Failed to execute 'send' on 'WebSocket': Still in CONNECTING state.", 'InvalidStateError');
          },
          configurable: true,
          writable: true,
        }),
      );
      defineProperty(
        ws,
        'close',
        desc({
          value: function close() {
            if (state < 2) state = 2;
          },
          configurable: true,
          writable: true,
        }),
      );
      later(() => {
        state = 3;
        apply(dispatch, ws, [new Ev('error')]);
        apply(dispatch, ws, [new CloseEv('close', { code: 1006, reason: '', wasClean: false })]);
      }, 0);
      return ws;
    };

    const W = function WebSocket(this: any, url: any, protocols?: any) {
      if (!new.target) throw new TypeErr("Failed to construct 'WebSocket': Please use the 'new' operator, this DOM object constructor cannot be called as a function.");
      // the URL once (a page object's toString could answer differently each time), resolved as the browser would
      const given = Str(url);
      locate();
      let u = '';
      let p = '';
      try {
        const parsed = new URLc(given, baseGet ? apply(baseGet, doc, []) : here);
        p = apply(protocolGet, parsed, []);
        if (p === 'http:') apply(protocolSet, parsed, ['ws:']);
        else if (p === 'https:') apply(protocolSet, parsed, ['wss:']);
        u = apply(href, parsed, []);
      } catch {
        throw syntax("The URL '" + given + "' is invalid.");
      }
      if (p !== 'http:' && p !== 'https:' && p !== 'ws:' && p !== 'wss:') throw syntax("The URL's scheme must be either 'http', 'https', 'ws', or 'wss'. '" + p + "' is not allowed.");
      if (apply(strIndexOf, u, ['#']) >= 0) throw syntax("The URL contains a fragment identifier ('" + apply(strSlice, u, [apply(strIndexOf, u, ['#']) + 1]) + "'). Fragment identifiers are not allowed in WebSocket URLs.");
      const answer = ask('ws', u);
      if (answer === 'ok' || (answer === '' && open)) return construct(Native, arguments.length > 1 ? [u, protocols] : [u], new.target);
      return refused(u, new.target);
    };
    const states = ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'];
    for (let i = 0; i < states.length; i++) defineProperty(W, states[i], desc({ value: i, enumerable: true }));
    defineProperty(W, 'length', desc({ value: 1, configurable: true }));
    defineProperty(W, 'prototype', desc({ value: Native.prototype, writable: false }));
    try {
      defineProperty(Native.prototype, 'constructor', desc({ value: W, configurable: true, writable: true }));
    } catch {}
    defineProperty(w, 'WebSocket', desc({ value: W, configurable: true, writable: true }));

    // shared and service workers, where nothing of theirs can be paused: none while the guard enforces anything
    const SW = refuseWorkers ? w.SharedWorker : undefined;
    if (typeof SW === 'function') {
      const S = function SharedWorker(this: any) {
        if (!new.target) throw new TypeErr("Failed to construct 'SharedWorker': Please use the 'new' operator, this DOM object constructor cannot be called as a function.");
        if (ask('worker', '') !== 'ok') throw new DOMExc("Failed to construct 'SharedWorker': refused by the session's policy.", 'SecurityError');
        return construct(SW, arguments, new.target);
      };
      defineProperty(S, 'prototype', desc({ value: SW.prototype, writable: false }));
      try {
        defineProperty(SW.prototype, 'constructor', desc({ value: S, configurable: true, writable: true }));
      } catch {}
      defineProperty(w, 'SharedWorker', desc({ value: S, configurable: true, writable: true }));
    }
    const SWC = refuseWorkers ? w.ServiceWorkerContainer : undefined;
    if (typeof SWC === 'function' && typeof SWC.prototype.register === 'function') {
      const nativeRegister = SWC.prototype.register;
      defineProperty(
        SWC.prototype,
        'register',
        desc({
          value: function register(this: any) {
            if (ask('worker', '') !== 'ok') return apply(reject, PromiseC, [new DOMExc("Failed to register a ServiceWorker: refused by the session's policy.", 'SecurityError')]);
            return apply(nativeRegister, this, arguments);
          },
          configurable: true,
          writable: true,
          enumerable: true,
        }),
      );
    }

    // a window the page opens is scripted before anything of its own runs: it gets the gate, refusing by default
    // (in Chrome the popup is closed and its network cut off; nothing of it may connect)
    const nativeOpen = w.open;
    if (typeof nativeOpen === 'function' && doc) {
      defineProperty(
        w,
        'open',
        desc({
          value: function open(this: any) {
            const win = apply(nativeOpen, this, arguments);
            try {
              install(win, false);
            } catch {}
            return win;
          },
          configurable: true,
          writable: true,
          enumerable: true,
        }),
      );
    }
  };
  install(g, failOpen);
}
