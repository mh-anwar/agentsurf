// Events of the built-in DOM: EventTarget, the event classes, dispatch with shadow retargeting,
// on<event> handlers and activation behaviour.
//
// RULES FOR EVERY install* FUNCTION IN THIS DIRECTORY (the same as for ../surface.ts)
//  - It is stringified and evaluated INSIDE the page's realm: self-contained, no imports, nothing
//    referenced outside its own body, erasable TypeScript only.
//  - `K` is the kernel the parts share. It and `host` stay in closures; page code never gets them.
//  - State on nodes sits under symbols (K.S), so frameworks that list an element's own keys, or
//    put their own `_value` there, meet nothing of ours.

export function installEvents(win: any, host: any): any {
  const S: Record<string, symbol> = {};
  for (const k of ['parent', 'first', 'last', 'next', 'prev', 'doc', 'on', 'tag', 'ns', 'pre', 'attrs', 'shadow', 'host', 'data', 'ls', 'hs', 'obs', 'lists', 'ev', 'state', 'def', 'kids']) S[k] = Symbol(k);
  const K: any = { S, TOKEN: {}, shadows: false };
  const EV = S.ev;
  const LS = S.ls;
  const HS = S.hs;
  const PARENT = S.parent;

  /** a class with the name pages expect in `x.constructor.name`, whatever a minifier did to the source */
  const named = (name: string, C: any): any => {
    Object.defineProperty(C, 'name', { value: name, configurable: true });
    if (!Object.prototype.hasOwnProperty.call(C.prototype, Symbol.toStringTag)) Object.defineProperty(C.prototype, Symbol.toStringTag, { value: name, configurable: true });
    return C;
  };
  const expose = (name: string, C: any): any => {
    Object.defineProperty(win, name, { value: named(name, C), writable: true, configurable: true, enumerable: false });
    return C;
  };
  K.named = named;
  K.expose = expose;

  /** an exception of page code: window 'error' event first, then the engine's list */
  let reporting = false;
  K.report = (e: any, file?: string) => {
    if (!reporting) {
      reporting = true;
      try {
        const msg = e && typeof e === 'object' && 'message' in e ? `Uncaught ${e.name || 'Error'}: ${e.message}` : 'Uncaught ' + String(e);
        const ev = new win.ErrorEvent('error', { message: msg, filename: file || '', lineno: 0, colno: 0, error: e, cancelable: true });
        if (!win.dispatchEvent(ev)) return;
      } catch {
      } finally {
        reporting = false;
      }
    }
    let text = '';
    try {
      text = e && typeof e === 'object' && 'message' in e ? `${e.name || 'Error'}: ${e.message}` : String(e);
    } catch {
      text = 'Error';
    }
    host.error(text);
  };

  class DOMException extends Error {
    constructor(message?: any, name?: any) {
      super(message === undefined ? '' : String(message));
      Object.defineProperty(this, 'name', { value: name === undefined ? 'Error' : String(name), configurable: true });
    }
    get code() {
      return CODES[this.name] || 0;
    }
  }
  const CODES: Record<string, number> = {
    IndexSizeError: 1, HierarchyRequestError: 3, WrongDocumentError: 4, InvalidCharacterError: 5, NoModificationAllowedError: 7, NotFoundError: 8, NotSupportedError: 9,
    InUseAttributeError: 10, InvalidStateError: 11, SyntaxError: 12, InvalidModificationError: 13, NamespaceError: 14, InvalidAccessError: 15, SecurityError: 18, NetworkError: 19,
    AbortError: 20, URLMismatchError: 21, QuotaExceededError: 22, TimeoutError: 23, InvalidNodeTypeError: 24, DataCloneError: 25,
  };
  expose('DOMException', DOMException);
  for (const n of Object.keys(CODES)) {
    const c = n.replace(/Error$/, '').replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase() + '_ERR';
    (DOMException as any)[c] = (DOMException.prototype as any)[c] = CODES[n];
  }
  const err = (name: string, msg: string) => new DOMException(msg, name);
  K.err = err;

  // ───────────── events ─────────────
  class Event {
    static NONE = 0;
    static CAPTURING_PHASE = 1;
    static AT_TARGET = 2;
    static BUBBLING_PHASE = 3;
    constructor(type: any, init?: any) {
      if (!arguments.length) throw new TypeError("Failed to construct 'Event': 1 argument required, but only 0 present.");
      const i = init || {};
      (this as any)[EV] = {
        type: String(type), bubbles: !!i.bubbles, cancelable: !!i.cancelable, composed: !!i.composed, target: null, cur: null, phase: 0,
        stop: false, now: false, canceled: false, passive: false, busy: false, time: host.perf(), path: null, trusted: false, d: null, related: null,
      };
    }
    get type() {
      return (this as any)[EV].type;
    }
    get bubbles() {
      return (this as any)[EV].bubbles;
    }
    get cancelable() {
      return (this as any)[EV].cancelable;
    }
    get composed() {
      return (this as any)[EV].composed;
    }
    get target() {
      return (this as any)[EV].target;
    }
    get srcElement() {
      return (this as any)[EV].target;
    }
    get currentTarget() {
      return (this as any)[EV].cur;
    }
    get eventPhase() {
      return (this as any)[EV].phase;
    }
    get defaultPrevented() {
      return (this as any)[EV].canceled;
    }
    get returnValue() {
      return !(this as any)[EV].canceled;
    }
    set returnValue(v: any) {
      if (!v) this.preventDefault();
    }
    get cancelBubble() {
      return (this as any)[EV].stop;
    }
    set cancelBubble(v: any) {
      if (v) (this as any)[EV].stop = true;
    }
    get timeStamp() {
      return (this as any)[EV].time;
    }
    get isTrusted() {
      return (this as any)[EV].trusted;
    }
    composedPath() {
      const e = (this as any)[EV];
      return e.path ? e.path.map((x: any) => x.node) : [];
    }
    preventDefault() {
      const e = (this as any)[EV];
      if (e.cancelable && !e.passive) e.canceled = true;
    }
    stopPropagation() {
      (this as any)[EV].stop = true;
    }
    stopImmediatePropagation() {
      (this as any)[EV].stop = (this as any)[EV].now = true;
    }
    initEvent(type: any, bubbles?: any, cancelable?: any) {
      const e = (this as any)[EV];
      if (e.busy) return;
      e.uninitialized = false;
      e.target = null;
      e.trusted = false;
      e.type = String(type);
      e.bubbles = !!bubbles;
      e.cancelable = !!cancelable;
      e.stop = e.now = e.canceled = false;
    }
  }
  for (const [k, v] of Object.entries({ NONE: 0, CAPTURING_PHASE: 1, AT_TARGET: 2, BUBBLING_PHASE: 3 })) Object.defineProperty(Event.prototype, k, { value: v });
  expose('Event', Event);

  /** an event class whose init members become read-only properties */
  const kind = (name: string, Base: any, fields: Record<string, any>): any => {
    const keys = Object.keys(fields);
    const C = class extends Base {
      constructor(type: any, init?: any) {
        super(type, init);
        const e = (this as any)[EV];
        const d = e.d || (e.d = {});
        const i = init || {};
        for (const k of keys) {
          const v = i[k];
          d[k] = v === undefined ? fields[k] : typeof fields[k] === 'number' ? +v || 0 : typeof fields[k] === 'boolean' ? !!v : typeof fields[k] === 'string' ? String(v) : v;
        }
      }
    };
    for (const k of keys)
      Object.defineProperty(C.prototype, k, {
        configurable: true,
        enumerable: true,
        get(this: any) {
          return this[EV].d[k];
        },
      });
    return expose(name, C);
  };
  const UIEvent = kind('UIEvent', Event, { view: null, detail: 0, which: 0, sourceCapabilities: null });
  UIEvent.prototype.initUIEvent = function (t: any, b: any, c: any, view: any, detail: any) {
    this.initEvent(t, b, c);
    Object.assign(this[EV].d, { view: view || null, detail: +detail || 0 });
  };
  const mods = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
  const MouseEvent = kind('MouseEvent', UIEvent, { ...mods, screenX: 0, screenY: 0, clientX: 0, clientY: 0, button: 0, buttons: 0, relatedTarget: null, movementX: 0, movementY: 0 });
  const alias = (C: any, from: string, names: string[]) => {
    for (const n of names)
      Object.defineProperty(C.prototype, n, {
        configurable: true,
        enumerable: true,
        get(this: any) {
          return this[from];
        },
      });
  };
  alias(MouseEvent, 'clientX', ['x', 'pageX', 'offsetX', 'layerX']);
  alias(MouseEvent, 'clientY', ['y', 'pageY', 'offsetY', 'layerY']);
  const modifier = function (this: any, k: any) {
    return !!(({ Control: this.ctrlKey, Shift: this.shiftKey, Alt: this.altKey, Meta: this.metaKey }) as any)[k];
  };
  MouseEvent.prototype.getModifierState = modifier;
  MouseEvent.prototype.initMouseEvent = function (t: any, b: any, c: any, view: any, detail: any, sx: any, sy: any, cx: any, cy: any, ctrl: any, alt: any, shift: any, meta: any, button: any, rel: any) {
    this.initEvent(t, b, c);
    Object.assign(this[EV].d, { view: view || null, detail: +detail || 0, screenX: +sx || 0, screenY: +sy || 0, clientX: +cx || 0, clientY: +cy || 0, ctrlKey: !!ctrl, altKey: !!alt, shiftKey: !!shift, metaKey: !!meta, button: +button || 0, relatedTarget: rel || null });
  };
  const PointerEvent = kind('PointerEvent', MouseEvent, { pointerId: 0, width: 1, height: 1, pressure: 0, tangentialPressure: 0, tiltX: 0, tiltY: 0, twist: 0, pointerType: '', isPrimary: false });
  PointerEvent.prototype.getCoalescedEvents = () => [];
  PointerEvent.prototype.getPredictedEvents = () => [];
  kind('WheelEvent', MouseEvent, { deltaX: 0, deltaY: 0, deltaZ: 0, deltaMode: 0 });
  kind('DragEvent', MouseEvent, { dataTransfer: null });
  const KeyboardEvent = kind('KeyboardEvent', UIEvent, { ...mods, key: '', code: '', location: 0, repeat: false, isComposing: false, charCode: 0, keyCode: 0 });
  KeyboardEvent.prototype.getModifierState = modifier;
  kind('InputEvent', UIEvent, { data: null, isComposing: false, inputType: '', dataTransfer: null }).prototype.getTargetRanges = () => [];
  kind('FocusEvent', UIEvent, { relatedTarget: null });
  kind('CompositionEvent', UIEvent, { data: '' });
  kind('TouchEvent', UIEvent, { ...mods, touches: null, targetTouches: null, changedTouches: null });
  const CustomEvent = kind('CustomEvent', Event, { detail: null });
  CustomEvent.prototype.initCustomEvent = function (t: any, b: any, c: any, detail: any) {
    this.initEvent(t, b, c);
    this[EV].d.detail = detail === undefined ? null : detail;
  };
  kind('ProgressEvent', Event, { lengthComputable: false, loaded: 0, total: 0 });
  kind('MessageEvent', Event, { data: null, origin: '', lastEventId: '', source: null, ports: null });
  kind('CloseEvent', Event, { wasClean: false, code: 0, reason: '' });
  kind('ErrorEvent', Event, { message: '', filename: '', lineno: 0, colno: 0, error: null });
  kind('PromiseRejectionEvent', Event, { promise: null, reason: undefined });
  kind('HashChangeEvent', Event, { oldURL: '', newURL: '' });
  kind('PopStateEvent', Event, { state: null, hasUAVisualTransition: false });
  kind('PageTransitionEvent', Event, { persisted: false });
  kind('StorageEvent', Event, { key: null, oldValue: null, newValue: null, url: '', storageArea: null });
  kind('SubmitEvent', Event, { submitter: null });
  kind('FormDataEvent', Event, { formData: null });
  kind('ToggleEvent', Event, { oldState: '', newState: '' });
  kind('AnimationEvent', Event, { animationName: '', elapsedTime: 0, pseudoElement: '' });
  kind('TransitionEvent', Event, { propertyName: '', elapsedTime: 0, pseudoElement: '' });
  kind('ClipboardEvent', Event, { clipboardData: null });
  kind('BeforeUnloadEvent', Event, {});
  kind('MediaQueryListEvent', Event, { media: '', matches: false });

  // ───────────── targets ─────────────
  const optOf = (o: any, k: string) => (o && typeof o === 'object' ? o[k] : undefined);
  const captureOf = (o: any) => (typeof o === 'boolean' ? o : !!optOf(o, 'capture'));

  class EventTarget {
    addEventListener(type: any, cb: any, o?: any) {
      const t: any = this === undefined || this === null ? win : this;
      if (cb === null || cb === undefined) return;
      const capture = captureOf(o);
      type = String(type);
      const signal = optOf(o, 'signal');
      if (signal && signal.aborted) return;
      let m = t[LS];
      if (!m) Object.defineProperty(t, LS, { value: (m = new Map()), configurable: true, writable: true });
      let l = m.get(type);
      if (!l) m.set(type, (l = []));
      for (const x of l) if (x.cb === cb && x.capture === capture) return;
      const option = optOf(o, 'passive');
      const passive = option === undefined ? /^(touchstart|touchmove|wheel|mousewheel)$/.test(type) &&
        (t === win || t === win.document || t === win.document?.documentElement || t === win.document?.body) : !!option;
      const entry: any = { cb, capture, once: !!optOf(o, 'once'), passive, gone: false };
      l.push(entry);
      if (signal) {
        const remove = () => {
          if (entry.gone) return;
          entry.gone = true;
          l.splice(l.indexOf(entry), 1);
        };
        if (signal instanceof AbortSignal) {
          const steps = (signal as any)[S.state].steps ||= new Set();
          steps.add(remove);
          entry.drop = () => steps.delete(remove);
        } else signal.addEventListener('abort', remove, { once: true });
      }
    }
    removeEventListener(type: any, cb: any, o?: any) {
      const t: any = this === undefined || this === null ? win : this;
      const l = t[LS] && t[LS].get(String(type));
      if (!l) return;
      const capture = captureOf(o);
      for (let i = 0; i < l.length; i++)
        if (l[i].cb === cb && l[i].capture === capture) {
          l[i].gone = true;
          l[i].drop?.();
          l.splice(i, 1);
          return;
        }
    }
    dispatchEvent(event: any): boolean {
      const t: any = this === undefined || this === null ? win : this;
      const e = event && event[EV];
      if (!e) throw new TypeError("Failed to execute 'dispatchEvent' on 'EventTarget': parameter 1 is not of type 'Event'.");
      if (e.busy || e.uninitialized) throw err('InvalidStateError', 'The event is uninitialized or already being dispatched.');
      e.trusted = false;
      return dispatch(t, event);
    }
  }
  expose('EventTarget', EventTarget);

  const rootOf = (n: any): any => {
    while (n[PARENT]) n = n[PARENT];
    return n;
  };
  /** what `node` looks like from `from`: the host of the innermost shadow tree `from` is not in */
  const retarget = (node: any, from: any): any => {
    if (!node || !K.shadows || node.nodeType === undefined) return node;
    for (;;) {
      const root = rootOf(node);
      if (!root[S.host]) return node;
      for (let n = from; n && n.nodeType !== undefined; ) {
        const r = rootOf(n);
        if (r === root) return node;
        n = r[S.host];
      }
      node = root[S.host];
    }
  };
  K.retarget = retarget;

  const invoke = (item: any, event: any, e: any, capture: boolean, both: boolean) => {
    const m = item.node[LS];
    const l = m && m.get(e.type);
    if (!l || !l.length) return;
    e.target = item.target;
    if (e.related && e.d) e.d.relatedTarget = retarget(e.related, item.node);
    e.cur = item.node;
    for (const x of l.length === 1 ? [l[0]] : l.slice()) {
      if (x.gone || (!both && x.capture !== capture) || (both && x.capture !== capture)) continue;
      if (x.once) item.node.removeEventListener(e.type, x.cb, x.capture);
      e.passive = x.passive;
      const before = win.event;
      win.event = event;
      try {
        if (typeof x.cb === 'function') x.cb.call(item.node, event);
        else if (x.cb && typeof x.cb.handleEvent === 'function') x.cb.handleEvent(event);
      } catch (ex) {
        K.report(ex);
      }
      win.event = before;
      e.passive = false;
      if (e.now) return;
    }
  };

  const dispatch = (target: any, event: any): boolean => {
    const e = event[EV];
    e.busy = true;
    const path: any[] = [];
    const isNode = target.nodeType !== undefined && target !== win;
    if (isNode) {
      for (let n = target; n; ) {
        path.push({ node: n, target: K.shadows ? retarget(target, n) : target });
        let up = K.shadows && K.slotOf && n[PARENT] && n[PARENT][S.shadow] ? K.slotOf(n) : null;
        if (!up) up = n[PARENT];
        if (!up && n[S.host]) up = e.composed || rootOf(target) !== n ? n[S.host] : null;
        if (!up && n === win.document && e.type !== 'load') up = win;
        if (up === win) {
          path.push({ node: win, target: K.shadows ? retarget(target, win.document) : target });
          break;
        }
        n = up;
      }
    } else path.push({ node: target, target });
    e.path = path;
    e.target = path[0].target;
    e.related = e.d && e.d.relatedTarget && isNode ? e.d.relatedTarget : null;
    // the first element on the way up that does something when clicked
    let act: any = null;
    if (isNode && e.type === 'click' && event instanceof MouseEvent && K.activation) {
      for (const p of path) {
        if (p.node.nodeType === 1 && (act = K.activation(p.node, target))) break;
        if (!e.bubbles) break;
      }
    }
    if (act && act.before) act.before();
    for (let i = path.length - 1; i >= 0 && !e.stop; i--) {
      e.phase = path[i].node === path[i].target ? 2 : 1;
      invoke(path[i], event, e, true, false);
    }
    for (let i = 0; i < path.length && !e.stop; i++) {
      const at = path[i].node === path[i].target;
      if (!at && !e.bubbles) continue;
      e.phase = at ? 2 : 3;
      invoke(path[i], event, e, false, false);
    }
    e.phase = 0;
    e.cur = null;
    e.path = null;
    e.busy = e.stop = e.now = false;
    if (act) {
      if (e.canceled) act.undo && act.undo();
      else
        try {
          act.run && act.run(event);
        } catch (ex) {
          K.report(ex);
        }
    }
    return !e.canceled;
  };

  /** fire an event of the engine's own */
  K.fire = (target: any, type: string, init?: any, C?: any): boolean => {
    const ev = new (C || Event)(type, init);
    ev[EV].trusted = true;
    return dispatch(target, ev);
  };

  // ───────────── on<event> handlers ─────────────
  /** el.onclick = fn, and onclick="..." (compiled when first needed) */
  K.setHandler = (t: any, type: string, value: any) => {
    let m = t[HS];
    if (!m) Object.defineProperty(t, HS, { value: (m = new Map()), configurable: true });
    let h = m.get(type);
    const ok = typeof value === 'function' || typeof value === 'string' || (value && typeof value === 'object');
    if (!h) {
      if (!ok) return;
      h = { v: null, src: false };
      m.set(type, h);
      const slot = h;
      slot.cb = function (this: any, ev: any) {
        const f = K.getHandler(t, type);
        if (typeof f !== 'function') return;
        if (type === 'error' && t === win && ev instanceof win.ErrorEvent) {
          if (f.call(this, ev.message, ev.filename, ev.lineno, ev.colno, ev.error) === true) ev.preventDefault();
        } else if (f.call(this, ev) === false) ev.preventDefault();
      };
      EventTarget.prototype.addEventListener.call(t, type, h.cb);
    } else if (h.v === null && ok) {
      // set again after being cleared: it goes to the end of the line
      EventTarget.prototype.removeEventListener.call(t, type, h.cb);
      EventTarget.prototype.addEventListener.call(t, type, h.cb);
    }
    h.v = ok ? value : null;
    h.src = typeof value === 'string';
  };
  K.getHandler = (t: any, type: string): any => {
    const h = t[HS] && t[HS].get(type);
    if (!h || h.v === null) return null;
    if (h.src) {
      h.src = false;
      const el = t === win ? null : t;
      try {
        const args = type === 'error' && t === win ? 'event,source,lineno,colno,error' : 'event';
        const f = (0, win.eval)(`(function(d,f,e){with(d||{}){with(f||{}){with(e||{}){return function on${type}(${args}){\n${h.v}\n}}}}})`);
        h.v = f(el && win.document, el && el.form, el);
      } catch (ex) {
        h.v = null;
        K.report(ex);
      }
    }
    return typeof h.v === 'function' ? h.v : h.v && typeof h.v.handleEvent === 'function' ? h.v.handleEvent.bind(h.v) : null;
  };
  K.handlers = (proto: any, types: string[]) => {
    for (const type of types)
      Object.defineProperty(proto, 'on' + type, {
        configurable: true,
        enumerable: true,
        get(this: any) {
          return K.getHandler(this === undefined ? win : this, type);
        },
        set(this: any, v: any) {
          K.setHandler(this === undefined ? win : this, type, typeof v === 'string' ? null : v);
        },
      });
  };
  K.EVENTS = ('abort animationcancel animationend animationiteration animationstart auxclick beforeinput beforetoggle blur cancel canplay canplaythrough change click close contextmenu copy cuechange cut dblclick ' +
    'drag dragend dragenter dragleave dragover dragstart drop durationchange emptied ended error focus formdata gotpointercapture input invalid keydown keypress keyup load loadeddata loadedmetadata loadstart lostpointercapture ' +
    'mousedown mouseenter mouseleave mousemove mouseout mouseover mouseup paste pause play playing pointercancel pointerdown pointerenter pointerleave pointermove pointerout pointerover pointerup progress ratechange reset resize ' +
    'scroll scrollend securitypolicyviolation seeked seeking select selectionchange selectstart slotchange stalled submit suspend timeupdate toggle touchcancel touchend touchmove touchstart transitioncancel transitionend transitionrun transitionstart ' +
    'volumechange waiting webkitanimationend webkitanimationiteration webkitanimationstart webkittransitionend wheel').split(' ');
  K.WINDOW_EVENTS = 'afterprint beforeprint beforeunload hashchange languagechange message messageerror offline online pagehide pageshow popstate rejectionhandled storage unhandledrejection unload'.split(' ');

  /** does a script listen for clicks on this very node? */
  K.listens = (n: any): boolean => {
    const m = n[LS];
    if (!m) return false;
    for (const t of ['click', 'mousedown', 'pointerdown', 'mouseup']) {
      const l = m.get(t);
      if (l && l.some((x: any) => !(n[HS] && n[HS].get(t) && n[HS].get(t).cb === x.cb && n[HS].get(t).v === null))) return true;
    }
    return false;
  };

  // ───────────── abort ─────────────
  class AbortSignal extends EventTarget {
    constructor(tok?: any) {
      super();
      if (tok !== K.TOKEN) throw new TypeError('Illegal constructor');
      (this as any)[S.state] = { aborted: false, reason: undefined };
    }
    get aborted() {
      return (this as any)[S.state].aborted;
    }
    get reason() {
      return (this as any)[S.state].reason;
    }
    throwIfAborted() {
      if (this.aborted) throw this.reason;
    }
    static abort(reason?: any) {
      const s = new AbortSignal(K.TOKEN);
      abort(s, reason);
      return s;
    }
    static timeout(ms: any) {
      const s = new AbortSignal(K.TOKEN);
      win.setTimeout(() => abort(s, err('TimeoutError', 'signal timed out')), ms);
      return s;
    }
    static any(list: any) {
      const s = new AbortSignal(K.TOKEN);
      const signals = [...list];
      if (signals.some(x => !(x instanceof AbortSignal))) throw new TypeError('Expected AbortSignals.');
      const aborted = signals.find(x => x.aborted);
      if (aborted) return AbortSignal.abort(aborted.reason);
      const sources = new Set<any>();
      (s as any)[S.state].sources = sources;
      for (const x of signals) for (const source of x[S.state].sources || [x]) sources.add(source);
      for (const source of sources) (source[S.state].dependents ||= new Set()).add(s);
      return s;
    }
  }
  const abort = (s: any, reason: any) => {
    const st = s[S.state];
    if (st.aborted) return;
    const pending = [s];
    if (st.dependents) for (const dep of st.dependents) if (!dep.aborted) pending.push(dep);
    // Mark the entire dependency set before any listener can re-enter abort().
    if (reason === undefined) reason = err('AbortError', 'signal is aborted without reason');
    for (const x of pending) {
      const state = x[S.state];
      state.aborted = true;
      state.reason = reason;
      if (state.sources) for (const src of state.sources) src[S.state].dependents.delete(x);
    }
    for (const x of pending) {
      const state = x[S.state];
      if (state.steps) for (const fn of state.steps) fn();
      state.steps = state.sources = state.dependents = null;
      K.fire(x, 'abort');
    }
  };
  K.handlers(AbortSignal.prototype, ['abort']);
  expose('AbortSignal', AbortSignal);
  class AbortController {
    signal = new AbortSignal(K.TOKEN);
    abort(reason?: any) {
      abort(this.signal, reason);
    }
  }
  expose('AbortController', AbortController);
  return K;
}
