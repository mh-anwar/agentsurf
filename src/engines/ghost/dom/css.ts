// Page-realm CSSOM and style resolution without layout. See events.ts for the installer rules.
export function installCss(win: any, host: any, K: any): void {
  const { S, expose, attrOf, stateOf, err } = K;
  const words = (s: string) => s.trim().split(/\s+/);
  /** bumped when a stylesheet comes, goes or changes: the index of rules stands while it does, whatever happens to the tree */
  K.cssVer = 1;
  const changedSheets = () => {
    K.ver++;
    K.cssVer++;
  };
  const clean = (s: string) => s.replace(/"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|\/\*[\s\S]*?(?:\*\/|$)/g, (m) => (m.startsWith('/*') ? '' : m));
  // Find a delimiter outside strings, functions and attribute selectors.
  function end(s: string, i: number, stops: string): number {
    let depth = 0,
      quote = '';
    for (; i < s.length; i++) {
      const c = s[i];
      if (c === '\\') i++;
      else if (quote) {
        if (c === quote || c === '\n') quote = ''; // a line break ends a string that was never closed
      } else if (c === '"' || c === "'") quote = c;
      else if (!depth && stops.includes(c)) break;
      else if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c) && depth) depth--;
    }
    return i;
  }
  function split(s: string, delimiters = ' \t\r\n\f'): string[] {
    const parts = [];
    for (let i = 0; i < s.length; i++) {
      const j = end(s, i, delimiters),
        part = s.slice(i, j).trim();
      if (part) parts.push(part);
      i = j;
    }
    return parts;
  }
  const side = words('top right bottom left');
  const border = words('width style color');
  const groups = new Map<string, string[]>();
  function group(name: string, parts: string, prefix = name + '-') {
    groups.set(
      name,
      words(parts).map((p) => prefix + p),
    );
  }
  for (const name of ['margin', 'padding', 'inset', 'scroll-margin', 'scroll-padding'])
    groups.set(
      name,
      side.map((p) => (name === 'inset' ? p : name + '-' + p)),
    );
  for (const p of side) group('border-' + p, 'width style color');
  for (const p of border)
    groups.set(
      'border-' + p,
      side.map((s) => 'border-' + s + '-' + p),
    );
  groups.set(
    'border',
    side.flatMap((s) => groups.get('border-' + s)!),
  );
  group('border-radius', 'top-left-radius top-right-radius bottom-right-radius bottom-left-radius', 'border-');
  group('outline', 'width style color');
  group('overflow', 'x y');
  group('gap', 'row-gap column-gap', '');
  for (const p of ['content', 'items', 'self']) group('place-' + p, 'align-' + p + ' justify-' + p, '');
  group('background', 'color image repeat position size attachment origin clip');
  groups.set('font', words('font-style font-variant font-weight font-stretch font-size line-height font-family'));
  group('flex', 'grow shrink basis');
  group('flex-flow', 'direction wrap', 'flex-');
  group('list-style', 'type position image');
  group('text-decoration', 'line style color thickness');
  group('animation', 'name duration timing-function delay iteration-count direction fill-mode play-state');
  group('transition', 'property duration timing-function delay');
  const known = new Set(
    words(`
    all display visibility opacity position z-index float clear box-sizing color color-scheme cursor pointer-events
    width height min-width min-height max-width max-height aspect-ratio inline-size block-size min-inline-size max-inline-size
    min-block-size max-block-size overflow-wrap overflow-anchor overflow-clip-margin overscroll-behavior resize
    transform transform-origin transform-style translate scale rotate perspective perspective-origin backface-visibility
    clip clip-path filter backdrop-filter mask mask-image mask-size mask-position mask-repeat mix-blend-mode isolation
    object-fit object-position image-rendering content content-visibility contain contain-intrinsic-size container container-name container-type
    white-space white-space-collapse text-wrap text-wrap-mode text-overflow text-align text-align-last text-indent text-shadow text-transform
    text-rendering text-size-adjust text-underline-offset text-decoration-skip-ink letter-spacing word-spacing word-break line-break
    direction unicode-bidi writing-mode vertical-align tab-size hyphens user-select appearance touch-action accent-color caret-color
    font-display src unicode-range font-feature-settings font-variation-settings font-kerning font-optical-sizing font-size-adjust
    line-clamp box-shadow outline-offset border-collapse border-spacing border-image border-image-source background-blend-mode
    background-position-x background-position-y table-layout caption-side empty-cells order grid grid-area grid-template
    grid-template-areas grid-template-columns grid-template-rows grid-row grid-row-start grid-row-end grid-column grid-column-start
    grid-column-end grid-auto-flow grid-auto-rows grid-auto-columns grid-gap grid-row-gap grid-column-gap
    columns column-count column-width column-rule column-span break-after break-before break-inside page-break-before page-break-after
    counter-reset counter-increment quotes will-change scroll-behavior scroll-snap-type scroll-snap-align scrollbar-width scrollbar-color
    fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin
    vector-effect stop-color stop-opacity text-anchor dominant-baseline d x y cx cy r rx ry zoom
    -webkit-text-fill-color -webkit-text-stroke -webkit-text-stroke-color -webkit-text-stroke-width -webkit-line-clamp
    -webkit-box-orient -webkit-box-pack -webkit-box-align -webkit-font-smoothing -webkit-tap-highlight-color
    -webkit-mask-image -webkit-mask -webkit-overflow-scrolling -webkit-background-clip -webkit-text-size-adjust
    -webkit-appearance -webkit-user-select -webkit-transform -webkit-animation -webkit-transition -webkit-clip-path
  `),
  );
  for (const [name, parts] of groups) {
    known.add(name);
    for (const p of parts) known.add(p);
  }
  for (const k of ['margin', 'padding', 'inset', 'border'])
    for (const axis of ['block', 'inline']) {
      const name = k + '-' + axis;
      known.add(name);
      known.add(name + '-start');
      known.add(name + '-end');
    }
  const canonical = (s: string) =>
    s.startsWith('--')
      ? s
      : s
          .toLowerCase()
          .replace(/^-webkit-(?=transform$|animation$|transition$|appearance$|user-select$|clip-path$|background-clip$|text-size-adjust$)/, '');
  const wide = /^(initial|inherit|unset|revert|revert-layer)$/i;
  const valid = (p: string, v: string) => {
    if (p.startsWith('--')) return true;
    if (!known.has(p) || !v) return false;
    if (wide.test(v) || /(?:var|calc|env|min|max|clamp)\(/i.test(v)) return true;
    if (p === 'display')
      return /^(none|contents|block|inline|inline-block|flow-root|list-item|flex|inline-flex|grid|inline-grid|table|inline-table|table-(row|cell|column|caption|row-group|column-group|header-group|footer-group)|ruby|ruby-text|-webkit-(inline-)?box|(inline|block) (flow(-root)?|flex|grid|table|list-item))$/i.test(
        v,
      );
    if (p === 'position') return /^(static|relative|absolute|fixed|sticky)$/i.test(v);
    if (p === 'visibility') return /^(visible|hidden|collapse)$/i.test(v);
    if (p === 'opacity') return /^[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?%?$/i.test(v);
    if (p === 'font-size')
      return /^(?:\+?(?:\d*\.)?\d+(?:px|em|rem|%|pt|pc|in|cm|mm|ex|ch|v[wh]|vmin|vmax)|[+-]?(?:0*\.)?0+|(?:x{1,3}-)?(?:small|large)|medium|smaller|larger|math)$/i.test(
        v,
      );
    return !/!\s*important$/i.test(v);
  };
  const lineStyle = /^(none|hidden|dotted|dashed|solid|double|groove|ridge|inset|outset|auto|wavy)$/;
  function expand(p: string, v: string): string[] {
    const parts = groups.get(p)!;
    if (wide.test(v) || v.includes('var(')) return parts.map(() => v);
    const a = split(v);
    if (p === 'border' || p === 'outline' || /^border-(top|right|bottom|left)$/.test(p)) {
      let width = 'medium',
        style = 'none',
        color = 'currentcolor';
      for (const x of a) {
        if (lineStyle.test(x)) style = x;
        else if (/^(thin|medium|thick|[.\d]|calc\()/.test(x)) width = x;
        else color = x;
      }
      return parts.map((_, i) => [width, style, color][i % 3]);
    }
    if (p === 'font') {
      const m = /(?:^|\s)((?:[.\d]+(?:[a-z]+|%)|0|[\w-]*small|[\w-]*large|medium|smaller|larger|calc\([^)]*\)))(?:\s*\/\s*([^\s]+))?\s+(.+)$/i.exec(v);
      if (!m) return [];
      const pre = words(v.slice(0, m.index));
      return [
        pre.find((x) => /^(italic|oblique)$/.test(x)) || 'normal',
        pre.includes('small-caps') ? 'small-caps' : 'normal',
        pre.find((x) => /^(bold(er)?|lighter|\d+)$/.test(x)) || 'normal',
        pre.find((x) => /condensed|expanded/.test(x)) || 'normal',
        m[1],
        m[2] || 'normal',
        m[3],
      ];
    }
    if (p === 'background') {
      const out = ['transparent', 'none', 'repeat', '0% 0%', 'auto', 'scroll', 'padding-box', 'border-box'];
      const pos: string[] = [],
        size: string[] = [];
      let slash = false,
        box = false;
      for (const token of a) {
        if (/^(url|[\w-]*gradient|image-set)\(|^none$/.test(token)) out[1] = token;
        else if (/^(repeat|no-repeat|round|space)/.test(token)) out[2] = token;
        else if (/^(scroll|fixed|local)$/.test(token)) out[5] = token;
        else if (/-box$/.test(token)) {
          if (!box) out[6] = token;
          out[7] = token;
          box = true;
        } else if (/^(left|right|top|bottom|center|auto|cover|contain|calc\(|[-.\d/])/.test(token)) {
          const [x, y] = token.split('/');
          if (x) (slash ? size : pos).push(x);
          if (y !== undefined) {
            slash = true;
            if (y) size.push(y);
          }
        } else out[0] = token;
      }
      if (pos.length) out[3] = pos.join(' ');
      if (size.length) out[4] = size.join(' ');
      return out;
    }
    if (p === 'flex') {
      if (v === 'none') return ['0', '0', 'auto'];
      const nums = a.filter((x) => /^[.\d]+$/.test(x));
      return [nums[0] || '1', nums[1] || '1', a[nums.length] || '0%'];
    }
    if (p === 'flex-flow') return [a.find((x) => /^(row|column)/.test(x)) || 'row', a.find((x) => /wrap/.test(x)) || 'nowrap'];
    if (p === 'animation' || p === 'transition') {
      const rows = split(v, ',').map((item) => {
        const row = p === 'animation' ? ['none', '0s', 'ease', '0s', '1', 'normal', 'none', 'running'] : ['all', '0s', 'ease', '0s'];
        let time = 0;
        for (const x of split(item)) {
          if (/^-?[.\d]+m?s$/.test(x)) row[time++ ? 3 : 1] = x;
          else if (/^(ease|linear|steps?[-(]|cubic-bezier)/.test(x)) row[2] = x;
          else if (p === 'animation' && /^(infinite|[.\d]+)$/.test(x)) row[4] = x;
          else if (/^(alternate|reverse|normal)/.test(x)) row[5] = x;
          else if (/^(forwards|backwards|both)$/.test(x)) row[6] = x;
          else if (/^(paused|running)$/.test(x)) row[7] = x;
          else row[0] = x;
        }
        return row;
      });
      return parts.map((_, i) => rows.map((r) => r[i]).join(', '));
    }
    if (p === 'list-style')
      return [
        a.find((x) => !/^(inside|outside|url\()/.test(x)) || 'disc',
        a.includes('inside') ? 'inside' : 'outside',
        a.find((x) => x.startsWith('url(')) || 'none',
      ];
    if (p === 'text-decoration') {
      const out = ['', 'solid', 'currentcolor', 'auto'];
      for (const x of a) {
        if (/^(none|underline|overline|line-through|blink)$/.test(x)) out[0] = (out[0] + ' ' + x).trim();
        else if (lineStyle.test(x)) out[1] = x;
        else if (/^(auto|from-font|[.\d])/.test(x)) out[3] = x;
        else out[2] = x;
      }
      out[0] ||= 'none';
      return out;
    }
    return parts.map((_, i) => a[i] || (i === 3 && a[1]) || a[0]);
  }
  function combine(p: string, a: string[]): string {
    if (a.some((x) => !x)) return '';
    if (a.every((x) => x === a[0])) return a[0];
    if (p === 'border') return a.every((x, i) => x === a[i % 3]) ? a.slice(0, 3).join(' ') : '';
    if (p === 'font') return [...a.slice(0, 4).filter((x) => x !== 'normal'), a[4] + (a[5] === 'normal' ? '' : ' / ' + a[5]), a[6]].join(' ');
    if (p === 'background') return [a[1], a[3], '/', a[4], a[2], a[5], a[6], a[7], a[0]].join(' ');
    if (a.length === 4 && !['transition', 'text-decoration'].includes(p) && a[3] === a[1]) {
      a.pop();
      if (a[2] === a[0]) a.pop();
    }
    return a.join(' ');
  }
  type Entry = { value: string; important: boolean; from: string; source: string };
  type Decls = Map<string, Entry>;
  function put(d: Decls, p: string, v: string, important: boolean, parsing = false) {
    if (!valid(p, v)) return;
    if (p === 'all' && wide.test(v)) {
      for (const [name, old] of d)
        if (!name.startsWith('--') && name !== 'direction' && name !== 'unicode-bidi' && (!parsing || important || !old.important)) d.delete(name);
    }
    if (parsing && !important && d.get('all')?.important && !p.startsWith('--') && p !== 'direction' && p !== 'unicode-bidi') return;
    const names = groups.get(p) || [p],
      vals = groups.has(p) ? expand(p, v) : [v];
    names.forEach((name, i) => {
      if (vals[i] && (!parsing || important || !d.get(name)?.important)) d.set(name, { value: vals[i], important, from: p, source: v });
    });
  }
  function declarations(text: string): Decls {
    const d: Decls = new Map();
    for (const line of split(clean(text), ';')) {
      const i = line.indexOf(':');
      if (i < 1) continue;
      const v = line.slice(i + 1).trim(),
        value = v.replace(/!\s*important\s*$/i, '').trim();
      put(d, canonical(line.slice(0, i).trim()), value, value !== v, true);
    }
    return d;
  }
  const data = Symbol(),
    rules = Symbol(),
    source = Symbol();
  function declarationText(d: Decls) {
    const out: string[] = [];
    for (const [name, e] of d) {
      const parts = groups.get(e.from);
      const whole = parts?.every((k) => d.get(k)?.from === e.from && d.get(k)?.source === e.source && d.get(k)?.important === e.important);
      if (!whole || name === parts![0]) out.push((whole ? e.from : name) + ': ' + (whole ? e.source : e.value) + (e.important ? ' !important' : '') + ';');
    }
    return out.join(' ');
  }
  function writable(s: CSSStyleDeclaration) {
    if (s[data].computed) throw err('NoModificationAllowedError', 'Computed style is read-only');
    return read(s);
  }
  function read(s: CSSStyleDeclaration): Decls {
    const t = s[data];
    if (t.el) {
      const raw = attrOf(t.el, 'style') || '';
      if (t.raw !== raw) {
        t.raw = raw;
        t.d = null;
      }
    }
    return (t.d ||= declarations(t.raw));
  }
  function sync(s: CSSStyleDeclaration) {
    const t = s[data];
    if (!t.el) {
      K.ver++;
      return;
    }
    const state = stateOf(t.el);
    state.writing = true;
    try {
      K.setAttr(t.el, 'style', (t.raw = declarationText(t.d)));
    } finally {
      state.writing = false;
    }
  }
  class CSSStyleDeclaration {
    [data]: any;
    constructor(raw = '', el?: any, rule?: any, computed?: any) {
      this[data] = { raw, el, rule, computed };
    }
    get parentRule() {
      return this[data].rule || null;
    }
    get length() {
      return this[data].computed ? properties.length : read(this).size;
    }
    item(i: number) {
      return (this[data].computed ? properties : [...read(this).keys()])[i] || '';
    }
    *[Symbol.iterator]() {
      yield* this[data].computed ? properties : read(this).keys();
    }
    get cssText() {
      return this[data].computed ? '' : declarationText(read(this));
    }
    set cssText(v: string) {
      writable(this);
      this[data].d = declarations(String(v));
      sync(this);
    }
    getPropertyValue(key: string): string {
      const p = canonical(String(key)),
        t = this[data];
      if (t.computed) return computedValue(t.computed, p);
      const d = read(this),
        parts = groups.get(p);
      if (!parts) return d.get(p)?.value || '';
      const first = d.get(parts[0]);
      if (!first || !parts.every((k) => d.get(k)?.important === first.important)) return '';
      if (first.from === p && parts.every((k) => d.get(k)?.from === p && d.get(k)?.source === first.source)) return first.source;
      return combine(
        p,
        parts.map((k) => d.get(k)!.value),
      );
    }
    getPropertyPriority(key: string) {
      const p = canonical(String(key));
      return !this[data].computed && (groups.get(p) || [p]).every((k) => read(this).get(k)?.important) ? 'important' : '';
    }
    removeProperty(key: string) {
      const d = writable(this),
        p = canonical(String(key)),
        old = this.getPropertyValue(p);
      for (const k of groups.get(p) || [p]) d.delete(k);
      sync(this);
      return old;
    }
    setProperty(key: string, value: any, priority = '') {
      const d = writable(this),
        p = canonical(String(key)),
        v = String(value ?? '').trim();
      if (!v) {
        this.removeProperty(p);
        return;
      }
      if ((priority && !/^important$/i.test(priority)) || !valid(p, v)) return;
      put(d, p, v, !!priority);
      sync(this);
    }
  }
  expose('CSSStyleDeclaration', CSSStyleDeclaration);
  const properties = [...known].filter((p) => !groups.has(p)).sort();
  const proto = CSSStyleDeclaration.prototype;
  for (const name of known) {
    const p = canonical(name),
      camel = name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const keys = [name, camel];
    if (name.startsWith('-webkit-')) keys.push('w' + camel.slice(1));
    if (p === 'float') keys.push('cssFloat');
    for (const key of new Set(keys))
      Object.defineProperty(proto, key, {
        configurable: true,
        enumerable: true,
        get(this: CSSStyleDeclaration) {
          const t = this[data];
          return t.computed ? computedValue(t.computed, p) : this.getPropertyValue(p);
        },
        set(this: CSSStyleDeclaration, v) {
          this.setProperty(p, v);
        },
      });
  }
  for (let i = 0; i < known.size; i++)
    Object.defineProperty(proto, i, {
      configurable: true,
      get(this: CSSStyleDeclaration) {
        return this.item(i) || undefined;
      },
    });
  const inline = new WeakMap<object, CSSStyleDeclaration>();
  K.inlineStyle = (el: any) => {
    const st = stateOf(el);
    if (!st.style) {
      st.style = inline.get(el) || new CSSStyleDeclaration('', el);
      inline.set(el, st.style);
    }
    return st.style;
  };

  // CSSOM. Keep rule arrays separate from their live, read-only list views.
  class List {
    item(i: number) {
      return (this as any)[S.lists]()[i] ?? null;
    }
    [Symbol.iterator]() {
      return (this as any)[S.lists]()[Symbol.iterator]();
    }
  }
  class StyleSheetList extends List {}
  class CSSRuleList extends List {}
  class MediaList extends List {
    get mediaText() {
      return [...this].join(', ');
    }
    set mediaText(v: string) {
      const a = (this as any)[S.lists]();
      a.splice(0, a.length, ...split(String(v), ','));
      changedSheets();
    }
    appendMedium(v: string) {
      if (![...this].includes(v)) this.mediaText = [...this, v].join(',');
    }
    deleteMedium(v: string) {
      this.mediaText = [...this].filter((x) => x !== v).join(',');
    }
    toString() {
      return this.mediaText;
    }
  }
  function media(text: string): MediaList {
    const a = split(text, ',');
    return K.live(MediaList, () => a);
  }
  // There is no layout to measure a container by. Most are as wide as the page, so a size query is asked of the window.
  const matchesContainer = (s: string) => !/\b(?:style|scroll-state)\(/i.test(s) && matchesMedia(s.replace(/\binline-size\b/g, 'width').replace(/\bblock-size\b/g, 'height'));
  const matchesMedia = (s: string) => !s || s === 'all' || (win.matchMedia ? win.matchMedia(s).matches : !/^print\b/.test(s));
  function supports(condition: string, value?: string): boolean {
    if (value !== undefined) return valid(canonical(String(condition)), String(value).trim());
    const c = String(condition).trim();
    if (/^not\s/i.test(c)) return !supports(c.slice(4));
    const tokens = split(c);
    for (const op of ['or', 'and']) {
      const i = tokens.indexOf(op);
      if (i > 0) {
        const left = supports(tokens.slice(0, i).join(' ')),
          right = tokens.slice(i + 1).join(' ');
        return op === 'or' ? left || supports(right) : left && supports(right);
      }
    }
    if (c[0] === '(' && end(c, 1, ')') === c.length - 1) return supports(c.slice(1, -1));
    if (c.startsWith('selector(')) return !!K.selector(c.slice(9, -1));
    const i = c.indexOf(':');
    return i > 0 && supports(c.slice(0, i).trim(), c.slice(i + 1));
  }
  win.CSS = {
    supports,
    escape(value: any) {
      const s = String(value);
      if (s === '-') return '\\-';
      return s.replace(/[\s\S]/g, (c, i) => {
        const n = c.charCodeAt(0);
        if (!n) return '\ufffd';
        if (n < 32 || n === 127 || (/\d/.test(c) && (!i || (i === 1 && s[0] === '-')))) return '\\' + n.toString(16) + ' ';
        return n >= 128 || /[\w-]/.test(c) ? c : '\\' + c;
      });
    },
  };
  class CSSRule {
    type = 0;
    parentRule: any = null;
    parentStyleSheet: any = null;
    get cssText(): string {
      return '';
    }
  }
  for (const [name, n] of Object.entries({
    STYLE_RULE: 1,
    IMPORT_RULE: 3,
    MEDIA_RULE: 4,
    FONT_FACE_RULE: 5,
    KEYFRAMES_RULE: 7,
    KEYFRAME_RULE: 8,
    SUPPORTS_RULE: 12,
  })) {
    for (const o of [CSSRule, CSSRule.prototype]) Object.defineProperty(o, name, { value: n });
  }
  class CSSGroupingRule extends CSSRule {
    [rules]: CSSRule[] = [];
    get cssRules() {
      return ruleList(this);
    }
    insertRule(text: string, index = 0) {
      return insertRule(this, text, index);
    }
    deleteRule(i: number) {
      removeRule(this, i);
    }
    get cssText() {
      return this[rules].map((r) => r.cssText).join(' ');
    }
  }
  const lists = new WeakMap<object, any>();
  function ruleList(o: any) {
    if (!lists.has(o))
      lists.set(
        o,
        K.live(CSSRuleList, () => o[rules]),
      );
    return lists.get(o);
  }
  function insertRule(o: any, text: string, i: number) {
    i = i >>> 0;
    if (i && i > o[rules].length) throw err('IndexSizeError', 'Rule index out of bounds');
    const a = parseRules(clean(String(text)), o);
    if (a.length !== 1 || (a[0] instanceof CSSStyleRule && o instanceof CSSStyleSheet && !K.selector(a[0].selectorText)))
      throw err('SyntaxError', 'Expected one CSS rule');
    if (!i && o instanceof CSSStyleSheet) o[front].push(a[0]);
    else if (i === o[rules].length) o[rules].push(a[0]);
    else o[rules].splice(i, 0, a[0]);
    changedSheets();
    return i;
  }
  function removeRule(o: any, i: number) {
    i = i >>> 0;
    if (i >= o[rules].length) throw err('IndexSizeError', 'Rule index out of bounds');
    const [removed] = o[rules].splice(i, 1);
    removed.parentRule = removed.parentStyleSheet = null;
    changedSheets();
  }
  class CSSStyleRule extends CSSGroupingRule {
    type = 1;
    [source]: string;
    [data]: string | CSSStyleDeclaration;
    constructor(selector = '', text = '') {
      super();
      this[source] = selector;
      this[data] = text;
    }
    get selectorText() {
      return this[source];
    }
    set selectorText(s: string) {
      if (K.selector(String(s))) {
        this[source] = String(s);
        changedSheets();
      }
    }
    get style(): CSSStyleDeclaration {
      return typeof this[data] === 'string' ? (this[data] = new CSSStyleDeclaration(this[data], null, this)) : this[data];
    }
    set style(v: any) {
      this.style.cssText = v;
    }
    get cssText() {
      return this.selectorText + ' { ' + this.style.cssText + (this[rules].length ? ' ' + super.cssText : '') + ' }';
    }
  }
  class CSSFontFaceRule extends CSSRule {
    type = 5;
    [data] = new CSSStyleDeclaration('', null, this);
    get style() {
      return this[data];
    }
    set style(v: any) {
      this.style.cssText = v;
    }
    get cssText() {
      return '@font-face { ' + this.style.cssText + ' }';
    }
  }
  class CSSKeyframeRule extends CSSFontFaceRule {
    type = 8;
    keyText = '';
    get cssText() {
      return this.keyText + ' { ' + this.style.cssText + ' }';
    }
  }
  class CSSConditionRule extends CSSGroupingRule {
    [source] = '';
    get conditionText() {
      return this[source];
    }
    set conditionText(s: string) {
      this[source] = String(s);
      changedSheets();
    }
  }
  class CSSMediaRule extends CSSConditionRule {
    type = 4;
    media = media('');
    get conditionText() {
      return this.media.mediaText;
    }
    set conditionText(s: string) {
      this.media.mediaText = s;
    }
    get cssText() {
      return '@media ' + this.conditionText + ' { ' + super.cssText + ' }';
    }
  }
  class CSSSupportsRule extends CSSConditionRule {
    type = 12;
    get cssText() {
      return '@supports ' + this.conditionText + ' { ' + super.cssText + ' }';
    }
  }
  class CSSContainerRule extends CSSConditionRule {
    get containerName() {
      return this.conditionText.split('(')[0].trim();
    }
    get containerQuery() {
      return this.conditionText.slice(this.containerName.length).trim();
    }
    get cssText() {
      return '@container ' + this.conditionText + ' { ' + super.cssText + ' }';
    }
  }
  class CSSScopeRule extends CSSGroupingRule {
    start: string | null = null;
    end: string | null = null;
    get cssText() {
      return '@scope' + (this.start === null ? '' : ' (' + this.start + ')') + (this.end === null ? '' : ' to (' + this.end + ')') + ' { ' + super.cssText + ' }';
    }
  }
  class CSSLayerBlockRule extends CSSGroupingRule {
    name = '';
    get cssText() {
      return '@layer ' + this.name + ' { ' + super.cssText + ' }';
    }
  }
  class CSSLayerStatementRule extends CSSRule {
    nameList: string[] = [];
    get cssText() {
      return '@layer ' + this.nameList.join(', ') + ';';
    }
  }
  class CSSKeyframesRule extends CSSGroupingRule {
    type = 7;
    name = '';
    get cssText() {
      return '@keyframes ' + this.name + ' { ' + super.cssText + ' }';
    }
    appendRule(s: string) {
      this.insertRule(s, this[rules].length);
    }
    findRule(key: string) {
      return this[rules].findLast((r: any) => r.keyText === key) || null;
    }
    deleteRule(key: any) {
      const r = this.findRule(key);
      if (r) removeRule(this, this[rules].indexOf(r));
    }
  }
  class CSSPropertyRule extends CSSRule {
    name = '';
    syntax = '*';
    inherits = false;
    initialValue: string | null = null;
    get cssText() {
      return (
        '@property ' +
        this.name +
        ' { syntax: "' +
        this.syntax +
        '"; inherits: ' +
        this.inherits +
        ';' +
        (this.initialValue ? ' initial-value: ' + this.initialValue + ';' : '') +
        ' }'
      );
    }
  }
  class CSSImportRule extends CSSRule {
    type = 3;
    href = '';
    media = media('');
    styleSheet: any = null;
    layerName: string | null = null;
    supportsText: string | null = null;
    get cssText() {
      return '@import url("' + this.href + '")' + (this.layerName === null ? '' : this.layerName ? ' layer(' + this.layerName + ')' : ' layer') + (this.supportsText === null ? '' : ' supports(' + this.supportsText + ')') + (this.media.mediaText ? ' ' + this.media.mediaText : '') + ';';
    }
  }
  class StyleSheet {
    ownerNode: any = null;
    parentStyleSheet: any = null;
    href: string | null = null;
    title: string | null = null;
    type = 'text/css';
    [data] = false;
    [source] = media('');
    get disabled() {
      return this[data];
    }
    set disabled(v: boolean) {
      this[data] = !!v;
      changedSheets();
    }
    get media() {
      return this[source];
    }
    set media(v: any) {
      this[source].mediaText = String(v);
    }
  }
  // CSS-in-JS inserts at either end. Buffer prepends in reverse order so even
  // repeated insertRule(text) calls need no shifting until the list is read.
  const front = Symbol(),
    back = Symbol();
  class CSSStyleSheet extends StyleSheet {
    [front]: CSSRule[] = [];
    [back]: CSSRule[] = [];
    get [rules](): CSSRule[] {
      if (this[front].length) this[rules] = this[front].reverse().concat(this[back]);
      return this[back];
    }
    set [rules](v: CSSRule[]) {
      this[front] = [];
      this[back] = v;
    }
    ownerRule: any = null;
    constructor(options: any = {}) {
      super();
      if (options.media) this[source] = media(String(options.media));
      if (options.disabled) this[data] = true;
    }
    get cssRules() {
      return ruleList(this);
    }
    get rules() {
      return this.cssRules;
    }
    insertRule(text: string, index = 0) {
      return insertRule(this, text, index);
    }
    deleteRule(index: number) {
      removeRule(this, index);
    }
    removeRule(index = 0) {
      this.deleteRule(index);
    }
    addRule(selector: string, style = '', index = this[rules].length) {
      this.insertRule(selector + ' { ' + style + ' }', index);
      return -1;
    }
    replaceSync(text: string) {
      this[rules] = parseRules(clean(String(text)), this);
      changedSheets();
    }
    async replace(text: string) {
      this.replaceSync(text);
      return this;
    }
  }
  for (const [name, C] of Object.entries({
    StyleSheetList,
    CSSRuleList,
    MediaList,
    CSSRule,
    CSSGroupingRule,
    CSSStyleRule,
    CSSFontFaceRule,
    CSSKeyframeRule,
    CSSConditionRule,
    CSSMediaRule,
    CSSSupportsRule,
    CSSContainerRule,
    CSSScopeRule,
    CSSLayerBlockRule,
    CSSLayerStatementRule,
    CSSKeyframesRule,
    CSSPropertyRule,
    CSSImportRule,
    StyleSheet,
    CSSStyleSheet,
  }))
    expose(name, C);

  function importRule(pre: string, sheet: any): CSSImportRule | null {
    const m = /^(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]*))\s*\)|"([^"]*)"|'([^']*)')\s*(.*)$/is.exec(pre);
    if (!m) return null;
    const r = new CSSImportRule(),
      href = m[1] || m[2] || m[3] || m[4] || m[5] || '';
    const base = sheet.href || sheet.ownerNode?.baseURI || win.document?.baseURI || 'about:blank';
    r.href = host.url(href, String(base))?.split('\n')[0] || href;
    const layer = /^layer(?:\(([^)]*)\))?\s*/.exec(m[6]);
    if (layer) r.layerName = layer[1] || '';
    let rest = m[6].slice(layer?.[0].length || 0);
    if (/^supports\(/i.test(rest)) {
      const close = end(rest, 9, ')');
      r.supportsText = rest.slice(9, close).trim();
      rest = rest.slice(close + 1).trim();
      if (!supports(/^\(|^not\b|^selector\(/i.test(r.supportsText) ? r.supportsText : '(' + r.supportsText + ')')) return r;
    }
    r.media = media(rest);
    if (!matchesMedia(r.media.mediaText) || !host.load || !r.href) return r;
    let depth = 0;
    for (let a = sheet; a; a = a.parentStyleSheet) if (a.href === r.href || ++depth > 32) return r;
    const child = new CSSStyleSheet();
    child.parentStyleSheet = sheet;
    child.ownerRule = r;
    child.href = r.href;
    r.styleSheet = child;
    host.load('style', r.href, (error: any, text: string, url: string) => {
      if (error) return;
      child.href = url || r.href;
      child.replaceSync(text);
    });
    return r;
  }
  // A style block can interleave declarations with nested selector and at-rule blocks.
  function parseRules(s: string, parent: any, depth = 0): CSSRule[] {
    if (depth > 64) return [];
    const sheet = parent instanceof CSSStyleSheet ? parent : parent.parentStyleSheet;
    const result: CSSRule[] = [];
    let decl = '';
    for (let i = 0; i < s.length; ) {
      const j = end(s, i, ';{'),
        head = s.slice(i, j).trim(),
        block = s[j] === '{';
      const stop = block ? end(s, j + 1, '}') : j,
        body = block ? s.slice(j + 1, stop) : '';
      i = stop + 1;
      if (!head) continue;
      let r: any;
      if (head[0] === '@') {
        const m = /^@([\w-]+)\s*(.*)$/s.exec(head);
        if (!m) continue;
        const pre = m[2];
        switch (m[1].toLowerCase()) {
          case 'import':
            if (!block) r = importRule(pre, sheet);
            break;
          case 'layer':
            if (block) {
              r = new CSSLayerBlockRule();
              r.name = pre;
            } else {
              r = new CSSLayerStatementRule();
              r.nameList = split(pre, ',');
            }
            break;
          case 'scope': {
            r = new CSSScopeRule();
            let from = pre.trim();
            if (from[0] === '(') {
              const close = end(from, 1, ')');
              r.start = from.slice(1, close).trim();
              from = from.slice(close + 1).trim();
            }
            const to = /^to\s*\(/i.exec(from);
            if (to) r.end = from.slice(to[0].length, end(from, to[0].length, ')')).trim();
            break;
          }
          case 'media':
            r = new CSSMediaRule();
            r.media = media(pre);
            break;
          case 'supports':
            r = new CSSSupportsRule();
            r[source] = pre;
            break;
          case 'container':
            r = new CSSContainerRule();
            r[source] = pre;
            break;
          case 'keyframes':
          case '-webkit-keyframes':
            r = new CSSKeyframesRule();
            r.name = pre;
            break;
          case 'font-face':
            r = new CSSFontFaceRule();
            r.style[data].raw = body;
            break;
          case 'property':
            r = new CSSPropertyRule();
            r.name = pre;
            for (const line of split(body, ';')) {
              const k = line.indexOf(':'),
                v = line.slice(k + 1).trim();
              switch (line.slice(0, k).trim()) {
                case 'inherits':
                  r.inherits = v === 'true';
                  break;
                case 'initial-value':
                  r.initialValue = v;
                  break;
                case 'syntax':
                  r.syntax = v.replace(/^['"]|['"]$/g, '');
                  break;
              }
            }
        }
      } else if (!block) decl += head + ';';
      else if (parent instanceof CSSKeyframesRule) {
        r = new CSSKeyframeRule();
        r.keyText = head;
        r.style[data].raw = body;
      } else r = new CSSStyleRule(head, body);
      if (!r) continue;
      r.parentRule = parent === sheet ? null : parent;
      r.parentStyleSheet = sheet;
      if (r instanceof CSSGroupingRule && (!(r instanceof CSSStyleRule) || body.includes('{'))) r[rules] = parseRules(body, r, depth + 1);
      result.push(r);
    }
    if (parent instanceof CSSStyleRule && depth) parent[data] = decl;
    else if (decl && parent instanceof CSSConditionRule) {
      const nested = new CSSStyleRule('&', decl);
      nested.parentRule = parent;
      nested.parentStyleSheet = sheet;
      result.unshift(nested);
    }
    return result;
  }
  function attach(el: any, text: string, url: string | null) {
    const st = stateOf(el),
      sheet = new CSSStyleSheet();
    st.cssSheet = sheet;
    st.cssText = text;
    sheet.href = url;
    sheet.ownerNode = el;
    sheet.title = attrOf(el, 'title') || null;
    sheet[source] = media((st.cssMedia = attrOf(el, 'media') || ''));
    sheet[rules] = parseRules(clean(text), sheet);
    return sheet;
  }
  K.linkSheet = (el: any, css: string, url: string) => {
    changedSheets();
    return attach(el, css, url);
  };
  for (const t of ['style', 'link']) K.inserted[t] = K.removed[t] = changedSheets;
  K.sheetOf = (el: any) => {
    const st = stateOf(el);
    if (el[S.tag] === 'style') {
      if (!el[S.on] || !/^(text\/css)?$/i.test(attrOf(el, 'type') || '')) return null;
      const text = el.textContent;
      if (text !== st.cssText) return attach(el, text, null);
    }
    const m = attrOf(el, 'media') || '';
    if (st.cssSheet && st.cssMedia !== m) st.cssSheet[source] = media((st.cssMedia = m));
    return st.cssSheet || null;
  };
  function sheets(root: any) {
    const a: CSSStyleSheet[] = [];
    for (let n = K.after(root, root); n; n = K.after(n, root)) {
      if (n[S.tag] !== 'style' && n[S.tag] !== 'link') continue;
      const s = K.sheetOf(n);
      if (s) a.push(s);
    }
    return a;
  }
  K.sheetList = (root: any) => (stateOf(root).cssList ||= K.live(StyleSheetList, () => sheets(root)));

  // One selector index per document/shadow root. Only a matching rule needs its declarations parsed.
  type Candidate = { sel: any; rule: CSSStyleRule; layer: number; order: number; slot?: any; cross: boolean; scope?: Scope };
  /** @scope (start) to (end): the rule reaches what is inside a start and not inside an end below it */
  type Scope = { text: string; start: any[] | null; end: any[] | null; owner: any; up?: Scope };
  type Index = { ver: number; by: Map<string, Candidate[]>; props: Map<string, CSSPropertyRule> };
  const indices = new WeakMap<object, Index>();
  const unlayered = Number.MAX_SAFE_INTEGER;
  function index(root: any): Index {
    const old = indices.get(root);
    if (old && old.ver === K.cssVer) return old;
    const by = new Map<string, Candidate[]>(),
      layers = new Map<string, number>(),
      props = new Map<string, CSSPropertyRule>();
    let order = 0;
    function layer(name: string) {
      if (!layers.has(name)) layers.set(name, layers.size + 1);
      return layers.get(name)!;
    }
    function walk(list: CSSRule[], outer = '', path = '', depth = 0, scope?: Scope) {
      if (depth > 64) return;
      for (const rule of list) {
        if (rule instanceof CSSStyleRule) {
          let text = rule.selectorText;
          if (scope && !outer) {
            const top = scope.start ? ':is(' + scope.text + ')' : ':scope';
            text = split(text, ',').map((s) => (/^[>+~]/.test(s) ? top + ' ' + s : s).replace(/:scope\b|&/g, () => top)).join(', ');
          }
          if (outer) {
            const parent = ':is(' + outer + ')';
            if (text.length + parent.length * (text.split('&').length + split(text, ',').length) > 65536) continue;
            text = split(text, ',')
              .map((s) => (s.includes('&') ? s.replaceAll('&', () => parent) : parent + ' ' + s))
              .join(', ');
          }
          // A selector before ::slotted matches the slot, its argument matches the light child.
          const slot = /^(.+?)::slotted\((.*)\)$/.exec(text);
          const slotTest = slot && K.selector(slot[1]);
          const selectors = K.selector(slot ? '::slotted(' + slot[2] + ')' : text);
          if (!selectors || (slot && !slotTest)) continue;
          for (const sel of selectors) {
            let a = by.get(sel.key);
            if (!a) by.set(sel.key, (a = []));
            a.push({ sel, rule, order: order++, layer: path ? layer(path) : unlayered, slot: slotTest, cross: /:host\b|::slotted\(/.test(text), scope });
          }
          if (rule[rules].length) walk(rule[rules], text, path, depth + 1, scope);
        } else if (rule instanceof CSSLayerStatementRule) {
          for (const name of rule.nameList) layer(path + '.' + name);
        } else if (rule instanceof CSSLayerBlockRule) {
          const name = path + '.' + (rule.name || '#' + layers.size);
          layer(name);
          walk(rule[rules], outer, name, depth + 1, scope);
        } else if (rule instanceof CSSImportRule && rule.styleSheet && !rule.styleSheet.disabled && matchesMedia(rule.media.mediaText)) {
          const name = rule.layerName === null ? path : path + '.' + (rule.layerName || '#' + layers.size);
          walk(rule.styleSheet[rules], outer, name, depth + 1, scope);
        } else if (rule instanceof CSSScopeRule) {
          const start = rule.start === null ? null : K.selector(rule.start);
          const stop = rule.end === null ? null : K.selector(rule.end.replace(/:scope\b|&/g, () => (rule.start ? ':is(' + rule.start + ')' : ':scope')));
          if ((rule.start !== null && !start) || (rule.end !== null && !stop)) continue;
          walk(rule[rules], outer, path, depth + 1, { text: rule.start || '', start, end: stop, owner: rule.parentStyleSheet?.ownerNode?.parentElement, up: scope });
        } else if (rule instanceof CSSPropertyRule) props.set(rule.name, rule);
        else if ((rule instanceof CSSContainerRule && matchesContainer(rule.containerQuery)) || (rule instanceof CSSMediaRule && matchesMedia(rule.conditionText)) || (rule instanceof CSSSupportsRule && supports(rule.conditionText)))
          walk(rule[rules], outer, path, depth + 1, scope);
      }
    }
    const state = stateOf(root);
    // adoptedStyleSheets is mutable in place as well as through the setter.
    if (state.adopted !== state.cssAdopted)
      state.cssAdopted = state.adopted = new Proxy(state.adopted, {
        set(a, k, v) {
          changedSheets();
          return Reflect.set(a, k, v);
        },
        deleteProperty(a, k) {
          changedSheets();
          return Reflect.deleteProperty(a, k);
        },
      });
    for (const sheet of [...sheets(root), ...state.adopted]) {
      if (sheet instanceof CSSStyleSheet && !sheet.disabled && matchesMedia(sheet.media.mediaText)) walk(sheet[rules]);
    }
    const idx = { ver: K.cssVer, by, props };
    indices.set(root, idx);
    return idx;
  }
  function inScope(el: any, s: Scope | undefined): boolean {
    if (!s) return true;
    if (!inScope(el, s.up)) return false;
    for (let n = el; n && n.nodeType === 1; n = n[S.parent]) {
      if (s.end?.some((x) => x.test(n, null))) return false;
      if (s.start ? s.start.some((x) => x.test(n, null)) : n === s.owner) return true;
    }
    return false;
  }
  type Match = { d: Decls; spec: number; layer: number; order: number; inner: boolean };
  type Context = {
    el: any;
    pseudo: string;
    ver: number;
    matches: Match[];
    values: Record<string, string>;
    parent?: Context;
    props?: Map<string, CSSPropertyRule>;
  };
  const cache = new WeakMap<object, CSSStyleDeclaration>();
  function context(el: any, pseudo = ''): Context {
    return { el, pseudo, ver: -1, matches: [], values: Object.create(null) };
  }
  function styleFor(el: any) {
    let style = cache.get(el);
    if (!style) {
      style = new CSSStyleDeclaration('', null, null, context(el));
      cache.set(el, style);
    }
    return style;
  }
  function refresh(t: Context) {
    const { el, pseudo } = t;
    if (t.ver !== -1) {
      t.values = Object.create(null);
      t.matches = [];
    }
    const root = K.shadows ? el.getRootNode() : el[S.doc],
      idx = index(root);
    t.props = idx.props;
    const parent = el[S.parent],
      slot = parent?.[S.shadow] && K.slotOf(el);
    const up = pseudo ? el : slot || (parent?.[S.tag] ? parent : parent?.[S.host]);
    t.parent = up ? styleFor(up)[data].computed : undefined;
    function check(a: Candidate[] | undefined, scope = root) {
      if (!a) return;
      for (const m of a) {
        const { sel, rule, layer, order } = m;
        if (sel.pseudo !== pseudo || !sel.test(el, m.cross ? scope : null) || (m.slot && !m.slot.some((s: any) => s.test(slot, null))) || !inScope(el, m.scope)) continue;
        t.matches.push({ d: read(rule.style), spec: sel.spec, layer, order, inner: scope !== root });
      }
    }
    const id = attrOf(el, 'id'),
      cls = attrOf(el, 'class');
    check(idx.by.get('*'));
    check(idx.by.get(el[S.tag].toLowerCase()));
    if (id) check(idx.by.get('#' + id));
    if (cls) for (const c of words(cls)) check(idx.by.get('.' + c));
    if (el[S.shadow]) check(index(el[S.shadow]).by.get('*host'), el[S.shadow]);
    if (slot) check(index(parent[S.shadow]).by.get('*slotted'), parent[S.shadow]);
    if (!pseudo && attrOf(el, 'style')) t.matches.push({ d: read(K.inlineStyle(el)), spec: Infinity, layer: unlayered, order: Infinity, inner: false });
    t.ver = K.ver;
  }
  function beats(a: Match, b: Match, important: boolean) {
    if (a.inner !== b.inner) return a.inner === important;
    if (a.spec === Infinity || b.spec === Infinity) return a.spec === Infinity;
    if (a.layer !== b.layer) return important ? a.layer < b.layer : a.layer > b.layer;
    return a.spec !== b.spec ? a.spec > b.spec : a.order > b.order;
  }
  function winner(t: Context, p: string, skip?: number): Entry | undefined {
    let best: Match | undefined, entry: Entry | undefined;
    for (const m of t.matches) {
      if (m.layer === skip) continue;
      const e = m.d.get(p) || (!p.startsWith('--') && p !== 'direction' && p !== 'unicode-bidi' && m.d.get('all'));
      if (e && (!entry || (e.important !== entry.important ? e.important : beats(m, best!, e.important)))) {
        best = m;
        entry = e;
      }
    }
    if (entry?.value === 'revert-layer') return skip === undefined ? winner(t, p, best!.layer) : undefined;
    return entry;
  }
  const inherited = new Set(
    words(`visibility cursor pointer-events color white-space text-align text-indent text-shadow text-transform text-rendering
    font-family font-weight font-size font-style font-stretch font-variant line-height letter-spacing word-spacing word-break overflow-wrap
    list-style-type list-style-image list-style-position direction writing-mode user-select fill stroke stroke-width
    -webkit-text-fill-color -webkit-text-stroke-color -webkit-text-stroke-width`),
  );
  const initial: Record<string, string> = Object.assign(Object.create(null), {
    display: 'inline',
    visibility: 'visible',
    opacity: '1',
    position: 'static',
    cursor: 'auto',
    'pointer-events': 'auto',
    'font-size': '16px',
    'font-weight': '400',
    'font-family': '"Times New Roman"',
    'white-space': 'normal',
    color: 'rgb(0, 0, 0)',
    'background-color': 'rgba(0, 0, 0, 0)',
    'background-repeat': 'repeat',
    'background-position': '0% 0%',
    'background-size': 'auto',
    'background-attachment': 'scroll',
    'background-origin': 'padding-box',
    'background-clip': 'border-box',
    'overflow-x': 'visible',
    'overflow-y': 'visible',
    clip: 'auto',
    content: 'normal',
    'content-visibility': 'visible',
    'text-align': 'start',
    'text-indent': '0px',
    'text-decoration-style': 'solid',
    'text-decoration-thickness': 'auto',
    'box-sizing': 'content-box',
    'flex-direction': 'row',
    'flex-wrap': 'nowrap',
    'flex-grow': '0',
    'flex-shrink': '1',
    'flex-basis': 'auto',
    'list-style-type': 'disc',
    'list-style-position': 'outside',
    'animation-duration': '0s',
    'animation-delay': '0s',
    'animation-iteration-count': '1',
    'animation-timing-function': 'ease',
    'animation-direction': 'normal',
    'animation-play-state': 'running',
    'transition-property': 'all',
    'transition-duration': '0s',
    'transition-delay': '0s',
    'transition-timing-function': 'ease',
    'object-fit': 'fill',
    'object-position': '50% 50%',
    direction: 'ltr',
    'vertical-align': 'baseline',
    'user-select': 'auto',
    'min-width': '0px',
    'min-height': '0px',
    'z-index': 'auto',
    '-webkit-text-stroke-width': '0px',
    order: '0',
  });
  for (const p of words('top right bottom left width height')) initial[p] = 'auto';
  for (const p of words(
    'font-style font-variant font-stretch line-height letter-spacing word-spacing word-break row-gap column-gap align-content align-items justify-content justify-items',
  ))
    initial[p] = 'normal';
  for (const p of known) if (/^(margin-|padding-)|^border-.*-(width|radius)$|^outline-width$/.test(p)) initial[p] = '0px';
  const displays: Record<string, string> = Object.create(null);
  for (const tag of words(
    'html body div main header footer nav aside article section address p pre blockquote figure figcaption form fieldset legend center h1 h2 h3 h4 h5 h6 hgroup hr ol ul menu dl dt dd details summary dialog search listing xmp plaintext',
  ))
    displays[tag] = 'block';
  for (const tag of words('head base title meta link style script template noscript param source track area datalist [hidden]')) displays[tag] = 'none';
  for (const tag of words('button input select textarea progress meter video audio iframe canvas')) displays[tag] = 'inline-block';
  Object.assign(displays, {
    li: 'list-item',
    table: 'table',
    thead: 'table-header-group',
    tbody: 'table-row-group',
    tfoot: 'table-footer-group',
    tr: 'table-row',
    td: 'table-cell',
    th: 'table-cell',
    col: 'table-column',
    colgroup: 'table-column-group',
    caption: 'table-caption',
    slot: 'contents',
  });
  function ua(t: Context, p: string): string {
    if (t.pseudo) return p === 'content' ? 'none' : '';
    const el = t.el,
      tag = el[S.tag],
      parent = el[S.parent],
      link = (tag === 'a' || tag === 'area') && attrOf(el, 'href') !== null;
    switch (p) {
      case 'display':
        if (
          (attrOf(el, 'hidden') !== null && attrOf(el, 'hidden') !== 'until-found') ||
          (tag === 'dialog' && attrOf(el, 'open') === null) ||
          (tag === 'input' && attrOf(el, 'type')?.toLowerCase() === 'hidden')
        )
          return 'none';
        if (parent?.[S.tag] === 'details') {
          if (tag === 'summary' && parent.querySelector('summary') === el) return 'list-item';
          if (attrOf(parent, 'open') === null) return 'none';
        }
        return displays[tag] || 'inline';
      case 'white-space':
        return /^(pre|listing|plaintext|xmp)$/.test(tag) ? 'pre' : tag === 'textarea' ? 'pre-wrap' : '';
      case 'cursor':
        return link ? 'pointer' : tag === 'textarea' ? 'text' : /^(button|input|select)$/.test(tag) ? 'default' : '';
      case 'color':
        return link ? 'rgb(0, 0, 238)' : '';
      case 'font-weight':
        return /^(h[1-6]|b|strong|th)$/.test(tag) ? '700' : '';
      case 'font-size':
        if (/^h[1-6]$/.test(tag)) return [2, 1.5, 1.17, 1, 0.83, 0.67][+tag[1] - 1] + 'em';
        if (/^(textarea|input|select|button)$/.test(tag)) return '13.3333px';
        if (/^(pre|code|tt|kbd|samp)$/.test(tag) && t.parent && computedValue(t.parent, p) === '16px') return '13px';
        return tag === 'small' ? 'smaller' : tag === 'big' ? 'larger' : '';
      case 'overflow-x':
      case 'overflow-y':
        return tag === 'textarea' ? 'auto' : tag === 'input' ? 'clip' : '';
      case 'list-style-type':
        return tag === 'ol' ? 'decimal' : '';
      case 'font-style':
        return /^(i|em|address|cite)$/.test(tag) ? 'italic' : '';
    }
    return '';
  }

  // Compute custom properties where they are declared. Mark all members of a dependency
  // cycle invalid, so that only a fallback outside the cycle can supply a value.
  const resolving: { t: Context; p: string; cyclic: boolean }[] = [];
  function substitute(t: Context, v: string, depth = 0): string {
    if (depth > 64) return '';
    let out = '';
    for (let i = 0; i < v.length; ) {
      const j = v.indexOf('var(', i);
      if (j < 0) return out + v.slice(i);
      const k = end(v, j + 4, ')');
      if (k === v.length) return '';
      const arg = v.slice(j + 4, k),
        comma = end(arg, 0, ','),
        p = arg.slice(0, comma).trim();
      if (!p.startsWith('--')) return '';
      const value = computedValue(t, p);
      if (!value && comma === arg.length) return '';
      out += v.slice(i, j) + (value || substitute(t, arg.slice(comma + 1).trim(), depth + 1));
      if (out.length > 65536) return '';
      i = k + 1;
    }
    return out;
  }
  const colors: Record<string, string> = Object.assign(Object.create(null), {
    black: '000000',
    white: 'ffffff',
    red: 'ff0000',
    green: '008000',
    blue: '0000ff',
    gray: '808080',
    grey: '808080',
    yellow: 'ffff00',
    orange: 'ffa500',
    purple: '800080',
    pink: 'ffc0cb',
    lime: '00ff00',
    navy: '000080',
    teal: '008080',
    aqua: '00ffff',
    cyan: '00ffff',
    magenta: 'ff00ff',
    fuchsia: 'ff00ff',
    silver: 'c0c0c0',
    maroon: '800000',
    olive: '808000',
    rebeccapurple: '663399',
    transparent: '00000000',
  });
  const number = (n: number) => String(+n.toFixed(4));
  function color(v: string) {
    let hex = colors[v] || (/^#[a-f\d]{3,8}$/.test(v) ? v.slice(1) : '');
    if (hex && hex.length <= 4) hex = [...hex].map((x) => x + x).join('');
    if (/^hsla?\(/.test(v)) {
      const [h, s, l, a] = split(v.slice(v.indexOf('(') + 1, -1), ' ,/');
      if (!l) return v;
      const hue = parseFloat(h) * (h.endsWith('turn') ? 360 : h.endsWith('rad') ? 180 / Math.PI : 1);
      const light = parseFloat(l) / 100,
        chroma = (parseFloat(s) / 100) * Math.min(light, 1 - light);
      const rgb = [0, 8, 4].map((n) => {
        const k = (n + ((hue % 360) + 360) / 30) % 12;
        return Math.round(255 * (light - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
      });
      return color('rgb(' + rgb.join(' ') + (a ? ' / ' + a : '') + ')');
    }
    const parts = hex
      ? hex.match(/../g)!.map((x) => parseInt(x, 16))
      : /^rgba?\(/.test(v)
        ? split(v.slice(v.indexOf('(') + 1, -1), ' ,/').map((x, i) => parseFloat(x) * (x.endsWith('%') ? (i === 3 ? 0.01 : 2.55) : 1))
        : [];
    if (parts.length < 3) return v;
    const rgb = parts
        .slice(0, 3)
        .map((x) => Math.round(x))
        .join(', '),
      alpha = parts.length === 4 ? parts[3] / (hex ? 255 : 1) : 1;
    return alpha === 1 ? 'rgb(' + rgb + ')' : 'rgba(' + rgb + ', ' + number(alpha) + ')';
  }
  // Small arithmetic grammar, never evaluate page-provided CSS as JavaScript.
  function quantity(t: Context, p: string, v: string): number {
    const font = p === 'font-size';
    const em = () => (font ? (t.parent ? parseFloat(computedValue(t.parent, p)) : 16) : parseFloat(computedValue(t, 'font-size')));
    const rem = () => {
      const root = t.el[S.doc].documentElement;
      return !root || (font && root === t.el) ? 16 : parseFloat(styleFor(root).getPropertyValue('font-size'));
    };
    const s = v.replace(/calc\(/g, '(').replace(/\s/g, '');
    const token = /(?:\d*\.)?\d+(?:e[+-]?\d+)?([a-z]+|%)?/y;
    let i = 0;
    function factor(): number {
      if (s[i] === '-' || s[i] === '+') return (s[i++] === '-' ? -1 : 1) * factor();
      if (s[i] === '(') {
        i++;
        const n = sum();
        return s[i++] === ')' ? n : NaN;
      }
      token.lastIndex = i;
      const m = token.exec(s);
      if (!m) return NaN;
      i = token.lastIndex;
      const n = parseFloat(m[0]);
      switch (m[1]) {
        case 'em':
          return n * em();
        case 'rem':
          return n * rem();
        case 'pt':
          return (n * 4) / 3;
        case 'pc':
          return n * 16;
        case 'in':
          return n * 96;
        case 'cm':
          return (n * 96) / 2.54;
        case 'mm':
          return (n * 96) / 25.4;
        case 'vmin':
          return (n * Math.min(win.innerWidth, win.innerHeight)) / 100;
        case 'vmax':
          return (n * Math.max(win.innerWidth, win.innerHeight)) / 100;
        case 'vw':
          return (n * win.innerWidth) / 100;
        case 'vh':
          return (n * win.innerHeight) / 100;
        case '%':
          return (n * (font ? em() : p === 'opacity' || p === 'scale' ? 1 : NaN)) / 100;
        case 'px':
        case undefined:
          return n;
        default:
          return NaN;
      }
    }
    function product() {
      let n = factor();
      while (s[i] === '*' || s[i] === '/') n = s[i++] === '*' ? n * factor() : n / factor();
      return n;
    }
    function sum() {
      let n = product();
      while (s[i] === '+' || s[i] === '-') n += (s[i++] === '+' ? 1 : -1) * product();
      return n;
    }
    if (s.length > 1024) return NaN;
    const n = sum();
    return i === s.length ? n : NaN;
  }
  const fontSizes: Record<string, number> = Object.assign(Object.create(null), {
    'xx-small': 9,
    'x-small': 10,
    small: 13,
    medium: 16,
    large: 18,
    'x-large': 24,
    'xx-large': 32,
    'xxx-large': 48,
  });
  function resolve(t: Context, p: string): string {
    const custom = p.startsWith('--'),
      prop = custom && t.props?.get(p);
    const inherit = custom ? !prop || prop.inherits : inherited.has(p);
    const fallback = custom ? (prop && prop.initialValue) || '' : (initial[p] ?? (p.endsWith('color') ? computedValue(t, 'color') : 'none'));
    const entry = winner(t, p);
    let v = entry?.value || '';
    if (entry && v.includes('var(')) {
      const raw = substitute(t, entry.source);
      v = raw && entry.from !== p && groups.has(entry.from) ? expand(entry.from, raw)[groups.get(entry.from)!.indexOf(p)] : raw;
      if (!v || !valid(p, v)) v = 'unset';
    }
    if (!custom && /^[\w-]+$/.test(v) && !/^(animation-name|font-family|grid-area|container-name)$/.test(p)) v = v.toLowerCase();
    if (!v || v === 'revert') v = ua(t, p);
    if (v === 'inherit' || ((!v || v === 'unset') && inherit) || (p === 'color' && v === 'currentcolor'))
      return t.parent ? computedValue(t.parent, p) : fallback;
    if (v === 'initial' || v === 'unset' || !v) {
      if (p === 'display') v = 'inline';
      else return fallback;
    }
    if (custom) return v;
    if (p === 'display') {
      if (v === 'inline flow') v = 'inline';
      if (v === 'inline flex') v = 'inline-flex';
      if (v === 'inline grid') v = 'inline-grid';
      if (v === 'inline flow-root') v = 'inline-block';
      if (v === 'block flow') v = 'block';
      if (
        v.startsWith('inline') &&
        (t.el === t.el[S.doc].documentElement || /^(absolute|fixed)$/.test(computedValue(t, 'position')) || computedValue(t, 'float') !== 'none')
      )
        return v === 'inline' || v === 'inline-block' ? 'block' : v.slice(7);
      return v;
    }
    if (p === 'font-weight') return v === 'normal' ? '400' : v === 'bold' || v === 'bolder' ? '700' : v;
    if (p === 'font-size') {
      if (fontSizes[v]) return fontSizes[v] + 'px';
      if (v === 'smaller') v = 'calc(1em / 1.2)';
      if (v === 'larger') v = '1.2em';
    }
    if (p === 'opacity') {
      const n = quantity(t, p, v);
      return Number.isFinite(n) ? String(Math.max(0, Math.min(1, n))) : '1';
    }
    if (p.endsWith('color') || p === 'fill' || p === 'stroke') return v === 'currentcolor' ? computedValue(t, 'color') : color(v.toLowerCase());
    if (p === 'clip' && /^rect\(/i.test(v))
      return (
        'rect(' +
        split(v.slice(5, -1), ' ,')
          .map((x) => (x === '0' ? '0px' : x))
          .join(', ') +
        ')'
      );
    if (p === 'transform') {
      const m = /^scale([xy]?)\(([^)]+)\)$/i.exec(v);
      if (m) {
        const a = split(m[2], ' ,').map((x) => number(quantity(t, 'scale', x)));
        return 'matrix(' + (m[1] === 'y' ? '1' : a[0]) + ', 0, 0, ' + (m[1] === 'x' ? '1' : a[1] || a[0]) + ', 0, 0)';
      }
    }
    if (p === 'scale' && v !== 'none')
      return split(v)
        .map((x) => String(quantity(t, p, x)))
        .join(' ');
    if (/^(border-\w+|outline)-width$/.test(p)) {
      if (/^(none|hidden)$/.test(computedValue(t, p.slice(0, -5) + 'style'))) return '0px';
      if (/^(thin|medium|thick)$/.test(v)) return v === 'thin' ? '1px' : v === 'medium' ? '3px' : '5px';
    }
    if (
      /^(?:font-size|width|height|left|right|top|bottom|text-indent|(?:margin|padding|border|outline|min|max)-.*)$/.test(p) &&
      /^(?:[-+.\d]|calc\()/.test(v)
    ) {
      const n = quantity(t, p, v);
      if (Number.isFinite(n)) return number(p === 'font-size' ? Math.max(0, n) : n) + 'px';
      if (p === 'font-size') return t.parent ? computedValue(t.parent, p) : '16px';
    }
    return p === 'width' || p === 'height' ? 'auto' : v;
  }
  function computedValue(t: Context, p: string): string {
    if (!t.el[S.on] || (!known.has(p) && !p.startsWith('--'))) return '';
    if (t.ver !== K.ver) refresh(t);
    if (t.values[p] !== undefined) return t.values[p];
    const parts = groups.get(p);
    if (parts)
      return combine(
        p,
        parts.map((k) => computedValue(t, k)),
      );
    if (p.startsWith('--')) {
      const index = resolving.findIndex((x) => x.t === t && x.p === p);
      if (index !== -1) {
        for (let i = index; i < resolving.length; i++) resolving[i].cyclic = true;
        return '';
      }
      if (resolving.length > 128) return '';
      const frame = { t, p, cyclic: false };
      resolving.push(frame);
      try {
        const v = resolve(t, p);
        return (t.values[p] = frame.cyclic ? '' : v);
      } finally {
        resolving.pop();
      }
    }
    return (t.values[p] = resolve(t, p));
  }
  win.getComputedStyle = (el: any, pseudo?: string) => {
    if (!(el instanceof win.Element)) throw new TypeError('Expected an Element');
    return pseudo ? new CSSStyleDeclaration('', null, null, context(el, String(pseudo).replace(/^::?/, '').toLowerCase())) : styleFor(el);
  };
}
