// The page of the built-in DOM: its document, the order its scripts run in, stylesheets, frames and
// the events that say how far it is. See events.ts for the rules of this directory.

export function installPage(win: any, host: any, K: any): void {
  const { S, HTML, attrOf, stateOf, fire } = K;
  const DOC = S.doc;
  const TAG = S.tag;
  const ST = S.state;
  const doc = K.newDocument();
  doc[ST].view = win;
  doc[ST].ready = 'loading';
  Object.defineProperty(win, 'document', { value: doc, configurable: false, enumerable: true });
  /** the page this context has been waiting for */
  K.begin = (url: string, referrer: string, idBase: number) => {
    doc[ST].url = url;
    doc[ST].referrer = referrer;
    K.ver++;
    win.origin = win.location.origin;
    win.performance.timeOrigin = host.now();
    win.__aw.next = idBase;
    K.entries.push({ url, state: null });
  };
  const soon = (fn: () => void) => host.timer('port', 0, fn, false);

  // ───────────── loading ─────────────
  /** what the load event still waits for */
  let loading = 0;
  let parsed = false;
  const early = new Map<string, any>();
  let earlyChars = 0;
  const load = (kind: string, url: string, cb: (e: string | null, text: string, url: string, status: number) => void) => {
    const key = kind + ' ' + url;
    const e = early.get(key);
    if (!e) return host.load(kind, url, cb);
    early.delete(key);
    if (e.got) {
      earlyChars -= e.got[1].length;
      cb.apply(null, e.got);
    } else e.cb = cb;
  };
  const fetchEarly = (kind: string, url: string) => {
    const key = kind + ' ' + url;
    if (early.size >= 256 || early.has(key)) return;
    const e: any = { got: null, cb: null };
    early.set(key, e);
    host.load(kind, url, (error: string | null, text: string, finalUrl: string, status: number) => {
      if (e.cb) e.cb(error, text, finalUrl, status);
      else if (earlyChars + text.length > 32 * 1024 * 1024) early.delete(key);
      else {
        earlyChars += text.length;
        e.got = [error, text, finalUrl, status];
      }
    });
  };
  const hold = () => {
    loading++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      loading--;
      finish();
    };
  };
  const JS = /^(?:(?:application|text)\/(?:x-)?(?:java|ecma)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/;
  const kindOf = (type: string | null, language: string | null): string => {
    if (type === null) type = language ? 'text/' + language : '';
    type = type.trim().toLowerCase();
    return !type || JS.test(type) ? 'classic' : type === 'module' || type === 'importmap' ? type : '';
  };

  /** ask for the scripts and stylesheets the markup names at once, not one after the other as the parser meets them */
  const lookAhead = (html: string) => {
    const base = /<base\s[^>]*?href\s*=\s*["']?([^"'\s>]+)/i.exec(html);
    const from = (base && host.url(base[1], doc.URL)?.split('\n')[0]) || doc.URL;
    const re = /<!--[\s\S]*?-->|<(noscript|template|textarea|title|style)\b[\s\S]*?<\/\1|<script\b((?:"[^"]*"|'[^']*'|[^>"'])*)>[\s\S]*?<\/script|<link\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
    const get = (s: string, k: string): string | null => {
      const m = new RegExp(`(?:^|\\s)${k}\\s*(?:=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+)))?(?=\\s|/|$)`, 'i').exec(s);
      return m ? host.entities(m[1] ?? m[2] ?? m[3] ?? '', true) : null;
    };
    let n = 0;
    for (let m = re.exec(html); m && n < 200; m = re.exec(html)) {
      const at = m[2] ?? m[3];
      if (at === undefined) continue;
      const to = get(at, m[2] !== undefined ? 'src' : 'href');
      const url = to && host.url(to.trim(), from)?.split('\n')[0];
      if (!url || !/^https?:/.test(url)) continue;
      if (m[2] !== undefined) {
        const kind = kindOf(get(at, 'type'), get(at, 'language'));
        if (kind === 'module') host.preload(url);
        else if (kind === 'classic' && get(at, 'nomodule') === null) fetchEarly('script', url);
        else continue;
      } else if (/(^|\s)stylesheet(\s|$)/i.test(get(at, 'rel') || '') && !/(^|\s)alternate(\s|$)/i.test(get(at, 'rel') || '') && get(at, 'disabled') === null) fetchEarly('style', url);
      else continue;
      n++;
    }
  };

  // ───────────── scripts ─────────────
  const deferred: ((next: () => void) => void)[] = [];
  const ordered: { el: any; ready: null | (() => void) }[] = [];
  const run = (el: any, code: string, file: string) => {
    const was = doc[ST].current;
    doc[ST].current = el.getRootNode() === doc ? el : null;
    host.run(code, file, (e: any) => K.report(e, file));
    doc[ST].current = was;
  };
  /** start a script element; true when the parser has to wait for it */
  const prepare = (el: any, byParser: boolean): boolean => {
    const st = stateOf(el);
    if (st.started || !el.isConnected || el[DOC] !== doc) return false;
    const src = attrOf(el, 'src');
    const text = K.textOf(el);
    if (src === null && !text) return false;
    const kind = kindOf(attrOf(el, 'type'), attrOf(el, 'language'));
    if (!kind) return false;
    st.started = true;
    // a browser with modules skips the fallback for one without; running both renders an app twice
    if (kind === 'classic' && attrOf(el, 'nomodule') !== null) return false;
    const url = src === null ? null : host.url(src.trim(), doc.baseURI)?.split('\n')[0];
    if (src !== null && (!src.trim() || !url)) {
      soon(() => fire(el, 'error'));
      return false;
    }
    if (kind === 'importmap') {
      if (src === null) host.importMap(text, doc.baseURI);
      return false;
    }
    if (kind === 'module') {
      const base = doc.baseURI;
      const go = (then: () => void) => host.module(el, src === null ? text : null, url, base, then);
      if (byParser && attrOf(el, 'async') === null) {
        if (url) host.preload(url);
        deferred.push(go);
      } else go(hold());
      return false;
    }
    if (src === null) {
      run(el, text, doc.URL);
      return false;
    }
    const finishOne = (e: string | null, code: string, final: string, status: number) => {
      if (e !== null || status >= 400) {
        if (e !== null) host.error('could not load ' + url + ' (' + e + ')');
        else host.error('could not load ' + url + ' (HTTP ' + status + ')');
        fire(el, 'error');
      } else {
        run(el, code, final);
        fire(el, 'load');
      }
    };
    if (byParser && attrOf(el, 'async') === null) {
      if (attrOf(el, 'defer') !== null) {
        let got: any[] | null = null;
        let go: (() => void) | null = null;
        load('script', url, (...a: any[]) => {
          got = a;
          if (go) go();
        });
        deferred.push((next) => {
          go = () => {
            finishOne.apply(null, got as any);
            next();
          };
          if (got) go();
        });
        return false;
      }
      load('script', url, (e, code, final, status) => {
        finishOne(e, code, final, status);
        soon(resume);
      });
      return true;
    }
    const release = hold();
    if (byParser || el.async) {
      load('script', url, (e, code, final, status) => {
        finishOne(e, code, final, status);
        release();
      });
      return false;
    }
    // inserted with async = false: they keep their order among themselves
    const slot: any = { ready: null };
    ordered.push(slot);
    load('script', url, (e, code, final, status) => {
      slot.ready = () => {
        finishOne(e, code, final, status);
        release();
      };
      while (ordered.length && ordered[0].ready) ordered.shift()!.ready!();
    });
    return false;
  };
  K.inserted.script = (el: any) => {
    if (el[S.ns] === HTML && !stateOf(el).parsing) prepare(el, false);
  };
  K.onChildren.script = (el: any) => {
    if (el.isConnected && !stateOf(el).parsing) prepare(el, false);
  };
  K.onAttr.script = (el: any, name: string, old: any, now: any) => {
    if (name === 'src' && old === null && now !== null && el.isConnected && !stateOf(el).parsing) prepare(el, false);
  };

  // ───────────── stylesheets and other links ─────────────
  const linked = (el: any) => {
    const rel = (attrOf(el, 'rel') || '').toLowerCase().split(/\s+/);
    const href = attrOf(el, 'href');
    if (!href || !el.isConnected || el[DOC] !== doc) return;
    const url = host.url(href.trim(), doc.baseURI)?.split('\n')[0];
    if (rel.includes('stylesheet') && !rel.includes('alternate') && attrOf(el, 'disabled') === null && url) {
      const st = stateOf(el);
      if (st.sheetUrl === url) return;
      st.sheetUrl = url;
      const release = hold();
      load('style', url, (e, css, final, status) => {
        if (st.sheetUrl === url) {
          const ok = e === null && status < 400;
          if (ok) K.linkSheet(el, css, final);
          K.ver++;
          fire(el, ok ? 'load' : 'error');
        }
        release();
      });
    } else if (rel.includes('preload') || rel.includes('modulepreload') || rel.includes('prefetch')) {
      // <link rel=preload as=style onload="this.rel='stylesheet'"> waits for this event; the bytes come when they are needed
      if (stateOf(el).told) return;
      stateOf(el).told = true;
      soon(() => fire(el, 'load'));
    }
  };
  K.inserted.link = (el: any) => {
    K.cssVer++;
    linked(el);
  };
  // a sheet is read when somebody asks for a style, but what it imports is fetched now
  const styled = (el: any) => {
    K.cssVer++;
    if (el.isConnected && /@import/i.test(K.textOf(el))) K.sheetOf(el);
  };
  K.inserted.style = K.onChildren.style = K.onAttr.style = styled;
  K.onAttr.link = (el: any, name: string) => {
    K.cssVer++;
    if (name === 'href' || name === 'rel' || name === 'disabled') linked(el);
  };
  K.onAttr.base = K.inserted.base = K.removed.base = () => void K.bases++;

  // ───────────── frames ─────────────
  // The markup of a frame from the page's own site is read, its scripts are not run.
  const frameOf = (el: any): any => {
    const st = stateOf(el);
    if (st.frame) return st.frame;
    const d = K.newDocument();
    K.parseInto(d, '<!DOCTYPE html><html><head></head><body></body></html>');
    const w: any = new win.EventTarget();
    const own = { document: d, parent: win, top: win, self: w, window: w, frameElement: el, closed: false, length: 0, location: { href: 'about:blank', toString: () => d.URL, reload() {}, replace() {}, assign() {} }, postMessage() {}, focus() {}, blur() {}, close() {}, stop() {}, getComputedStyle: (e: any, p: any) => win.getComputedStyle(e, p) };
    for (const [k, v] of Object.entries(own)) Object.defineProperty(w, k, { value: v, configurable: true, writable: true });
    return (st.frame = { document: d, window: w });
  };
  K.frame = (el: any): any => (el.isConnected ? (stateOf(el).foreign ? { document: null, window: frameOf(el).window } : frameOf(el)) : { document: null, window: null });
  const framed = (el: any) => {
    if (el[DOC] !== doc) return;
    const st = stateOf(el);
    const code = attrOf(el, 'srcdoc');
    const src = attrOf(el, 'src');
    const p = src && src.trim() ? host.url(src.trim(), doc.baseURI) : undefined;
    const url = p ? p.split('\n')[0] : 'about:blank';
    const key = code !== null ? 'srcdoc ' + code : url;
    if (st.framed === key) return;
    st.framed = key;
    const show = (html: string, at: string) => {
      const f = frameOf(el);
      K.refill(f.document, null);
      f.document[ST].url = at;
      f.window.location.href = at;
      K.parseInto(f.document, html);
      K.ver++;
      fire(el, 'load');
    };
    st.foreign = code === null && /^https?:/.test(url) && p!.split('\n')[1] !== win.location.origin;
    const release = hold();
    if (code !== null) soon(() => (show(code, doc.URL), release()));
    else if (/^https?:/.test(url) && !st.foreign)
      host.load('frame', url, (e: string | null, html: string, final: string, status: number) => {
        if (st.framed === key) {
          if (e === null && status < 400) show(html, final);
          else fire(el, 'load');
        }
        release();
      });
    else soon(() => {
      fire(el, 'load');
      release();
    });
  };
  for (const t of ['iframe', 'frame']) {
    K.inserted[t] = framed;
    K.onAttr[t] = (el: any, name: string) => {
      if ((name === 'src' || name === 'srcdoc') && el.isConnected) framed(el);
    };
  }

  // ───────────── the parser and the life of the document ─────────────
  let parser: any = null;
  let depth = 0;
  const hooks = {
    script(el: any): boolean {
      stateOf(el).parsing = false;
      stateOf(el).parsed = true;
      depth++;
      const inline = attrOf(el, 'src') === null;
      const wait = prepare(el, true);
      depth--;
      if (wait) return true;
      // promises an inline script has settled run before the parser goes on, as in a browser
      if (inline && stateOf(el).started && !depth) {
        soon(resume);
        return true;
      }
      return false;
    },
    popped(el: any) {
      if (el[TAG] === 'style') styled(el); // its text is all there now
    },
    end() {
      parsed = true;
      ready('interactive');
      after();
    },
  };
  const resume = () => parser && parser.resume();
  const ready = (s: string) => {
    doc[ST].ready = s;
    fire(doc, 'readystatechange');
  };
  /** scripts that waited for the end of the markup, one after the other, then DOMContentLoaded */
  const after = () => {
    const next = deferred.shift();
    if (next) return next(() => soon(after));
    fire(doc, 'DOMContentLoaded', { bubbles: true });
    listed = true;
    soon(finish);
  };
  let listed = false;
  let over = false;
  const finish = () => {
    if (!parsed || !listed || loading || over) return;
    over = true;
    ready('complete');
    fire(win, 'load');
    fire(win, 'pageshow', { persisted: false }, win.PageTransitionEvent);
    for (const el of K.select('img', doc, false)) if (el[S.ls] && el[S.ls].has('load')) fire(el, 'load');
    const auto = !doc[ST].active && K.select('[autofocus]', doc, true)[0];
    if (auto) auto.focus();
  };
  K.docWrite = (text: string) => {
    const s = doc[ST].current;
    if (!parsed) {
      // (a browser ignores document.write from a script that did not block the parser)
      if (s && attrOf(s, 'src') !== null && (attrOf(s, 'async') !== null || attrOf(s, 'defer') !== null || !stateOf(s).parsed)) return;
      parser.write(text);
      return;
    }
    if (s && attrOf(s, 'src') !== null) return;
    if (!opened) K.docOpen();
    parser.write(text);
  };
  let opened = false;
  K.docOpen = () => {
    if (!parsed || opened) return;
    opened = true;
    K.refill(doc, null);
    parser = K.parser(doc, '', { ...hooks, end() {} });
  };
  K.docClose = () => {
    if (!opened) return;
    opened = false;
    parser.close();
  };
  K.docReplace = (html: string) => {
    K.refill(doc, null);
    K.parseInto(doc, html);
  };

  /** the host's side of a page: what the engine asks of it */
  K.start = (html: string) => {
    lookAhead(html);
    parser = K.parser(doc, html, hooks);
    parser.run();
  };
  K.rejected = (reason: any): boolean => !fire(win, 'unhandledrejection', { cancelable: true, reason, promise: null }, win.PromiseRejectionEvent);
  /** network answers for ../surface.ts, rebuilt from primitives in this realm before any page code sees them */
  const U8 = win.Uint8Array;
  K.answer = (cb: any) => (error: string | null, url: string, status: number, statusText: string, headers: string, body: any, size: number, redirected: boolean) => {
    if (error !== null) return cb(error);
    const bytes = new U8(size);
    if (size) host.copy(body, bytes);
    const h: [string, string][] = [];
    const l = headers ? headers.split('\n') : [];
    for (let i = 0; i + 1 < l.length; i += 2) h.push([l[i], l[i + 1]]);
    cb(null, { url, status, statusText, headers: h, body: bytes, redirected });
  };
  void TAG;
}
