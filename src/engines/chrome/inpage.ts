// Code that runs INSIDE the page, in the engine's isolated world. Nothing here may reference
// anything outside its own function body: each function is injected with `toString()`.
//
// `installHelpers` defines `__awh`, the small library the engine calls for every action:
// resolving a node id, aiming a click, preparing a field for typing, choosing an option, and so
// on. Every helper returns plain JSON. Failures an agent should hear about come back as
// `{ err: <ErrCode>, msg }` instead of being thrown, so they survive the trip through CDP.

export function installHelpers(win: any): void {
  if (win.__awh) return;
  const doc = win.document;

  const node = (id: number): any => {
    const reg = win.__aw;
    if (!reg) return null;
    const ref = reg.nodes.get(id);
    const el = ref && ref.deref ? ref.deref() : ref;
    return el && el.isConnected ? el : null;
  };
  const STALE = { err: 'stale', msg: 'that element is no longer on the page' };

  /** an id for an element that the last read did not number (a portaled option), valid like the others */
  const regId = (el: any): number => {
    const reg = win.__aw;
    let id = reg.ids.get(el);
    if (!id) {
      id = reg.next++;
      reg.ids.set(el, id);
    }
    if (!reg.nodes.has(id)) reg.nodes.set(id, typeof win.WeakRef === 'function' ? new win.WeakRef(el) : el);
    return id;
  };

  const viewOf = (el: any): any => (el.ownerDocument && el.ownerDocument.defaultView) || win;
  const tagOf = (el: any): string => (el.localName || '').toLowerCase();

  const describe = (el: any): string => {
    if (!el) return 'nothing';
    let s = tagOf(el);
    if (el.id) s += '#' + String(el.id).slice(0, 30);
    else if (typeof el.className === 'string' && el.className.trim()) s += '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.').slice(0, 40);
    return s;
  };

  /** parent in the flat tree: through slots, shadow roots and (same-origin) frames */
  const flatParent = (n: any): any => {
    if (n.assignedSlot) return n.assignedSlot;
    if (n.parentNode) return n.parentNode.nodeType === 11 && n.parentNode.host ? n.parentNode.host : n.parentNode.nodeType === 9 ? frameOf(n.parentNode) : n.parentNode;
    return null;
  };
  const frameOf = (d: any): any => {
    try {
      return d.defaultView && d.defaultView !== win ? d.defaultView.frameElement : null;
    } catch {
      return null;
    }
  };
  const within = (inner: any, outer: any): boolean => {
    for (let n = inner, i = 0; n && i < 2000; n = flatParent(n), i++) if (n === outer) return true;
    return false;
  };

  /** offset of the element's own viewport inside the top viewport (0,0 unless it lives in a frame) */
  const frameOffset = (el: any): { x: number; y: number } | null => {
    let x = 0;
    let y = 0;
    let w = viewOf(el);
    for (let i = 0; w && w !== win && i < 20; i++) {
      let fe: any;
      try {
        fe = w.frameElement;
      } catch {
        return null;
      }
      if (!fe) return null;
      const r = fe.getBoundingClientRect();
      const cs = viewOf(fe).getComputedStyle(fe);
      x += r.left + fe.clientLeft + (parseFloat(cs.paddingLeft) || 0);
      y += r.top + fe.clientTop + (parseFloat(cs.paddingTop) || 0);
      w = viewOf(fe);
    }
    return { x, y };
  };

  /** deepest element at a top-viewport point, looking through open shadow roots and same-origin frames */
  const deepHit = (x: number, y: number): any => {
    let root: any = doc;
    let el: any = null;
    for (let i = 0; i < 30; i++) {
      let hit: any = null;
      try {
        hit = root.elementFromPoint(x, y);
      } catch {}
      if (!hit || hit === el) break;
      el = hit;
      if (el.shadowRoot) {
        root = el.shadowRoot;
        continue;
      }
      const t = tagOf(el);
      if (t === 'iframe' || t === 'frame') {
        let inner: any = null;
        try {
          inner = el.contentDocument;
        } catch {}
        if (!inner) break;
        const r = el.getBoundingClientRect();
        const cs = viewOf(el).getComputedStyle(el);
        x -= r.left + el.clientLeft + (parseFloat(cs.paddingLeft) || 0);
        y -= r.top + el.clientTop + (parseFloat(cs.paddingTop) || 0);
        root = inner;
        continue;
      }
      break;
    }
    return el;
  };

  const scrollTo = (el: any): void => {
    try {
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    } catch {
      try {
        el.scrollIntoView();
      } catch {}
    }
  };

  /** does a click that lands on `hit` reach `el`? */
  const reaches = (hit: any, el: any): boolean => {
    if (!hit) return false;
    if (within(hit, el)) return true;
    // a label forwards its click to the control it labels
    try {
      const lab = hit.closest ? hit.closest('label') : null;
      if (lab && lab.control === el) return true;
    } catch {}
    return false;
  };

  /**
   * Find a point inside `el` where a real click would land on it. Scrolls it into view first.
   * Returns top-viewport coordinates and whether the hit test passed; when something covers the
   * element, `by` names the culprit so the engine can say why it fell back to a scripted click.
   */
  const aimEl = (el: any): any => {
    scrollTo(el);
    const off = frameOffset(el);
    if (!off) return { ok: false, by: 'a frame that cannot be reached' };
    let rects: any[] = [];
    try {
      rects = Array.prototype.slice.call(el.getClientRects(), 0, 4);
      const b = el.getBoundingClientRect();
      rects.unshift(b);
    } catch {}
    const vw = win.innerWidth;
    const vh = win.innerHeight;
    let first: any = null;
    let by = '';
    for (const r of rects) {
      const left = Math.max(r.left + off.x, 0);
      const top = Math.max(r.top + off.y, 0);
      const right = Math.min(r.right + off.x, vw);
      const bottom = Math.min(r.bottom + off.y, vh);
      if (right - left < 1 || bottom - top < 1) continue;
      const x = Math.round((left + right) / 2);
      const y = Math.round((top + bottom) / 2);
      if (!first) first = { x, y };
      const hit = deepHit(x, y);
      if (reaches(hit, el)) return { ok: true, x, y };
      if (!by) by = describe(hit);
    }
    if (!first) return { ok: false, by: 'nothing (it has no visible box)' };
    return { ok: false, x: first.x, y: first.y, by };
  };

  /** Links and forms that would open another tab are pointed back at this one. */
  const keepInTab = (el: any): void => {
    try {
      const own = (t: string | null) => !!t && t !== '_self' && t !== '_top' && t !== '_parent' && !frameNamed(t);
      const a = el.closest ? el.closest('a[target],area[target]') : null;
      if (a && own(a.getAttribute('target'))) a.removeAttribute('target');
      const form = el.form || (el.closest ? el.closest('form') : null);
      if (form && own(form.getAttribute('target'))) form.removeAttribute('target');
      if (el.getAttribute && own(el.getAttribute('formtarget'))) el.removeAttribute('formtarget');
      const base = el.ownerDocument.querySelector('base[target]');
      if (base && own(base.getAttribute('target'))) base.removeAttribute('target');
    } catch {}
  };
  const frameNamed = (name: string): boolean => {
    try {
      for (let i = 0; i < win.frames.length; i++) if (win.frames[i].name === name) return true;
    } catch {}
    return false;
  };

  const isDisabled = (el: any): boolean => {
    try {
      return !!el.matches && el.matches(':disabled');
    } catch {
      return !!el.disabled;
    }
  };

  const fire = (el: any, type: string): void => {
    const V = viewOf(el);
    el.dispatchEvent(new V.Event(type, { bubbles: true, composed: true }));
  };

  /** set a form control's value the way a framework will notice: native setter, then input + change */
  const setNative = (el: any, value: string): void => {
    const V = viewOf(el);
    const proto = tagOf(el) === 'textarea' ? V.HTMLTextAreaElement.prototype : tagOf(el) === 'select' ? V.HTMLSelectElement.prototype : V.HTMLInputElement.prototype;
    const d = Object.getOwnPropertyDescriptor(proto, 'value');
    if (d && d.set) d.set.call(el, value);
    else el.value = value;
    fire(el, 'input');
    fire(el, 'change');
  };

  const editable = (el: any): boolean => !!el.isContentEditable;
  const norm = (s: string): string => String(s).replace(/\s+/g, ' ').trim().toLowerCase();

  const seen = (el: any): boolean => {
    try {
      if (typeof el.checkVisibility === 'function' && !el.checkVisibility()) return false;
    } catch {}
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  /** something to type words into */
  const isText = (el: any): boolean => {
    const t = tagOf(el);
    return t === 'textarea' || (t === 'input' && !/^(checkbox|radio|file|submit|button|reset|image|hidden|color|range)$/.test(String(el.type || 'text').toLowerCase()));
  };
  const textFields = (root: any): any[] => Array.prototype.slice.call(root.querySelectorAll('input,textarea,[contenteditable]:not([contenteditable="false"])')).filter((e: any) => (isText(e) || (editable(e) && !editable(e.parentElement || {}))) && seen(e) && !isDisabled(e));
  const PRESSED = 'button,a[href],[role=button],[role=link],[role=combobox],summary,input,select';
  /** the field a wrapper, a label or a caption stands for, when there is exactly one it can be */
  const fieldFor = (el: any): any => {
    if (tagOf(el) === 'label' && el.control && isText(el.control)) return el.control;
    let at = el;
    for (let i = 0; at && at !== doc.body && i < 4; i++, at = at.parentElement) {
      const f = at.querySelectorAll ? textFields(at) : [];
      if (f.length) return f.length === 1 ? f[0] : null;
      // a button beside a field is not that field
      if (tagOf(at) === 'form' || (el.matches && el.matches(PRESSED))) return null;
    }
    return null;
  };
  /** a button that stands where a search box will be: it opens a list or a dialog, or is named for what one types */
  const opensField = (el: any): boolean => {
    const b = el.closest ? el.closest('button,[role=button],[role=combobox],[aria-haspopup]') : null;
    if (!b || isDisabled(b) || (b.form && b.type === 'submit') || (b.closest && b.closest('a[href]'))) return false;
    if (b.getAttribute('role') === 'combobox' || /^(true|listbox|dialog|grid|tree)$/.test(b.getAttribute('aria-haspopup') || '')) return true;
    return /^(search|find|filter|enter|type|where|look)\b/.test(norm(b.getAttribute('aria-label') || b.textContent || ''));
  };

  const readValue = (el: any): string => {
    const t = tagOf(el);
    if (t === 'input' || t === 'textarea' || t === 'select') return String(el.value ?? '');
    if (editable(el)) return String(el.innerText ?? el.textContent ?? '').replace(/\n$/, '');
    return String(el.textContent ?? '');
  };

  const allText = (): string => {
    let out = '';
    const visit = (root: any, depth: number): void => {
      if (depth > 6) return;
      let els: any;
      try {
        els = root.querySelectorAll('*');
      } catch {
        return;
      }
      for (let i = 0; i < els.length && i < 30000; i++) {
        const e = els[i];
        if (e.shadowRoot) {
          const kids = e.shadowRoot.children;
          for (let k = 0; k < kids.length; k++) out += ' ' + (kids[k].innerText || '');
          visit(e.shadowRoot, depth + 1);
        } else if (e.localName === 'iframe' || e.localName === 'frame') {
          let d: any = null;
          try {
            d = e.contentDocument;
          } catch {}
          if (d && d.body) {
            out += ' ' + (d.body.innerText || '');
            visit(d, depth + 1);
          }
        }
      }
    };
    out += (doc.body && doc.body.innerText) || '';
    visit(doc, 0);
    return out;
  };

  /** the element that really scrolls: the document, or the biggest scrollable box of an app shell */
  const scroller = (): any => {
    const se = doc.scrollingElement || doc.documentElement;
    if (se && se.scrollHeight > win.innerHeight + 4) return se;
    let best: any = null;
    let bestArea = 0;
    const els = doc.querySelectorAll('*');
    for (let i = 0; i < els.length && i < 8000; i++) {
      const e = els[i];
      if (e.scrollHeight <= e.clientHeight + 40 || e.clientHeight < 100) continue;
      const oy = win.getComputedStyle(e).overflowY;
      if (oy !== 'auto' && oy !== 'scroll' && oy !== 'overlay') continue;
      const area = e.clientWidth * e.clientHeight;
      if (area > bestArea) {
        best = e;
        bestArea = area;
      }
    }
    return best || se;
  };

  // ── DOM quiet: a MutationObserver that also reaches into open shadow roots and same-origin frames
  const q = (win.__awq ||= { last: win.performance.now(), n: 0, seen: new win.WeakSet(), roots: [] as any[], mo: null as any });
  const watch = (root: any): void => {
    if (!root || q.seen.has(root)) return;
    q.seen.add(root);
    if (root !== doc) q.roots.push(root);
    try {
      q.mo.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    } catch {}
  };
  if (!q.mo) {
    q.mo = new win.MutationObserver((recs: any[]) => {
      q.last = win.performance.now();
      q.n += recs.length;
      if (q.wake) q.wake(); // waiters of __awc.changed (waiter.ts)
    });
    watch(doc);
  }
  const watchDeep = (): void => {
    const visit = (root: any, depth: number): void => {
      if (depth > 6) return;
      let els: any;
      try {
        els = root.querySelectorAll('*');
      } catch {
        return;
      }
      for (let i = 0; i < els.length && i < 30000; i++) {
        const e = els[i];
        if (e.shadowRoot) {
          watch(e.shadowRoot);
          visit(e.shadowRoot, depth + 1);
        } else if (e.localName === 'iframe' || e.localName === 'frame') {
          let d: any = null;
          try {
            d = e.contentDocument;
          } catch {}
          if (d) {
            watch(d);
            visit(d, depth + 1);
          }
        }
      }
    };
    visit(doc, 0);
  };

  win.__awh = {
    /** observe shadow roots and same-origin frames that appeared since the last look */
    watchDeep,

    /**
     * What there is to read, in short: the length of the visible text and the number of controls, shadow roots and frames
     * included. '' while there is next to nothing: a page like that is not done because it stands still.
     */
    textSig(): string {
      watchDeep();
      let n = 0;
      let c = 0;
      const add = (root: any): void => {
        for (const e of root.body ? [root.body] : root.children || []) if (e.localName !== 'style' && e.localName !== 'script') n += (e.innerText || '').length;
        c += root.querySelectorAll('a,button,input,select,textarea').length;
      };
      add(doc);
      for (const r of q.roots) {
        try {
          if (r.host ? r.host.isConnected : r.defaultView) add(r);
        } catch {}
      }
      return n < 200 ? '' : n + ':' + c;
    },

    /** how many different words (runs of letters) the page has shown since it was first asked: it only ever grows */
    vocabulary(): number {
      const seen = (q.words ||= new win.Set());
      const add = (root: any): void => {
        for (const e of root.body ? [root.body] : root.children || []) if (e.localName !== 'style' && e.localName !== 'script') for (const w of String(e.innerText || '').toLowerCase().match(/\p{L}{2,}/gu) || []) seen.add(w);
      };
      watchDeep();
      add(doc);
      for (const r of q.roots) {
        try {
          if (r.host ? r.host.isConnected : r.defaultView) add(r);
        } catch {}
      }
      return seen.size;
    },

    /** a visible sign that something is on its way: a busy region, a progress bar not at its end, a "Loading…" line */
    working(): boolean {
      const shown = (e: any): boolean => {
        const r = e.getBoundingClientRect();
        return r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < win.innerHeight && (!e.checkVisibility || e.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
      };
      for (const e of doc.querySelectorAll('[aria-busy="true"],[role="progressbar"],progress')) {
        const at = Number(e.getAttribute('aria-valuenow') ?? e.value ?? 0);
        const max = Number(e.getAttribute('aria-valuemax') ?? e.max ?? 100) || 100;
        if (!(at >= max) && shown(e)) return true;
      }
      const line = /^(?:loading|please wait|wait(?:ing)?|processing|computing|calculating|searching|fetching|working|signing in|submitting|one moment|just a moment|hang tight|thinking|generating)\b.{0,60}$/i;
      const text = String((doc.body && doc.body.innerText) || '');
      return text.length < 400_000 && text.split('\n').some((l) => l.length < 80 && line.test(l.trim()) && /…|\.\.\.|^\s*(?:loading|please wait)\s*$/i.test(l));
    },

    /** resolves when the DOM has not changed for `quietMs` (true) or `maxMs` has passed (false) */
    quiet(quietMs: number, maxMs: number): Promise<boolean> {
      watchDeep();
      return new Promise((resolve) => {
        const t0 = win.performance.now();
        const tick = () => {
          const now = win.performance.now();
          const idle = now - q.last;
          if (idle >= quietMs) return resolve(true);
          if (now - t0 >= maxMs) return resolve(false);
          win.setTimeout(tick, Math.max(5, Math.min(quietMs - idle, 50, maxMs - (now - t0))));
        };
        tick();
      });
    },

    /**
     * Scroll the element into view and wait until its box has stopped moving (smooth scrolling, sliding drawers,
     * sticky headers settling): the point a click aims at is then the point it lands on. At most ~300 ms.
     * The idea follows agent-browser's scroll_settle.rs (Apache-2.0); this is our own version.
     */
    settle(id: number): Promise<boolean> {
      const el = node(id);
      if (!el) return Promise.resolve(false);
      const animating = (): boolean => {
        try {
          let e = el;
          for (let i = 0; e && i < 4; i++, e = e.parentElement) if (e.getAnimations && e.getAnimations().some((x: any) => x.playState === 'running')) return true;
        } catch {}
        return false;
      };
      const box = (): string => {
        try {
          const r = el.getBoundingClientRect();
          return Math.round(r.left) + ',' + Math.round(r.top) + ',' + Math.round(r.width) + ',' + Math.round(r.height) + ',' + Math.round(win.scrollX) + ',' + Math.round(win.scrollY);
        } catch {
          return '';
        }
      };
      const before = box();
      scrollTo(el);
      // nothing scrolled and nothing is moving: the box is already where it will be
      if (box() === before && !animating()) return Promise.resolve(true);
      return new Promise((resolve) => {
        const t0 = win.performance.now();
        let last = box();
        let still = 0;
        const frame = (f: () => void): void => {
          let done = false;
          const go = () => {
            if (!done) {
              done = true;
              f();
            }
          };
          if (typeof win.requestAnimationFrame === 'function') win.requestAnimationFrame(go);
          win.setTimeout(go, 40); // a hidden tab runs no frames
        };
        const tick = (): void => {
          const now = box();
          still = now === last ? still + 1 : 0;
          last = now;
          // two quiet frames: motion that a scroll sets off (a sticky bar, a sliding panel) starts a frame late
          if (still >= 2 && !animating()) return resolve(true);
          if (win.performance.now() - t0 > 300) return resolve(false);
          frame(tick);
        };
        frame(tick);
      });
    },

    /** click target: where to press, or why a real press cannot reach it */
    aim(id: number, viaLabel: boolean): any {
      const el = node(id);
      if (!el) return STALE;
      const tag = tagOf(el);
      if (tag === 'option' || tag === 'optgroup') {
        const sel = el.closest ? el.closest('select') : null;
        return { option: true, select: !!sel, disabled: !!el.disabled };
      }
      if (isDisabled(el)) return { err: 'bad_request', msg: `that ${tag} is disabled` };
      keepInTab(el);
      const type = tag === 'input' ? String(el.type || '').toLowerCase() : '';
      let r = aimEl(el);
      if (!r.ok && viaLabel) {
        // a restyled checkbox is usually an invisible input under a visible label
        const labs = el.labels;
        for (let i = 0; labs && i < labs.length; i++) {
          const lr = aimEl(labs[i]);
          if (lr.ok) {
            r = lr;
            break;
          }
        }
      }
      r.tag = tag;
      r.type = type;
      r.ariaDisabled = el.getAttribute('aria-disabled') === 'true';
      return r;
    },

    /** the fallback when something covers the element: the page's own click path, no coordinates */
    scriptClick(id: number): any {
      const el = node(id);
      if (!el) return STALE;
      keepInTab(el);
      if (typeof el.click === 'function') el.click();
      else {
        const V = viewOf(el);
        for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new V.MouseEvent(t, { bubbles: true, cancelable: true, composed: true, view: V }));
      }
      return { ok: true };
    },

    /**
     * A click with no coordinates to aim at (an engine without layout): the pointer and mouse presses a person's click
     * sends, focus, then the element's own click (which runs its activation behaviour: links, submit buttons, labels).
     */
    pressClick(id: number): any {
      const el = node(id);
      if (!el) return STALE;
      keepInTab(el);
      const V = viewOf(el);
      const fireAll = (types: string[]) => {
        for (const t of types) {
          const P = t.startsWith('pointer') && typeof V.PointerEvent === 'function' ? V.PointerEvent : V.MouseEvent;
          try {
            el.dispatchEvent(new P(t, { bubbles: true, cancelable: true, composed: true, view: V, button: 0, buttons: t.endsWith('down') ? 1 : 0, detail: 1 }));
          } catch {}
        }
      };
      fireAll(['pointerover', 'mouseover', 'pointerdown', 'mousedown']);
      try {
        if (typeof el.focus === 'function') el.focus();
      } catch {}
      fireAll(['pointerup', 'mouseup']);
      if (typeof el.click === 'function') el.click();
      else el.dispatchEvent(new V.MouseEvent('click', { bubbles: true, cancelable: true, composed: true, view: V, detail: 1 }));
      return { ok: true };
    },

    /** choose the <option> that was "clicked" */
    pickOption(id: number): any {
      const el = node(id);
      if (!el) return STALE;
      const sel = el.closest ? el.closest('select') : null;
      if (!sel) return { err: 'bad_request', msg: 'that option is not inside a select' };
      if (isDisabled(sel) || el.disabled) return { err: 'bad_request', msg: 'that option is disabled' };
      if (sel.multiple) el.selected = !el.selected;
      else el.selected = true;
      fire(sel, 'input');
      fire(sel, 'change');
      return { ok: true, label: String(el.label || el.textContent || '').trim() };
    },

    hoverSynth(id: number): any {
      const el = node(id);
      if (!el) return STALE;
      const V = viewOf(el);
      for (const [t, bubbles] of [['pointerover', true], ['pointerenter', false], ['mouseover', true], ['mouseenter', false], ['pointermove', true], ['mousemove', true]] as [string, boolean][]) {
        el.dispatchEvent(new V.MouseEvent(t, { bubbles, cancelable: true, composed: true, view: V }));
      }
      return { ok: true };
    },

    /**
     * Get a field ready for typing: focus it and select what it holds, so the next inserted text
     * replaces it. Controls that cannot be typed into (dates, colours, ranges) are set directly.
     */
    prepFill(id: number, value: string): any {
      const el = node(id);
      if (!el) return STALE;
      const tag = tagOf(el);
      if (tag === 'select') return { kind: 'select' };
      if (tag === 'input' || tag === 'textarea') {
        const type = tag === 'input' ? String(el.type || 'text').toLowerCase() : 'textarea';
        if (type === 'checkbox' || type === 'radio') return { err: 'bad_request', msg: `that is a ${type}; use check` };
        if (type === 'file') return { err: 'bad_request', msg: 'that is a file input; use upload' };
        if (type === 'submit' || type === 'button' || type === 'reset' || type === 'image' || type === 'hidden') return { err: 'bad_request', msg: `a ${type} input cannot be filled` };
        if (isDisabled(el)) return { err: 'bad_request', msg: 'that field is disabled' };
        if (el.readOnly) return { err: 'bad_request', msg: 'that field is read-only' };
        scrollTo(el);
        const secret = type === 'password';
        if (type === 'date' || type === 'time' || type === 'datetime-local' || type === 'month' || type === 'week' || type === 'color' || type === 'range') {
          try {
            el.focus();
          } catch {}
          setNative(el, value);
          return { kind: 'set', value: secret ? '' : readValue(el), type };
        }
        try {
          el.focus();
          el.select();
        } catch {}
        const V = viewOf(el);
        let focused = false;
        try {
          focused = el.ownerDocument.activeElement === el || (el.getRootNode && el.getRootNode().activeElement === el);
        } catch {}
        const ac = String(el.getAttribute('aria-autocomplete') || '');
        // an autocomplete box listens to key events, not to a pasted value
        const combo = el.getAttribute('role') === 'combobox' || ac === 'list' || ac === 'both';
        // the unseen textarea of an editor that draws its text itself: what it holds is not what the editor holds
        const sink = el.matches('textarea[autocorrect=off][autocapitalize=off][spellcheck=false]') && (el.offsetWidth <= 4 || viewOf(el).getComputedStyle(el).opacity === '0' || (el.parentElement && el.parentElement.offsetHeight <= 1));
        return { kind: 'type', sink: !!sink, type, secret, focused, empty: !el.value, max: el.maxLength > 0 ? el.maxLength : 0, multiline: tag === 'textarea', view: !!V, combo };
      }
      // contenteditable: the element itself, or the editing host it sits in
      let host = el;
      if (!editable(host)) {
        const inner = el.querySelector ? el.querySelector('[contenteditable]:not([contenteditable="false"])') : null;
        if (inner) host = inner;
      }
      if (!editable(host) && /^(slider|spinbutton)$/.test(el.getAttribute('role') || '')) {
        scrollTo(el);
        try {
          el.focus();
        } catch {}
        return { kind: 'slide' };
      }
      if (!editable(host)) {
        const to = fieldFor(el);
        if (to) return { to: regId(to) };
        if (opensField(el)) return { opens: true };
      }
      if (!editable(host)) return { err: 'bad_request', msg: `a ${tag} cannot be filled`, hint: 'fill works on inputs, textareas and contenteditable elements' };
      scrollTo(host);
      try {
        host.focus();
        const V = viewOf(host);
        const sel = V.getSelection();
        const range = host.ownerDocument.createRange();
        range.selectNodeContents(host);
        sel.removeAllRanges();
        sel.addRange(range);
      } catch {}
      return { kind: 'type', type: 'contenteditable', secret: false, focused: true, empty: !readValue(host), max: 0, multiline: true, host: host !== el };
    },

    /** the field that has the focus now, or the only one of an open dialog: what a click on `id` opened to type in */
    openedField(id: number): any {
      const el = node(id);
      let a: any = doc.activeElement;
      while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
      if (a && a !== el && (isText(a) || editable(a))) return { to: regId(a) };
      const open = Array.prototype.slice.call(doc.querySelectorAll('dialog[open],[role=dialog],[role=listbox],[role=search]')).filter(seen);
      const fields = open.length ? textFields(open[open.length - 1]) : [];
      return { to: fields.length === 1 ? regId(fields[0]) : 0 };
    },

    /** the one box inside something that is no box itself (a row, a link drawn as a box); and whether it is a link */
    boxIn(id: number): any {
      const el = node(id);
      if (!el) return STALE;
      const box = (r: any): any[] => (r && r.querySelectorAll ? Array.prototype.slice.call(r.querySelectorAll('input[type=checkbox],input[type=radio],[role=checkbox],[role=switch],[role=radio]')) : []);
      const own = box(el);
      const near = own.length ? own : box(el.closest && el.closest('label,li,a,[role=listitem]'));
      const a = el.closest ? el.closest('a[href]') : null;
      return { to: near.length === 1 && near[0] !== el ? regId(near[0]) : 0, link: !!a && !/^(#|javascript:|$)/i.test(a.getAttribute('href') || '') };
    },

    /** where a slider or stepper made of divs stands */
    slideAt(id: number): any {
      const el = node(id);
      if (!el) return STALE;
      const num = (k: string): number => parseFloat(el.getAttribute('aria-value' + k) || '');
      return { now: num('now'), min: num('min'), max: num('max'), text: String(el.getAttribute('aria-valuetext') || el.getAttribute('aria-valuenow') || '') };
    },

    /** what the field holds now (after typing), for verification */
    fieldValue(id: number): any {
      const el = node(id);
      if (!el) return STALE;
      let host = el;
      const tag = tagOf(el);
      if (tag !== 'input' && tag !== 'textarea' && !editable(el)) {
        const inner = el.querySelector ? el.querySelector('[contenteditable]:not([contenteditable="false"])') : null;
        if (inner) host = inner;
      }
      return { value: readValue(host) };
    },

    /** last resort when typing did not take: write the value and fire the events by hand */
    forceValue(id: number, value: string): any {
      const el = node(id);
      if (!el) return STALE;
      const tag = tagOf(el);
      if (tag === 'input' || tag === 'textarea') setNative(el, value);
      else {
        let host = el;
        if (!editable(host)) host = (el.querySelector && el.querySelector('[contenteditable]:not([contenteditable="false"])')) || el;
        host.textContent = value;
        fire(host, 'input');
      }
      return { value: readValue(el) };
    },

    /** choose an option by label, then by value, ignoring case and surrounding space; `at`: the one with this index. None so named: all of them, to choose from. */
    select(id: number, wanted: string, at?: number): any {
      let el = node(id);
      if (!el) return STALE;
      // one of its options, or a label or wrapper around it, stands for the list
      if (tagOf(el) === 'option') el = (el.closest && el.closest('select')) || el;
      else if (tagOf(el) !== 'select' && !(el.matches && el.matches(PRESSED))) {
        const inner = tagOf(el) === 'label' && el.control ? [el.control] : el.querySelectorAll ? el.querySelectorAll('select') : [];
        if (inner.length === 1 && tagOf(inner[0]) === 'select') el = inner[0];
      }
      if (tagOf(el) !== 'select') return { custom: true, tag: tagOf(el) }; // a custom dropdown: the engine opens it and clicks the option
      if (isDisabled(el)) return { err: 'bad_request', msg: 'that select is disabled' };
      const opts = el.options;
      const want = norm(wanted);
      const labelOf = (o: any): string => String(o.label || o.textContent || '').replace(/\s+/g, ' ').trim();
      let hit: any = at === undefined ? null : opts[at] || null;
      for (let i = 0; i < opts.length && !hit; i++) if (norm(labelOf(opts[i])) === want) hit = opts[i];
      for (let i = 0; i < opts.length && !hit; i++) if (norm(opts[i].value) === want) hit = opts[i];
      if (!hit) {
        const all = Array.prototype.slice.call(opts, 0, 2000);
        return { none: true, names: all.map(labelOf), values: all.map((o: any) => String(o.value)) };
      }
      if (hit.disabled) return { err: 'bad_request', msg: `option "${String(wanted).slice(0, 60)}" is disabled` };
      try {
        el.focus();
      } catch {}
      const changed = !hit.selected;
      if (el.multiple) hit.selected = true;
      else {
        const d = Object.getOwnPropertyDescriptor(viewOf(el).HTMLSelectElement.prototype, 'selectedIndex');
        if (d && d.set) d.set.call(el, hit.index);
        else el.selectedIndex = hit.index;
      }
      if (changed) {
        fire(el, 'input');
        fire(el, 'change');
      }
      return { ok: true, label: String(hit.label || hit.textContent || '').replace(/\s+/g, ' ').trim(), value: el.value };
    },

    // ── custom dropdowns (Radix, Headless UI, MUI, React-Select …): ARIA comboboxes and listboxes.
    // The idea of opening, waiting for role=option items wherever they are portaled and matching by accessible
    // name follows agent-browser's SELECT_JS (cli/src/native/forms.rs, Apache-2.0); this version is our own.

    /** the element that opens the list (the target, or the combobox in it or around it), and whether it is open */
    comboInfo(id: number): any {
      const el = node(id);
      if (!el) return STALE;
      const sel = '[role=combobox],[aria-haspopup]:not([aria-haspopup=false]),[aria-expanded]';
      let t: any = el;
      if (!(el.matches && el.matches(sel))) t = (el.querySelector && el.querySelector(sel)) || (el.closest && el.closest(sel)) || el;
      const dis = t.getAttribute('aria-disabled') === 'true' || isDisabled(t);
      const tag = tagOf(t);
      const a = t.closest ? t.closest('a[href]') : null;
      const leaves = !!a && !t.matches(sel) && !/^(#|javascript:|$)/i.test(a.getAttribute('href') || '');
      const input = tag === 'input' || tag === 'textarea';
      return { leaves, t: regId(t), open: t.getAttribute('aria-expanded') === 'true', input, value: input ? String(t.value) : '', disabled: dis, tag: tagOf(el) };
    },

    /** the options on offer now, and the one with the name `wanted` (exact, then ignoring case, then its value) */
    findOptions(id: number, wanted: string): any {
      const t = node(id);
      if (!t) return STALE;
      const root = t.getRootNode ? t.getRootNode() : doc;
      let scopes: any[] = [];
      for (const attr of ['aria-controls', 'aria-owns']) {
        for (const i of String(t.getAttribute(attr) || '').split(/\s+/)) {
          const s = i && ((root.getElementById && root.getElementById(i)) || doc.getElementById(i));
          if (s) scopes.push(s);
        }
      }
      const OPT = '[role=option],[role=menuitemradio],[role=menuitem],[role=treeitem],option';
      const shown = (e: any): boolean => {
        try {
          if (typeof e.checkVisibility === 'function' && !e.checkVisibility()) return false;
        } catch {}
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      let opts: any[] = [];
      for (const s of scopes) {
        if (s.matches && s.matches(OPT)) opts.push(s);
        opts.push(...Array.prototype.slice.call(s.querySelectorAll(OPT)));
      }
      opts = opts.filter(shown);
      if (!opts.length) {
        // portaled lists carry no link back to their trigger: take the visible options of the page (the open lists are last)
        opts = Array.prototype.slice.call(doc.querySelectorAll('[role=option]')).filter(shown);
        if (!opts.length) opts = Array.prototype.slice.call(doc.querySelectorAll('[role=menuitem],[role=menuitemradio]')).filter(shown);
      }
      const nameOf = (e: any): string => String(e.getAttribute('aria-label') || e.textContent || '').replace(/\s+/g, ' ').trim();
      const names = opts.map(nameOf);
      const w = String(wanted).replace(/\s+/g, ' ').trim();
      const wl = w.toLowerCase();
      let at = names.findIndex((x) => x === w);
      if (at < 0) at = names.findIndex((x) => x.toLowerCase() === wl);
      if (at < 0) at = opts.findIndex((e: any) => String(e.getAttribute('data-value') || e.getAttribute('value') || '').toLowerCase() === wl);
      const disabled = at >= 0 && (opts[at].getAttribute('aria-disabled') === 'true' || opts[at].hasAttribute('data-disabled'));
      return { count: opts.length, names: names.slice(0, 500), n: at >= 0 ? regId(opts[at]) : 0, label: at >= 0 ? names[at] : '', disabled };
    },

    /** after the option was clicked: does the control show it (or the option say it is chosen)? */
    comboShows(id: number, opt: number, label: string): any {
      const t = node(id);
      if (!t) return STALE;
      const o = node(opt);
      const want = String(label).replace(/\s+/g, ' ').trim().toLowerCase();
      const read = (e: any): string => (String(e.value ?? '') + ' ' + String(e.textContent || '')).replace(/\s+/g, ' ').toLowerCase();
      let shows = '';
      let cur: any = t;
      for (let i = 0; cur && i < 3 && cur !== doc.body; i++, cur = cur.parentElement) {
        shows = read(cur);
        if (shows.includes(want)) return { ok: true };
      }
      const chosen = !!o && o.isConnected && (o.getAttribute('aria-selected') === 'true' || o.getAttribute('aria-checked') === 'true' || o.getAttribute('data-state') === 'checked' || o.hasAttribute('data-selected'));
      return { ok: chosen, shows: read(t).trim().slice(0, 80) };
    },

    /** current state of something checkable */
    checkState(id: number): any {
      const el = node(id);
      if (!el) return STALE;
      const tag = tagOf(el);
      const type = tag === 'input' ? String(el.type || '').toLowerCase() : '';
      if (type === 'checkbox' || type === 'radio') return { kind: type, on: !!el.checked, disabled: isDisabled(el) };
      // a label wrapping (or pointing at) a checkbox stands for it
      if (tag === 'label' && el.control && /^(checkbox|radio)$/.test(el.control.type || '')) return { kind: el.control.type, on: !!el.control.checked, disabled: isDisabled(el.control), viaLabel: true };
      for (const attr of ['aria-checked', 'aria-pressed', 'aria-selected']) {
        const v = el.getAttribute(attr);
        if (v === 'true' || v === 'false') return { kind: 'aria', on: v === 'true', disabled: el.getAttribute('aria-disabled') === 'true' };
      }
      return { kind: 'none', on: false, disabled: false };
    },

    forceCheck(id: number, on: boolean): any {
      const el = node(id);
      if (!el) return STALE;
      const target = tagOf(el) === 'label' && el.control ? el.control : el;
      if (!('checked' in target)) return { ok: false };
      const d = Object.getOwnPropertyDescriptor(viewOf(target).HTMLInputElement.prototype, 'checked');
      if (d && d.set) d.set.call(target, on);
      else target.checked = on;
      fire(target, 'click');
      fire(target, 'input');
      fire(target, 'change');
      return { ok: true, on: !!target.checked };
    },

    focus(id: number): any {
      const el = node(id);
      if (!el) return STALE;
      scrollTo(el);
      try {
        el.focus();
      } catch {}
      return { ok: true };
    },

    scroll(to: any): any {
      const s = scroller();
      const before = { h: s.scrollHeight, y: s.scrollTop };
      const top = to === 'bottom' ? s.scrollHeight : to === 'top' ? 0 : Math.max(0, Number(to) || 0);
      try {
        s.scrollTo({ top, behavior: 'instant' });
      } catch {
        s.scrollTop = top;
      }
      // listeners on window miss scrolls of an inner box unless they capture; nudge them
      if (s !== (doc.scrollingElement || doc.documentElement)) win.dispatchEvent(new win.Event('scroll'));
      return { h: before.h, from: before.y, y: s.scrollTop, view: s.clientHeight };
    },

    scrollInfo(): any {
      const s = scroller();
      return { h: s.scrollHeight, y: s.scrollTop, view: s.clientHeight };
    },

    hasText(text: string): boolean {
      return norm(allText()).includes(norm(text));
    },

    /** resolves true when `text` is on the page, false after `maxMs` */
    waitText(text: string, maxMs: number): Promise<boolean> {
      const want = norm(text);
      return new Promise((resolve) => {
        const t0 = win.performance.now();
        const tick = () => {
          if (norm(allText()).includes(want)) return resolve(true);
          if (win.performance.now() - t0 >= maxMs) return resolve(false);
          win.setTimeout(tick, 100);
        };
        tick();
      });
    },

    /**
     * One look at wait()'s conditions: which of `any` is on the page, whether `gone` still is, and the state of
     * target `n`. Cheap enough to run every 100 ms.
     */
    probe(spec: any): any {
      const text = spec.any || spec.gone ? norm(allText()) : '';
      let hit: string | undefined;
      if (spec.any) {
        hit = (spec.any as string[]).find((t) => text.includes(norm(t)));
        if (hit === undefined) return { ok: false };
      }
      if (spec.gone && text.includes(norm(spec.gone))) return { ok: false };
      if (spec.state) {
        const el = spec.n !== undefined ? node(spec.n) : null;
        let vis = false;
        if (el) {
          const rects = el.getClientRects();
          const cs = viewOf(el).getComputedStyle(el);
          vis = cs.visibility !== 'hidden' && cs.display !== 'none' && Array.prototype.some.call(rects, (r: any) => r.width > 0 || r.height > 0);
        }
        const ok = spec.state === 'hidden' ? !vis : spec.state === 'visible' ? vis : !!el && !isDisabled(el);
        if (!ok) return { ok: false, st: !el ? 'gone' : !vis ? 'hidden' : isDisabled(el) ? 'disabled' : 'visible' };
      }
      return { ok: true, hit };
    },

    /** the start of what the page says, for a timeout message */
    /** html('part'): one element as HTML, by id, CSS selector or text (the smallest element with it, and what it stands in) */
    html(o: { n?: number; part?: string }): { html: string; of: number } | null {
      const squash = (s: any) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      let el: any = o.n !== undefined ? node(o.n) : null;
      let of = 1;
      if (o.n === undefined && o.part === undefined) el = doc.querySelector('main,[role=main]') || doc.body;
      else if (o.n === undefined) {
        let all: any[] = [];
        try {
          all = Array.from(doc.querySelectorAll(o.part));
        } catch {}
        el = all[0];
        of = all.length;
        if (!el) {
          const want = squash(o.part);
          of = 1;
          for (let at: any = want && doc.body; at; ) {
            if (!squash(at.textContent).includes(want)) break;
            if (!/^(?:script|style|noscript|template)$/.test(tagOf(at))) el = at;
            at = Array.from(at.children).find((c: any) => !/^(?:script|style|noscript|template)$/.test(tagOf(c)) && squash(c.textContent).includes(want));
          }
          // the words alone say little: up to the element that holds them with their neighbours, while that stays small
          while (el && el.parentElement && el.parentElement !== doc.documentElement && el.parentElement !== doc.body && el.parentElement.outerHTML.length <= 1500) el = el.parentElement;
        }
      }
      if (!el) return null;
      const c = el.cloneNode(true);
      const each = [c].concat(Array.from(c.querySelectorAll ? c.querySelectorAll('*') : []));
      for (const e of each) {
        if (e !== c && /^(?:script|style|noscript|template)$/.test(tagOf(e))) {
          e.remove();
          continue;
        }
        if (tagOf(e) === 'svg') e.textContent = '';
        for (const a of Array.from(e.attributes || []) as any[]) {
          if (tagOf(e) === 'input' && a.name === 'value' && /password/i.test(e.getAttribute('type') || '')) e.setAttribute('value', '');
          else if (a.value.length > 200) e.setAttribute(a.name, a.value.slice(0, 80) + '…');
        }
      }
      return { html: String(c.outerHTML).replace(/<!--[^]*?-->/g, '').replace(/[ \t]*\n\s*/g, '\n').replace(/[ \t]{2,}/g, ' '), of };
    },

    glance(): string {
      return String((doc.body && doc.body.innerText) || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    },

    /** drop files on an element: dragenter, dragover, drop with a DataTransfer that carries them */
    drop(id: number, files: { name: string; mime: string; data: string }[]): any {
      const el = node(id);
      if (!el) return STALE;
      const V = viewOf(el);
      const dt = new V.DataTransfer();
      for (const f of files) {
        const bin = V.atob(f.data);
        const bytes = new V.Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        dt.items.add(new V.File([bytes], f.name, { type: f.mime }));
      }
      scrollTo(el);
      const r = el.getBoundingClientRect();
      const init = { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
      el.dispatchEvent(new V.DragEvent('dragenter', init));
      // a page that allows the drop cancels dragover
      const accepted = !el.dispatchEvent(new V.DragEvent('dragover', init));
      el.dispatchEvent(new V.DragEvent('drop', init));
      return { ok: true, accepted, tag: tagOf(el) };
    },

    /** localStorage of this document's origin, bounded so a session record stays small */
    storage(): any {
      const out: Record<string, string> = {};
      let origin = '';
      try {
        origin = win.location.origin;
        const ls = win.localStorage;
        let total = 0;
        for (let i = 0; i < ls.length && i < 500; i++) {
          const k = ls.key(i);
          if (k === null) continue;
          const v = ls.getItem(k) ?? '';
          if (v.length > 262144) continue;
          total += k.length + v.length;
          if (total > 2097152) break;
          out[k] = v;
        }
      } catch {
        return { origin, items: null };
      }
      return { origin, items: out };
    },

    setStorage(items: Record<string, string>): boolean {
      try {
        const ls = win.localStorage;
        ls.clear();
        for (const k in items) ls.setItem(k, items[k]);
        return true;
      } catch {
        return false;
      }
    },

    /** rectangle of an element in page coordinates, for a clipped screenshot */
    rect(id: number): any {
      const el = node(id);
      if (!el) return STALE;
      scrollTo(el);
      const off = frameOffset(el);
      if (!off) return { err: 'bad_request', msg: 'that element is inside a frame that cannot be reached' };
      const r = el.getBoundingClientRect();
      return { x: r.left + off.x + win.scrollX, y: r.top + off.y + win.scrollY, w: r.width, h: r.height };
    },

    /** the <input type=file> an upload should go to: the element, its label's control, or one inside it */
    fileInput(id: number): any {
      const el = node(id);
      if (!el) return null;
      const isFile = (e: any) => e && tagOf(e) === 'input' && String(e.type).toLowerCase() === 'file';
      if (isFile(el)) return el;
      if (tagOf(el) === 'label' && isFile(el.control)) return el.control;
      const inner = el.querySelector ? el.querySelector('input[type=file]') : null;
      if (inner) return inner;
      const lab = el.closest ? el.closest('label') : null;
      if (lab && isFile(lab.control)) return lab.control;
      return null;
    },

    alive(id: number): boolean {
      return !!node(id);
    },

    el(id: number): any {
      return node(id);
    },
  };
}

/**
 * WebMCP: a page may publish tools for agents through navigator.modelContext (registerTool / provideContext).
 * Runs in the page's MAIN world at document start and keeps what the page registers where agentsurf can list and
 * call it; where the browser has no navigator.modelContext yet, it provides one. Nothing here is trusted: the
 * names, descriptions and results are page content.
 */
/**
 * Lightpanda only (its confirm() has already returned false when Page.javascriptDialogOpening fires): alert, confirm
 * and prompt answered in the page the way the chrome engine answers real dialogs (`ans`, the agent's dialog() choice),
 * each reported through the CDP binding `name` so the agent hears of it. Runs in the main world before page scripts;
 * a second run (a new answer) only changes the answer.
 */
export function dialogShim(win: any, name: string, ans: { accept: boolean; text: string }): void {
  if (win.__awDialogs) {
    win.__awDialogs.set(ans);
    return;
  }
  const tell = (type: string, msg: unknown, def?: unknown) => {
    try {
      const f = win[name];
      if (typeof f === 'function') f(JSON.stringify({ type, message: msg === undefined ? '' : String(msg), defaultPrompt: def === undefined || def === null ? '' : String(def) }));
    } catch {}
  };
  const put = (k: string, fn: unknown) => {
    try {
      Object.defineProperty(win, k, { value: fn, configurable: true, writable: true });
    } catch {
      win[k] = fn;
    }
  };
  put('alert', function alert(m?: unknown) {
    tell('alert', m);
  });
  put('confirm', function confirm(m?: unknown) {
    tell('confirm', m);
    return !!ans.accept;
  });
  put('prompt', function prompt(m?: unknown, d?: unknown) {
    tell('prompt', m, d);
    return ans.accept ? ans.text || (d === undefined || d === null ? '' : String(d)) : null;
  });
  try {
    Object.defineProperty(win, '__awDialogs', { value: { set: (a: { accept: boolean; text: string }) => void (ans = a) }, configurable: false });
  } catch {}
}

export function webmcpShim(win: any): void {
  try {
    const key = win.Symbol.for('agentsurf.webmcp');
    if (win[key]) return;
    const reg = new win.Map();
    win.Object.defineProperty(win, key, { value: reg });
    const keep = (t: any) => {
      try {
        if (t && typeof t.name === 'string' && typeof t.execute === 'function') reg.set(t.name, t);
      } catch {}
    };
    const drop = (n: any) => {
      try {
        reg.delete(typeof n === 'string' ? n : n && n.name);
      } catch {}
    };
    const all = (c: any) => {
      reg.clear();
      try {
        for (const t of (c && c.tools) || []) keep(t);
      } catch {}
    };
    const seen: Record<string, (a: any) => void> = { registerTool: keep, unregisterTool: drop, provideContext: all, clearContext: () => reg.clear() };
    const nav = win.navigator;
    const mc = nav && nav.modelContext;
    if (mc) {
      for (const m of win.Object.keys(seen)) {
        const orig = mc[m];
        if (typeof orig !== 'function') continue;
        mc[m] = function (this: any, ...a: any[]) {
          seen[m](a[0]);
          return orig.apply(this, a);
        };
      }
    } else if (nav) {
      const api = {
        registerTool(t: any) {
          keep(t);
          return { unregister: () => drop(t) };
        },
        unregisterTool: drop,
        provideContext: all,
        clearContext: () => reg.clear(),
      };
      win.Object.defineProperty(nav, 'modelContext', { value: api, configurable: true });
    }
  } catch {}
}

/** Main-world expression: the page's registered tools as JSON ('' when there are none). */
export const WEBMCP_LIST = `(()=>{try{const r=window[Symbol.for('agentsurf.webmcp')];if(!r||!r.size)return '';return JSON.stringify([...r.values()].slice(0,40).map(t=>{const p=(t.inputSchema&&t.inputSchema.properties)||{};const q=(t.inputSchema&&t.inputSchema.required)||[];return {name:String(t.name).slice(0,80),description:String(t.description||'').replace(/\\s+/g,' ').slice(0,240),params:Object.keys(p).slice(0,20).map(k=>({name:k,type:String((p[k]&&p[k].type)||''),required:q.includes(k)}))}}))}catch(e){return ''}})()`;

/**
 * Runs in the page's MAIN world at document start. Remembers which elements got a click-type
 * listener, and answers the extractor's probe event by cancelling it. The extractor, in the
 * isolated world, sees only that one bit per element. Nothing here is trusted: a page that tampers
 * with it can at most make an element look clickable (or not).
 */
export function listenerProbe(win: any, eventName: string): void {
  try {
    const ET = win.EventTarget && win.EventTarget.prototype;
    if (!ET || !ET.addEventListener || typeof win.Proxy !== 'function') return;
    const marked = new win.WeakSet();
    const TYPES: Record<string, 1> = { click: 1, mousedown: 1, mouseup: 1, pointerdown: 1, pointerup: 1, touchstart: 1, touchend: 1, dblclick: 1, dragstart: 1, drop: 1 };
    const add = ET.addEventListener;
    const reflectApply = win.Reflect.apply;
    const wsAdd = win.WeakSet.prototype.add;
    const wsHas = win.WeakSet.prototype.has;
    ET.addEventListener = new win.Proxy(add, {
      apply(target: any, self: any, args: any[]) {
        try {
          if (self && self.nodeType === 1 && args[1] && TYPES[args[0]]) wsAdd.call(marked, self);
        } catch {}
        return reflectApply(target, self, args);
      },
    });
    for (const proto of [win.HTMLElement && win.HTMLElement.prototype, win.SVGElement && win.SVGElement.prototype]) {
      if (!proto) continue;
      const d = Object.getOwnPropertyDescriptor(proto, 'onclick');
      if (!d || !d.set || !d.configurable) continue;
      Object.defineProperty(proto, 'onclick', {
        get: d.get,
        set: new win.Proxy(d.set, {
          apply(target: any, self: any, args: any[]) {
            try {
              if (self && typeof args[0] === 'function') wsAdd.call(marked, self);
            } catch {}
            return reflectApply(target, self, args);
          },
        }),
        enumerable: d.enumerable,
        configurable: true,
      });
    }
    add.call(win, eventName, (e: any) => {
      try {
        const path = e.composedPath ? e.composedPath() : null;
        const t = path && path.length ? path[0] : e.target;
        if (t && wsHas.call(marked, t)) e.preventDefault();
        e.stopImmediatePropagation();
      } catch {}
    }, true);
  } catch {}
}

/** Runs in the isolated world at document start: puts back the session's localStorage for this origin. */
export function seedStorage(win: any, seeds: Record<string, Record<string, string>>): void {
  try {
    if (win !== win.top) return;
    const items = seeds[win.location.origin];
    if (!items) return;
    const ls = win.localStorage;
    for (const k in items) ls.setItem(k, items[k]);
  } catch {}
}
