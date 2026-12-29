// The window of the built-in DOM: URL, encoders, files, storage, streams, crypto, history and
// location, ranges and traversal. What needs the network, timers or pixels is in ../surface.ts,
// which runs after this. See events.ts for the rules of this directory.

export function installWindow(win: any, host: any, K: any): void {
  const { S, TOKEN, HTML, expose, err, after, kidsOf, fire } = K;
  const P = S.parent;
  const NEXT = S.next;
  const PREV = S.prev;
  const FIRST = S.first;
  const LAST = S.last;
  const DOC = S.doc;
  const DATA = S.data;
  const ST = S.state;
  const { defineProperty } = Object;
  const def = (o: any, k: string, value: any) => defineProperty(o, k, { value, writable: true, configurable: true, enumerable: false });
  // taken now: a page can replace these on its window, and what crosses from the host must not pass through its hands
  const U8 = win.Uint8Array;
  const Buf = win.ArrayBuffer;

  // ───────────── the window as an object ─────────────
  class Window extends win.EventTarget {
    constructor(tok?: any) {
      super();
      if (tok !== TOKEN) throw new TypeError('Illegal constructor');
    }
  }
  expose('Window', Window);
  // window.someId is the element with that id: looked up only when nothing else has the name
  const names = new Proxy(Object.create(win.EventTarget.prototype), {
    has: (t, k) => k in t || (typeof k === 'string' && !!byId(k)),
    get: (t, k, r) => (typeof k !== 'string' || k in t ? Reflect.get(t, k, r) : byId(k)),
    getOwnPropertyDescriptor: () => undefined,
  });
  const byId = (k: string): any => {
    const d = win.document;
    if (!d || !k) return undefined;
    const l = d[ST].ids.get(k);
    return l && l.length ? d.getElementById(k) ?? undefined : undefined;
  };
  Object.setPrototypeOf(Window.prototype, names);
  Object.setPrototypeOf(win, Window.prototype);
  for (const k of ['window', 'self', 'frames', 'parent', 'top']) defineProperty(win, k, { value: win, configurable: k !== 'window', enumerable: true, writable: true });
  for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent']) def(win, k, win.EventTarget.prototype[k]);
  K.handlers(win, [...K.EVENTS, ...K.WINDOW_EVENTS]);
  K.handlers(win.Document.prototype, [...K.EVENTS, 'readystatechange', 'visibilitychange', 'fullscreenchange', 'pointerlockchange']);
  K.handlers(win.ShadowRoot.prototype, ['slotchange']);
  Object.assign(win, {
    innerWidth: 1280, innerHeight: 800, outerWidth: 1280, outerHeight: 800, devicePixelRatio: 1, screenX: 0, screenY: 0, screenLeft: 0, screenTop: 0, name: '', status: '', closed: false, length: 0, opener: null, frameElement: null,
    isSecureContext: true, origin: '', crossOriginIsolated: false,
  });
  def(win, 'screen', { width: 1280, height: 800, availWidth: 1280, availHeight: 800, availLeft: 0, availTop: 0, colorDepth: 24, pixelDepth: 24, orientation: { type: 'landscape-primary', angle: 0, addEventListener() {}, removeEventListener() {} } });
  def(win, 'queueMicrotask', function queueMicrotask(fn: any) {
    if (typeof fn !== 'function') throw new TypeError("Failed to execute 'queueMicrotask': parameter 1 is not of type 'Function'.");
    Promise.resolve().then(() => {
      try {
        fn();
      } catch (e) {
        K.report(e);
      }
    });
  });
  def(win, 'reportError', (e: any) => K.report(e));
  def(win, 'postMessage', function postMessage(data: any) {
    const d = win.structuredClone ? win.structuredClone(data) : data;
    host.timer('port', 0, () => fire(win, 'message', { data: d, origin: win.location.origin, source: win, ports: [] }, win.MessageEvent), false);
  });
  def(win, 'getSelection', () => selection);

  // console: errors are told to the agent, the rest is dropped
  const quiet: any = {};
  for (const k of 'log info debug warn table trace dir dirxml group groupCollapsed groupEnd time timeEnd timeLog count countReset clear profile profileEnd timeStamp'.split(' ')) quiet[k] = () => {};
  const show = (x: any): string => {
    try {
      return x && typeof x === 'object' && 'message' in x ? String(x.message) : String(x);
    } catch {
      return 'Object';
    }
  };
  quiet.error = (...a: any[]) => host.console(a.map(show).join(' '));
  quiet.assert = (ok: any, ...a: any[]) => void (ok || host.console('Assertion failed: ' + a.map(show).join(' ')));
  def(win, 'console', quiet);

  // ───────────── URL ─────────────
  const URLS = new WeakMap<any, any>();
  const PART = ['href', 'origin', 'protocol', 'username', 'password', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'];
  class URL {
    constructor(u: any, base?: any) {
      const p = host.url(String(u), base === undefined ? undefined : String(base));
      if (p === undefined) throw new TypeError(`Failed to construct 'URL': Invalid ${base === undefined ? '' : 'base '}URL`.replace('base URL', 'URL'));
      URLS.set(this, { p: p.split('\n'), q: null });
    }
    static canParse(u: any, base?: any) {
      return host.url(String(u), base === undefined ? undefined : String(base)) !== undefined;
    }
    static parse(u: any, base?: any) {
      return URL.canParse(u, base) ? new URL(u, base) : null;
    }
    static createObjectURL(b: any) {
      const storage = BYTES.get(b);
      if (!storage) throw new TypeError('object URLs require a Blob');
      const bytes = storage.length;
      if (blobs.size >= 1024 || blobBytes + bytes > 32 * 1024 * 1024) throw new win.DOMException('object URL budget exceeded', 'QuotaExceededError');
      const id = 'blob:' + win.location.origin + '/' + win.crypto.randomUUID();
      blobBytes += bytes;
      blobs.set(id, { value: b, bytes });
      return id;
    }
    static revokeObjectURL(u: any) {
      const key = String(u);
      const entry = blobs.get(key);
      if (entry) {
        blobBytes -= entry.bytes;
        blobs.delete(key);
      }
    }
    get searchParams() {
      const s = URLS.get(this);
      if (!s.q) {
        s.q = new URLSearchParams(s.p[9]);
        QUERY.get(s.q).url = this;
      }
      return s.q;
    }
    toString() {
      return URLS.get(this).p[0];
    }
    toJSON() {
      return URLS.get(this).p[0];
    }
  }
  const blobs = new Map<string, { value: any; bytes: number }>();
  let blobBytes = 0;
  PART.forEach((k, i) => {
    defineProperty(URL.prototype, k, {
      configurable: true,
      enumerable: true,
      get(this: any) {
        return URLS.get(this).p[i];
      },
      set(this: any, v: any) {
        if (k === 'origin') return;
        const s = URLS.get(this);
        const p = host.urlSet(s.p[0], k, String(v));
        if (p === undefined) {
          if (k === 'href') throw new TypeError("Failed to set the 'href' property on 'URL': Invalid URL");
          return;
        }
        s.p = p.split('\n');
        if (s.q && (k === 'search' || k === 'href')) QUERY.get(s.q).l = parseQuery(s.p[9]);
      },
    });
  });
  expose('URL', URL);
  def(win, 'webkitURL', URL);
  const QUERY = new WeakMap<any, any>();
  const plus = (s: string) => {
    s = s.replace(/\+/g, ' ');
    if (!s.includes('%')) return s;
    try {
      return decodeURIComponent(s);
    } catch {
      return host.unescape(s);
    }
  };
  const parseQuery = (s: string): [string, string][] =>
    s.replace(/^\?/, '').split('&').filter(Boolean).map((x) => {
      const i = x.indexOf('=');
      return i < 0 ? [plus(x), ''] : [plus(x.slice(0, i)), plus(x.slice(i + 1))];
    });
  const esc = (s: string) => encodeURIComponent((s as any).toWellFormed()).replace(/%20/g, '+').replace(/[!'()~]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  class URLSearchParams {
    constructor(init?: any) {
      let l: [string, string][] = [];
      if (init === undefined || init === null) l = [];
      else if (typeof init === 'object' || typeof init === 'function') {
        if (typeof init[Symbol.iterator] === 'function')
          for (const p of init) {
            const [k, v, ...more] = [...p];
            if (v === undefined || more.length) throw new TypeError("Failed to construct 'URLSearchParams': Sequence initializer must only contain pair elements");
            l.push([String(k), String(v)]);
          }
        else for (const k of Object.keys(init)) l.push([k, String(init[k])]);
      } else l = parseQuery(String(init));
      QUERY.set(this, { l, url: null });
    }
    get size() {
      return QUERY.get(this).l.length;
    }
    append(k: any, v: any) {
      QUERY.get(this).l.push([String(k), String(v)]);
      sync(this);
    }
    delete(k: any, v?: any) {
      const q = QUERY.get(this);
      q.l = q.l.filter((x: any) => x[0] !== String(k) || (v !== undefined && x[1] !== String(v)));
      sync(this);
    }
    get(k: any) {
      const e = QUERY.get(this).l.find((x: any) => x[0] === String(k));
      return e ? e[1] : null;
    }
    getAll(k: any) {
      return QUERY.get(this).l.filter((x: any) => x[0] === String(k)).map((x: any) => x[1]);
    }
    has(k: any, v?: any) {
      return QUERY.get(this).l.some((x: any) => x[0] === String(k) && (v === undefined || x[1] === String(v)));
    }
    set(k: any, v: any) {
      const q = QUERY.get(this);
      const i = q.l.findIndex((x: any) => x[0] === String(k));
      if (i < 0) q.l.push([String(k), String(v)]);
      else {
        q.l[i] = [String(k), String(v)];
        q.l = q.l.filter((x: any, j: number) => j <= i || x[0] !== String(k));
      }
      sync(this);
    }
    sort() {
      QUERY.get(this).l.sort((a: any, b: any) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      sync(this);
    }
    forEach(fn: any, self?: any) {
      for (const [k, v] of this) fn.call(self, v, k, this);
    }
    *entries(): Generator<[string, string]> {
      for (const e of QUERY.get(this).l) yield [e[0], e[1]];
    }
    *keys(): Generator<string> {
      for (const e of QUERY.get(this).l) yield e[0];
    }
    *values(): Generator<string> {
      for (const e of QUERY.get(this).l) yield e[1];
    }
    [Symbol.iterator]() {
      return this.entries();
    }
    toString() {
      return QUERY.get(this).l.map((e: any) => esc(e[0]) + '=' + esc(e[1])).join('&');
    }
  }
  const sync = (q: any) => {
    const u = QUERY.get(q).url;
    if (u) {
      const s = URLS.get(u);
      s.p = host.urlSet(s.p[0], 'search', String(q)).split('\n');
    }
  };
  expose('URLSearchParams', URLSearchParams);

  // ───────────── text and bytes ─────────────
  const view = (b: any): any => {
    if (b === undefined) return new U8(0);
    if (ArrayBuffer.isView(b)) return new U8((b as any).buffer, b.byteOffset, b.byteLength);
    return new U8(b);
  };
  class TextEncoder {
    get encoding() {
      return 'utf-8';
    }
    encode(s?: any) {
      s = s === undefined ? '' : String(s);
      const out = new U8(s.length * 3);
      const n = host.utf8(s, out);
      return out.slice(0, n);
    }
    encodeInto(s: any, to: any) {
      s = String(s);
      if (!(to instanceof U8)) throw new TypeError('Expected a Uint8Array destination.');
      // The native encoder stops before a partial scalar. Count consumed UTF-16
      // units from the bytes written, without repeatedly encoding shorter prefixes.
      const written = to.byteLength ? host.utf8(s, to) : 0;
      let read = 0;
      for (let i = 0; i < written; i++) {
        const c = to[i];
        if ((c & 0xc0) !== 0x80) read += c >= 0xf0 ? 2 : 1;
      }
      return { read, written };
    }
  }
  expose('TextEncoder', TextEncoder);
  class TextDecoder {
    encoding: string;
    fatal: boolean;
    ignoreBOM: boolean;
    #rest: any = null;
    #started = false;
    constructor(label: any = 'utf-8', o?: any) {
      const name = host.encoding(String(label).trim());
      if (name === undefined) throw new RangeError(`Failed to construct 'TextDecoder': The encoding label provided ('${label}') is invalid.`);
      this.encoding = name;
      this.fatal = !!(o && o.fatal);
      this.ignoreBOM = !!(o && o.ignoreBOM);
    }
    decode(b?: any, o?: any) {
      const stream = !!o?.stream;
      let v = view(b);
      if (this.#rest) {
        const all = new U8(this.#rest.length + v.length);
        all.set(this.#rest);
        all.set(v, this.#rest.length);
        v = all;
        this.#rest = null;
      }
      if (stream && this.encoding === 'utf-8') {
        // hold back a character that is not complete yet
        let i = v.length - 1;
        let n = 0;
        while (i >= 0 && n < 3 && (v[i] & 0xc0) === 0x80) i--, n++;
        const lead = v[i];
        const need = lead >= 0xc2 && lead <= 0xf4 ? lead >= 0xf0 ? 3 : lead >= 0xe0 ? 2 : 1 : 0;
        const second = v[i + 1];
        const invalid = (lead === 0xe0 && second < 0xa0) || (lead === 0xed && second > 0x9f) ||
          (lead === 0xf0 && second < 0x90) || (lead === 0xf4 && second > 0x8f);
        if (need > n && !invalid) {
          this.#rest = v.slice(i);
          v = v.subarray(0, i);
        }
      } else if (stream && (this.encoding === 'utf-16le' || this.encoding === 'utf-16be')) {
        let end = v.length - v.length % 2;
        const high = v[end - (this.encoding === 'utf-16le' ? 1 : 2)];
        if (high >= 0xd8 && high <= 0xdb) end -= 2;
        if (end < v.length) {
          this.#rest = v.slice(end);
          v = v.subarray(0, end);
        }
      }
      const s = host.decode(this.encoding, v, this.fatal, this.ignoreBOM || this.#started);
      if (s === undefined) {
        this.#rest = null;
        this.#started = false;
        throw new TypeError("Failed to execute 'decode' on 'TextDecoder': The encoded data was not valid.");
      }
      this.#started = stream && (this.#started || !!v.length);
      return s;
    }
  }
  expose('TextDecoder', TextDecoder);
  def(win, 'btoa', function btoa(s: any) {
    s = String(s);
    if (/[^\0-\xff]/.test(s)) throw err('InvalidCharacterError', "Failed to execute 'btoa' on 'Window': The string to be encoded contains characters outside of the Latin1 range.");
    return host.btoa(s);
  });
  def(win, 'atob', function atob(s: any) {
    s = String(s).replace(/[\t\n\f\r ]+/g, '');
    if (s.length % 4 === 0) s = s.replace(/==?$/, '');
    if (s.length % 4 === 1 || /[^A-Za-z0-9+/]/.test(s)) throw err('InvalidCharacterError', "Failed to execute 'atob' on 'Window': The string to be decoded is not correctly encoded.");
    return host.atob(s);
  });

  const BYTES = new WeakMap<any, any>();
  const enc = new TextEncoder();
  class Blob {
    constructor(parts?: any, o?: any) {
      const l: any[] = [];
      let n = 0;
      for (const p of parts || []) {
        const b = typeof p === 'object' && p !== null ? BYTES.get(p) || (ArrayBuffer.isView(p) || p instanceof Buf ? view(p).slice() : enc.encode(p)) : enc.encode(p);
        l.push(b);
        n += b.length;
        if (n > 32 * 1024 * 1024) throw new win.DOMException('Blob size budget exceeded', 'QuotaExceededError');
      }
      const all = new U8(n);
      n = 0;
      for (const b of l) {
        all.set(b, n);
        n += b.length;
      }
      BYTES.set(this, all);
      defineProperty(this, ST, { value: o && o.type !== undefined ? String(o.type).toLowerCase() : '' });
    }
    get size() {
      return BYTES.get(this).length;
    }
    get type() {
      return (this as any)[ST];
    }
    slice(a?: any, b?: any, type?: any) {
      return new Blob([BYTES.get(this).slice(a, b)], { type: type || '' });
    }
    arrayBuffer() {
      return Promise.resolve(BYTES.get(this).slice().buffer);
    }
    bytes() {
      return Promise.resolve(BYTES.get(this).slice());
    }
    text() {
      return Promise.resolve(new TextDecoder().decode(BYTES.get(this)));
    }
    stream() {
      const b = BYTES.get(this);
      return new ReadableStream({
        start(c: any) {
          if (b.length) c.enqueue(b.slice());
          c.close();
        },
      });
    }
  }
  expose('Blob', Blob);
  class File extends Blob {
    name: string;
    lastModified: number;
    webkitRelativePath = '';
    constructor(parts: any, name: any, o?: any) {
      super(parts, o);
      this.name = String(name);
      this.lastModified = o && o.lastModified !== undefined ? +o.lastModified : host.now();
    }
  }
  expose('File', File);
  class FileList {
    get length() {
      return (this as any)[ST].length;
    }
    item(i: any) {
      return (this as any)[ST][i] || null;
    }
    [Symbol.iterator]() {
      return (this as any)[ST][Symbol.iterator]();
    }
  }
  expose('FileList', FileList);
  K.fileList = (l: any[]) => {
    const f = Object.create(FileList.prototype);
    defineProperty(f, ST, { value: l });
    l.forEach((x, i) => (f[i] = x));
    return f;
  };
  class FileReader extends win.EventTarget {
    readyState = 0;
    result: any = null;
    error: any = null;
    #run(b: any, make: (bytes: any) => any) {
      if (!BYTES.has(b)) throw new TypeError("Failed to execute 'read' on 'FileReader': parameter 1 is not of type 'Blob'.");
      this.readyState = 1;
      host.timer('port', 0, () => {
        if (this.readyState !== 1) return;
        const bytes = BYTES.get(b);
        fire(this, 'loadstart', {}, win.ProgressEvent);
        this.result = make(bytes);
        this.readyState = 2;
        const n = { lengthComputable: true, loaded: bytes.length, total: bytes.length };
        fire(this, 'load', n, win.ProgressEvent);
        fire(this, 'loadend', n, win.ProgressEvent);
      }, false);
    }
    readAsText(b: any, label?: any) {
      this.#run(b, (x) => new TextDecoder(label || 'utf-8').decode(x));
    }
    readAsArrayBuffer(b: any) {
      this.#run(b, (x) => x.slice().buffer);
    }
    readAsDataURL(b: any) {
      this.#run(b, (x) => `data:${b.type || 'application/octet-stream'};base64,` + host.base64(x));
    }
    readAsBinaryString(b: any) {
      this.#run(b, (x) => host.decode('latin1', x, false, true));
    }
    abort() {
      this.readyState = 2;
      this.result = null;
      fire(this, 'abort', {}, win.ProgressEvent);
    }
  }
  for (const [k, v] of [['EMPTY', 0], ['LOADING', 1], ['DONE', 2]] as const) (FileReader as any)[k] = (FileReader.prototype as any)[k] = v;
  K.handlers(FileReader.prototype, ['load', 'loadstart', 'loadend', 'progress', 'error', 'abort']);
  expose('FileReader', FileReader);

  // ───────────── streams: enough for fetch bodies and server components, all in the page's realm ─────────────
  const later = () => {
    const d: any = {};
    d.promise = new Promise((a, b) => ((d.resolve = a), (d.reject = b)));
    d.promise.catch(() => {});
    return d;
  };
  class ReadableStream {
    constructor(src?: any, strategy?: any) {
      const st: any = { q: [], state: 'open', error: undefined, reads: [], reader: null, src: src || {}, pulling: false, high: strategy && strategy.highWaterMark !== undefined ? +strategy.highWaterMark : 1, closing: false };
      defineProperty(this, ST, { value: st });
      const c = (st.c = {
        get desiredSize() {
          return st.state === 'open' ? st.high - st.q.length : st.state === 'closed' ? 0 : null;
        },
        enqueue: (v: any) => {
          if (st.state !== 'open' || st.closing) throw new TypeError("Failed to execute 'enqueue' on 'ReadableStreamDefaultController': Cannot enqueue a chunk into a closed readable stream");
          const r = st.reads.shift();
          if (r) r.resolve({ value: v, done: false });
          else st.q.push(v);
          pull(st);
        },
        close: () => {
          if (st.state !== 'open' || st.closing) throw new TypeError('The stream is already closing or closed.');
          st.closing = true;
          if (!st.q.length) finish(st);
        },
        error: (e: any) => fail(st, e),
        byobRequest: null,
      });
      let started: any;
      try {
        started = st.src.start ? st.src.start(c) : undefined;
      } catch (e) {
        fail(st, e);
        throw e;
      }
      Promise.resolve(started).then(() => {
        st.started = true;
        pull(st);
      }, (e) => fail(st, e));
    }
    static from(it: any) {
      const i = it[Symbol.asyncIterator] ? it[Symbol.asyncIterator]() : it[Symbol.iterator]();
      return new ReadableStream({
        async pull(c: any) {
          const { value, done } = await i.next();
          if (done) c.close();
          else c.enqueue(await value);
        },
      });
    }
    get locked() {
      return !!(this as any)[ST].reader;
    }
    getReader() {
      const st = (this as any)[ST];
      if (st.reader) throw new TypeError("Failed to execute 'getReader' on 'ReadableStream': ReadableStreamDefaultReader constructor can only accept readable streams that are not yet locked to a reader");
      return (st.reader = new ReadableStreamDefaultReader(TOKEN, st));
    }
    cancel(why?: any) {
      if (this.locked) return Promise.reject(new TypeError('Cannot cancel a locked stream.'));
      return cancel((this as any)[ST], why);
    }
    tee() {
      const r = this.getReader();
      const out: any[] = [];
      const two = [0, 1].map(() => new ReadableStream({
        start(c: any) {
          out.push(c);
        },
        pull: () => step(),
      }));
      let going = false;
      const step = async () => {
        if (going) return;
        going = true;
        try {
          const { value, done } = await r.read();
          for (const c of out) if (done) c.close();
          else c.enqueue(value);
        } catch (e) {
          for (const c of out) c.error(e);
        }
        going = false;
      };
      return two;
    }
    async pipeTo(w: any, o?: any) {
      const r = this.getReader();
      const to = w.getWriter();
      try {
        for (;;) {
          if (o && o.signal && o.signal.aborted) throw o.signal.reason;
          const { value, done } = await r.read();
          if (done) break;
          await to.write(value);
        }
        if (!(o && o.preventClose)) await to.close();
      } catch (e) {
        if (!(o && o.preventAbort)) await to.abort(e).catch(() => {});
        throw e;
      } finally {
        r.releaseLock();
        to.releaseLock();
      }
    }
    pipeThrough(t: any, o?: any) {
      this.pipeTo(t.writable, o).catch(() => {});
      return t.readable;
    }
    async *values(options?: any): AsyncGenerator<any> {
      const r = this.getReader();
      try {
        for (;;) {
          const { value, done } = await r.read();
          if (done) return;
          yield value;
        }
      } finally {
        const pending = options?.preventCancel ? undefined : r.cancel();
        r.releaseLock();
        await pending;
      }
    }
    [Symbol.asyncIterator]() {
      return this.values();
    }
  }
  const pull = (st: any) => {
    if (!st.started || st.closing || st.state !== 'open' || !st.src.pull || (!st.reads.length && st.q.length >= st.high)) return;
    // A source can return without enqueuing and supply data from a later
    // event. Re-polling it in a microtask would starve that event forever.
    if (st.pulling) {
      st.pullAgain = true;
      return;
    }
    st.pulling = true;
    st.pullAgain = false;
    let r: any;
    try {
      r = st.src.pull(st.c);
    } catch (e) {
      return fail(st, e);
    }
    Promise.resolve(r).then(() => {
      st.pulling = false;
      if (st.pullAgain) pull(st);
    }, (e) => fail(st, e));
  };
  const finish = (st: any) => {
    st.state = 'closed';
    for (const r of st.reads.splice(0)) r.resolve({ value: undefined, done: true });
    if (st.reader) st.reader[ST].closed.resolve();
  };
  const fail = (st: any, e: any) => {
    if (st.state !== 'open') return;
    st.state = 'errored';
    st.error = e;
    st.q = [];
    for (const r of st.reads.splice(0)) r.reject(e);
    if (st.reader) st.reader[ST].closed.reject(e);
  };
  const cancel = async (st: any, why: any) => {
    if (st.state === 'errored') throw st.error;
    if (st.state === 'closed') return;
    st.q = [];
    finish(st);
    if (st.src.cancel) await st.src.cancel(why);
  };
  class ReadableStreamDefaultReader {
    constructor(tok: any, st: any) {
      if (tok !== TOKEN) {
        const s = tok && tok[ST];
        if (!s || s.reader) throw new TypeError('The stream is locked.');
        st = s;
        s.reader = this;
      }
      const closed = later();
      defineProperty(this, ST, { value: { st, closed }, writable: true });
      if (st.state === 'closed') closed.resolve();
      else if (st.state === 'errored') closed.reject(st.error);
    }
    get closed() {
      return (this as any)[ST].closed.promise;
    }
    read() {
      const { st } = (this as any)[ST];
      if (!st) return Promise.reject(new TypeError('The reader has been released.'));
      if (st.q.length) {
        const value = st.q.shift();
        if (st.closing && !st.q.length) finish(st);
        else pull(st);
        return Promise.resolve({ value, done: false });
      }
      if (st.state === 'closed') return Promise.resolve({ value: undefined, done: true });
      if (st.state === 'errored') return Promise.reject(st.error);
      const d = later();
      st.reads.push(d);
      pull(st);
      return d.promise;
    }
    cancel(why?: any) {
      const st = (this as any)[ST].st;
      return st ? cancel(st, why) : Promise.reject(new TypeError('The reader has been released.'));
    }
    releaseLock() {
      const s = (this as any)[ST];
      if (!s.st) return;
      if (s.st.state !== 'open') s.closed = later();
      s.closed.reject(new TypeError('The reader was released.'));
      s.st.reader = null;
      for (const r of s.st.reads.splice(0)) r.reject(new TypeError('The reader was released.'));
      s.st = null;
    }
  }
  class WritableStream {
    constructor(sink?: any) {
      const st: any = { sink: sink || {}, state: 'open', chain: null, writer: null, closed: later() };
      const c = { error: (e: any) => void ((st.state = 'errored'), (st.error = e), st.closed.reject(e)), signal: new win.AbortController().signal };
      st.c = c;
      defineProperty(this, ST, { value: st });
      st.chain = Promise.resolve(st.sink.start ? st.sink.start(c) : undefined);
      st.chain.catch((e: any) => c.error(e));
    }
    get locked() {
      return !!(this as any)[ST].writer;
    }
    getWriter() {
      const st = (this as any)[ST];
      if (st.writer) throw new TypeError('The stream is locked.');
      return (st.writer = new WritableStreamDefaultWriter(TOKEN, st));
    }
    abort(why?: any) {
      return abort((this as any)[ST], why);
    }
    close() {
      return close((this as any)[ST]);
    }
  }
  const queue = (st: any, fn: () => any) => {
    if (st.state === 'errored') return Promise.reject(st.error);
    const p = st.chain.then(() => {
      if (st.state === 'errored') throw st.error;
      return fn();
    });
    st.chain = p.catch((e: any) => {
      if (st.state !== 'errored') st.c.error(e);
    });
    return p;
  };
  const close = (st: any) => {
    if (st.state !== 'open') return Promise.reject(new TypeError('The stream is closing or closed.'));
    const p = queue(st, () => (st.sink.close ? st.sink.close() : undefined));
    st.state = 'closing';
    return p.then(() => {
      st.state = 'closed';
      st.closed.resolve();
    });
  };
  const abort = async (st: any, why: any) => {
    if (st.state === 'closed') return;
    st.c.error(why);
    if (st.sink.abort) await st.sink.abort(why);
  };
  class WritableStreamDefaultWriter {
    constructor(tok: any, st: any) {
      if (tok !== TOKEN) throw new TypeError('Illegal constructor');
      defineProperty(this, ST, { value: st, writable: true });
    }
    get closed() {
      return (this as any)[ST].closed.promise;
    }
    get ready() {
      return (this as any)[ST].chain.then(() => undefined);
    }
    get desiredSize() {
      return 1;
    }
    write(v: any) {
      const st = (this as any)[ST];
      if (st.state !== 'open' && st.state !== 'errored') return Promise.reject(new TypeError('Cannot write to a closing stream.'));
      return queue(st, () => (st.sink.write ? st.sink.write(v, st.c) : undefined));
    }
    close() {
      return close((this as any)[ST]);
    }
    abort(why?: any) {
      return abort((this as any)[ST], why);
    }
    releaseLock() {
      if ((this as any)[ST]) (this as any)[ST].writer = null;
    }
  }
  class TransformStream {
    readable: any;
    writable: any;
    constructor(t?: any) {
      t = t || {};
      let c: any;
      this.readable = new ReadableStream({ start: (x: any) => void (c = x) }, { highWaterMark: Infinity });
      const ctl = { enqueue: (v: any) => c.enqueue(v), error: (e: any) => c.error(e), terminate: () => c.close(), get desiredSize() {
        return c.desiredSize;
      } };
      this.writable = new WritableStream({
        start: () => (t.start ? t.start(ctl) : undefined),
        write: (v: any) => (t.transform ? t.transform(v, ctl) : ctl.enqueue(v)),
        close: async () => {
          if (t.flush) await t.flush(ctl);
          c.close();
        },
        abort: (e: any) => c.error(e),
      });
    }
  }
  class TextDecoderStream extends TransformStream {
    encoding = 'utf-8';
    constructor(label?: any, o?: any) {
      const d = new TextDecoder(label, o);
      super({
        transform(v: any, c: any) {
          const s = d.decode(v, { stream: true });
          if (s) c.enqueue(s);
        },
        flush(c: any) {
          const s = d.decode();
          if (s) c.enqueue(s);
        },
      });
    }
  }
  class TextEncoderStream extends TransformStream {
    encoding = 'utf-8';
    constructor() {
      super({ transform: (v: any, c: any) => c.enqueue(enc.encode(v)) });
    }
  }
  class CountQueuingStrategy {
    highWaterMark: number;
    constructor(o: any) {
      this.highWaterMark = o.highWaterMark;
    }
    size() {
      return 1;
    }
  }
  class ByteLengthQueuingStrategy {
    highWaterMark: number;
    constructor(o: any) {
      this.highWaterMark = o.highWaterMark;
    }
    size(v: any) {
      return v.byteLength;
    }
  }
  for (const [k, C] of Object.entries({ ReadableStream, ReadableStreamDefaultReader, WritableStream, WritableStreamDefaultWriter, TransformStream, TextDecoderStream, TextEncoderStream, CountQueuingStrategy, ByteLengthQueuingStrategy })) expose(k, C);

  // ───────────── storage ─────────────
  class Storage {
    constructor(tok: any) {
      if (tok !== TOKEN) throw new TypeError('Illegal constructor');
      defineProperty(this, ST, { value: new Map() });
    }
    get length() {
      return (this as any)[ST].size;
    }
    key(i: any) {
      return [...(this as any)[ST].keys()][i] ?? null;
    }
    getItem(k: any) {
      return (this as any)[ST].get(String(k)) ?? null;
    }
    setItem(k: any, v: any) {
      const m = (this as any)[ST];
      k = String(k);
      v = String(v);
      let n = k.length + v.length;
      if (n > 1e5) for (const [a, b] of m) if (a !== k) n += a.length + b.length;
      if (n > 5e6) throw err('QuotaExceededError', `Failed to execute 'setItem' on 'Storage': Setting the value of '${k}' exceeded the quota.`);
      m.set(k, v);
    }
    removeItem(k: any) {
      (this as any)[ST].delete(String(k));
    }
    clear() {
      (this as any)[ST].clear();
    }
  }
  expose('Storage', Storage);
  const storage = () => {
    const s: any = new Storage(TOKEN);
    return new Proxy(s, {
      get: (t, k) => {
        if (k === ST || typeof k !== 'string' || k in Storage.prototype) {
          const v = Reflect.get(t, k, t);
          return typeof v === 'function' && k !== 'constructor' ? v.bind(t) : v;
        }
        return t[ST].get(k);
      },
      set: (t, k, v) => (t.setItem(String(k), v), true),
      has: (t, k) => k in Storage.prototype || t[ST].has(String(k)),
      deleteProperty: (t, k) => (t.removeItem(String(k)), true),
      ownKeys: (t) => [...t[ST].keys()],
      getOwnPropertyDescriptor: (t, k) => (typeof k === 'string' && t[ST].has(k) ? { value: t[ST].get(k), enumerable: true, configurable: true, writable: true } : undefined),
    });
  };
  for (const k of ['localStorage', 'sessionStorage']) defineProperty(win, k, { value: storage(), configurable: true, enumerable: true });

  // ───────────── location and history ─────────────
  const entries: { url: string; state: any }[] = (K.entries = []);
  K.at = 0;
  const here = () => win.document[ST].url;
  const go = (to: string, replace: boolean, why = 'script') => {
    const p = host.url(to, win.document.baseURI);
    if (p === undefined) throw err('SyntaxError', `Failed to navigate: '${to}' is not a valid URL.`);
    const url = p.slice(0, p.indexOf('\n'));
    if (/^javascript:/i.test(url)) {
      const code = host.unescape(url.slice(11));
      host.timer('port', 0, () => {
        const v = (0, win.eval)(code);
        if (typeof v === 'string') K.docReplace(v);
      }, false);
      return;
    }
    const from = here();
    if (url.includes('#') && url.split('#')[0] === from.split('#')[0]) {
      if (url === from) return;
      if (replace) entries[K.at] = { url, state: null };
      else {
        entries.splice(K.at + 1);
        entries.push({ url, state: null });
        K.at++;
      }
      win.document[ST].url = url;
      K.ver++;
      host.timer('port', 0, () => {
        fire(win, 'popstate', { state: null }, win.PopStateEvent);
        fire(win, 'hashchange', { oldURL: from, newURL: url }, win.HashChangeEvent);
      }, false);
      return;
    }
    host.navigate(url, 'GET', why, replace);
  };
  /** following a link */
  K.follow = (el: any, href: string) => {
    if (el[DOC] !== win.document) return;
    const p = host.url(href.trim(), win.document.baseURI);
    if (p === undefined) return;
    const url = p.slice(0, p.indexOf('\n'));
    const js = /^javascript:/i.test(url);
    const same = url.includes('#') && url.split('#')[0] === here().split('#')[0];
    if (!js && !same && el.getAttribute('download') !== null) return host.note('download', 'download not saved: ' + url);
    if (!js && !/^https?:/i.test(url)) return url.startsWith('blob:') ? host.note('download', 'download not saved: ' + url) : undefined;
    const target = (el.getAttribute('target') || '').trim();
    if (!js && !same && target && !/^_(self|top|parent)$/i.test(target)) host.note('popup', 'link targets a new window; followed in this one');
    go(url, false, 'link');
  };
  class Location {
    constructor(tok: any) {
      if (tok !== TOKEN) throw new TypeError('Illegal constructor');
    }
    assign(u: any) {
      go(String(u), false);
    }
    replace(u: any) {
      go(String(u), true);
    }
    reload() {
      host.navigate(here(), 'GET', 'script', true);
    }
    toString() {
      return here();
    }
    get ancestorOrigins() {
      return [];
    }
  }
  PART.forEach((k, i) =>
    defineProperty(Location.prototype, k, {
      configurable: true,
      enumerable: true,
      get: () => (i === 0 ? here() : host.url(here()).split('\n')[i]),
      set(v: any) {
        if (k === 'origin') return;
        if (k === 'href') return go(String(v), false);
        const p = host.urlSet(here(), k, String(v));
        if (p !== undefined) go(p.split('\n')[0] + (k === 'hash' && !String(v).replace('#', '') ? '#' : ''), false);
      },
    }),
  );
  expose('Location', Location);
  const location = new Location(TOKEN);
  const locate = { get: () => location, set: (v: any) => go(String(v), false), configurable: true, enumerable: true };
  defineProperty(win, 'location', locate);
  defineProperty(win.Document.prototype, 'location', { ...locate, get(this: any) {
    return this === win.document ? location : null;
  } });
  class History {
    scrollRestoration = 'auto';
    constructor(tok: any) {
      if (tok !== TOKEN) throw new TypeError('Illegal constructor');
    }
    get length() {
      return entries.length;
    }
    get state() {
      return entries[K.at] ? entries[K.at].state : null;
    }
    pushState(state: any, _t?: any, u?: any) {
      move(state, u, false);
    }
    replaceState(state: any, _t?: any, u?: any) {
      move(state, u, true);
    }
    go(n?: any) {
      n = Math.trunc(+n || 0);
      if (!n) return host.navigate(here(), 'GET', 'script', true);
      const to = K.at + n;
      if (to < 0) return host.navigate('', 'GET', 'history', false, undefined, undefined, to);
      if (to >= entries.length) return;
      host.timer('port', 0, () => {
        const from = here();
        K.at = to;
        const e = entries[to];
        win.document[ST].url = e.url;
        K.ver++;
        fire(win, 'popstate', { state: e.state }, win.PopStateEvent);
        if (from !== e.url && from.split('#')[0] === e.url.split('#')[0]) fire(win, 'hashchange', { oldURL: from, newURL: e.url }, win.HashChangeEvent);
      }, false);
    }
    back() {
      this.go(-1);
    }
    forward() {
      this.go(1);
    }
  }
  const move = (state: any, u: any, replace: boolean) => {
    let url = here();
    if (u !== undefined && u !== null) {
      const p = host.url(String(u), win.document.baseURI);
      const l = p && p.split('\n');
      if (!l || l[1] !== win.location.origin) throw err('SecurityError', `Failed to execute '${replace ? 'replaceState' : 'pushState'}' on 'History': A history state object with URL '${u}' cannot be created in a document with origin '${win.location.origin}'.`);
      url = l[0];
    }
    const e = { url, state: state === undefined ? null : win.structuredClone(state) };
    if (replace) entries[K.at] = e;
    else {
      entries.splice(K.at + 1);
      entries.push(e);
      K.at++;
    }
    win.document[ST].url = url;
    K.ver++;
  };
  expose('History', History);
  defineProperty(win, 'history', { value: new History(TOKEN), configurable: true, enumerable: true });

  // ───────────── navigator, performance, crypto ─────────────
  class Navigator {
    constructor(tok: any) {
      if (tok !== TOKEN) throw new TypeError('Illegal constructor');
    }
  }
  expose('Navigator', Navigator);
  const nav: any = new Navigator(TOKEN);
  for (const [k, v] of Object.entries({
    appCodeName: 'Mozilla', appName: 'Netscape', product: 'Gecko', productSub: '20030107', vendor: 'Google Inc.', vendorSub: '', platform: 'Linux x86_64', language: 'en-US', languages: Object.freeze(['en-US', 'en']), onLine: true, cookieEnabled: true, hardwareConcurrency: 8,
    doNotTrack: null, pdfViewerEnabled: false, plugins: [], mimeTypes: [], javaEnabled: (): boolean => false, registerProtocolHandler() {}, getBattery: () => Promise.resolve({ charging: true, level: 1, addEventListener() {} }), getGamepads: () => [],
    mediaDevices: { enumerateDevices: () => Promise.resolve([]), getUserMedia: () => Promise.reject(err('NotAllowedError', 'Permission denied')), addEventListener() {}, removeEventListener() {} },
    geolocation: { getCurrentPosition: (_: any, no: any) => typeof no === 'function' && host.timer('port', 0, () => no({ code: 1, message: 'User denied Geolocation', PERMISSION_DENIED: 1 }), false), watchPosition: () => 0, clearWatch() {} },
    locks: { request: (_n: any, a: any, b: any) => Promise.resolve().then(() => (b || a)({ name: String(_n), mode: 'exclusive' })), query: () => Promise.resolve({ held: [], pending: [] }) },
  })) defineProperty(Navigator.prototype, k, { get: () => v, configurable: true, enumerable: true });
  defineProperty(win, 'navigator', { value: nav, configurable: true, enumerable: true });
  def(win, 'clientInformation', nav);
  class Performance extends win.EventTarget {
    timeOrigin = host.now();
    navigation = { type: 0, redirectCount: 0 };
    memory = { usedJSHeapSize: 1e7, totalJSHeapSize: 2e7, jsHeapSizeLimit: 4e9 };
    get timing() {
      const t = this.timeOrigin;
      const o: any = {};
      for (const k of 'navigationStart fetchStart domainLookupStart domainLookupEnd connectStart connectEnd requestStart responseStart responseEnd domLoading domInteractive domContentLoadedEventStart domContentLoadedEventEnd domComplete loadEventStart loadEventEnd unloadEventStart unloadEventEnd redirectStart redirectEnd secureConnectionStart'.split(' ')) o[k] = t;
      return o;
    }
    now() {
      return host.perf();
    }
    clearResourceTimings() {}
    setResourceTimingBufferSize() {}
    toJSON() {
      return { timeOrigin: this.timeOrigin };
    }
  }
  expose('Performance', Performance);
  def(win, 'performance', new Performance());
  class PerformanceObserver {
    static supportedEntryTypes = [];
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  expose('PerformanceObserver', PerformanceObserver);

  const KEYS = new WeakMap<any, number>();
  class CryptoKey {
    type = '';
    extractable = false;
    algorithm: any = null;
    usages: string[] = [];
  }
  expose('CryptoKey', CryptoKey);
  const subtle: any = {};
  // keys stay in the host; the page holds an object that stands for one. Everything else crosses as JSON and bytes.
  const pack = (v: any, bytes: any[], keys: number[]): any => {
    if (v === null || typeof v !== 'object') return v;
    if (KEYS.has(v)) return { $key: keys.push(KEYS.get(v)!) - 1 };
    if (v instanceof Buf || ArrayBuffer.isView(v)) return { $bytes: bytes.push(view(v).slice()) - 1 };
    if (Array.isArray(v)) return v.map((x) => pack(x, bytes, keys));
    const o: any = {};
    for (const k of Object.keys(v)) o[k] = pack(v[k], bytes, keys);
    return o;
  };
  const unkey = (d: any): any => {
    const k = Object.assign(new CryptoKey(), { type: d.type, extractable: d.extractable, algorithm: d.algorithm, usages: d.usages });
    KEYS.set(k, d.id);
    return k;
  };
  for (const m of ['digest', 'encrypt', 'decrypt', 'sign', 'verify', 'generateKey', 'importKey', 'exportKey', 'deriveKey', 'deriveBits', 'wrapKey', 'unwrapKey'])
    subtle[m] = (...args: any[]) =>
      new Promise((ok, no) => {
        const bytes: any[] = [];
        const keys: number[] = [];
        const json = JSON.stringify(args.map((a) => pack(a, bytes, keys)));
        host.subtle(m, json, bytes, keys, (error: string | null, kind: string, value: any, n: number) => {
          if (error !== null) return no(err('OperationError', error));
          if (kind === 'bytes') {
            const out = new U8(n);
            host.copy(value, out);
            return ok(out.buffer);
          }
          const v = JSON.parse(value);
          ok(kind === 'key' ? unkey(v) : kind === 'pair' ? { publicKey: unkey(v[0]), privateKey: unkey(v[1]) } : v);
        });
      });
  def(win, 'crypto', {
    getRandomValues(a: any) {
      if (!ArrayBuffer.isView(a)) throw new TypeError("Failed to execute 'getRandomValues' on 'Crypto': parameter 1 is not of type 'ArrayBufferView'.");
      if (a.byteLength > 65536) throw err('QuotaExceededError', 'The ArrayBufferView\'s byte length exceeds the number of bytes of entropy available via this API (65536).');
      host.random(view(a));
      return a;
    },
    randomUUID: () => host.uuid(),
    subtle,
  });

  // ───────────── geometry ─────────────
  class DOMRectReadOnly {
    x: number;
    y: number;
    width: number;
    height: number;
    constructor(x = 0, y = 0, w = 0, h = 0) {
      this.x = +x;
      this.y = +y;
      this.width = +w;
      this.height = +h;
    }
    get left() {
      return Math.min(this.x, this.x + this.width);
    }
    get right() {
      return Math.max(this.x, this.x + this.width);
    }
    get top() {
      return Math.min(this.y, this.y + this.height);
    }
    get bottom() {
      return Math.max(this.y, this.y + this.height);
    }
    toJSON() {
      const { x, y, width, height, left, right, top, bottom } = this;
      return { x, y, width, height, top, right, bottom, left };
    }
    static fromRect(r: any = {}) {
      return new this(r.x, r.y, r.width, r.height);
    }
  }
  expose('DOMRectReadOnly', DOMRectReadOnly);
  expose('DOMRect', class extends DOMRectReadOnly {});
  class DOMPoint {
    x: number;
    y: number;
    z: number;
    w: number;
    constructor(x = 0, y = 0, z = 0, w = 1) {
      this.x = x;
      this.y = y;
      this.z = z;
      this.w = w;
    }
    matrixTransform() {
      return new DOMPoint(this.x, this.y);
    }
  }
  expose('DOMPoint', DOMPoint);
  class DOMMatrix {
    a = 1;
    b = 0;
    c = 0;
    d = 1;
    e = 0;
    f = 0;
    is2D = true;
    isIdentity = true;
    constructor(s?: any) {
      const m = Array.isArray(s) ? s : /matrix\(([^)]*)\)/.exec(String(s ?? ''))?.[1].split(',').map(Number);
      if (m && m.length === 6) [this.a, this.b, this.c, this.d, this.e, this.f] = m;
      Object.assign(this, { m11: this.a, m12: this.b, m21: this.c, m22: this.d, m41: this.e, m42: this.f });
    }
    multiply() {
      return new DOMMatrix([this.a, this.b, this.c, this.d, this.e, this.f]);
    }
    translate(x = 0, y = 0) {
      return new DOMMatrix([this.a, this.b, this.c, this.d, this.e + x, this.f + y]);
    }
    scale(x = 1, y = x) {
      return new DOMMatrix([this.a * x, this.b, this.c, this.d * y, this.e, this.f]);
    }
    rotate() {
      return this.multiply();
    }
    inverse() {
      return this.multiply();
    }
    toString() {
      return `matrix(${this.a}, ${this.b}, ${this.c}, ${this.d}, ${this.e}, ${this.f})`;
    }
  }
  expose('DOMMatrix', DOMMatrix);
  def(win, 'WebKitCSSMatrix', DOMMatrix);

  // ───────────── walking the tree ─────────────
  const SHOW: Record<string, number> = { FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3, SHOW_ALL: 0xffffffff, SHOW_ELEMENT: 1, SHOW_ATTRIBUTE: 2, SHOW_TEXT: 4, SHOW_CDATA_SECTION: 8, SHOW_ENTITY_REFERENCE: 16, SHOW_ENTITY: 32, SHOW_NOTATION: 2048, SHOW_PROCESSING_INSTRUCTION: 64, SHOW_COMMENT: 128, SHOW_DOCUMENT: 256, SHOW_DOCUMENT_TYPE: 512, SHOW_DOCUMENT_FRAGMENT: 1024 };
  def(win, 'NodeFilter', Object.assign(function NodeFilter() {}, SHOW));
  const filtering = new WeakSet();
  const accepts = (w: any, n: any): number => {
    if (filtering.has(w)) throw err('InvalidStateError', 'A filter cannot traverse its own tree recursively.');
    if (!((w.whatToShow >>> (n.nodeType - 1)) & 1)) return 3;
    const f = w.filter;
    if (!f) return 1;
    filtering.add(w);
    try {
      return +(typeof f === 'function' ? f(n) : f.acceptNode(n)) & 65535;
    } finally {
      filtering.delete(w);
    }
  };
  class Traversal {
    #root: any;
    #show: number;
    #filter: any;
    constructor(tok: any, root: any, show: any, filter: any) {
      if (tok !== TOKEN) throw new TypeError('Illegal constructor');
      if (!(root instanceof win.Node)) throw new TypeError('Expected a Node.');
      this.#root = root;
      this.#show = show >>> 0;
      this.#filter = filter ?? null;
    }
    get root() { return this.#root; }
    get whatToShow() { return this.#show; }
    get filter() { return this.#filter; }
  }
  class TreeWalker extends Traversal {
    #current = this.root;
    get currentNode() { return this.#current; }
    set currentNode(n: any) {
      if (!(n instanceof win.Node)) throw new TypeError('Expected a Node.');
      this.#current = n;
    }
    nextNode() {
      let n = this.currentNode;
      let skip = false;
      for (;;) {
        if (!skip && n[FIRST]) n = n[FIRST];
        else {
          while (n && n !== this.root && !n[NEXT]) n = n[P];
          if (!n || n === this.root) return null;
          n = n[NEXT];
        }
        const r = accepts(this, n);
        if (r === 1) return (this.currentNode = n);
        skip = r === 2;
      }
    }
    previousNode() {
      let n = this.currentNode;
      while (n !== this.root) {
        if (n[PREV]) {
          n = n[PREV];
          let r = accepts(this, n);
          while (r !== 2 && n[LAST]) {
            n = n[LAST];
            r = accepts(this, n);
          }
          if (r === 1) return (this.currentNode = n);
          continue;
        }
        n = n[P];
        if (!n) return null;
        if (accepts(this, n) === 1) return (this.currentNode = n);
      }
      return null;
    }
    parentNode() {
      for (let n = this.currentNode; n && n !== this.root; ) {
        n = n[P];
        if (n && accepts(this, n) === 1) return (this.currentNode = n);
      }
      return null;
    }
    #kid(first: any, step: any) {
      let n = this.currentNode[first];
      while (n) {
        const r = accepts(this, n);
        if (r === 1) return (this.currentNode = n);
        if (r === 3 && n[first]) {
          n = n[first];
          continue;
        }
        while (n && !n[step]) {
          n = n[P];
          if (!n || n === this.root || n === this.currentNode) return null;
        }
        n = n && n[step];
      }
      return null;
    }
    firstChild() {
      return this.#kid(FIRST, NEXT);
    }
    lastChild() {
      return this.#kid(LAST, PREV);
    }
    #side(first: any, step: any) {
      let n = this.currentNode;
      if (n === this.root) return null;
      for (;;) {
        let s = n[step];
        while (s) {
          n = s;
          const r = accepts(this, n);
          if (r === 1) return (this.currentNode = n);
          s = r === 2 || !n[first] ? n[step] : n[first];
        }
        n = n[P];
        if (!n || n === this.root || accepts(this, n) === 1) return null;
      }
    }
    nextSibling() {
      return this.#side(FIRST, NEXT);
    }
    previousSibling() {
      return this.#side(LAST, PREV);
    }
  }
  expose('TreeWalker', TreeWalker);
  const iterators = new Set<WeakRef<NodeIterator>>();
  const previous = (n: any, root: any) => {
    if (n === root) return null;
    if (!n[PREV]) return n[P];
    for (n = n[PREV]; n[LAST]; ) n = n[LAST];
    return n;
  };
  class NodeIterator extends Traversal {
    #cursor = { node: this.root, before: true };
    #active: { node: any; before: boolean } | null = null;
    constructor(tok: any, root: any, show: any, filter: any) {
      super(tok, root, show, filter);
      iterators.add(new WeakRef(this));
      K.iteratorRemoval = NodeIterator.#removing;
    }
    get referenceNode() { return this.#cursor.node; }
    get pointerBeforeReferenceNode() { return this.#cursor.before; }
    static #removing(n: any) {
      for (const ref of iterators) {
        const it = ref.deref();
        if (!it) {
          iterators.delete(ref);
          continue;
        }
        if (K.contains(n, it.root)) continue;
        for (const c of [it.#cursor, it.#active]) {
          if (!c || !K.contains(n, c.node)) continue;
          if (c.before) {
            let p = n;
            while (p && p !== it.root && !p[NEXT]) p = p[P];
            if (p && p !== it.root) {
              c.node = p[NEXT];
              continue;
            }
          }
          c.before = false;
          c.node = previous(n, it.root);
        }
      }
      if (!iterators.size) K.iteratorRemoval = null;
    }
    #walk(forward: boolean) {
      if (filtering.has(this)) throw err('InvalidStateError', 'Recursive traversal.');
      const c = this.#active = { ...this.#cursor };
      try {
        for (;;) {
          if (forward !== c.before) c.node = forward ? after(c.node, this.root) : previous(c.node, this.root);
          if (!c.node) return null;
          c.before = !forward;
          const candidate = c.node;
          if (accepts(this, candidate) === 1) {
            this.#cursor = c;
            return candidate;
          }
        }
      } finally {
        this.#active = null;
      }
    }
    nextNode() { return this.#walk(true); }
    previousNode() { return this.#walk(false); }
    detach() {}
  }
  expose('NodeIterator', NodeIterator);
  win.Document.prototype.createTreeWalker = function (root: any, show: any = 0xffffffff, filter?: any) {
    return new TreeWalker(TOKEN, root, show, filter);
  };
  win.Document.prototype.createNodeIterator = function (root: any, show: any = 0xffffffff, filter?: any) {
    return new NodeIterator(TOKEN, root, show, filter);
  };

  // ───────────── ranges and the selection ─────────────
  const length = (n: any): number => (n[DATA] !== undefined ? n[DATA].length : kidsOf(n).length);
  const indexIn = (n: any): number => {
    if (!n[P]) throw err('InvalidNodeTypeError', 'The node has no parent.');
    return kidsOf(n[P]).indexOf(n);
  };
  const offset = (n: any, i: number) => {
    if (!(n instanceof win.Node)) throw new TypeError('Expected a Node.');
    if (n.nodeType === 10) throw err('InvalidNodeTypeError', 'A doctype cannot contain a boundary point.');
    i >>>= 0;
    if (i > length(n)) throw err('IndexSizeError', 'The offset exceeds the node length.');
    return i;
  };
  /** -1, 0, 1: is point (a, i) before, at or after (b, j)? */
  const order = (a: any, i: number, b: any, j: number): number => {
    if (a === b) return i < j ? -1 : i > j ? 1 : 0;
    const w = a.compareDocumentPosition(b);
    if (w & 16) {
      let c = b;
      while (c[P] !== a) c = c[P];
      return indexIn(c) < i ? 1 : -1;
    }
    if (w & 8) {
      let c = a;
      while (c[P] !== b) c = c[P];
      return indexIn(c) < j ? -1 : 1;
    }
    return w & 4 ? -1 : 1;
  };
  // Index live endpoints by container. An edit only touches points on the
  // affected nodes, and retaining a document never keeps its ranges alive.
  const points = new WeakMap<object, Set<WeakRef<Point>>>();
  const release = new FinalizationRegistry<WeakRef<Point>>((ref) => {
    // The reference has already cleared. Its set is held weakly by the node.
    buckets.get(ref)?.delete(ref);
  });
  const buckets = new WeakMap<WeakRef<Point>, Set<WeakRef<Point>>>();
  class Point {
    node: any;
    at = 0;
    #ref = new WeakRef(this);
    constructor() {
      release.register(this, this.#ref);
      this.move(win.document, 0);
      K.ranges = edits;
    }
    move(node: any, at: number) {
      if (this.node !== node) {
        buckets.get(this.#ref)?.delete(this.#ref);
        let set = points.get(node);
        if (!set) points.set(node, set = new Set());
        set.add(this.#ref);
        buckets.set(this.#ref, set);
        this.node = node;
      }
      this.at = at;
    }
  }
  const update = (node: any, fn: (p: Point) => void) => {
    const set = points.get(node);
    if (set) for (const ref of set) {
      const p = ref.deref();
      if (p) fn(p);
    }
  };
  const edits = {
    insert(ref: any, count: number) {
      let i: number | undefined;
      update(ref[P], p => { if (p.at > (i ??= indexIn(ref))) p.at += count; });
    },
    remove(n: any) {
      let i: number | undefined;
      update(n[P], p => { if (p.at > (i ??= indexIn(n))) p.at--; });
      for (let x = n; x; x = after(x, n)) {
        if (points.has(x)) update(x, p => p.move(n[P], i ??= indexIn(n)));
      }
    },
    data(n: any, i: number, count: number, added: number) {
      update(n, p => {
        if (p.at > i) p.at = p.at <= i + count ? i : p.at + added - count;
      });
    },
    split(n: any, at: number, tail: any) {
      update(n, p => { if (p.at > at) p.move(tail, p.at - at); });
      update(n[P], p => { if (p.at === indexIn(tail)) p.at++; });
    },
    merge(n: any, prev: any) {
      update(n, p => p.move(prev, prev[DATA].length - n[DATA].length + p.at));
      update(n[P], p => { if (p.at === indexIn(n)) p.move(prev, prev[DATA].length - n[DATA].length); });
    },
  };
  class Range {
    #start = new Point();
    #end = new Point();
    get startContainer() { return this.#start.node; }
    get endContainer() { return this.#end.node; }
    get startOffset() { return this.#start.at; }
    get endOffset() { return this.#end.at; }
    get collapsed() {
      return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
    }
    get commonAncestorContainer() {
      let n = this.startContainer;
      while (n && !n.contains(this.endContainer)) n = n[P];
      return n;
    }
    setStart(n: any, i: any) {
      this.#start.move(n, offset(n, i));
      if (n.getRootNode() !== this.endContainer.getRootNode() || order(n, this.startOffset, this.endContainer, this.endOffset) > 0) this.collapse(true);
    }
    setEnd(n: any, i: any) {
      this.#end.move(n, offset(n, i));
      if (n.getRootNode() !== this.startContainer.getRootNode() || order(this.startContainer, this.startOffset, n, this.endOffset) > 0) this.collapse(false);
    }
    setStartBefore(n: any) {
      this.setStart(n[P], indexIn(n));
    }
    setStartAfter(n: any) {
      this.setStart(n[P], indexIn(n) + 1);
    }
    setEndBefore(n: any) {
      this.setEnd(n[P], indexIn(n));
    }
    setEndAfter(n: any) {
      this.setEnd(n[P], indexIn(n) + 1);
    }
    collapse(start?: any) {
      if (start) this.#end.move(this.startContainer, this.startOffset);
      else this.#start.move(this.endContainer, this.endOffset);
    }
    selectNode(n: any) {
      const i = indexIn(n);
      this.#start.move(n[P], i);
      this.#end.move(n[P], i + 1);
    }
    selectNodeContents(n: any) {
      offset(n, 0);
      this.#start.move(n, 0);
      this.#end.move(n, length(n));
    }
    cloneRange() {
      const { startContainer, startOffset, endContainer, endOffset } = this;
      const copy = new Range();
      copy.#start.move(startContainer, startOffset);
      copy.#end.move(endContainer, endOffset);
      return copy;
    }
    compareBoundaryPoints(how: any, r: any) {
      how &= 65535;
      if (how > 3) throw err('NotSupportedError', 'Invalid boundary comparison.');
      if (r.startContainer.getRootNode() !== this.startContainer.getRootNode()) throw err('WrongDocumentError', 'Different trees.');
      const a = how === 0 || how === 3 ? [this.startContainer, this.startOffset] : [this.endContainer, this.endOffset];
      const b = how === 0 || how === 1 ? [r.startContainer, r.startOffset] : [r.endContainer, r.endOffset];
      return order(a[0], a[1], b[0], b[1]);
    }
    comparePoint(n: any, i: any) {
      if (n.getRootNode() !== this.startContainer.getRootNode()) throw err('WrongDocumentError', 'Different trees.');
      i = offset(n, i);
      return order(n, i, this.startContainer, this.startOffset) < 0 ? -1 : order(n, i, this.endContainer, this.endOffset) > 0 ? 1 : 0;
    }
    isPointInRange(n: any, i: any) {
      return n.getRootNode() === this.startContainer.getRootNode() && this.comparePoint(n, i) === 0;
    }
    intersectsNode(n: any) {
      if (n.getRootNode() !== this.startContainer.getRootNode()) return false;
      const p = n[P];
      if (!p) return true;
      const i = indexIn(n);
      return order(p, i, this.endContainer, this.endOffset) < 0 && order(p, i + 1, this.startContainer, this.startOffset) > 0;
    }
    /** walk what the range covers: whole nodes, and parts of the texts at its ends */
    #each(whole: (n: any) => void, part: (n: any, a: number, b: number) => void) {
      const { startContainer: s, startOffset: i, endContainer: e, endOffset: j } = this;
      if (s === e && s[DATA] !== undefined) return part(s, i, j);
      const walk = (p: any) => {
        for (const n of kidsOf(p).slice()) {
          const at = indexIn(n);
          if (order(p, at, s, i) >= 0 && order(p, at + 1, e, j) <= 0) whole(n);
          else if (n === s && n[DATA] !== undefined) part(n, i, length(n));
          else if (n === e && n[DATA] !== undefined) part(n, 0, j);
          else if (order(p, at + 1, s, i) > 0 && order(p, at, e, j) < 0) walk(n);
        }
      };
      walk(this.commonAncestorContainer);
    }
    #copy(remove: boolean) {
      const f = win.document.createDocumentFragment();
      const top = this.commonAncestorContainer;
      const made = new Map<any, any>([[top, f]]);
      const into = (n: any): any => {
        const p = n[P];
        if (n === top || !p || made.has(p)) return made.get(p) || f;
        const c = K.clone(p, false, win.document);
        made.set(p, c);
        into(p).appendChild(c);
        return c;
      };
      const drop: (() => void)[] = [];
      this.#each((n) => {
        const to = into(n);
        if (remove) drop.push(() => to.appendChild(n));
        else to.appendChild(K.clone(n, true, win.document));
      }, (n, a, b) => {
        const c = K.clone(n, false, win.document);
        c[DATA] = n[DATA].slice(a, b);
        into(n).appendChild(c);
        if (remove) drop.push(() => n.replaceData(a, b - a, ''));
      });
      for (const d of drop) d();
      if (remove) this.collapse(true);
      return f;
    }
    cloneContents() {
      return this.#copy(false);
    }
    extractContents() {
      return this.#copy(true);
    }
    deleteContents() {
      this.#copy(true);
    }
    insertNode(n: any) {
      let { startContainer: c, startOffset: i } = this;
      const was = this.collapsed;
      if (c[DATA] !== undefined) {
        if (c.nodeType !== 3 || !c[P]) throw err('HierarchyRequestError', 'Cannot insert here.');
        const ref = c.splitText(i);
        c = c[P];
        i = indexIn(ref);
      }
      const last = n.nodeType === 11 ? n[LAST] : n;
      c.insertBefore(n, kidsOf(c)[i] || null);
      if (was && last) this.setEndAfter(last);
    }
    surroundContents(n: any) {
      const f = this.extractContents();
      while (n[FIRST]) n[FIRST].remove();
      this.insertNode(n);
      n.appendChild(f);
      this.selectNode(n);
    }
    createContextualFragment(s: any) {
      let c = this.startContainer;
      while (c && c.nodeType !== 1) c = c[P] || (c.nodeType === 9 ? c.body : null);
      const f = K.fragment(String(s), c || win.document.createElement('body'));
      // unlike innerHTML, scripts made this way run when they are inserted
      for (const x of K.select('script', f, false)) K.stateOf(x).started = false;
      return f;
    }
    getBoundingClientRect() {
      const n = this.startContainer;
      const el = n.nodeType === 1 ? n : n[P];
      return el && el.getBoundingClientRect ? el.getBoundingClientRect() : new win.DOMRect();
    }
    getClientRects() {
      return [this.getBoundingClientRect()];
    }
    detach() {}
    toString() {
      let s = '';
      this.#each((n) => {
        s += n[DATA] !== undefined ? (n.nodeType === 3 ? n[DATA] : '') : K.textOf(n);
      }, (n, a, b) => {
        if (n.nodeType === 3) s += n[DATA].slice(a, b);
      });
      return s;
    }
  }
  for (const [k, v] of [['START_TO_START', 0], ['START_TO_END', 1], ['END_TO_END', 2], ['END_TO_START', 3]] as const) (Range as any)[k] = (Range.prototype as any)[k] = v;
  expose('Range', Range);
  expose('StaticRange', class {});
  win.Document.prototype.createRange = function () {
    const range = new Range();
    range.setStart(this, 0);
    return range;
  };
  class Selection {
    #r: any = null;
    get rangeCount() {
      return this.#r ? 1 : 0;
    }
    get anchorNode() {
      return this.#r ? this.#r.startContainer : null;
    }
    get anchorOffset() {
      return this.#r ? this.#r.startOffset : 0;
    }
    get focusNode() {
      return this.#r ? this.#r.endContainer : null;
    }
    get focusOffset() {
      return this.#r ? this.#r.endOffset : 0;
    }
    get isCollapsed() {
      return !this.#r || this.#r.collapsed;
    }
    get type() {
      return !this.#r ? 'None' : this.#r.collapsed ? 'Caret' : 'Range';
    }
    getRangeAt(i: any) {
      if (!this.#r || +i !== 0) throw err('IndexSizeError', `${i} is not a valid index.`);
      return this.#r;
    }
    #set(r: any) {
      this.#r = r;
      host.timer('port', 0, () => fire(win.document, 'selectionchange'), false);
    }
    addRange(r: any) {
      if (!this.#r) this.#set(r);
    }
    removeRange(r: any) {
      if (this.#r === r) this.#set(null);
    }
    removeAllRanges() {
      if (this.#r) this.#set(null);
    }
    empty() {
      this.removeAllRanges();
    }
    collapse(n: any, i = 0) {
      if (!n) return this.removeAllRanges();
      const r = new Range();
      r.setStart(n, i);
      r.collapse(true);
      this.#set(r);
    }
    setPosition(n: any, i?: any) {
      this.collapse(n, i);
    }
    collapseToStart() {
      this.#r && this.collapse(this.#r.startContainer, this.#r.startOffset);
    }
    collapseToEnd() {
      this.#r && this.collapse(this.#r.endContainer, this.#r.endOffset);
    }
    selectAllChildren(n: any) {
      const r = new Range();
      r.selectNodeContents(n);
      this.#set(r);
    }
    setBaseAndExtent(a: any, i: any, b: any, j: any) {
      const r = new Range();
      if (order(a, i, b, j) > 0) [a, i, b, j] = [b, j, a, i];
      r.setStart(a, i);
      r.setEnd(b, j);
      this.#set(r);
    }
    extend(n: any, i = 0) {
      if (this.#r) this.setBaseAndExtent(this.#r.startContainer, this.#r.startOffset, n, i);
    }
    modify() {}
    containsNode(n: any) {
      return !!this.#r && this.#r.intersectsNode(n);
    }
    deleteFromDocument() {
      this.#r && this.#r.deleteContents();
    }
    toString() {
      return this.#r ? this.#r.toString() : '';
    }
  }
  expose('Selection', Selection);
  const selection = new Selection();
  win.Document.prototype.getSelection = () => selection;

  // ───────────── other documents ─────────────
  class DOMImplementation {
    hasFeature() {
      return true;
    }
    createHTMLDocument(title?: any) {
      const d = K.newDocument();
      K.parseInto(d, '<!DOCTYPE html><html><head></head><body></body></html>');
      if (title !== undefined) d.title = String(title);
      return d;
    }
    createDocument(ns: any, q: any, type?: any) {
      const d = K.newDocument('about:blank', true);
      if (type) d.appendChild(type);
      if (q) d.appendChild(d.createElementNS(ns, q));
      return d;
    }
    createDocumentType(name: any, pub: any, sys: any) {
      const t = new win.DocumentType(TOKEN, win.document);
      return Object.assign(t, { name: String(name), publicId: String(pub || ''), systemId: String(sys || '') });
    }
  }
  expose('DOMImplementation', DOMImplementation);
  const impl = new DOMImplementation();
  K.implementation = () => impl;
  win.Document.parseHTMLUnsafe = function (html: any) {
    const d = K.newDocument('about:blank');
    K.parseInto(d, String(html));
    return d;
  };
  class DOMParser {
    parseFromString(s: any, type: any) {
      if (type === 'text/html') {
        const d = K.newDocument(here());
        K.parseInto(d, String(s), false);
        return d;
      }
      if (!/^(text\/xml|application\/(xml|xhtml\+xml)|image\/svg\+xml)$/.test(String(type))) throw new TypeError(`Failed to execute 'parseFromString' on 'DOMParser': The provided value '${type}' is not a valid enum value of type SupportedType.`);
      return K.parseXml(String(s), String(type));
    }
  }
  expose('DOMParser', DOMParser);
  class XMLSerializer {
    serializeToString(n: any) {
      return K.toXml(n);
    }
  }
  expose('XMLSerializer', XMLSerializer);
  void HTML;
}
