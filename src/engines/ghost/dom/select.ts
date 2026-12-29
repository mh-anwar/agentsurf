// CSS selectors of the built-in DOM: parsed once per text, compiled to closures, matched right to
// left. See events.ts for the rules of this directory.

export function installSelectors(win: any, host: any, K: any): void {
  const { S, HTML, err, attrOf, hasClass, after } = K;
  const P = S.parent;
  const NEXT = S.next;
  const PREV = S.prev;
  const FIRST = S.first;
  const TAG = S.tag;
  const NS = S.ns;
  const ST = S.state;
  const HOST = S.host;

  type Test = (el: any, scope: any) => boolean;
  /** one selector of a list: `test` decides it, `key` files it for the style index, `spec` is its weight */
  interface Sel {
    test: Test;
    spec: number;
    key: string;
    pseudo: string;
    simple?: boolean;
  }

  const bad = (s: string) => err('SyntaxError', `'${s}' is not a valid selector.`);
  const nextEl = (n: any): any => {
    for (n = n[NEXT]; n && n.nodeType !== 1; ) n = n[NEXT];
    return n;
  };
  const prevEl = (n: any): any => {
    for (n = n[PREV]; n && n.nodeType !== 1; ) n = n[PREV];
    return n;
  };
  const parentEl = (n: any): any => (n[P] && n[P].nodeType === 1 ? n[P] : null);

  // positions among siblings, kept until the tree changes: nth-child over a long table stays linear
  let posAt = 0;
  let pos = new Map<any, Map<string, Map<any, number>>>();
  const position = (el: any, last: boolean, of: string, test: ((x: any) => boolean) | null): number => {
    if (posAt !== K.ver) {
      pos = new Map();
      posAt = K.ver;
    }
    const parent = el[P];
    if (!parent) return 1;
    const key = (last ? '-' : '+') + of;
    let m = pos.get(parent);
    if (!m) pos.set(parent, (m = new Map()));
    let l = m.get(key);
    if (!l) {
      m.set(key, (l = new Map()));
      const kids = K.kidsOf(parent).filter((n: any) => n.nodeType === 1);
      if (last) kids.reverse();
      const seen = new Map<string, number>();
      for (const k of kids) {
        if (test && !test(k)) continue;
        const t = of === 'type' ? k[NS] + ' ' + k[TAG] : '';
        const n = (seen.get(t) || 0) + 1;
        seen.set(t, n);
        l.set(k, n);
      }
    }
    return l.get(el) || 0;
  };
  const nth = (s: string): ((n: number) => boolean) => {
    s = s.trim().toLowerCase();
    if (s === 'odd') s = '2n+1';
    else if (s === 'even') s = '2n';
    const m = /^([+-]?\d*)n\s*(?:([+-])\s*(\d+))?$/.exec(s);
    if (!m) {
      const n = /^[+-]?\d+$/.test(s) ? +s : NaN;
      if (n !== n) throw bad(':nth-child(' + s + ')');
      return (x) => x === n;
    }
    const a = m[1] === '' || m[1] === '+' ? 1 : m[1] === '-' ? -1 : +m[1];
    const b = m[3] ? +(m[2] + m[3]) : 0;
    return (x) => x > 0 && (a === 0 ? x === b : (x - b) / a >= 0 && (x - b) % a === 0);
  };

  const FORM: Record<string, 1> = { input: 1, select: 1, textarea: 1, button: 1, fieldset: 1, optgroup: 1, option: 1 };
  const isDisabled = (el: any): boolean => {
    if (!FORM[el[TAG]] && !(el[S.def] && el[S.def].form)) return false;
    if (attrOf(el, 'disabled') !== null) return true;
    if (el[TAG] === 'option') return !!parentEl(el) && el[P][TAG] === 'optgroup' && attrOf(el[P], 'disabled') !== null;
    for (let n = parentEl(el), from = el; n; from = n, n = parentEl(n))
      if (n[TAG] === 'fieldset' && attrOf(n, 'disabled') !== null) {
        const legend = K.kidsOf(n).find((c: any) => c[TAG] === 'legend');
        if (legend !== from) return true;
      }
    return false;
  };
  K.isDisabled = isDisabled;
  const typeOf = (el: any) => (el[TAG] === 'input' ? el.type : '');
  const editable = (el: any): boolean => (el[TAG] === 'textarea' || (el[TAG] === 'input' && !/^(checkbox|radio|submit|button|reset|image|file|hidden|range|color)$/.test(el.type)) ? attrOf(el, 'readonly') === null && !isDisabled(el) : !!el.isContentEditable);
  const isLink = (el: any) => (el[TAG] === 'a' || el[TAG] === 'area') && attrOf(el, 'href') !== null;
  const no: Test = () => false;
  /** is `el` the element the pointer is on, or around it? */
  const under = (el: any, at: any): boolean => {
    for (let n = at; n; n = n[P] || n[HOST]) if (n === el) return true;
    return false;
  };
  const active = (el: any) => el[S.doc][ST].active;
  const SIMPLE: Record<string, Test> = {
    root: (el) => el[P] === el[S.doc],
    heading: (el) => el[NS] === HTML && /^h[1-6]$/.test(el[TAG]),
    empty: (el) => K.kidsOf(el).every((n: any) => n.nodeType !== 1 && !((n.nodeType === 3 || n.nodeType === 4) && n[S.data])),
    'first-child': (el) => !prevEl(el),
    'last-child': (el) => !nextEl(el),
    'only-child': (el) => !prevEl(el) && !nextEl(el),
    'first-of-type': (el) => position(el, false, 'type', null) === 1,
    'last-of-type': (el) => position(el, true, 'type', null) === 1,
    'only-of-type': (el) => position(el, false, 'type', null) === 1 && position(el, true, 'type', null) === 1,
    checked: (el) => (el[TAG] === 'option' ? el.selected : el[TAG] === 'input' && (el.type === 'checkbox' || el.type === 'radio') && el.checked),
    indeterminate: (el) => el[TAG] === 'input' && !!el.indeterminate,
    default: (el) => (el[TAG] === 'option' ? attrOf(el, 'selected') !== null : el[TAG] === 'input' && attrOf(el, 'checked') !== null),
    disabled: isDisabled,
    enabled: (el) => !!FORM[el[TAG]] && !isDisabled(el),
    required: (el) => /^(input|select|textarea)$/.test(el[TAG]) && attrOf(el, 'required') !== null,
    optional: (el) => /^(input|select|textarea)$/.test(el[TAG]) && attrOf(el, 'required') === null,
    'read-write': editable,
    'read-only': (el) => !editable(el),
    'placeholder-shown': (el) => /^(input|textarea)$/.test(el[TAG]) && attrOf(el, 'placeholder') !== null && !el.value,
    valid: (el) => typeof el.checkValidity === 'function' && el.validity !== undefined && el.validity.valid,
    invalid: (el) => (el[TAG] === 'form' ? [...el.elements].some((x: any) => x.willValidate && !x.validity.valid) : !!el.willValidate && !el.validity.valid),
    'user-invalid': no,
    'user-valid': no,
    'in-range': (el) => typeOf(el) === 'number' && !el.validity.rangeOverflow && !el.validity.rangeUnderflow,
    'out-of-range': (el) => typeOf(el) === 'number' && (el.validity.rangeOverflow || el.validity.rangeUnderflow),
    link: isLink,
    'any-link': isLink,
    visited: no,
    hover: (el) => under(el, K.hovered),
    active: (el) => under(el, K.pressing),
    focus: (el) => active(el) === el,
    'focus-visible': (el) => active(el) === el,
    'focus-within': (el) => {
      for (let n = active(el); n; n = n[P] || n[HOST]) if (n === el) return true;
      return false;
    },
    target: (el) => {
      const h = win.location ? win.location.hash.slice(1) : '';
      return !!h && attrOf(el, 'id') === h;
    },
    scope: (el, scope) => (scope && scope.nodeType === 1 ? el === scope : el[P] === el[S.doc]),
    defined: (el) => el[NS] !== HTML || !el[TAG].includes('-') || !!el[S.def],
    open: (el) => attrOf(el, 'open') !== null,
    'popover-open': (el) => !!(el[ST] && el[ST].popover),
    modal: (el) => !!(el[ST] && el[ST].modal),
    fullscreen: no,
    autofill: no,
    '-webkit-autofill': no,
    playing: no,
    paused: no,
    host: (el, scope) => !!scope && scope[HOST] === el,
  };
  const PSEUDO_EL = /^(before|after|first-line|first-letter|marker|placeholder|selection|backdrop|file-selector-button|cue|details-content|-webkit-|-moz-|-ms-|view-transition)/;

  const IDENT = /(?:--|-?(?:[A-Za-z_\u0080-\uffff]|\\[0-9a-fA-F]{1,6}\s?|\\[^\n]))(?:[\w\-\u0080-\uffff]|\\[0-9a-fA-F]{1,6}\s?|\\[^\n])*/y;
  const unescape = (s: string) => (s.includes('\\') ? s.replace(/\\([0-9a-fA-F]{1,6})\s?|\\(.)/g, (_, h, c) => (h ? String.fromCodePoint(parseInt(h, 16) || 0xfffd) : c)) : s);

  /** parse a selector list; `rel` allows a leading combinator (:has), `forgive` drops what it cannot read (:is) */
  const parse = (src: string, rel = false, forgive = false): (Sel & { lead?: string })[] => {
    let i = 0;
    const out: (Sel & { lead?: string })[] = [];
    const ws = () => {
      while (i < src.length && /\s/.test(src[i])) i++;
    };
    const ident = (): string => {
      IDENT.lastIndex = i;
      const m = IDENT.exec(src);
      if (!m) throw bad(src);
      i = IDENT.lastIndex;
      return unescape(m[0]);
    };
    /** what is between the brackets that open here */
    const args = (): string => {
      let depth = 1;
      const from = ++i;
      for (; i < src.length; i++) {
        const c = src[i];
        if (c === '\\') i++;
        else if (c === '"' || c === "'") {
          for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
        } else if (c === '(') depth++;
        else if (c === ')' && !--depth) return src.slice(from, i++);
      }
      return src.slice(from);
    };
    const compound = (): { tests: Test[]; spec: number; key: string; pseudo: string } | null => {
      const tests: Test[] = [];
      let spec = 0;
      let tagKey = '';
      let classKey = '';
      let idKey = '';
      let pseudo = '';
      const from = i;
      for (;;) {
        const c = src[i];
        if (c === '#') {
          i++;
          // (an id may start with a digit in a hash token, but not in a selector)
          const id = ident();
          idKey = '#' + id;
          spec += 65536;
          tests.push((el) => attrOf(el, 'id') === id);
        } else if (c === '.') {
          i++;
          const k = ident();
          classKey ||= '.' + k;
          spec += 256;
          tests.push((el) => hasClass(el, k));
        } else if (c === '[') {
          i++;
          ws();
          let name = src[i] === '*' && src[i + 1] === '|' ? ((i += 2), ident()) : ident();
          if (src[i] === '|' && src[i + 1] !== '=') {
            i++;
            name = name + ':' + ident();
          }
          ws();
          const low = name.toLowerCase();
          const get = (el: any): string | null => attrOf(el, el[NS] === HTML ? low : name);
          spec += 256;
          if (src[i] === ']') {
            i++;
            tests.push((el) => get(el) !== null);
            continue;
          }
          const m = /^([~|^$*]?=)\s*/.exec(src.slice(i, i + 40));
          if (!m) throw bad(src);
          i += m[0].length;
          let v: string;
          const q = src[i];
          if (q === '"' || q === "'") {
            const at = ++i;
            for (; i < src.length && src[i] !== q; i++) if (src[i] === '\\') i++;
            if (i >= src.length) throw bad(src);
            v = unescape(src.slice(at, i++));
          } else v = ident();
          ws();
          let fold = /^(type|rel|method|lang|dir|media|checked|disabled|selected|readonly|required|multiple|align|valign|shape|target|hreflang|http-equiv|enctype|charset|accept)$/.test(low);
          if (/[isIS]/.test(src[i] || '')) {
            fold = src[i].toLowerCase() === 'i';
            i++;
            ws();
          }
          if (src[i++] !== ']') throw bad(src);
          if (fold) v = v.toLowerCase();
          const op = m[1];
          tests.push((el) => {
            let a = get(el);
            if (a === null) return false;
            if (fold) a = a.toLowerCase();
            switch (op) {
              case '=':
                return a === v;
              case '~=':
                return !!v && !/\s/.test(v) && a.split(/\s+/).includes(v);
              case '|=':
                return a === v || a.startsWith(v + '-');
              case '^=':
                return !!v && a.startsWith(v);
              case '$=':
                return !!v && a.endsWith(v);
              default:
                return !!v && a.includes(v);
            }
          });
        } else if (c === ':') {
          i++;
          if (src[i] === ':') {
            i++;
            pseudo = ident().toLowerCase();
            const inner = src[i] === '(' ? args() : '';
            spec += 1;
            if (pseudo === 'slotted') {
              const l = parse(inner);
              tests.push((el, scope) => !!scope && !!scope[HOST] && el[P] === scope[HOST] && l.some((s) => s.test(el, scope)));
              pseudo = '';
              tagKey = '*slotted';
            } else if (pseudo === 'part') {
              tests.push(no);
              pseudo = '';
            } else if (!PSEUDO_EL.test(pseudo)) throw bad(src);
            continue;
          }
          const name = ident().toLowerCase();
          if (src[i] !== '(') {
            if (/^(before|after|first-line|first-letter)$/.test(name)) {
              pseudo = name;
              spec += 1;
              continue;
            }
            const t = SIMPLE[name];
            if (!t) {
              if (/^-(webkit|moz|ms|o)-/.test(name)) {
                tests.push(no);
                continue;
              }
              throw bad(src);
            }
            if (name === 'host') tagKey = '*host';
            if (name === 'root') tagKey ||= 'html';
            spec += 256;
            tests.push(t);
            continue;
          }
          const inner = args();
          if (name === 'not' || name === 'is' || name === 'where' || name === 'matches' || name === '-webkit-any' || name === '-moz-any') {
            const l = parse(inner, false, name !== 'not');
            if (name !== 'where') spec += Math.max(0, ...l.map((s) => s.spec));
            tests.push(name === 'not' ? (el, scope) => !l.some((s) => s.test(el, scope)) : (el, scope) => l.some((s) => s.test(el, scope)));
          } else if (name === 'heading') {
            const levels = inner.split(',').map(x => x.trim());
            if (!levels.every(x => /^[+-]?\d+$/.test(x))) throw bad(src);
            const numbers = levels.map(Number);
            spec += 256;
            tests.push((el, scope) => {
              if (!SIMPLE.heading(el, scope)) return false;
              let level = +el[TAG][1];
              for (let n = el; n; n = n[P] || n[HOST]) {
                if (n[NS] !== HTML) continue;
                const offset = parseInt(attrOf(n, 'headingoffset') || '', 10);
                if (offset > 0) level = Math.min(9, level + offset);
                if (attrOf(n, 'headingreset') !== null) break;
              }
              return numbers.includes(level);
            });
          } else if (name === 'has') {
            const l = parse(inner, true);
            spec += Math.max(0, ...l.map((s) => s.spec));
            tests.push((el) => l.some((s) => has(el, s)));
          } else if (/^nth-(last-)?(child|of-type)$/.test(name)) {
            const m = /^([\s\S]*?)\s+of\s+([\s\S]+)$/.exec(inner);
            const f = nth(m ? m[1] : inner);
            const l = m ? parse(m[2]) : null;
            const last = name.startsWith('nth-last');
            const of = name.endsWith('type') ? 'type' : m ? 'of ' + m[2] : '';
            spec += 256 + (l ? Math.max(0, ...l.map((s) => s.spec)) : 0);
            tests.push((el, scope) => f(position(el, last, of, l ? (x) => l.some((s) => s.test(x, scope)) : null)));
          } else if (name === 'host' || name === 'host-context') {
            const l = parse(inner);
            tagKey = '*host';
            spec += 256 + Math.max(0, ...l.map((s) => s.spec));
            tests.push(name === 'host' ? (el, scope) => !!scope && scope[HOST] === el && l.some((s) => s.test(el, scope)) : (el, scope) => {
              if (!scope || scope[HOST] !== el) return false;
              for (let n = el; n; n = parentEl(n)) if (l.some((s) => s.test(n, scope))) return true;
              return false;
            });
          } else if (name === 'lang') {
            const want = inner.split(',').map((x) => x.trim().replace(/^["']|["']$/g, '').toLowerCase());
            spec += 256;
            tests.push((el) => {
              for (let n = el; n; n = parentEl(n)) {
                const v = attrOf(n, 'lang');
                if (v !== null) return want.some((w) => v.toLowerCase() === w || v.toLowerCase().startsWith(w + '-'));
              }
              return false;
            });
          } else if (name === 'dir') {
            spec += 256;
            const want = inner.trim().toLowerCase();
            tests.push((el) => {
              for (let n = el; n; n = parentEl(n)) {
                const v = attrOf(n, 'dir');
                if (v) return v.toLowerCase() === want;
              }
              return want === 'ltr';
            });
          } else if (name === 'state') tests.push((el) => !!(el[ST] && el[ST].internals && el[ST].internals.states.has(inner.trim())));
          else throw bad(src);
        } else if (c === '*' || c === '|' || c === '&' || c === '\\' || c === '-' || c === '_' || (c !== undefined && /[A-Za-z\u0080-\uffff]/.test(c))) {
          if (i !== from) {
            if (c === '&') {
              i++;
              tests.push(SIMPLE.scope);
              continue;
            }
            throw bad(src);
          }
          if (c === '&') {
            i++;
            tests.push(SIMPLE.scope);
            continue;
          }
          let name = c === '*' ? ((i++), '*') : c === '|' ? '*' : ident();
          if (src[i] === '|' && src[i + 1] !== '|') {
            i++;
            name = src[i] === '*' ? ((i++), '*') : ident();
          }
          if (name !== '*') {
            const low = name.toLowerCase();
            tagKey = low;
            spec += 1;
            tests.push((el) => el[TAG] === (el[NS] === HTML ? low : name));
          }
        } else break;
      }
      if (i === from) return null;
      return { tests, spec, key: tagKey[0] === '*' ? tagKey : idKey || classKey || tagKey || '*', pseudo };
    };
    const one = (): Sel & { lead?: string } => {
      let lead = '';
      ws();
      if (rel && /[>+~]/.test(src[i] || '')) {
        lead = src[i++];
        ws();
      }
      let left: Test | null = null;
      let spec = 0;
      for (;;) {
        const c = compound();
        if (!c) throw bad(src);
        spec += c.spec;
        // A complex relative selector must reach its anchor on the left.
        // For one compound, has() already limits candidates to the right axis.
        const before: Test | null = left || (rel ? (el, scope) => el === scope : null);
        const comb = !left && rel ? lead || ' ' : combinator;
        const tests = c.tests;
        const own: Test = tests.length === 1 ? tests[0] : tests.length === 2 ? (el, s) => tests[0](el, s) && tests[1](el, s) : (el, s) => {
          for (let k = 0; k < tests.length; k++) if (!tests[k](el, s)) return false;
          return true;
        };
        const test: Test = !before
          ? own
          : comb === '>'
            ? (el, s) => own(el, s) && ((p) => !!p && before(p, s))(parentEl(el) || hostUp(el, s))
            : comb === '+'
              ? (el, s) => own(el, s) && ((p) => !!p && before(p, s))(prevEl(el))
              : comb === '~'
                ? (el, s) => {
                    if (!own(el, s)) return false;
                    for (let p = prevEl(el); p; p = prevEl(p)) if (before(p, s)) return true;
                    return false;
                  }
                : (el, s) => {
                    if (!own(el, s)) return false;
                    for (let p = parentEl(el) || hostUp(el, s); p; p = parentEl(p) || hostUp(p, s)) if (before(p, s)) return true;
                    return false;
                  };
        const at = i;
        ws();
        const ch = src[i];
        if (ch === undefined || ch === ',') return { test: !left ? own : test, spec, key: c.key, pseudo: c.pseudo, lead, simple: !left };
        if (ch === '>' || ch === '+' || ch === '~') {
          combinator = ch;
          i++;
          ws();
        } else if (i > at) combinator = ' ';
        else throw bad(src);
        left = test;
      }
    };
    /** `:host > x` and `:host x`: the step from the top of a shadow tree to its host */
    const hostUp = (el: any, scope: any): any => (scope && scope[HOST] && el[P] === scope ? scope[HOST] : null);
    let combinator = ' ';
    for (;;) {
      const from = i;
      try {
        out.push(one());
      } catch (e) {
        if (!forgive) throw e;
        // skip to the next one
        i = from;
        let depth = 0;
        for (; i < src.length && (depth || src[i] !== ','); i++) depth += src[i] === '(' || src[i] === '[' ? 1 : src[i] === ')' || src[i] === ']' ? -1 : 0;
      }
      ws();
      if (i >= src.length) break;
      if (src[i] !== ',') throw bad(src);
      i++;
    }
    return out;
  };

  const has = (el: any, s: Sel & { lead?: string }): boolean => {
    const lead = s.lead;
    if (lead === '+' || lead === '~') {
      for (let n = nextEl(el); n; n = lead === '+' && s.simple ? null : nextEl(n)) {
        if (s.test(n, el)) return true;
        if (!s.simple) for (let d = after(n, n); d; d = after(d, n)) if (d.nodeType === 1 && s.test(d, el)) return true;
      }
      return false;
    }
    if (lead === '>' && s.simple) {
      for (let n = el[FIRST]; n; n = n[NEXT]) if (n.nodeType === 1 && s.test(n, el)) return true;
    } else {
      for (let n = after(el, el); n; n = after(n, el)) if (n.nodeType === 1 && s.test(n, el)) return true;
    }
    return false;
  };

  const cache = new Map<string, Sel[]>();
  const compile = (s: string): Sel[] => {
    let l = cache.get(s);
    if (!l) {
      if (!s.trim()) throw bad(s);
      l = parse(s.trim());
      if (cache.size > 5000) cache.clear();
      cache.set(s, l);
    }
    return l;
  };
  /** compiled, or null when a browser would drop the rule */
  K.selector = (s: string): Sel[] | null => {
    try {
      return compile(s);
    } catch {
      return null;
    }
  };
  K.matches = (el: any, s: string, scope?: any): boolean => {
    for (const x of compile(s)) if (!x.pseudo && x.test(el, scope === undefined ? el : scope)) return true;
    return false;
  };
  const WORD = /^[A-Za-z_][\w-]*$/;
  /** the elements below `top` a selector picks, in document order */
  K.select = (s: string, top: any, first: boolean): any[] => {
    const out: any[] = [];
    const c = s.charCodeAt(0);
    // the shapes nearly every call has: #id, .class, tag
    if (c === 35 && WORD.test(s.slice(1))) {
      const id = s.slice(1);
      if (first && top.nodeType === 9) {
        const el = top.getElementById(id);
        return el ? [el] : out;
      }
      const doc = top.nodeType === 9 ? top : top[S.doc];
      if (first && top[S.on] && doc && !doc[ST].ids.has(id)) return out;
      for (let n = after(top, top); n; n = after(n, top))
        if (n.nodeType === 1 && attrOf(n, 'id') === id) {
          out.push(n);
          if (first) return out;
        }
      return out;
    }
    if (c === 46 && WORD.test(s.slice(1))) {
      const k = s.slice(1);
      for (let n = after(top, top); n; n = after(n, top))
        if (n.nodeType === 1 && hasClass(n, k)) {
          out.push(n);
          if (first) return out;
        }
      return out;
    }
    const l = compile(s);
    for (let n = after(top, top); n; n = after(n, top)) {
      if (n.nodeType !== 1) continue;
      for (const x of l)
        if (!x.pseudo && x.test(n, top)) {
          out.push(n);
          if (first) return out;
          break;
        }
    }
    return out;
  };
  void FIRST;
  void host;
}
