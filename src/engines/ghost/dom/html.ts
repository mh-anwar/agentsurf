// HTML elements of the built-in DOM: the element classes and their reflected attributes, custom
// elements, focus, and what a click does by itself. Form controls are in forms.ts.
// See events.ts for the rules of this directory.

export function installHtml(win: any, host: any, K: any): void {
  const { S, TOKEN, HTML, SVG, expose, err, attrOf, setAttr, stateOf, kidsOf, after, fire } = K;
  const P = S.parent;
  const NEXT = S.next;
  const DOC = S.doc;
  const TAG = S.tag;
  const NS = S.ns;
  const ST = S.state;
  const DEF = S.def;
  const SH = S.shadow;
  const HOST = S.host;
  const ON = S.on;
  const { defineProperty } = Object;
  const accessor = (C: any, k: string, get: (this: any) => any, set?: (this: any, v: any) => void) => defineProperty(C.prototype, k, { get, set: set || function () {}, configurable: true, enumerable: true });
  K.accessor = accessor;

  // ───────────── custom elements ─────────────
  const defs = new Map<string, any>();
  const byCtor = new Map<any, any>();
  const promised = new Map<string, any>();

  class HTMLElement extends win.Element {
    constructor(tok?: any, doc?: any, tag?: any, ns?: any, pre?: any) {
      if (tok !== TOKEN) {
        const def = byCtor.get(new.target);
        if (!def) throw new TypeError('Illegal constructor');
        const up = def.stack[def.stack.length - 1];
        if (up) {
          // an element that is already there becomes one of these
          def.stack[def.stack.length - 1] = null;
          Object.setPrototypeOf(up, new.target.prototype);
          return up;
        }
        super(TOKEN, win.document, def.tag, HTML, null);
        (this as any)[DEF] = def;
        return;
      }
      super(TOKEN, doc, tag, ns, pre);
    }
    get style() {
      return K.inlineStyle(this);
    }
    set style(v: any) {
      K.inlineStyle(this).cssText = String(v);
    }
    get dataset() {
      const st = stateOf(this);
      return st.data || (st.data = dataset(this));
    }
    get hidden() {
      return attrOf(this, 'hidden') !== null;
    }
    set hidden(v: any) {
      if (v) setAttr(this, 'hidden', v === 'until-found' ? v : '');
      else (this as any).removeAttribute('hidden');
    }
    get tabIndex() {
      const v = attrOf(this, 'tabindex');
      if (v !== null && /^\s*-?\d+/.test(v)) return parseInt(v, 10);
      return natural(this) ? 0 : -1;
    }
    set tabIndex(v: any) {
      setAttr(this, 'tabindex', String(Math.trunc(+v) || 0));
    }
    get contentEditable() {
      const v = attrOf(this, 'contenteditable');
      return v === null ? 'inherit' : v === '' ? 'true' : v.toLowerCase();
    }
    set contentEditable(v: any) {
      if (v === 'inherit') (this as any).removeAttribute('contenteditable');
      else setAttr(this, 'contenteditable', String(v));
    }
    get isContentEditable() {
      for (let n: any = this; n && n.nodeType === 1; n = n[P]) {
        const v = attrOf(n, 'contenteditable');
        if (v !== null) return v.toLowerCase() !== 'false';
      }
      return false;
    }
    get draggable() {
      const v = attrOf(this, 'draggable');
      return v ? v === 'true' : (this as any)[TAG] === 'img' || ((this as any)[TAG] === 'a' && attrOf(this, 'href') !== null);
    }
    set draggable(v: any) {
      setAttr(this, 'draggable', String(!!v));
    }
    get spellcheck() {
      return attrOf(this, 'spellcheck') !== 'false';
    }
    set spellcheck(v: any) {
      setAttr(this, 'spellcheck', String(!!v));
    }
    get translate() {
      return attrOf(this, 'translate') !== 'no';
    }
    set translate(v: any) {
      setAttr(this, 'translate', v ? 'yes' : 'no');
    }
    get innerText() {
      return this.isConnected ? innerText(this) : (this as any).textContent;
    }
    set innerText(v: any) {
      const f = (this as any)[DOC].createDocumentFragment();
      String(v).split(/\r\n|\r|\n/).forEach((s, i) => {
        if (i) f.appendChild((this as any)[DOC].createElement('br'));
        if (s) f.appendChild((this as any)[DOC].createTextNode(s));
      });
      K.refill(this, f);
    }
    get outerText() {
      return this.innerText;
    }
    set outerText(v: any) {
      (this as any).replaceWith(String(v));
    }
    click() {
      if (K.isDisabled(this)) return;
      const st = stateOf(this);
      if (st.clicking) return;
      st.clicking = true;
      try {
        fire(this, 'click', { bubbles: true, cancelable: true, composed: true, view: win }, win.PointerEvent);
      } finally {
        st.clicking = false;
      }
    }
    focus() {
      focus(this);
    }
    blur() {
      if ((this as any)[DOC][ST].active === this) setActive((this as any)[DOC], null);
    }
    attachInternals() {
      const def = (this as any)[DEF];
      if (!def || def.name !== def.tag || def.noInternals) throw err('NotSupportedError', 'This element cannot attach internals.');
      const st = stateOf(this);
      if (st.internals) throw err('NotSupportedError', 'ElementInternals for the specified element was already attached.');
      return (st.internals = new ElementInternals(TOKEN, this));
    }
    get popover() {
      const v = attrOf(this, 'popover');
      return v === null ? null : v === 'manual' || v === 'hint' ? v : 'auto';
    }
    set popover(v: any) {
      if (v === null || v === undefined) (this as any).removeAttribute('popover');
      else setAttr(this, 'popover', String(v));
    }
    showPopover() {
      if (this.popover === null) throw err('NotSupportedError', "Failed to execute 'showPopover' on 'HTMLElement': Not supported on elements that do not have a valid value for the 'popover' attribute.");
      popover(this, true);
    }
    hidePopover() {
      popover(this, false);
    }
    togglePopover(force?: any) {
      const on = typeof force === 'boolean' ? force : !stateOf(this).popover;
      popover(this, on);
      return on;
    }
  }
  expose('HTMLElement', HTMLElement);
  K.handlers(HTMLElement.prototype, K.EVENTS);

  const popover = (el: any, on: boolean) => {
    const st = stateOf(el);
    if (!!st.popover === on) return;
    const init = { oldState: on ? 'closed' : 'open', newState: on ? 'open' : 'closed', cancelable: on };
    if (!fire(el, 'beforetoggle', init, win.ToggleEvent) && on) return;
    st.popover = on;
    K.ver++;
    win.setTimeout(() => fire(el, 'toggle', { ...init, cancelable: false }, win.ToggleEvent), 0);
  };

  class ElementInternals {
    states = new Set();
    validity: any = { valid: true };
    validationMessage = '';
    willValidate = true;
    constructor(tok: any, el: any) {
      if (tok !== TOKEN) throw new TypeError('Illegal constructor');
      defineProperty(this, ST, { value: el });
    }
    get shadowRoot() {
      return (this as any)[ST][SH];
    }
    get form() {
      return K.formOf((this as any)[ST]);
    }
    get labels() {
      return K.labelsOf((this as any)[ST]);
    }
    setFormValue(v: any) {
      stateOf((this as any)[ST]).formValue = v;
    }
    setValidity(flags: any, msg?: any) {
      this.validity = { ...flags, valid: !flags || !Object.values(flags).some(Boolean) };
      this.validationMessage = this.validity.valid ? '' : String(msg || '');
    }
    checkValidity() {
      return this.validity.valid || (fire((this as any)[ST], 'invalid', { cancelable: true }), false);
    }
    reportValidity() {
      return this.checkValidity();
    }
  }
  expose('ElementInternals', ElementInternals);
  // Accessibility defaults on internals do not mutate the host's attributes.
  const defaults = new WeakMap<object, Record<string, string | null>>();
  for (const key of K.aria) accessor(ElementInternals, key, function () {
    return defaults.get(this)?.[key] ?? null;
  }, function (v) {
    if (!defaults.has(this)) defaults.set(this, Object.create(null));
    defaults.get(this)![key] = v == null ? null : String(v);
  });

  const call = (el: any, name: string, ...args: any[]) => {
    const f = el[DEF] && el[DEF].cb[name];
    if (typeof f !== 'function') return;
    try {
      f.apply(el, args);
    } catch (e) {
      K.report(e);
    }
  };
  const upgrade = (el: any, def: any) => {
    if (el[DEF] || (el[ST] && el[ST].failed)) return;
    el[DEF] = def;
    def.stack.push(el);
    try {
      const made = new def.ctor();
      if (made !== el) throw new TypeError('The custom element constructor returned a different object.');
    } catch (e) {
      el[DEF] = null;
      stateOf(el).failed = true;
      K.report(e);
      return;
    } finally {
      def.stack.pop();
    }
    for (const a of el[S.attrs].slice()) if (def.observed.includes(a.name)) call(el, 'attributeChangedCallback', a.name, null, a.v, a.ns);
    if (el[ON]) call(el, 'connectedCallback');
  };
  const defFor = (el: any): any => (el[NS] === HTML && defs.size ? defs.get((el[ST] && el[ST].is) || el[TAG]) : undefined);
  const live = (doc: any) => doc === win.document;
  K.shadowDisabled = (el: any) => !!defFor(el)?.noShadow;
  K.waitingFor = (el: any) => !!defs.size && live(el[DOC]) && !!defFor(el);
  K.connected = (el: any) => {
    if (el[DEF]) call(el, 'connectedCallback');
    else {
      const d = live(el[DOC]) && defFor(el);
      if (d) upgrade(el, d);
    }
  };
  K.disconnected = (el: any) => call(el, 'disconnectedCallback');
  K.adopted = (el: any, old: any, doc: any) => call(el, 'adoptedCallback', old, doc);
  const upgradeTree = (top: any) => {
    if (!defs.size) return;
    const l: any[] = [];
    K.everyNode(top, (n: any) => {
      if (n.nodeType === 1 && !n[DEF] && defFor(n)) l.push(n);
    });
    for (const n of l) upgrade(n, defFor(n));
  };
  const importNode = win.Document.prototype.importNode;
  win.Document.prototype.importNode = function (this: any, n: any, deep?: any) {
    const c = importNode.call(this, n, deep);
    if (live(this)) upgradeTree(c);
    return c;
  };
  const cloneNode = win.Node.prototype.cloneNode;
  win.Node.prototype.cloneNode = function (this: any, deep?: any) {
    const c = cloneNode.call(this, deep);
    if (defs.size && c[DOC] && live(c[DOC])) upgradeTree(c);
    return c;
  };

  const reserved = new Set('annotation-xml color-profile font-face font-face-src font-face-uri font-face-format font-face-name missing-glyph'.split(' '));
  const validName = (name: string) => /^[a-z][.0-9_a-z\xB7\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u037D\u037F-\u1FFF\u200C\u200D\u203F\u2040\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\u{10000}-\u{EFFFF}-]*$/u.test(name) && name.includes('-') && !reserved.has(name);
  K.validName = validName;
  class CustomElementRegistry {
    define(name: any, ctor: any, o?: any) {
      name = String(name);
      if (typeof ctor !== 'function') throw new TypeError("Failed to execute 'define' on 'CustomElementRegistry': parameter 2 is not of type 'Function'.");
      if (!validName(name)) throw err('SyntaxError', `Failed to execute 'define' on 'CustomElementRegistry': "${name}" is not a valid custom element name`);
      if (defs.has(name)) throw err('NotSupportedError', `Failed to execute 'define' on 'CustomElementRegistry': the name "${name}" has already been used with this registry`);
      if (byCtor.has(ctor)) throw err('NotSupportedError', "Failed to execute 'define' on 'CustomElementRegistry': this constructor has already been used with this registry");
      if (o?.extends !== undefined && (!classes[String(o.extends)] && !KNOWN.has(String(o.extends)))) throw err('NotSupportedError', 'Unknown built-in element.');
      const proto = ctor.prototype;
      if (!proto || typeof proto !== 'object') throw new TypeError('The prototype is not an object.');
      const cb: any = {};
      for (const k of ['connectedCallback', 'disconnectedCallback', 'adoptedCallback', 'attributeChangedCallback', 'formAssociatedCallback', 'formResetCallback', 'formDisabledCallback', 'formStateRestoreCallback']) {
        const f = proto[k];
        if (f === undefined) continue;
        if (typeof f !== 'function') throw new TypeError('Invalid custom element callback.');
        cb[k] = f;
      }
      const attrs = cb.attributeChangedCallback ? ctor.observedAttributes : undefined;
      const observed = attrs === undefined ? [] : [...attrs].map(String);
      const disabled = Array.from(ctor.disabledFeatures ?? [], String);
      const def = { name, tag: o && o.extends ? String(o.extends) : name, ctor, observed, cb, stack: [] as any[], form: !!ctor.formAssociated, noInternals: disabled.includes('internals'), noShadow: disabled.includes('shadow') };
      defs.set(name, def);
      K.upgradeTree = upgradeTree;
      byCtor.set(ctor, def);
      K.ver++;
      if (win.document) {
        const l: any[] = [];
        K.everyNode(win.document, (n: any) => {
          if (n.nodeType === 1 && n[NS] === HTML && !n[DEF] && (((n[ST] && n[ST].is) || n[TAG]) === name)) l.push(n);
        });
        for (const n of l) upgrade(n, def);
      }
      const p = promised.get(name);
      if (p) p.done(ctor);
    }
    get(name: any) {
      const d = defs.get(String(name));
      return d && d.ctor;
    }
    getName(ctor: any) {
      if (typeof ctor !== 'function') throw new TypeError('Expected a constructor.');
      const d = byCtor.get(ctor);
      return d ? d.name : null;
    }
    whenDefined(name: any) {
      name = String(name);
      if (!validName(name)) return Promise.reject(err('SyntaxError', 'Invalid custom element name.'));
      const d = defs.get(name);
      if (d) return Promise.resolve(d.ctor);
      let p = promised.get(name);
      if (!p) {
        p = {};
        p.promise = new Promise((done) => (p.done = done));
        promised.set(name, p);
      }
      return p.promise;
    }
    upgrade(root: any) {
      upgradeTree(root);
    }
  }
  expose('CustomElementRegistry', CustomElementRegistry);
  defineProperty(win, 'customElements', { value: new CustomElementRegistry(), configurable: true, enumerable: true });

  // ───────────── data-* ─────────────
  const dataset = (el: any): any => {
    const attr = (k: string) => 'data-' + k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
    const keys = () => el[S.attrs].filter((a: any) => a.name.startsWith('data-')).map((a: any) => a.name.slice(5).replace(/-([a-z])/g, (_: string, c: string) => c.toUpperCase()));
    return new Proxy(Object.create(DOMStringMap.prototype), {
      get: (t, k) => (typeof k === 'string' ? attrOf(el, attr(k)) ?? (t as any)[k] : (t as any)[k]),
      set: (_t, k, v) => (setAttr(el, attr(String(k)), String(v)), true),
      has: (t, k) => (typeof k === 'string' && attrOf(el, attr(k)) !== null) || k in t,
      deleteProperty: (_t, k) => (el.removeAttribute(attr(String(k))), true),
      ownKeys: () => keys(),
      getOwnPropertyDescriptor: (_t, k) => {
        const v = typeof k === 'string' ? attrOf(el, attr(k)) : null;
        return v === null ? undefined : { value: v, enumerable: true, configurable: true, writable: true };
      },
    });
  };
  class DOMStringMap {}
  expose('DOMStringMap', DOMStringMap);

  // ───────────── text as a person sees it ─────────────
  const BLOCK = /^(address|article|aside|blockquote|dd|details|dialog|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tr|ul)$/;
  const UNSEEN = /^(script|style|noscript|template|head|title|meta|link|audio|video|canvas|iframe|object|textarea|select|datalist)$/;
  const innerText = (top: any): string => {
    let out = '';
    const br = (n: number) => {
      if (!out) return;
      const m = /\n*$/.exec(out)![0].length;
      out = out.replace(/[ \t]+$/, '') + '\n'.repeat(Math.max(0, n - m));
    };
    const walk = (n: any, pre: boolean) => {
      for (const c of kidsOf(n)) {
        if (c.nodeType === 3) {
          let s = c[S.data];
          if (!pre) {
            s = s.replace(/[\t\n\r ]+/g, ' ');
            if (/(^|\s)$/.test(out)) s = s.replace(/^ /, '');
          }
          out += s;
        } else if (c.nodeType === 1) {
          if (UNSEEN.test(c[TAG])) continue;
          const cs = win.getComputedStyle(c);
          if (cs.display === 'none') continue;
          if (c[TAG] === 'br') {
            out += '\n';
            continue;
          }
          const block = cs.display ? /^(block|flex|grid|list-item|table|table-row|flow-root)$/.test(cs.display) : BLOCK.test(c[TAG]);
          const gap = c[TAG] === 'p' ? 2 : 1;
          if (block) br(gap);
          if ((c[TAG] === 'td' || c[TAG] === 'th') && c.previousElementSibling) out += '\t';
          walk(c, /^pre/.test(cs.whiteSpace || ''));
          if (block) br(gap);
        }
      }
    };
    if (win.getComputedStyle(top).display === 'none') return top.textContent;
    walk(top, /^pre/.test(win.getComputedStyle(top).whiteSpace || ''));
    return out.replace(/^\n+|\n+$/g, '').replace(/ +\n/g, '\n').trimEnd();
  };

  // ───────────── focus ─────────────
  const natural = (el: any): boolean => {
    const t = el[TAG];
    if (t === 'a' || t === 'area') return attrOf(el, 'href') !== null;
    return t === 'button' || t === 'select' || t === 'textarea' || t === 'iframe' || t === 'summary' || (t === 'input' && el.type !== 'hidden');
  };
  const focusable = (el: any) => el[ON] && !K.isDisabled(el) && (natural(el) || attrOf(el, 'tabindex') !== null || (attrOf(el, 'contenteditable') !== null && el.isContentEditable));
  const setActive = (doc: any, el: any) => {
    const old = doc[ST].active;
    if (old === el) return;
    doc[ST].active = el;
    K.ver++;
    if (old && old[ON]) {
      if (old[ST] && old[ST].typed) {
        old[ST].typed = false;
      }
      fire(old, 'blur', { relatedTarget: el, composed: true, view: win }, win.FocusEvent);
      fire(old, 'focusout', { relatedTarget: el, bubbles: true, composed: true, view: win }, win.FocusEvent);
    }
    if (el && doc[ST].active === el) {
      fire(el, 'focus', { relatedTarget: old, composed: true, view: win }, win.FocusEvent);
      fire(el, 'focusin', { relatedTarget: old, bubbles: true, composed: true, view: win }, win.FocusEvent);
    }
  };
  const focus = (el: any) => {
    if (!focusable(el)) {
      if (!el[SH] || !el[SH][ST].delegatesFocus) return;
      for (let n = after(el[SH], el[SH]); n; n = after(n, el[SH])) if (n.nodeType === 1 && focusable(n)) return focus(n);
      return;
    }
    setActive(el[DOC], el);
  };
  /** a focused element that leaves the page is no longer focused; no event tells about it */
  K.leaving = (node: any) => {
    const st = node[DOC] && node[DOC][ST];
    if (st && st.active && (st.active === node || node.contains(st.active) || (K.shadows && !st.active[ON]))) st.active = null;
  };

  // ───────────── SVG ─────────────
  class SVGElement extends (win.Element as any) {
    get className() {
      const el = this;
      return {
        get baseVal() {
          return attrOf(el, 'class') || '';
        },
        set baseVal(v: any) {
          setAttr(el, 'class', String(v));
        },
        get animVal() {
          return attrOf(el, 'class') || '';
        },
      };
    }
    set className(_v: any) {}
    get ownerSVGElement() {
      for (let n = (this as any)[P]; n && n[NS] === SVG; n = n[P]) if (n[TAG] === 'svg') return n;
      return null;
    }
    get viewportElement() {
      return this.ownerSVGElement;
    }
    getBBox() {
      return new win.DOMRect(0, 0, 0, 0);
    }
    getTotalLength() {
      return 0;
    }
    getPointAtLength() {
      return { x: 0, y: 0 };
    }
    getComputedTextLength() {
      return String((this as any).textContent).length * 6;
    }
    getSubStringLength(_o: any, n: any) {
      return +n * 6;
    }
    getScreenCTM() {
      return null;
    }
    getCTM() {
      return null;
    }
  }
  expose('SVGElement', SVGElement);
  for (const k of ['style', 'dataset', 'tabIndex', 'focus', 'blur']) defineProperty(SVGElement.prototype, k, Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)!);
  K.handlers(SVGElement.prototype, K.EVENTS);
  class SVGGraphicsElement extends SVGElement {}
  expose('SVGGraphicsElement', SVGGraphicsElement);
  class SVGSVGElement extends SVGGraphicsElement {
    createSVGPoint() {
      return { x: 0, y: 0, matrixTransform: () => ({ x: 0, y: 0 }) };
    }
    createSVGMatrix() {
      return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    }
    createSVGRect() {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
  }
  expose('SVGSVGElement', SVGSVGElement);
  class SVGPathElement extends SVGGraphicsElement {}
  expose('SVGPathElement', SVGPathElement);
  class MathMLElement extends (win.Element as any) {}
  expose('MathMLElement', MathMLElement);
  defineProperty(MathMLElement.prototype, 'style', Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'style')!);

  // ───────────── element classes ─────────────
  const classes: Record<string, any> = Object.create(null);
  const upperFirst = (s: string) => s[0].toUpperCase() + s.slice(1);
  /** HTML<Name>Element for the given tags */
  const cls = (name: string, tags: string, C?: any): any => {
    const X = C || class extends HTMLElement {};
    expose(`HTML${name}Element`, X);
    for (const t of tags.split(' ')) if (t) classes[t] = X;
    return X;
  };
  K.cls = cls;
  K.HTMLElement = HTMLElement;
  /** properties that mirror an attribute: 'prop' or 'prop:attribute' */
  const split = (s: string): [string, string][] => s.split(' ').filter(Boolean).map((x) => (x.includes(':') ? (x.split(':') as [string, string]) : [x, x.toLowerCase()]));
  // Enumerated IDL attributes canonicalize on read, preserving the original markup.
  const keywords = new Map<string, [string[], string | null, string]>();
  const enumerated = (key: string, words: string, missing: string | null = '', invalid = missing || '') =>
    keywords.set(key, [words.split(' '), missing, invalid]);
  enumerated('dir', 'ltr rtl auto');
  enumerated('enterKeyHint', 'enter done go next previous search send');
  enumerated('inputMode', 'none text tel url email numeric decimal search');
  enumerated('referrerPolicy', 'no-referrer no-referrer-when-downgrade same-origin origin strict-origin origin-when-cross-origin strict-origin-when-cross-origin unsafe-url');
  enumerated('crossOrigin', 'anonymous use-credentials', null, 'anonymous');
  enumerated('fetchPriority', 'auto low high', 'auto');
  enumerated('loading', 'lazy eager', 'eager');
  enumerated('decoding', 'async sync auto', 'auto');
  enumerated('formMethod', 'get post dialog', '', 'get');
  enumerated('formEnctype', 'application/x-www-form-urlencoded multipart/form-data text/plain', '', 'application/x-www-form-urlencoded');
  const reflect = (C: any, o: { str?: string; bool?: string; int?: string; url?: string }) => {
    for (const [k, a] of split(o.str || '')) {
      const values = keywords.get(k);
      accessor(C, k, function (this: any) {
        const raw = attrOf(this, a);
        if (!values) return raw ?? '';
        if (raw === null) return values[1];
        const value = raw.toLowerCase();
        return values[0].includes(value) ? value : values[2];
      }, function (this: any, v: any) {
        if (v === null && values?.[1] === null) this.removeAttribute(a);
        else setAttr(this, a, String(v));
      });
    }
    for (const [k, a] of split(o.bool || '')) accessor(C, k, function (this: any) {
      return attrOf(this, a) !== null;
    }, function (this: any, v: any) {
      if (v) setAttr(this, a, '');
      else this.removeAttribute(a);
    });
    for (const [k, a] of split(o.int || '')) accessor(C, k, function (this: any) {
      return parseInt(attrOf(this, a) || '', 10) || 0;
    }, function (this: any, v: any) {
      setAttr(this, a, String(Math.trunc(+v) || 0));
    });
    for (const [k, a] of split(o.url || '')) accessor(C, k, function (this: any) {
      const v = attrOf(this, a);
      return v === null ? '' : K.absolute(v, this);
    }, function (this: any, v: any) {
      setAttr(this, a, String(v));
    });
  };
  K.reflect = reflect;
  /** a URL as the element means it: against its document's base; as written when it is none */
  K.absolute = (v: string, el: any): string => {
    const u = host.url(v.trim(), el[DOC].baseURI);
    return u === undefined ? v : u.slice(0, u.indexOf('\n'));
  };
  reflect(HTMLElement, { str: 'title lang dir accessKey nonce enterKeyHint inputMode autocapitalize', bool: 'inert autofocus headingReset', int: 'headingOffset' });
  for (const [n, tags] of [
    ['Html', 'html'], ['Body', 'body'], ['Head', 'head'], ['Div', 'div'], ['Span', 'span'], ['Paragraph', 'p'], ['Heading', 'h1 h2 h3 h4 h5 h6'], ['UList', 'ul'], ['DList', 'dl'], ['BR', 'br'], ['HR', 'hr'], ['Pre', 'pre listing xmp'],
    ['Quote', 'blockquote q'], ['Mod', 'ins del'], ['Title', 'title'], ['Picture', 'picture'], ['Menu', 'menu'], ['Directory', 'dir'], ['Font', 'font'], ['FrameSet', 'frameset'], ['Marquee', 'marquee'],
  ]) cls(n, tags);
  reflect(cls('OList', 'ol'), { bool: 'reversed', int: 'start', str: 'type' });
  reflect(cls('LI', 'li'), { int: 'value' });
  reflect(cls('Base', 'base'), { str: 'target', url: 'href' });
  reflect(cls('Meta', 'meta'), { str: 'name content httpEquiv:http-equiv media scheme' });
  reflect(cls('Param', 'param'), { str: 'name value' });
  reflect(cls('Map', 'map'), { str: 'name' });
  reflect(cls('Time', 'time'), { str: 'dateTime' });
  reflect(cls('Data', 'data'), { str: 'value' });
  reflect(win.HTMLQuoteElement, { url: 'cite' });
  reflect(cls('Details', 'details'), { bool: 'open', str: 'name' });
  reflect(cls('Dialog', 'dialog'), { bool: 'open' });
  accessor(win.HTMLDialogElement, 'returnValue', function (this: any) {
    return stateOf(this).ret || '';
  }, function (this: any, v: any) {
    stateOf(this).ret = String(v);
  });
  // <body onload> and its kind are the window's handlers
  for (const t of ['load', 'error', 'resize', 'scroll', 'blur', 'focus', ...K.WINDOW_EVENTS]) accessor(win.HTMLBodyElement, 'on' + t, () => K.getHandler(win, t), (v: any) => K.setHandler(win, t, v));
  const setHandler = K.setHandler;
  K.setHandler = (t: any, type: string, v: any) => setHandler(t[TAG] === 'body' && (type === 'load' || type === 'error' || type === 'resize' || type === 'scroll' || type === 'blur' || type === 'focus' || K.WINDOW_EVENTS.includes(type)) ? win : t, type, v);

  // links
  const anchor = (C: any) => {
    reflect(C, { str: 'target download rel hreflang type ping referrerPolicy name shape coords alt' });
    accessor(C, 'href', function (this: any) {
      const v = attrOf(this, 'href');
      return v === null ? '' : K.absolute(v, this);
    }, function (this: any, v: any) {
      setAttr(this, 'href', String(v));
    });
    accessor(C, 'relList', function (this: any) {
      return K.tokenList(this, 'rel');
    });
    const PARTS = ['', 'origin', 'protocol', 'username', 'password', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'];
    for (let i = 1; i < PARTS.length; i++)
      accessor(C, PARTS[i], function (this: any) {
        const v = attrOf(this, 'href');
        const u = v === null ? undefined : host.url(v.trim(), this[DOC].baseURI);
        return u === undefined ? (PARTS[i] === 'protocol' ? ':' : '') : u.split('\n')[i];
      }, function (this: any, v: any) {
        const u = host.urlSet(this.href, PARTS[i], String(v));
        if (u !== undefined) setAttr(this, 'href', u.split('\n')[0]);
      });
    C.prototype.toString = function (this: any) {
      return this.href;
    };
  };
  anchor(cls('Anchor', 'a'));
  accessor(win.HTMLAnchorElement, 'text', function (this: any) {
    return this.textContent;
  }, function (this: any, v: any) {
    this.textContent = v;
  });
  anchor(cls('Area', 'area'));
  const Link = cls('Link', 'link');
  reflect(Link, { str: 'rel media type hreflang as crossOrigin integrity referrerPolicy fetchPriority sizes:sizes', bool: 'disabled', url: 'href' });
  accessor(Link, 'relList', function (this: any) {
    return K.tokenList(this, 'rel');
  });
  accessor(Link, 'sheet', function (this: any) {
    return K.sheetOf(this);
  });
  const Style = cls('Style', 'style');
  reflect(Style, { str: 'media type' });
  accessor(Style, 'sheet', function (this: any) {
    return this[ON] ? K.sheetOf(this) : null;
  });
  accessor(Style, 'disabled', function (this: any) {
    return !!(this[ON] && K.sheetOf(this)?.disabled);
  }, function (this: any, v: any) {
    if (this[ON] && K.sheetOf(this)) K.sheetOf(this).disabled = !!v;
  });
  const Script = cls('Script', 'script');
  reflect(Script, { str: 'type charset crossOrigin integrity referrerPolicy event htmlFor:for fetchPriority', bool: 'defer noModule', url: 'src' });
  accessor(Script, 'async', function (this: any) {
    return attrOf(this, 'async') !== null || (stateOf(this).async ?? !stateOf(this).parsed);
  }, function (this: any, v: any) {
    stateOf(this).async = false;
    if (v) setAttr(this, 'async', '');
    else this.removeAttribute('async');
  });
  accessor(Script, 'text', function (this: any) {
    return K.textOf(this);
  }, function (this: any, v: any) {
    this.textContent = v;
  });
  Script.supports = (t: any) => t === 'classic' || t === 'module' || t === 'importmap';

  // template
  const Template = cls('Template', 'template');
  enumerated('shadowRootMode', 'open closed');
  enumerated('shadowRootSlotAssignment', 'named manual', 'named');
  reflect(Template, { str: 'shadowRootMode shadowRootSlotAssignment', bool: 'shadowRootDelegatesFocus shadowRootClonable shadowRootSerializable' });
  let inert: any = null;
  const content = (el: any) => {
    const st = stateOf(el);
    if (!st.content) {
      inert ||= K.newDocument();
      st.content = new win.DocumentFragment(TOKEN, inert);
    }
    return st.content;
  };
  accessor(Template, 'content', function (this: any) {
    return content(this);
  });
  K.contentOf = (el: any) => (el[TAG] === 'template' && el[NS] === HTML ? content(el) : el);
  K.cloned = (from: any, to: any, deep: boolean) => {
    if (from[ST] && from[ST].content && deep) for (const c of kidsOf(from[ST].content)) content(to).appendChild(K.clone(c, true, content(to)[DOC]));
    if (from[ST] && from[ST].is) stateOf(to).is = from[ST].is;
    if (from[TAG] === 'script' && from[ST] && from[ST].started) stateOf(to).started = true;
    if (K.clonedControl) K.clonedControl(from, to);
  };

  // slot
  const Slot = cls('Slot', 'slot');
  reflect(Slot, { str: 'name' });
  Slot.prototype.assignedNodes = function (this: any, o?: any) {
    return K.assigned(this, !!(o && o.flatten));
  };
  Slot.prototype.assignedElements = function (this: any, o?: any) {
    return K.assigned(this, !!(o && o.flatten)).filter((n: any) => n.nodeType === 1);
  };
  Slot.prototype.assign = function (this: any, ...nodes: any[]) {
    if (nodes.some(n => !(n instanceof win.Element || n instanceof win.Text))) throw new TypeError('Expected a slottable node.');
    const st = stateOf(this);
    for (const n of st.manual || []) stateOf(n).manualSlot = null;
    st.manual = [...new Set(nodes)];
    for (const n of st.manual) {
      const old = stateOf(n).manualSlot;
      if (old) {
        stateOf(old).manual = stateOf(old).manual.filter((x: any) => x !== n);
        checkSlots(old);
      }
      stateOf(n).manualSlot = this;
    }
    K.ver++;
    checkSlots(this);
  };
  // Compare assignments at mutation time, even if the slot itself is gone
  // by the time mutation observers and slotchange listeners are notified.
  const checkSlots = (node: any) => {
    const r = node[SH] || (node[HOST] ? node : node.getRootNode());
    if (!r[HOST]) return;
    for (let n = after(r, r); n; n = after(n, r)) {
      if (n[TAG] !== 'slot') continue;
      const now = K.assigned(n);
      const was = stateOf(n).was || [];
      if (now.length === was.length && now.every((c: any, i: number) => c === was[i])) continue;
      stateOf(n).was = now;
      K.signalSlot(n);
    }
  };
  K.checkSlots = checkSlots;
  K.slotRemoved = (node: any, parent: any) => {
    if (node[TAG] === 'slot' && node[ST]?.was?.length) {
      node[ST].was = [];
      K.signalSlot(node);
    }
    if (parent[TAG] === 'slot' && parent.getRootNode()[HOST] && !K.assigned(parent).length) K.signalSlot(parent);
  };
  K.inserted.slot = checkSlots;

  // pictures, media, canvas, frames
  const Img = cls('Image', 'img');
  reflect(Img, { str: 'alt srcset sizes crossOrigin useMap loading decoding referrerPolicy name fetchPriority', bool: 'isMap', int: 'width height', url: 'src' });
  accessor(Img, 'currentSrc', function (this: any) {
    return this.src;
  });
  const Image: any = function (this: any, w?: any, h?: any) {
    const el = win.document.createElement('img');
    if (w !== undefined) el.width = w;
    if (h !== undefined) el.height = h;
    return el;
  };
  Image.prototype = Img.prototype;
  defineProperty(win, 'Image', { value: K.named('Image', Image), configurable: true, writable: true });
  defineProperty(Img.prototype, Symbol.toStringTag, { value: 'HTMLImageElement', configurable: true });
  reflect(cls('Source', 'source'), { str: 'type srcset sizes media', int: 'width height', url: 'src' });
  reflect(cls('Track', 'track'), { str: 'kind srclang label', bool: 'default', url: 'src' });
  class HTMLMediaElement extends HTMLElement {
    currentTime = 0;
    volume = 1;
    playbackRate = 1;
    defaultPlaybackRate = 1;
    paused = true;
    ended = false;
    duration = NaN;
    readyState = 0;
    networkState = 0;
    seeking = false;
    error = null;
    srcObject = null;
    get buffered() {
      return { length: 0, start: () => 0, end: () => 0 };
    }
    get textTracks() {
      return [];
    }
    addTextTrack() {
      return { cues: [], addCue() {}, removeCue() {}, mode: 'disabled' };
    }
  }
  expose('HTMLMediaElement', HTMLMediaElement);
  reflect(HTMLMediaElement, { str: 'preload crossOrigin', bool: 'autoplay loop controls muted defaultMuted:muted', url: 'src' });
  accessor(HTMLMediaElement, 'currentSrc', function (this: any) {
    return this.src;
  });
  const Video = cls('Video', 'video', class extends HTMLMediaElement {});
  reflect(Video, { int: 'width height', url: 'poster', bool: 'playsInline' });
  cls('Audio', 'audio', class extends HTMLMediaElement {});
  const Audio: any = function (this: any, src?: any) {
    const el = win.document.createElement('audio');
    if (src !== undefined) el.src = src;
    return el;
  };
  Audio.prototype = win.HTMLAudioElement.prototype;
  defineProperty(win, 'Audio', { value: Audio, configurable: true, writable: true });
  const Canvas = cls('Canvas', 'canvas');
  for (const [k, d] of [['width', 300], ['height', 150]] as const) accessor(Canvas, k, function (this: any) {
    const v = parseInt(attrOf(this, k) || '', 10);
    return v >= 0 ? v : d;
  }, function (this: any, v: any) {
    setAttr(this, k, String(Math.trunc(+v) || 0));
  });
  for (const [n, t] of [['IFrame', 'iframe'], ['Frame', 'frame'], ['Object', 'object'], ['Embed', 'embed']]) {
    const F = cls(n, t);
    reflect(F, { str: 'name srcdoc width height allow loading referrerPolicy type scrolling frameBorder', bool: 'allowFullscreen', url: n === 'Object' ? 'data' : 'src' });
    if (n === 'Embed') continue;
    accessor(F, 'contentDocument', function (this: any) {
      return K.frame ? K.frame(this).document : null;
    });
    accessor(F, 'contentWindow', function (this: any) {
      return K.frame ? K.frame(this).window : null;
    });
  }
  accessor(win.HTMLIFrameElement, 'sandbox', function (this: any) {
    return K.tokenList(this, 'sandbox');
  }, function (this: any, v: any) {
    setAttr(this, 'sandbox', String(v));
  });

  // tables
  const tagKids = (n: any, re: RegExp) => kidsOf(n).filter((c: any) => c.nodeType === 1 && re.test(c[TAG]));
  const cached = (el: any, k: string, find: () => any[]) => {
    const st = stateOf(el);
    return (st['c ' + k] ||= K.collection(find));
  };
  K.cachedCollection = cached;
  const at = (l: any, i: any) => {
    i = i === undefined ? -1 : Math.trunc(+i);
    if (i < -1 || i > l.length) throw err('IndexSizeError', `The index provided (${i}) is greater than the number of rows or cells.`);
    return i === -1 ? null : l[i] || null;
  };
  const Table = cls('Table', 'table');
  accessor(Table, 'rows', function (this: any) {
    return cached(this, 'rows', () => [...tagKids(this, /^thead$/).flatMap((s: any) => tagKids(s, /^tr$/)), ...tagKids(this, /^(tr|tbody)$/).flatMap((s: any) => (s[TAG] === 'tr' ? [s] : tagKids(s, /^tr$/))), ...tagKids(this, /^tfoot$/).flatMap((s: any) => tagKids(s, /^tr$/))]);
  });
  accessor(Table, 'tBodies', function (this: any) {
    return cached(this, 'tbodies', () => tagKids(this, /^tbody$/));
  });
  for (const [k, t, make, del] of [['tHead', 'thead', 'createTHead', 'deleteTHead'], ['tFoot', 'tfoot', 'createTFoot', 'deleteTFoot'], ['caption', 'caption', 'createCaption', 'deleteCaption']]) {
    accessor(Table, k, function (this: any) {
      return tagKids(this, new RegExp(`^${t}$`))[0] || null;
    });
    Table.prototype[make] = function (this: any) {
      if (!this[k]) this.insertBefore(this[DOC].createElement(t), k === 'tFoot' ? null : tagKids(this, /^(?!caption|colgroup)/)[0] || null);
      return this[k];
    };
    Table.prototype[del] = function (this: any) {
      if (this[k]) this[k].remove();
    };
  }
  Table.prototype.createTBody = function (this: any) {
    return this.appendChild(this[DOC].createElement('tbody'));
  };
  Table.prototype.insertRow = function (this: any, i?: any) {
    const ref = at(this.rows, i);
    const row = this[DOC].createElement('tr');
    const last = this.rows[this.rows.length - 1];
    (ref ? ref[P] : last ? last[P] : this.tBodies[0] || this.createTBody()).insertBefore(row, ref);
    return row;
  };
  Table.prototype.deleteRow = function (this: any, i: any) {
    (at(this.rows, i) || this.rows[this.rows.length - 1])?.remove();
  };
  const Section = cls('TableSection', 'thead tbody tfoot');
  accessor(Section, 'rows', function (this: any) {
    return cached(this, 'rows', () => tagKids(this, /^tr$/));
  });
  Section.prototype.insertRow = function (this: any, i?: any) {
    return this.insertBefore(this[DOC].createElement('tr'), at(this.rows, i));
  };
  Section.prototype.deleteRow = Table.prototype.deleteRow;
  const Row = cls('TableRow', 'tr');
  accessor(Row, 'cells', function (this: any) {
    return cached(this, 'cells', () => tagKids(this, /^t[dh]$/));
  });
  accessor(Row, 'rowIndex', function (this: any) {
    const t = this.closest('table');
    return t ? [...t.rows].indexOf(this) : -1;
  });
  accessor(Row, 'sectionRowIndex', function (this: any) {
    return this[P] && this[P].rows ? [...this[P].rows].indexOf(this) : -1;
  });
  Row.prototype.insertCell = function (this: any, i?: any) {
    return this.insertBefore(this[DOC].createElement('td'), at(this.cells, i));
  };
  Row.prototype.deleteCell = function (this: any, i: any) {
    (at(this.cells, i) || this.cells[this.cells.length - 1])?.remove();
  };
  const Cell = cls('TableCell', 'td th');
  reflect(Cell, { str: 'headers scope abbr' });
  for (const k of ['colSpan', 'rowSpan']) accessor(Cell, k, function (this: any) {
    return parseInt(attrOf(this, k.toLowerCase()) || '', 10) || 1;
  }, function (this: any, v: any) {
    setAttr(this, k.toLowerCase(), String(v));
  });
  accessor(Cell, 'cellIndex', function (this: any) {
    return this[P] && this[P].cells ? [...this[P].cells].indexOf(this) : -1;
  });
  cls('TableCaption', 'caption');
  reflect(cls('TableCol', 'col colgroup'), { int: 'span' });

  // ───────────── making elements ─────────────
  const Unknown = cls('Unknown', '');
  const KNOWN = new Set('abbr acronym address article aside b basefont bdi bdo big center cite code dd dfn dt em figcaption figure footer header hgroup i kbd main mark nav nobr noembed noframes noscript plaintext rb rp rt rtc ruby s samp search section small strike strong sub summary sup tt u var wbr'.split(' '));
  K.create = (doc: any, tag: string, ns: string | null, pre: string | null, quiet?: boolean, is?: any): any => {
    if (ns === HTML) {
      const C = classes[tag];
      if (defs.size && !quiet && live(doc)) {
        const def = defs.get(is === undefined ? tag : String(is));
        if (def && def.tag === tag) {
          try {
            const el = new def.ctor();
            if (pre) el[S.pre] = pre;
            if (is !== undefined) stateOf(el).is = String(is);
            return el;
          } catch (e) {
            K.report(e);
            const el = new Unknown(TOKEN, doc, tag, ns, pre);
            stateOf(el).failed = true;
            return el;
          }
        }
      }
      const el = new (C || (KNOWN.has(tag) || tag.includes('-') ? HTMLElement : Unknown))(TOKEN, doc, tag, ns, pre);
      if (is !== undefined) stateOf(el).is = String(is);
      return el;
    }
    if (ns === SVG) return new ((tag === 'svg' ? SVGSVGElement : tag === 'path' ? SVGPathElement : /^(g|circle|rect|line|ellipse|polygon|polyline|text|tspan|use|image|a|defs|foreignObject|switch|symbol|textPath)$/.test(tag) ? SVGGraphicsElement : SVGElement) as any)(TOKEN, doc, tag, ns, pre);
    if (ns === 'http://www.w3.org/1998/Math/MathML') return new (MathMLElement as any)(TOKEN, doc, tag, ns, pre);
    return new win.Element(TOKEN, doc, tag, ns, pre);
  };

  // ───────────── reacting to attributes and children ─────────────
  const onAttr: Record<string, (el: any, name: string, old: string | null, now: string | null) => void> = (K.onAttr = Object.create(null));
  K.attrChanged = (el: any, name: string, old: string | null, now: string | null, ns: any) => {
    if (K.shadows && name === 'slot' && el[P]?.[SH]) checkSlots(el[P]);
    if (K.shadows && name === 'name' && el[TAG] === 'slot') checkSlots(el);
    const f = el[NS] === HTML ? onAttr[el[TAG]] : undefined;
    if (f) f(el, name, old, now);
    if (el[DEF] && el[DEF].observed.includes(name)) call(el, 'attributeChangedCallback', name, old, now, ns || null);
  };
  onAttr.details = (el, name, old, now) => {
    if (name !== 'open' || (old === null) === (now === null)) return;
    const st = stateOf(el);
    if (st.toggling) return;
    st.toggling = true;
    win.setTimeout(() => {
      st.toggling = false;
      fire(el, 'toggle', { oldState: el.open ? 'closed' : 'open', newState: el.open ? 'open' : 'closed' }, win.ToggleEvent);
    }, 0);
    if (now !== null && el.name && el[ON]) for (const d of K.select('details[open]', el.getRootNode(), false)) if (d !== el && d.name === el.name) d.open = false;
  };
  K.onChildren = Object.create(null);
  K.childrenChanged = (parent: any) => {
    if (parent[HOST]) checkSlots(parent);
    if (parent[TAG] === 'slot' && parent.getRootNode()[HOST] && !K.assigned(parent).length) K.signalSlot(parent);
    const f = parent.nodeType === 1 ? K.onChildren[parent[TAG]] : undefined;
    if (f) f(parent);
  };

  // ───────────── what a click does by itself ─────────────
  /** { before, undo, run } for the first element on the way up that has a behaviour of its own */
  K.activation = (el: any, target: any): any => {
    const t = el[TAG];
    if (el[NS] === SVG) return t === 'a' && (attrOf(el, 'href') !== null || attrOf(el, 'xlink:href') !== null) ? { run: () => K.follow(el, attrOf(el, 'href') ?? attrOf(el, 'xlink:href')) } : null;
    if (el[NS] !== HTML) return null;
    if (t === 'a' || t === 'area') return attrOf(el, 'href') === null ? null : { run: () => K.follow(el, attrOf(el, 'href')) };
    if (t === 'summary') {
      const d = el[P];
      if (!d || d[TAG] !== 'details' || kidsOf(d).find((c: any) => c[TAG] === 'summary') !== el) return null;
      return { run: () => void (d.open = !d.open) };
    }
    if (t === 'button' || t === 'input') {
      if (K.isDisabled(el)) return {};
      const pop = attrOf(el, 'popovertarget') || attrOf(el, 'commandfor');
      if (pop && (t === 'button' || el.type === 'button')) {
        const p = el[DOC].getElementById(pop);
        const how = attrOf(el, 'popovertargetaction') || attrOf(el, 'command') || 'toggle';
        if (p) return { run: () => {
          if (/modal/.test(how)) return p[how === 'show-modal' ? 'showModal' : 'close']();
          if (p.popover !== null) popover(p, /show/.test(how) ? true : /hide/.test(how) ? false : !stateOf(p).popover);
        } };
      }
      return K.pressed(el);
    }
    if (t === 'label') {
      const c = el.control;
      if (!c || c === target || K.isDisabled(c)) return null;
      // a button or link inside a label does its own thing
      for (let n = target; n && n !== el; n = n[P]) if (n.nodeType === 1 && (n === c || /^(a|button|input|select|textarea|summary)$/.test(n[TAG]))) return null;
      return { run: () => c.click() };
    }
    return null;
  };
  void NEXT;
  void upperFirst;
}
