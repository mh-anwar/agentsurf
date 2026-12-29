// Forms of the built-in DOM: controls and their values, labels, validity, FormData, reset and
// submission. See events.ts for the rules of this directory.

export function installForms(win: any, host: any, K: any): void {
  const { S, TOKEN, HTML, expose, err, attrOf, setAttr, stateOf, kidsOf, after, fire, cls, reflect, accessor } = K;
  const P = S.parent;
  const DOC = S.doc;
  const TAG = S.tag;
  const ST = S.state;
  const DEF = S.def;

  // ───────────── who belongs to which form ─────────────
  const LISTED = /^(button|fieldset|input|object|output|select|textarea)$/;
  const isListed = (n: any) => LISTED.test(n[TAG]) || !!(n[DEF] && n[DEF].form);
  const formOf = (el: any): any => {
    const id = attrOf(el, 'form');
    if (id !== null && el.isConnected && isListed(el)) {
      const f = el.getRootNode().getElementById(id);
      return f && f[TAG] === 'form' ? f : null;
    }
    // (the parser remembers the form a control was written in when the markup put it outside: a form around table rows)
    const made = el[ST] && el[ST].form;
    if (made && made.isConnected && el.isConnected) return made;
    for (let n = el[P]; n; n = n[P]) if (n[TAG] === 'form') return n;
    return null;
  };
  K.formOf = formOf;
  const controls = (form: any, submitter?: any): any[] => {
    const out: any[] = [];
    const top = form.isConnected ? form.getRootNode() : form;
    // controls outside the form's own subtree: named with form=, or misplaced by the parser
    const id = attrOf(form, 'id');
    const wide = top !== form && ((id && K.select('[form]', top, true).length) || (form[ST] && form[ST].strays));
    const from = wide ? top : form;
    for (let n = after(from, from); n; n = after(n, from)) if (n.nodeType === 1 && isListed(n) && (n === submitter || n[TAG] !== 'input' || n.type !== 'image') && formOf(n) === form) out.push(n);
    return out;
  };

  const formProp = (C: any) => accessor(C, 'form', function (this: any) {
    return formOf(this);
  });
  const labelable = (n: any) => /^(button|meter|output|progress|select|textarea)$/.test(n[TAG]) || (n[TAG] === 'input' && n.type !== 'hidden') || !!(n[DEF] && n[DEF].form);
  K.labelsOf = (el: any): any => {
    const st = stateOf(el);
    return (st.labels ||= K.collection(() => K.select('label', el.getRootNode(), false).filter((l: any) => l.control === el), win.NodeList));
  };
  const labels = (C: any) => accessor(C, 'labels', function (this: any) {
    return this.type === 'hidden' ? null : K.labelsOf(this);
  });

  const Label = cls('Label', 'label');
  reflect(Label, { str: 'htmlFor:for' });
  accessor(Label, 'control', function (this: any) {
    const id = attrOf(this, 'for');
    if (id !== null) {
      const r = this.getRootNode();
      const el = id && r.getElementById ? r.getElementById(id) : null;
      return el && labelable(el) ? el : null;
    }
    for (let n = after(this, this); n; n = after(n, this)) if (n.nodeType === 1 && labelable(n)) return n;
    return null;
  });
  accessor(Label, 'form', function (this: any) {
    return this.control ? formOf(this.control) : null;
  });

  // ───────────── values ─────────────
  const TYPES = new Set('hidden text search tel url email password date month week time datetime-local number range color checkbox radio file submit image reset button'.split(' '));
  const typeOf = (el: any): string => {
    const t = (attrOf(el, 'type') || '').toLowerCase();
    return TYPES.has(t) ? t : 'text';
  };
  /** what a field of that type makes of a value */
  const clean = (el: any, t: string, v: string): string => {
    switch (t) {
      case 'text':
      case 'search':
      case 'tel':
      case 'password':
        return /[\r\n]/.test(v) ? v.replace(/[\r\n]/g, '') : v;
      case 'url':
      case 'email':
        return v.replace(/[\r\n]/g, '').trim();
      case 'number':
        return /^-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(v) && Number.isFinite(+v) ? v : '';
      case 'range': {
        const min = num(attrOf(el, 'min'), 0);
        const max = Math.max(min, num(attrOf(el, 'max'), 100));
        const n = v.trim() !== '' && Number.isFinite(+v) ? +v : min + (max - min) / 2;
        return String(Math.min(max, Math.max(min, n)));
      }
      case 'date':
        return /^\d{4,}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v) && new Date(v + 'T00:00Z').getUTCDate() === +v.slice(-2) ? v : '';
      case 'month':
        return /^\d{4,}-(0[1-9]|1[0-2])$/.test(v) ? v : '';
      case 'week':
        return /^\d{4,}-W(0[1-9]|[1-4]\d|5[0-3])$/.test(v) ? v : '';
      case 'time':
        return /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?$/.test(v) ? v : '';
      case 'datetime-local':
        return /^\d{4,}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])[T ]([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?$/.test(v) ? v.replace(' ', 'T') : '';
      case 'color':
        return /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : '#000000';
    }
    return v;
  };
  const num = (s: string | null, d: number): number => (s !== null && s.trim() !== '' && Number.isFinite(+s) ? +s : d);

  class HTMLInputElement extends K.HTMLElement {
    get type() {
      return typeOf(this);
    }
    set type(v: any) {
      setAttr(this, 'type', String(v));
    }
    get value(): any {
      const t = typeOf(this);
      const st = (this as any)[ST];
      if (t === 'checkbox' || t === 'radio') return attrOf(this, 'value') ?? 'on';
      if (t === 'file') return st && st.files && st.files.length ? 'C:\\fakepath\\' + st.files[0].name : '';
      if (/^(hidden|submit|image|reset|button)$/.test(t)) return attrOf(this, 'value') ?? '';
      return clean(this, t, st && st.value !== undefined ? st.value : attrOf(this, 'value') ?? '');
    }
    set value(v: any) {
      const t = typeOf(this);
      v = v === null ? '' : String(v);
      if (/^(checkbox|radio|hidden|submit|image|reset|button)$/.test(t)) {
        setAttr(this, 'value', v);
        return;
      }
      if (t === 'file') {
        if (v) throw err('InvalidStateError', 'This input element accepts a filename, which may only be programmatically set to the empty string.');
        stateOf(this).files = undefined;
        return;
      }
      const st = stateOf(this);
      const old = this.value;
      st.value = clean(this, t, v);
      if (st.value !== old) {
        st.from = st.to = st.value.length;
        st.way = 'none';
      }
      K.ver++;
    }
    get defaultValue() {
      return attrOf(this, 'value') ?? '';
    }
    set defaultValue(v: any) {
      setAttr(this, 'value', String(v));
    }
    get checked() {
      const st = (this as any)[ST];
      return st && st.checked !== undefined ? st.checked : attrOf(this, 'checked') !== null;
    }
    set checked(v: any) {
      check(this, !!v);
    }
    get defaultChecked() {
      return attrOf(this, 'checked') !== null;
    }
    set defaultChecked(v: any) {
      if (v) setAttr(this, 'checked', '');
      else (this as any).removeAttribute('checked');
    }
    get indeterminate() {
      return !!stateOf(this).mixed;
    }
    set indeterminate(v: any) {
      stateOf(this).mixed = !!v;
      K.ver++;
    }
    get files() {
      if (typeOf(this) !== 'file') return null;
      const st = stateOf(this);
      return st.files || (st.files = K.fileList([]));
    }
    set files(v: any) {
      if (v) stateOf(this).files = v;
    }
    get list() {
      const id = attrOf(this, 'list');
      const d = id && (this as any)[DOC].getElementById(id);
      return d && d[TAG] === 'datalist' ? d : null;
    }
    get valueAsNumber() {
      const t = typeOf(this);
      const v = this.value;
      if (!v) return NaN;
      if (t === 'number' || t === 'range') return +v;
      if (t === 'date') return Date.parse(v + 'T00:00Z');
      if (t === 'datetime-local') return Date.parse(v + 'Z');
      if (t === 'month') return (+v.slice(0, 4) - 1970) * 12 + +v.slice(5) - 1;
      if (t === 'time') return Date.parse('1970-01-01T' + v + 'Z');
      return NaN;
    }
    set valueAsNumber(n: any) {
      const t = typeOf(this);
      if (t === 'number' || t === 'range') this.value = n === n ? String(n) : '';
      else this.valueAsDate = n === n ? new Date(n) : null;
    }
    get valueAsDate(): any {
      const n = this.valueAsNumber;
      return n === n && /^(date|time|month|week)$/.test(typeOf(this)) ? new win.Date(n) : null;
    }
    set valueAsDate(d: any) {
      const s = d ? new Date(d).toISOString() : '';
      const t = typeOf(this);
      this.value = !d ? '' : t === 'time' ? s.slice(11, 16) : t === 'month' ? s.slice(0, 7) : t === 'datetime-local' ? s.slice(0, 16) : s.slice(0, 10);
    }
    stepUp(n = 1) {
      this.valueAsNumber = (this.valueAsNumber || 0) + n * num(attrOf(this, 'step'), 1);
    }
    stepDown(n = 1) {
      this.stepUp(-n);
    }
    showPicker() {}
  }
  cls('Input', 'input', HTMLInputElement);
  reflect(HTMLInputElement, { str: 'name placeholder pattern min max step accept alt autocomplete dirName formMethod formEnctype formTarget', bool: 'required disabled readOnly multiple formNoValidate autofocus', int: 'width height', url: 'src' });

  const check = (el: any, on: boolean) => {
    stateOf(el).checked = on;
    K.ver++;
    if (on && typeOf(el) === 'radio') for (const o of group(el)) if (o !== el) stateOf(o).checked = false;
  };
  const group = (el: any): any[] => {
    const name = attrOf(el, 'name');
    if (!name) return [el];
    const f = formOf(el);
    const top = f && !el.isConnected ? f : el.getRootNode();
    return top[S.first] ? K.select('input', top, false).filter((o: any) => typeOf(o) === 'radio' && attrOf(o, 'name') === name && formOf(o) === f) : [el];
  };
  const supportsSelection = /^(text|search|url|tel|password)$/;
  const reflectedValue = /^(checkbox|radio|hidden|submit|image|reset|button)$/;
  K.onAttr.input = (el: any, name: string, old: any, now: any) => {
    if (name === 'type') {
      const before = (old || '').toLowerCase();
      const from = TYPES.has(before) ? before : 'text';
      const to = typeOf(el);
      if (from === to) return;
      const st = stateOf(el);
      if (!reflectedValue.test(from) && from !== 'file') {
        const current = clean(el, from, st.value ?? attrOf(el, 'value') ?? '');
        if (reflectedValue.test(to) && current) setAttr(el, 'value', current);
        st.value = reflectedValue.test(to) || to === 'file' || st.value === undefined ? undefined : clean(el, to, current);
      } else st.value = undefined;
      if (to === 'file' || from === 'file') st.files = undefined;
      if (!supportsSelection.test(from) && supportsSelection.test(to)) {
        st.from = st.to = 0;
        st.way = 'none';
      }
    }
    // a button checked in the markup unchecks the others of its group
    if (name === 'checked' && now !== null && el.isConnected && !(el[ST] && el[ST].checked !== undefined) && typeOf(el) === 'radio') for (const o of group(el)) if (o !== el && o.checked) stateOf(o).checked = false;
  };
  K.clonedControl = (from: any, to: any) => {
    const st = from[ST];
    if (!st || !/^(input|textarea|option|select)$/.test(from[TAG])) return;
    for (const k of ['value', 'checked', 'sel']) if (st[k] !== undefined) stateOf(to)[k] = st[k];
  };

  // text selection inside a field
  const selectable = (C: any, may: (el: any) => boolean) => {
    for (const [k, s] of [['selectionStart', 'from'], ['selectionEnd', 'to']]) accessor(C, k, function (this: any) {
      return may(this) ? Math.min(stateOf(this)[s] ?? 0, this.value.length) : null;
    }, function (this: any, v: any) {
      const at = v >>> 0;
      if (s === 'from') this.setSelectionRange(at, Math.max(at, this.selectionEnd), this.selectionDirection);
      else this.setSelectionRange(this.selectionStart, at, this.selectionDirection);
    });
    accessor(C, 'selectionDirection', function (this: any) {
      return may(this) ? stateOf(this).way || 'none' : null;
    }, function (this: any, v: any) {
      this.setSelectionRange(this.selectionStart, this.selectionEnd, v);
    });
    C.prototype.setSelectionRange = function (this: any, a: any, b: any, way?: any) {
      if (!may(this)) throw err('InvalidStateError', `The input element's type ('${this.type}') does not support selection.`);
      const n = this.value.length;
      const st = stateOf(this);
      st.to = Math.min(b >>> 0, n);
      st.from = Math.min(a >>> 0, st.to);
      st.way = way === 'backward' || way === 'forward' ? way : 'none';
    };
    C.prototype.select = function (this: any) {
      const st = stateOf(this);
      st.from = 0;
      st.to = this.value.length;
      fire(this, 'select', { bubbles: true });
    };
    C.prototype.setRangeText = function (this: any, s: any, a?: any, b?: any, mode = 'preserve') {
      if (!may(this)) throw err('InvalidStateError', 'This field does not support selection.');
      if (!arguments.length || arguments.length === 2 || !['select', 'start', 'end', 'preserve'].includes(mode)) throw new TypeError('Invalid replacement arguments.');
      const v = this.value;
      const start = this.selectionStart, end = this.selectionEnd;
      const from = arguments.length === 1 ? start : a >>> 0;
      const to = arguments.length === 1 ? end : b >>> 0;
      if (from > to) throw err('IndexSizeError', 'The start exceeds the end.');
      const text = String(s);
      this.value = v.slice(0, from) + text + v.slice(to);
      const after = Math.min(from, v.length) + text.length;
      if (mode === 'select') this.setSelectionRange(from, after);
      else if (mode === 'start') this.setSelectionRange(from, from);
      else if (mode === 'end') this.setSelectionRange(after, after);
      else {
        const delta = after - Math.min(to, v.length);
        this.setSelectionRange(start > to ? start + delta : Math.min(start, from), end > to ? end + delta : end > from ? after : end);
      }
    };
  };
  selectable(HTMLInputElement, (el) => supportsSelection.test(typeOf(el)));

  class HTMLTextAreaElement extends K.HTMLElement {
    get type() {
      return 'textarea';
    }
    get value() {
      const st = (this as any)[ST];
      return (st && st.value !== undefined ? st.value : K.textOf(this)).replace(/\r\n?/g, '\n');
    }
    set value(v: any) {
      const st = stateOf(this);
      const old = this.value;
      st.value = v === null ? '' : String(v).replace(/\r\n?/g, '\n');
      if (st.value !== old) {
        st.from = st.to = st.value.length;
        st.way = 'none';
      }
      K.ver++;
    }
    get defaultValue() {
      return K.textOf(this);
    }
    set defaultValue(v: any) {
      (this as any).textContent = v;
    }
    get textLength() {
      return this.value.length;
    }
  }
  cls('TextArea', 'textarea', HTMLTextAreaElement);
  reflect(HTMLTextAreaElement, { str: 'name placeholder wrap autocomplete dirName', bool: 'required disabled readOnly' });
  selectable(HTMLTextAreaElement, () => true);
  K.onChildren.textarea = (el: any) => {
    const st = el[ST];
    if (st && st.value === undefined && st.from !== undefined) {
      const length = el.value.length;
      st.from = Math.min(st.from, length);
      st.to = Math.min(st.to, length);
    }
  };
  for (const [k, d] of [['rows', 2], ['cols', 20]] as const) accessor(HTMLTextAreaElement, k, function (this: any) {
    return parseInt(attrOf(this, k) || '', 10) || d;
  }, function (this: any, v: any) {
    setAttr(this, k, String(v));
  });
  for (const C of [HTMLInputElement, HTMLTextAreaElement]) {
    for (const k of ['maxLength', 'minLength']) accessor(C, k, function (this: any) {
      const v = parseInt(attrOf(this, k.toLowerCase()) || '', 10);
      return v >= 0 ? v : -1;
    }, function (this: any, v: any) {
      setAttr(this, k.toLowerCase(), String(v));
    });
  }
  accessor(HTMLInputElement, 'size', function (this: any) {
    return parseInt(attrOf(this, 'size') || '', 10) || 20;
  }, function (this: any, v: any) {
    setAttr(this, 'size', String(v));
  });

  // ───────────── select and option ─────────────
  const optionsOf = (sel: any): any[] => {
    const out: any[] = [];
    for (const c of kidsOf(sel)) {
      if (c[TAG] === 'option') out.push(c);
      else if (c[TAG] === 'optgroup') for (const o of kidsOf(c)) if (o[TAG] === 'option') out.push(o);
    }
    return out;
  };
  const selectOf = (o: any): any => {
    const p = o[P];
    return p && p[TAG] === 'select' ? p : p && p[TAG] === 'optgroup' && p[P] && p[P][TAG] === 'select' ? p[P] : null;
  };
  const wants = (o: any): boolean => (o[ST] && o[ST].sel !== undefined ? o[ST].sel : attrOf(o, 'selected') !== null);
  /** the chosen options of a list, by the rules for lists that must show one */
  const chosen = (sel: any): any[] => {
    const l = optionsOf(sel);
    if (attrOf(sel, 'multiple') !== null) return l.filter(wants);
    let last: any = null;
    for (const o of l) if (wants(o)) last = o;
    if (last) return [last];
    const st = sel[ST];
    if ((st && st.none === l.length && l.length) || (parseInt(attrOf(sel, 'size') || '', 10) || 1) > 1) return [];
    const first = l.find((o) => !K.isDisabled(o));
    return first ? [first] : [];
  };
  const choose = (sel: any, o: any) => {
    const l = optionsOf(sel);
    for (const x of l) stateOf(x).sel = x === o;
    stateOf(sel).none = o ? undefined : l.length;
    K.ver++;
  };
  class HTMLOptionsCollection extends win.HTMLCollection {
    get selectedIndex() {
      return (this as any)[ST].selectedIndex;
    }
    set selectedIndex(v: any) {
      (this as any)[ST].selectedIndex = v;
    }
    add(o: any, before?: any) {
      (this as any)[ST].add(o, before);
    }
    remove(i: any) {
      (this as any)[ST].remove(i);
    }
  }
  expose('HTMLOptionsCollection', HTMLOptionsCollection);
  class HTMLSelectElement extends K.HTMLElement {
    get type() {
      return attrOf(this, 'multiple') !== null ? 'select-multiple' : 'select-one';
    }
    get options() {
      const st = stateOf(this);
      if (!st.options) {
        const c = K.collection(() => optionsOf(this), HTMLOptionsCollection);
        const sel: any = this;
        // `select.options.length = 0` empties the list, `options[i] = new Option(…)` sets one
        st.options = new Proxy(c, {
          get: (t, k) => (k === ST ? sel : t[k as any]),
          set(_t, k, v) {
            if (k === 'length') {
              const l = optionsOf(sel);
              for (let i = l.length - 1; i >= +v; i--) l[i].remove();
              for (let i = l.length; i < +v; i++) sel.appendChild(sel[DOC].createElement('option'));
            } else if (typeof k === 'string' && /^\d+$/.test(k)) {
              const old = optionsOf(sel)[+k];
              if (v === null) old && old.remove();
              else if (old) old.replaceWith(v);
              else sel.appendChild(v);
            } else if (k === 'selectedIndex') sel.selectedIndex = v;
            return true;
          },
        });
      }
      return st.options;
    }
    get selectedOptions() {
      return K.cachedCollection(this, 'chosen', () => chosen(this));
    }
    get selectedIndex() {
      const c = chosen(this)[0];
      return c ? optionsOf(this).indexOf(c) : -1;
    }
    set selectedIndex(i: any) {
      choose(this, optionsOf(this)[+i] || null);
    }
    get value() {
      const c = chosen(this)[0];
      return c ? c.value : '';
    }
    set value(v: any) {
      v = String(v);
      choose(this, optionsOf(this).find((o) => o.value === v) || null);
    }
    get length() {
      return optionsOf(this).length;
    }
    set length(n: any) {
      this.options.length = n;
    }
    item(i: any) {
      return optionsOf(this)[i >>> 0] || null;
    }
    namedItem(k: any) {
      return K.byName(optionsOf(this), String(k)) || null;
    }
    add(o: any, before?: any) {
      const ref = typeof before === 'number' ? optionsOf(this)[before] || null : before || null;
      (ref ? ref[P] : this).insertBefore(o, ref);
    }
    remove(i?: any) {
      if (i === undefined) win.Element.prototype.remove.call(this);
      else optionsOf(this)[+i]?.remove();
    }
    showPicker() {}
    [Symbol.iterator]() {
      return optionsOf(this)[Symbol.iterator]();
    }
  }
  cls('Select', 'select', HTMLSelectElement);
  reflect(HTMLSelectElement, { str: 'name autocomplete', bool: 'multiple required disabled', int: 'size' });
  class HTMLOptionElement extends K.HTMLElement {
    get value() {
      return attrOf(this, 'value') ?? this.text;
    }
    set value(v: any) {
      setAttr(this, 'value', String(v));
    }
    get text() {
      return K.textOf(this).replace(/[\t\n\f\r ]+/g, ' ').trim();
    }
    set text(v: any) {
      (this as any).textContent = v;
    }
    get label() {
      return attrOf(this, 'label') || this.text;
    }
    set label(v: any) {
      setAttr(this, 'label', String(v));
    }
    get selected() {
      const s = selectOf(this);
      return s ? chosen(s).includes(this) : wants(this);
    }
    set selected(v: any) {
      const s = selectOf(this);
      if (s && v && attrOf(s, 'multiple') === null) choose(s, this);
      else stateOf(this).sel = !!v;
      K.ver++;
    }
    get index() {
      const s = selectOf(this);
      return s ? optionsOf(s).indexOf(this) : 0;
    }
    get form() {
      const s = selectOf(this);
      return s ? formOf(s) : null;
    }
  }
  cls('Option', 'option', HTMLOptionElement);
  reflect(HTMLOptionElement, { bool: 'disabled defaultSelected:selected' });
  const Option: any = function (this: any, text?: any, value?: any, def?: any, sel?: any) {
    const o = win.document.createElement('option');
    if (text !== undefined && text !== '') o.appendChild(win.document.createTextNode(String(text)));
    if (value !== undefined) o.value = value;
    if (def) setAttr(o, 'selected', '');
    if (sel !== undefined) stateOf(o).sel = !!sel;
    return o;
  };
  Option.prototype = HTMLOptionElement.prototype;
  Object.defineProperty(win, 'Option', { value: Option, configurable: true, writable: true });
  reflect(cls('OptGroup', 'optgroup'), { str: 'label', bool: 'disabled' });
  const Datalist = cls('DataList', 'datalist');
  accessor(Datalist, 'options', function (this: any) {
    return K.cachedCollection(this, 'options', () => K.select('option', this, false));
  });

  // ───────────── the other controls ─────────────
  const Button = cls('Button', 'button');
  reflect(Button, { str: 'name value formMethod formEnctype formTarget', bool: 'disabled formNoValidate' });
  accessor(Button, 'type', function (this: any) {
    const t = (attrOf(this, 'type') || '').toLowerCase();
    return t === 'button' || t === 'reset' ? t : 'submit';
  }, function (this: any, v: any) {
    setAttr(this, 'type', String(v));
  });
  for (const C of [Button, HTMLInputElement]) accessor(C, 'formAction', function (this: any) {
    const v = attrOf(this, 'formaction');
    return v ? K.absolute(v, this) : this[DOC].URL;
  }, function (this: any, v: any) {
    setAttr(this, 'formaction', String(v));
  });
  for (const C of [Button, HTMLInputElement]) accessor(C, 'popoverTargetElement', function (this: any) {
    return stateOf(this).pop || this[DOC].getElementById(attrOf(this, 'popovertarget') || '') || null;
  }, function (this: any, v: any) {
    stateOf(this).pop = v;
  });
  const Fieldset = cls('FieldSet', 'fieldset');
  reflect(Fieldset, { str: 'name', bool: 'disabled' });
  accessor(Fieldset, 'type', () => 'fieldset');
  accessor(Fieldset, 'elements', function (this: any) {
    return K.cachedCollection(this, 'elements', () => K.select('*', this, false).filter(isListed));
  });
  accessor(cls('Legend', 'legend'), 'form', function (this: any) {
    return this[P] && this[P][TAG] === 'fieldset' ? formOf(this[P]) : null;
  });
  const Output = cls('Output', 'output');
  reflect(Output, { str: 'name' });
  accessor(Output, 'value', function (this: any) {
    return this.textContent;
  }, function (this: any, v: any) {
    this.textContent = v;
  });
  accessor(Output, 'type', () => 'output');
  for (const [n, t, max] of [['Progress', 'progress', 1], ['Meter', 'meter', 1]] as const) {
    const C = cls(n, t);
    for (const [k, d] of [['value', 0], ['max', max], ['min', 0], ['low', 0], ['high', max], ['optimum', max / 2]] as const) accessor(C, k, function (this: any) {
      return num(attrOf(this, k), d);
    }, function (this: any, v: any) {
      setAttr(this, k, String(v));
    });
    accessor(C, 'position', function (this: any) {
      return attrOf(this, 'value') === null ? -1 : this.value / this.max;
    });
    labels(C);
  }
  for (const C of [HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, Button, Output]) labels(C);
  for (const C of [HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, Button, Output, Fieldset, win.HTMLObjectElement]) formProp(C);

  // ───────────── validity ─────────────
  class ValidityState {}
  expose('ValidityState', ValidityState);
  const candidate = (el: any): boolean => !K.isDisabled(el) && !(el[TAG] === 'input' && /^(hidden|reset|button)$/.test(el.type)) && !(el[TAG] === 'button' && el.type !== 'submit') && !/^(fieldset|output|object)$/.test(el[TAG]) && !((el[TAG] === 'input' || el[TAG] === 'textarea') && attrOf(el, 'readonly') !== null);
  const validity = (el: any): [any, string] => {
    const v: any = { valueMissing: false, typeMismatch: false, patternMismatch: false, tooLong: false, tooShort: false, rangeUnderflow: false, rangeOverflow: false, stepMismatch: false, badInput: false, customError: false };
    const custom = (el[ST] && el[ST].custom) || '';
    let msg = '';
    const bad = (k: string, m: string) => {
      v[k] = true;
      msg ||= m;
    };
    if (custom) bad('customError', custom);
    const tag = el[TAG];
    const t = tag === 'input' ? typeOf(el) : tag;
    const val = tag === 'button' ? '' : String(el.value ?? '');
    if (attrOf(el, 'required') !== null) {
      if (t === 'checkbox') !el.checked && bad('valueMissing', 'Please check this box if you want to proceed.');
      else if (t === 'radio') !group(el).some((o) => o.checked) && bad('valueMissing', 'Please select one of these options.');
      else if (t === 'file') !(el.files && el.files.length) && bad('valueMissing', 'Please select a file.');
      else if (t === 'select') !val && bad('valueMissing', 'Please select an item in the list.');
      else if (tag !== 'button' && !val) bad('valueMissing', 'Please fill out this field.');
    }
    if (val && tag === 'input') {
      if (t === 'email' && !(attrOf(el, 'multiple') !== null ? val.split(',') : [val]).every((x) => /^[\w.!#$%&'*+/=?^`{|}~-]+@[a-z\d](?:[a-z\d-]*[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]*[a-z\d])?)*$/i.test(x.trim()))) bad('typeMismatch', val.includes('@') ? 'Please enter a valid email address.' : `Please include an '@' in the email address. '${val}' is missing an '@'.`);
      if (t === 'url' && host.url(val) === undefined) bad('typeMismatch', 'Please enter a URL.');
      const pattern = attrOf(el, 'pattern');
      if (pattern && /^(text|search|url|tel|email|password)$/.test(t)) {
        try {
          if (!new RegExp(`^(?:${pattern})$`, 'v').test(val)) bad('patternMismatch', 'Please match the requested format.' + (attrOf(el, 'title') ? ' ' + attrOf(el, 'title') : ''));
        } catch {}
      }
      if (/^(number|range|date|month|week|time|datetime-local)$/.test(t)) {
        const cmp = (a: string, b: string) => (t === 'number' || t === 'range' ? +a - +b : a < b ? -1 : a > b ? 1 : 0);
        const min = attrOf(el, 'min');
        const max = attrOf(el, 'max');
        if (min && cmp(val, min) < 0) bad('rangeUnderflow', `Value must be ${t === 'number' ? 'greater than or equal to' : ''} ${min}${t === 'number' ? '' : ' or later'}.`.replace('be  ', 'be '));
        if (max && cmp(val, max) > 0) bad('rangeOverflow', `Value must be ${t === 'number' ? 'less than or equal to' : ''} ${max}${t === 'number' ? '' : ' or earlier'}.`.replace('be  ', 'be '));
        const step = attrOf(el, 'step');
        if (t === 'number' && step !== 'any') {
          const s = num(step, 1) > 0 ? num(step, 1) : 1;
          const k = (+val - num(min, num(attrOf(el, 'value'), 0))) / s;
          if (Math.abs(k - Math.round(k)) > 1e-7) bad('stepMismatch', 'Please enter a valid value.');
        }
      }
    }
    // length limits only bind what a person typed, and what the agent fills counts as that
    if (val && (tag === 'textarea' || (tag === 'input' && /^(text|search|url|tel|email|password)$/.test(t))) && el[ST] && el[ST].value !== undefined) {
      if (el.minLength > 0 && val.length < el.minLength) bad('tooShort', `Please lengthen this text to ${el.minLength} characters or more (you are currently using ${val.length} characters).`);
      if (el.maxLength >= 0 && val.length > el.maxLength) bad('tooLong', `Please shorten this text to ${el.maxLength} characters or less (you are currently using ${val.length} characters).`);
    }
    v.valid = !msg;
    return [Object.assign(Object.create(ValidityState.prototype), v), msg];
  };
  for (const C of [HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, Button, Output, Fieldset, win.HTMLObjectElement]) {
    accessor(C, 'willValidate', function (this: any) {
      return candidate(this);
    });
    accessor(C, 'validity', function (this: any) {
      return validity(this)[0];
    });
    accessor(C, 'validationMessage', function (this: any) {
      return candidate(this) ? validity(this)[1] : '';
    });
    C.prototype.setCustomValidity = function (this: any, m: any) {
      stateOf(this).custom = String(m);
      K.ver++;
    };
    C.prototype.checkValidity = C.prototype.reportValidity = function (this: any) {
      if (!candidate(this) || validity(this)[0].valid) return true;
      fire(this, 'invalid', { cancelable: true });
      return false;
    };
  }

  // ───────────── form ─────────────
  class HTMLFormControlsCollection extends win.HTMLCollection {
    namedItem(k: any) {
      return named(this, String(k)) || null;
    }
  }
  expose('HTMLFormControlsCollection', HTMLFormControlsCollection);
  class RadioNodeList extends win.NodeList {}
  expose('RadioNodeList', RadioNodeList);
  accessor(RadioNodeList, 'value', function (this: any) {
    return [...this].find((e: any) => e.type === 'radio' && e.checked)?.value ?? '';
  }, function (this: any, v: any) {
    for (const e of this) if (e.type === 'radio' && e.value === String(v)) e.checked = true;
  });
  /** form.elements.name: one control, or the list of those that share the name */
  const named = (l: any, k: string): any => {
    const hit = [...l].filter((e: any) => attrOf(e, 'id') === k || attrOf(e, 'name') === k);
    if (hit.length < 2) return hit[0];
    return K.live(RadioNodeList, () => hit);
  };
  class HTMLFormElement extends K.HTMLElement {
    get elements() {
      const st = stateOf(this);
      if (!st.elements) {
        const c = K.collection(() => controls(this), HTMLFormControlsCollection);
        st.elements = new Proxy(c, { get: (t, k) => (typeof k === 'string' && !/^\d+$/.test(k) && !(k in HTMLFormControlsCollection.prototype) ? named(t, k) : (t as any)[k]) });
      }
      return st.elements;
    }
    get length() {
      return controls(this).length;
    }
    get action() {
      const v = attrOf(this, 'action');
      return v ? K.absolute(v, this) : (this as any)[DOC].URL;
    }
    set action(v: any) {
      setAttr(this, 'action', String(v));
    }
    get method() {
      const m = (attrOf(this, 'method') || '').toLowerCase();
      return m === 'post' || m === 'dialog' ? m : 'get';
    }
    set method(v: any) {
      setAttr(this, 'method', String(v));
    }
    get enctype() {
      const m = (attrOf(this, 'enctype') || '').toLowerCase();
      return m === 'multipart/form-data' || m === 'text/plain' ? m : 'application/x-www-form-urlencoded';
    }
    set enctype(v: any) {
      setAttr(this, 'enctype', String(v));
    }
    get encoding() {
      return this.enctype;
    }
    set encoding(v: any) {
      this.enctype = v;
    }
    submit() {
      send(this, null);
    }
    requestSubmit(by?: any) {
      validateSubmitter(this, by);
      submit(this, by || null);
    }
    reset() {
      if (!fire(this, 'reset', { bubbles: true, cancelable: true })) return;
      for (const el of controls(this)) {
        const st = stateOf(el);
        st.value = st.checked = st.files = st.none = undefined;
        if (el[TAG] === 'select') for (const o of optionsOf(el)) stateOf(o).sel = undefined;
        if (el[DEF] && el[DEF].cb.formResetCallback) el.formResetCallback();
      }
      K.ver++;
    }
    checkValidity() {
      return controls(this).filter((el) => typeof el.checkValidity === 'function' && !el.checkValidity()).length === 0;
    }
    reportValidity() {
      return this.checkValidity();
    }
    [Symbol.iterator]() {
      return controls(this)[Symbol.iterator]();
    }
  }
  cls('Form', 'form', HTMLFormElement);
  reflect(HTMLFormElement, { str: 'name target rel autocomplete acceptCharset:accept-charset', bool: 'noValidate' });
  // form.email, form[0]: looked up only when nothing else on the element has that name
  Object.setPrototypeOf(HTMLFormElement.prototype, new Proxy(Object.create(K.HTMLElement.prototype), {
    get(t, k, form: any) {
      if (typeof k !== 'string' || k in t || !form || form[TAG] !== 'form') return Reflect.get(t, k, form);
      return /^\d+$/.test(k) ? controls(form)[+k] : named(controls(form), k) ?? K.select(`img[name]`, form, false).find((e: any) => attrOf(e, 'name') === k);
    },
  }));

  const isSubmit = (el: any) => (el[TAG] === 'button' && el.type === 'submit') || (el[TAG] === 'input' && (el.type === 'submit' || el.type === 'image'));
  const validateSubmitter = (form: any, by: any) => {
    if (by == null) return;
    if (!isSubmit(by)) throw new TypeError('The specified element is not a submit button.');
    if (formOf(by) !== form) throw err('NotFoundError', 'The specified element is not owned by this form element.');
  };
  /** a click on a button or an input: what it does besides telling its listeners */
  K.pressed = (el: any): any => {
    const t = el.type;
    if (isSubmit(el)) return { run: () => ((f) => f && f.isConnected && submit(f, el))(formOf(el)) };
    if (t === 'reset') return { run: () => formOf(el)?.reset() };
    if (el[TAG] === 'input' && (t === 'checkbox' || t === 'radio')) {
      const st = stateOf(el);
      const was = el.checked;
      const mixed = st.mixed;
      const others = t === 'radio' ? group(el).filter((o) => o !== el && o.checked) : [];
      return {
        before() {
          check(el, t === 'radio' ? true : !was);
          st.mixed = false;
        },
        undo() {
          stateOf(el).checked = was;
          st.mixed = mixed;
          for (const o of others) stateOf(o).checked = true;
          K.ver++;
        },
        run() {
          if (!el.isConnected || el.checked === was) return;
          fire(el, 'input', { bubbles: true, composed: true });
          fire(el, 'change', { bubbles: true });
        },
      };
    }
    return t === 'button' || el[TAG] === 'button' ? {} : null;
  };
  const invalid = (form: any): string => {
    const l = controls(form).filter((el) => typeof el.checkValidity === 'function' && candidate(el) && !validity(el)[0].valid);
    return l.length ? 'invalid ' + l.slice(0, 4).map((el) => `${attrOf(el, 'name') || attrOf(el, 'id') || el[TAG]} (${validity(el)[1]})`).join(', ') : 'a field failed validation';
  };
  const submit = (form: any, by: any) => {
    const st = stateOf(form);
    if (!form.isConnected || st.sending) return;
    st.sending = true;
    try {
      if (attrOf(form, 'novalidate') === null && !(by && attrOf(by, 'formnovalidate') !== null) && !form.checkValidity()) return void host.note('form', 'the form was not submitted: ' + invalid(form));
      if (!fire(form, 'submit', { bubbles: true, cancelable: true, submitter: by }, win.SubmitEvent)) return;
    } finally {
      st.sending = false;
    }
    send(form, by);
  };

  /** https://html.spec.whatwg.org/#form-submission-algorithm, the parts that matter without a UI */
  const send = (form: any, by: any) => {
    if (!form.isConnected) return;
    const attr = (name: string) => (by && attrOf(by, 'form' + name) !== null ? attrOf(by, 'form' + name) : attrOf(form, name)) || '';
    const method = attr('method').trim().toLowerCase();
    if (method === 'dialog') {
      const d = form.closest('dialog');
      if (d) d.close(by ? by.value : undefined);
      return;
    }
    const to = host.url(attr('action').trim() || form[DOC].URL, form[DOC].baseURI);
    if (to === undefined) return void host.note('form', 'the form has an invalid action URL');
    const url = to.split('\n')[0];
    if (/^javascript:/i.test(url)) return void (win.location.href = url);
    const target = attr('target').trim();
    if (target && !/^_(self|top|parent)$/i.test(target)) host.note('popup', 'form targets a new window; submitted in this one');
    const entries = [...new win.FormData(form, by)];
    const crlf = (v: string) => v.replace(/\r\n?|\n/g, '\r\n');
    const text = entries.map(([k, v]) => [crlf(k), crlf(typeof v === 'string' ? v : v.name)]);
    const query = String(new win.URLSearchParams(text));
    if (method !== 'post') return void host.navigate(host.urlSet(url, 'search', query).split('\n')[0], 'GET', 'form', false);
    const enctype = attr('enctype').trim().toLowerCase();
    let type = 'application/x-www-form-urlencoded';
    let body = query;
    if (enctype === 'multipart/form-data') {
      const b = '----agentsurf' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      const esc = (s: string) => s.replace(/\r?\n|\r/g, '%0D%0A').replace(/"/g, '%22');
      type = 'multipart/form-data; boundary=' + b;
      // files only come from `upload`, which this engine does not do: they are sent empty
      body = entries.map(([k, v]) => `--${b}\r\nContent-Disposition: form-data; name="${esc(k)}"` + (typeof v === 'string' ? `\r\n\r\n${v.replace(/\r?\n|\r/g, '\r\n')}\r\n` : `; filename="${esc(v.name || '')}"\r\nContent-Type: application/octet-stream\r\n\r\n\r\n`)).join('') + `--${b}--\r\n`;
    } else if (enctype === 'text/plain') {
      type = enctype;
      body = text.map(([k, v]) => `${k}=${v}\r\n`).join('');
    }
    host.navigate(url, 'POST', 'form', false, body, type);
  };

  // ───────────── FormData ─────────────
  const usv = (value: any): string => (String(value) as any).toWellFormed();
  class FormData {
    constructor(form?: any, by?: any) {
      const l: [string, any][] = [];
      Object.defineProperty(this, ST, { value: l });
      if (form === undefined) return;
      if (!form || form[TAG] !== 'form') throw new TypeError("Failed to construct 'FormData': parameter 1 is not of type 'HTMLFormElement'.");
      validateSubmitter(form, by);
      const put = (k: string, v: any) => l.push([usv(k), typeof v === 'string' ? usv(v) : v]);
      for (const el of controls(form, by)) {
        if (K.isDisabled(el) || (el[P] && el.closest('datalist'))) continue;
        const name = usv(attrOf(el, 'name') || '');
        const t = el.type;
        if (el[DEF] && el[DEF].form) {
          const v = el[ST] && el[ST].formValue;
          if (v instanceof FormData) for (const [k, x] of v as any) l.push([k, x]);
          else if (name && v !== undefined && v !== null) put(name, typeof v === 'string' || v instanceof win.Blob ? v : String(v));
          continue;
        }
        if (t === 'image' && el === by) {
          const k = name ? name + '.' : '';
          put(k + 'x', '0');
          put(k + 'y', '0');
          continue;
        }
        if (!name) continue;
        if (el[TAG] === 'select') for (const o of chosen(el)) !K.isDisabled(o) && put(name, o.value);
        else if (el[TAG] === 'button' || t === 'submit' || t === 'reset' || t === 'button') el === by && put(name, el.value);
        else if (t === 'checkbox' || t === 'radio') el.checked && put(name, el.value);
        else if (t === 'file') {
          const files = [...(el.files || [])];
          if (files.length) for (const f of files) l.push([name, f]);
          else l.push([name, new win.File([], '', { type: 'application/octet-stream' })]);
        } else if (/^(fieldset|object|output)$/.test(el[TAG])) continue;
        else {
          put(name, name === '_charset_' && t === 'hidden' ? 'UTF-8' : String(el.value));
          const dir = attrOf(el, 'dirname');
          if (dir && /^(textarea|text|search|tel|url|email|hidden)$/.test(t)) {
            let n = el;
            while (n && n.dir !== 'rtl' && n.dir !== 'ltr') n = n[P];
            put(dir, n?.dir || 'ltr');
          }
        }
      }
      fire(form, 'formdata', { bubbles: true, formData: this }, win.FormDataEvent);
    }
    append(k: any, v: any, file?: any) {
      (this as any)[ST].push([usv(k), entry(v, file)]);
    }
    set(k: any, v: any, file?: any) {
      const l = (this as any)[ST];
      k = usv(k);
      const i = l.findIndex((x: any) => x[0] === k);
      if (i < 0) return this.append(k, v, file);
      l[i] = [k, entry(v, file)];
      for (let j = l.length - 1; j > i; j--) if (l[j][0] === k) l.splice(j, 1);
    }
    get(k: any) {
      k = usv(k);
      const e = (this as any)[ST].find((x: any) => x[0] === k);
      return e ? e[1] : null;
    }
    getAll(k: any) {
      k = usv(k);
      return (this as any)[ST].filter((x: any) => x[0] === k).map((x: any) => x[1]);
    }
    has(k: any) {
      k = usv(k);
      return (this as any)[ST].some((x: any) => x[0] === k);
    }
    delete(k: any) {
      k = usv(k);
      const l = (this as any)[ST];
      for (let j = l.length - 1; j >= 0; j--) if (l[j][0] === k) l.splice(j, 1);
    }
    forEach(fn: any, self?: any) {
      for (const [k, v] of this as any) fn.call(self, v, k, this);
    }
    *entries(): Generator<any> {
      for (const e of (this as any)[ST]) yield [e[0], e[1]];
    }
    *keys(): Generator<any> {
      for (const e of (this as any)[ST]) yield e[0];
    }
    *values(): Generator<any> {
      for (const e of (this as any)[ST]) yield e[1];
    }
    [Symbol.iterator]() {
      return this.entries();
    }
  }
  const entry = (v: any, file: any) => {
    if (!(v instanceof win.Blob)) {
      if (file !== undefined) throw new TypeError('A filename requires a Blob.');
      return usv(v);
    }
    if (v instanceof win.File && file === undefined) return v;
    return new win.File([v], file === undefined ? 'blob' : usv(file), { type: v.type, lastModified: v instanceof win.File ? v.lastModified : undefined });
  };
  expose('FormData', FormData);
  void TOKEN;
  void HTML;
}
