// Runs INSIDE a page (Chromium isolated world, or the ghost engine's DOM) and serialises the
// live DOM into the same LNode tree the HTTP tier produces from HTML text.
//
// RULES FOR THIS FILE
//  - `extractPage` must be fully self-contained: no imports used at runtime, no references to
//    anything outside its own body. It is injected with `(${extractPage.toString()})(window, opts)`.
//  - Only erasable TypeScript syntax (it is type-stripped, then stringified).
//  - It must not throw on hostile pages: every DOM access that can throw is guarded.
//
// Node identity: every element that is emitted gets a numeric id that stays the same for as long
// as that element object lives (WeakMap), so refs survive re-extraction without re-matching.
// The registry lives on `win.__aw` (in Chromium this is the isolated world's global, invisible to
// the page). An engine may create `win.__aw = { ids: new WeakMap(), nodes: new Map(), next: N }`
// before the first call to make ids start at N (so ids of different documents never collide).
//
// What "hidden" means here: hidden from a sighted user. `aria-hidden` alone does not hide anything
// when there is real layout (sites put it on text that is plainly visible, with a screen-reader
// twin next to it); without layout it is still taken as a hint, like the HTTP tier does.

import type { DocMeta, LNode } from '../tree.ts';

export interface ExtractOptions {
  /** true when the engine has real layout (Chromium). Enables geometry-based hidden detection. */
  layout?: boolean;
  /**
   * For an engine without layout whose getComputedStyle reflects the stylesheets only for display and visibility
   * (Lightpanda 1.0.7): read what hides text from the inline style and the stylesheet rules instead, resolved through
   * the cascade. That is opacity, font-size (inherited), clip and clip-path, and what layout would have shown: a far
   * negative text-indent, a positioned element moved off-screen (left, top, inset, margin, a translation), a clipped
   * box of no width or height, a frame of no size, and which ancestor is the containing block (a transform makes
   * one). Rules in @media, @supports and @layer blocks, nested rules, shadow roots, their :host rules and adopted
   * sheets are read, and var() and @import (fetched once per page, at most 16 a read); a sheet whose rules hold an invalid value is read again from its source text, so the last valid declaration wins; @container is not. Off for every other engine.
   */
  styleRules?: boolean;
  /**
   * For an engine without layout whose getComputedStyle knows the whole cascade (ghost's own DOM): judge what layout
   * would have shown (the same list as above) from the computed style. aria-hidden is no hint then, as with layout.
   */
  cascade?: boolean;
  /** stop after this many emitted nodes (default 25000) */
  maxNodes?: number;
  /**
   * Name of a probe event. When set, elements that are not obviously interactive are sent this
   * event (cancelable); a host that knows the element has a click listener cancels it, and the
   * element is marked clickable (`p`). Chromium wires this to a listener registry in the page's
   * main world. Leave unset when nothing answers the probe.
   */
  probe?: string;
}

export interface Extracted {
  root: LNode;
  meta: DocMeta;
  nodes: number;
  truncated: boolean;
  url: string;
}

export function extractPage(win: any, opts?: ExtractOptions): Extracted {
  const doc = win.document;
  const layout = !!(opts && opts.layout);
  const styleRules = !!(opts && opts.styleRules);
  const cascade = !!(opts && opts.cascade);
  const maxNodes = (opts && opts.maxNodes) || 25000;
  const probe = (opts && opts.probe) || '';
  const ATTRS: Record<string, 1> = {};
  for (const k of ('href src alt title name value type placeholder autocomplete action method enctype for id role aria-label aria-level ' +
    'aria-labelledby aria-checked aria-selected aria-expanded aria-current aria-disabled aria-pressed checked ' +
    'selected disabled readonly multiple colspan rowspan aria-rowindex aria-valuenow aria-valuetext aria-valuemin aria-valuemax aria-haspopup label open onclick contenteditable class target data-testid data-test data-test-id data-cy data-qa ' +
    'required maxlength form formaction formmethod tabindex datetime min max pattern draggable ondrop jsaction').split(' ')) ATTRS[k] = 1;
  const SKIP: Record<string, 1> = { script: 1, style: 1, noscript: 1, template: 1, link: 1, meta: 1, head: 1, object: 1, embed: 1, param: 1, source: 1, track: 1 };
  const NATIVE: Record<string, 1> = { a: 1, button: 1, input: 1, select: 1, textarea: 1, option: 1, label: 1, summary: 1 };
  const URL_ATTR: Record<string, 1> = { src: 1, action: 1, formaction: 1 };
  /** roles whose element is something to press: it needs a name even when it only holds an icon */
  const PRESSABLE: Record<string, 1> = { button: 1, link: 1, tab: 1, menuitem: 1, menuitemcheckbox: 1, menuitemradio: 1, switch: 1, checkbox: 1, radio: 1, option: 1, treeitem: 1 };
  // flags passed down the tree
  const F_POINTER = 1; // an ancestor already carries the pointer cursor
  const F_NATIVE = 2; // inside a native control (a, button, label …): the control is the target
  const F_PRE = 4; // whitespace is significant
  const F_CLIP = 8; // inside a clipped box of no size: only what is positioned out of it shows

  const reg = (win.__aw ||= { ids: new WeakMap(), nodes: new Map(), next: 1 });
  // drop registry entries whose element has left the document
  for (const [id, ref] of reg.nodes) {
    const el = ref.deref ? ref.deref() : ref;
    if (!el || !el.isConnected) reg.nodes.delete(id);
  }
  const idOf = (el: any): number => {
    let id = reg.ids.get(el);
    if (!id) {
      id = reg.next++;
      reg.ids.set(el, id);
    }
    if (!reg.nodes.has(id)) reg.nodes.set(id, typeof win.WeakRef === 'function' ? new win.WeakRef(el) : el);
    return id;
  };

  let count = 0;
  let truncated = false;
  let probes = 0;

  const viewOf = (el: any): any => {
    try {
      return (el.ownerDocument && el.ownerDocument.defaultView) || win;
    } catch {
      return win;
    }
  };
  const styleOf = (el: any): any => {
    try {
      return viewOf(el).getComputedStyle(el);
    } catch {
      return null;
    }
  };
  const rectOf = (el: any): any => {
    try {
      return el.getBoundingClientRect();
    } catch {
      return null;
    }
  };
  const clipped = (v: string): boolean => v === 'hidden' || v === 'clip' || v === 'auto' || v === 'scroll';

  // ── styleRules: the declared style ──────────────────────────────────────────────────────────────────────────
  // For an engine without layout whose getComputedStyle knows the stylesheets for display and visibility but not for
  // what else hides text (Lightpanda 1.0.7). The inline style and the stylesheet rules are read as text and resolved
  // through the cascade (!important, layers, inline, specificity, order) for the few properties that hide text, and
  // only for the elements a hiding declaration could select. The verdicts are the ones hiddenness() reaches from
  // Chromium's computed style and boxes: opacity 0 and font-size 0 hide (font-size inherited, see fsZero); a zero clip,
  // a far negative text-indent and an off-screen offset are screen-reader-only; a box of no size that clips its
  // content is one or the other. An @import whose sheet is not exposed is fetched and read. Not read: @container, @scope,
  // ::slotted rules, and values that need computing beyond var() and a plain product in calc().
  const T_OP = 1;
  const T_FS = 2;
  const T_CLIP = 4;
  const T_CP = 8;
  const T_L = 16;
  const T_T = 32;
  const T_TI = 64;
  const T_W = 128;
  const T_H = 256;
  const T_MW = 512;
  const T_MH = 1024;
  const T_OVER = 2048; // clips its overflow: hides nothing by itself, but a box of no size hides only when it clips
  const T_SC = 4096; // a transform that scales the box to nothing
  const T_SIZE = T_W | T_H | T_MW | T_MH;
  const WATCHED = /(?:^|[;{\s])(opacity|font(?:-size)?|clip(?:-path)?|position|display|left|top|inset(?:-(?:inline|block)(?:-start)?)?|margin(?:-(?:top|left|inline-start|block-start))?|text-indent|(?:m(?:ax|in)-)?(?:width|height)|overflow(?:-[xy])?|padding(?:-(?:top|right|bottom|left))?|flex(?:-grow|-basis)?|animation(?:-name)?|transform|filter|perspective|contain|will-change)\s*:\s*([^;]*)/gi;
  const KEYS: Record<string, string> = { opacity: 'op', 'font-size': 'fs', clip: 'clip', 'clip-path': 'cp', position: 'pos', display: 'disp', left: 'l', top: 't', 'inset-inline-start': 'l', 'inset-block-start': 't', 'margin-left': 'ml', 'margin-top': 'mt', 'margin-inline-start': 'ml', 'margin-block-start': 'mt', width: 'w', height: 'h', 'max-width': 'mw', 'max-height': 'mh', 'min-width': 'nw', 'min-height': 'nh', 'overflow-x': 'ox', 'overflow-y': 'oy', 'padding-top': 'pt', 'padding-right': 'pr', 'padding-bottom': 'pb', 'padding-left': 'pl', 'flex-grow': 'fg', 'flex-basis': 'fb', 'animation-name': 'an', transform: 'tf', filter: 'fi', perspective: 'pe', contain: 'ct', 'will-change': 'wc' };
  const QUOTED = /\/\*[\s\S]*?\*\/|url\(\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^)"']*)\s*\)|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/gi;
  const VARS = /(?:^|[;{\s])(--[\w-]+)\s*:\s*([^;]*)/g;
  /** the custom properties some rule declares: calc(var(--spacing) * 0) is zero only where --spacing exists */
  const vars = new Set<string>();
  /** those that some rule sets to zero: a value that uses one of them may hide (opacity:var(--zero)) */
  const zeroVars = new Set<string>();
  /** the size a font shorthand sets ('0/0 a', 'bold 12px serif'), '' when it names none */
  const fontSize = (v: string): string => {
    const m = /(?:^|\s)([+-]?(?:\d+\.?\d*|\.\d+)[a-z%]*)\s*\//.exec(v) || /(?:^|\s)([+-]?(?:\d+\.?\d*|\.\d+)[a-z%]+)(?=\s)/.exec(v) || /(?:^|\s)(0)(?=\s)/.exec(v);
    return m ? m[1] : '';
  };
  // A value a browser drops as invalid for its property, for the properties whose values Lightpanda does not check
  // (it keeps `opacity:wrong`, and only the last declaration of a property in a block, so the valid `opacity:0`
  // before it is lost). Lenient: a function (var, calc), a global keyword or a vendor word is never invalid; a
  // property not listed here is never checked.
  const LEN = /^(?:[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:%|px|r?em|r?ex|r?ch|r?ic|r?cap|r?lh|[sld]?v(?:[whib]|min|max)|cq(?:[whib]|min|max)|cm|mm|q|in|pt|pc)?|auto|none|normal|(?:min|max|fit)-content|stretch|contain|content)$/;
  const VALID: Record<string, RegExp> = {
    opacity: /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%?$/,
    position: /^(?:static|relative|absolute|fixed|sticky)$/,
    overflow: /^(?:visible|hidden|clip|scroll|auto|overlay)$/,
    'flex-grow': /^[+]?(?:\d+\.?\d*|\.\d+)$/,
    'font-size': /^(?:x{0,3}-?(?:small|large)|medium|larger|smaller|math)$/,
    'text-indent': /^(?:each-line|hanging)$/,
  };
  const invalid = (name: string, v: string): boolean => {
    const base = /^overflow(?:-[xy])?$/.test(name) ? 'overflow' : /^(?:left|top|inset(?:-(?:inline|block)(?:-start)?)?|margin(?:-(?:top|left|inline-start|block-start))?|padding(?:-(?:top|right|bottom|left))?|(?:m(?:ax|in)-)?(?:width|height)|flex-basis|font-size|text-indent)$/.test(name) ? 'len' : name;
    const re = base === 'len' ? null : VALID[base];
    if (base !== 'len' && !re) return false;
    if (!v) return true;
    if (/[(\\]|^(?:inherit|initial|unset|revert(?:-layer)?)$/.test(v)) return false;
    for (const t of v.split(/\s+/)) {
      if (t.charAt(0) === '-' && /^-[a-z]/.test(t)) continue; // -webkit-fill-available
      if (base === 'len' ? !LEN.test(t) && !(VALID[name] && VALID[name].test(t)) : !re!.test(t)) return true;
    }
    return false;
  };
  /** CSS source without the watched declarations that are invalid (and without comments) */
  const cleanCss = (css: string): string =>
    css.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/([{;]\s*)([a-z-]+)\s*:([^;{}]*)/gi, (all: string, pre: string, name: string, val: string) =>
      invalid(name.toLowerCase(), val.trim().toLowerCase().replace(/\s*!\s*important$/, '')) ? pre : all,
    );
  /** how many watched declarations declsOf dropped as invalid (a sheet with one may have lost a valid one before it) */
  let dropped = 0;
  /** the watched declarations in a block of CSS text: key -> value, with '!' in front when it is !important */
  const declsOf = (css: string): Record<string, string> | null => {
    let out: Record<string, string> | null = null;
    // what is quoted (a data: URL, a font name, generated content) or commented out declares nothing
    if (/["']|url\(|\/\*/i.test(css)) css = css.replace(QUOTED, '""');
    const put = (k: string, v: string | undefined, imp: boolean) => {
      if (!v) return;
      const o = out || (out = {});
      if (!imp && o[k] && o[k].charCodeAt(0) === 33) return; // an !important earlier in the same block stays
      o[k] = imp ? '!' + v : v;
    };
    if (css.indexOf('--') >= 0) {
      // custom properties, by name in lower case as the values that use them are read
      VARS.lastIndex = 0;
      for (let m = VARS.exec(css); m; m = VARS.exec(css)) {
        const name = m[1].toLowerCase();
        const v = m[2].trim().toLowerCase();
        vars.add(name);
        if (px(v) === 0) zeroVars.add(name);
        put(name, v.replace(/\s*!\s*important$/, ''), /!\s*important$/.test(v));
      }
    }
    WATCHED.lastIndex = 0;
    for (let m = WATCHED.exec(css); m; m = WATCHED.exec(css)) {
      const name = m[1].toLowerCase();
      let v = m[2].trim().toLowerCase();
      const imp = /!\s*important$/.test(v);
      if (imp) v = v.replace(/\s*!\s*important$/, '');
      if (invalid(name, v)) {
        dropped++;
        continue;
      }
      const t = v.split(/\s+/);
      if (KEYS[name]) put(KEYS[name], v, imp);
      else if (name === 'text-indent') put('ti', t[0], imp);
      else if (name === 'font') put('fs', fontSize(v), imp);
      else if (name === 'animation') put('an', t[0] === 'none' ? 'none' : v, imp);
      else if (name === 'inset') {
        put('t', t[0], imp);
        put('l', t[3] || t[1] || t[0], imp);
      } else if (name === 'inset-inline') put('l', t[0], imp);
      else if (name === 'inset-block') put('t', t[0], imp);
      else if (name === 'margin') {
        put('mt', t[0], imp);
        put('ml', t[3] || t[1] || t[0], imp);
      } else if (name === 'overflow') {
        put('ox', t[0], imp);
        put('oy', t[1] || t[0], imp);
      } else if (name === 'padding') {
        put('pt', t[0], imp);
        put('pr', t[1] || t[0], imp);
        put('pb', t[2] || t[0], imp);
        put('pl', t[3] || t[1] || t[0], imp);
      } else if (name === 'flex') {
        // 'none' and 'initial' neither grow nor set a basis; otherwise the first number is the growth (1 when none
        // is given) and what is no number is the basis (0 when none is given)
        const off = t[0] === 'none' || t[0] === 'initial';
        let grow = off ? '0' : '1';
        let basis = off ? 'auto' : '0';
        for (let i = 0; !off && i < t.length; i++) {
          if (!/^[\d.]+$/.test(t[i])) basis = t[i];
          else if (i === 0) grow = t[i];
        }
        put('fg', grow, imp);
        put('fb', basis, imp);
      }
    }
    return out;
  };
  /** a plain CSS length in px (1em taken as 16px, 1vw as 10px); NaN for what cannot be told (auto, %, var) */
  const px = (v: string): number => {
    const m = /^([+-]?(?:\d+\.?\d*|\.\d+))([a-z%]*)$/.exec(v);
    if (m) {
      const n = parseFloat(m[1]);
      const u = m[2];
      return n === 0 ? 0 : u === 'px' ? n : u === 'em' || u === 'rem' ? n * 16 : u === 'pt' ? (n * 4) / 3 : /^[sld]?v(w|h|i|b|min|max)$/.test(u) ? n * 10 : NaN;
    }
    // the products a utility framework writes: calc(var(--spacing) * 0), calc(9999px * -1)
    if (v.slice(0, 5) !== 'calc(' || v.charAt(v.length - 1) !== ')') return NaN;
    const f = v.slice(5, -1).split('*');
    if (f.length === 1) return px(f[0].trim());
    if (f.length !== 2) return NaN;
    const plain = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
    let a = f[0].trim();
    let b = f[1].trim();
    if (!plain.test(a)) {
      const t = a;
      a = b;
      b = t;
    }
    if (!plain.test(a)) return NaN;
    const n = parseFloat(a);
    if (n !== 0) return n * px(b);
    const name = /^var\(\s*(--[\w-]+)\s*\)$/.exec(b);
    return (name ? vars.has(name[1]) : px(b) === px(b) || plain.test(b)) ? 0 : NaN;
  };
  /**
   * A transform (or the scale property) that shrinks the box to nothing along an axis: scale(0), scaleY(0), a
   * matrix of zero determinant (the computed form, 'matrix(0, 0, 0, 0, 0, 0)'). Same reading as src/style.ts.
   */
  const zeroScale = (v: string): boolean => {
    if (!v || v === 'none') return false;
    const zero = (x: string | undefined): boolean => x !== undefined && /^[+-]?0*\.?0*%?$/.test(x.trim()) && /0/.test(x);
    if (v.indexOf('(') < 0) {
      const t = v.trim().split(/\s+/);
      return t.length <= 3 && (zero(t[0]) || zero(t[1]));
    }
    const re = /(scale(?:3d|x|y)?|matrix(?:3d)?)\(([^()]*)\)/gi;
    for (let m = re.exec(v); m; m = re.exec(v)) {
      const a = m[2].split(/\s*,\s*|\s+/);
      const f = m[1].toLowerCase();
      if (f === 'scale' && (zero(a[0]) || zero(a[1] === undefined ? a[0] : a[1]))) return true;
      if ((f === 'scalex' || f === 'scaley') && zero(a[0])) return true;
      if (f === 'scale3d' && (zero(a[0]) || zero(a[1]))) return true;
      if (f === 'matrix' || f === 'matrix3d') {
        const n = a.map(Number);
        const k = f === 'matrix' ? [0, 1, 2, 3] : [0, 1, 4, 5];
        if (n.length >= (f === 'matrix' ? 4 : 16) && n.every((x) => x === x) && Math.abs(n[k[0]] * n[k[3]] - n[k[1]] * n[k[2]]) < 1e-9) return true;
      }
    }
    return false;
  };
  const noOpacity = (v: string): boolean => {
    const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)%?$/.exec(v);
    return m ? parseFloat(m[1]) <= 0 : px(v) === 0;
  };
  const noClip = (v: string): boolean => /rect\(\s*0(px)?[, ]+0(px)?[, ]+0(px)?[, ]+0(px)?\s*\)/.test(v) || /rect\(\s*1px[, ]+1px[, ]+1px[, ]+1px\s*\)/.test(v);
  const noClipPath = (v: string): boolean => /inset\(\s*(50|100)%/.test(v);
  /** moved far off the page, the way text is parked out of sight */
  const far = (v: string): boolean => px(v) <= -999;
  /** a size of at most one pixel */
  const tiny = (v: string): boolean => {
    const n = px(v);
    return n >= 0 && n <= 1;
  };
  const nonZero = (v: string): boolean => v !== '' && v !== 'auto' && v !== 'none' && px(v) !== 0;
  /** a minimum size that keeps the box larger than a pixel (or that cannot be told: a percentage) */
  const roomy = (v: string): boolean => v !== '' && v !== 'auto' && v !== 'none' && !(px(v) <= 1);
  /**
   * Parked beyond the left or top edge: a far negative offset that the box's own extent does not bring back. Content
   * being slid along (a carousel's strip, a scripted scroller's pane) has such an offset too and stays in sight: a
   * declared extent that reaches back or is more than 100% tells it; with no extent declared, a moderate offset parks
   * only what holds little (a skip link, a label, a honeypot field).
   */
  const parked = (el: any, o: number, size: string): boolean => {
    if (!(o <= -999)) return false;
    const n = px(size);
    if (n === n) return o + n < 0;
    if (/%$/.test(size) && parseFloat(size) > 100) return false;
    if (o <= -5000) return true;
    try {
      return el.getElementsByTagName('*').length < 20;
    } catch {
      return true;
    }
  };
  const TRANSLATE = /(translate(?:3d|x|y)?|matrix(?:3d)?)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g;
  /** how far a transform moves the box along x (y = 0) or y (y = 1), in px; a step that cannot be told counts as none */
  const shift = (v: string, y: number): number => {
    let n = 0;
    if (!v || v === 'none') return 0;
    TRANSLATE.lastIndex = 0;
    for (let m = TRANSLATE.exec(v); m; m = TRANSLATE.exec(v)) {
      const f = m[1];
      const a = m[2].split(',');
      const s = f === 'translatex' ? (y ? '' : a[0]) : f === 'translatey' ? (y ? a[0] : '') : f === 'matrix' ? a[4 + y] : f === 'matrix3d' ? a[12 + y] : a[y];
      const k = !s ? 0 : f.charAt(0) === 'm' ? parseFloat(s) : px(s.trim());
      if (k === k) n += k;
    }
    return n;
  };
  const VAR_REF = /var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/g;
  const VAR_ZERO = new RegExp(VAR_REF.source, 'g');
  /** a value that takes a custom property some rule sets to zero (or falls back to zero) */
  const zeroVar = (v: string): boolean => {
    if (v.indexOf('var(') < 0) return false;
    VAR_ZERO.lastIndex = 0;
    for (let m = VAR_ZERO.exec(v); m; m = VAR_ZERO.exec(v)) if (zeroVars.has(m[1]) || (m[2] !== undefined && px(m[2].trim()) === 0)) return true;
    return false;
  };
  const bare = (v: string | undefined): string => (v ? (v.charCodeAt(0) === 33 ? v.slice(1) : v) : '');
  /** which of a block's declarations could hide text (T_ bits) */
  const hiders = (d: Record<string, string>): number => {
    let m = 0;
    if (d.op !== undefined && (noOpacity(bare(d.op)) || zeroVar(d.op))) m |= T_OP;
    if (d.fs !== undefined && (px(bare(d.fs)) === 0 || zeroVar(d.fs))) m |= T_FS;
    if (d.clip !== undefined && noClip(bare(d.clip))) m |= T_CLIP;
    if (d.cp !== undefined && noClipPath(bare(d.cp))) m |= T_CP;
    // an offset, a margin or a translation that parks the box: they add up (see offset in ruleHides)
    if ((d.l !== undefined && far(bare(d.l))) || (d.ml !== undefined && far(bare(d.ml))) || (d.tf !== undefined && shift(bare(d.tf), 0) <= -999)) m |= T_L;
    if ((d.t !== undefined && far(bare(d.t))) || (d.mt !== undefined && far(bare(d.mt))) || (d.tf !== undefined && shift(bare(d.tf), 1) <= -999)) m |= T_T;
    if (d.ti !== undefined && far(bare(d.ti))) m |= T_TI;
    if (d.w !== undefined && tiny(bare(d.w))) m |= T_W;
    if (d.h !== undefined && tiny(bare(d.h))) m |= T_H;
    if (d.mw !== undefined && tiny(bare(d.mw))) m |= T_MW;
    if (d.mh !== undefined && tiny(bare(d.mh))) m |= T_MH;
    if ((d.ox !== undefined && clipped(bare(d.ox))) || (d.oy !== undefined && clipped(bare(d.oy)))) m |= T_OVER;
    if (d.tf !== undefined && zeroScale(bare(d.tf))) m |= T_SC;
    return m;
  };

  const ESC = /\\(?:[0-9a-f]{1,6}\s?|[\s\S])/gi;
  const HEXD = /[0-9a-f]/i;
  /** an escaped identifier as the text it stands for ('md\:h-auto' -> 'md:h-auto', '\32 xl' -> '2xl') */
  const unesc = (s: string): string =>
    s.indexOf('\\') < 0
      ? s
      : s.replace(ESC, (e) => {
          if (e.length === 2 && !HEXD.test(e.charAt(1))) return e.charAt(1);
          const n = parseInt(e.slice(1), 16);
          return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '�';
        });
  /** a selector list split at its top-level commas */
  const splitSel = (s: string): string[] => {
    const out: string[] = [];
    let depth = 0;
    let q = '';
    let from = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '\\') i++;
      else if (q) {
        if (c === q) q = '';
      } else if (c === '"' || c === "'") q = c;
      else if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === ',' && depth === 0) {
        out.push(s.slice(from, i));
        from = i + 1;
      }
    }
    out.push(s.slice(from));
    return out;
  };
  /** specificity of one complex selector as a number: ids, then classes, attributes and pseudo-classes, then types */
  const specificity = (s: string): number => {
    s = s
      .replace(ESC, 'x')
      .replace(/\[[^\]]*\]/g, '[]')
      .replace(/:where\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/gi, '')
      .replace(/:(?:nth-[a-z-]+|lang|dir)\([^()]*\)/gi, ':x');
    const count = (re: RegExp): number => Math.min((s.match(re) || []).length, 99);
    return count(/#[\w-]+/g) * 10000 + count(/\.[\w-]+|\[\]|:(?!:|is\(|not\(|has\(|matches\(|-webkit-any\(|-moz-any\()[\w-]+/gi) * 100 + count(/(?:^|[\s>+~(,|])[a-z][\w-]*/gi);
  };
  const IDENT = '(?:\\\\(?:[0-9a-f]{1,6}\\s?|[\\s\\S])|[\\w-]|[^\\x00-\\x7f])+';
  const ID_SEL = new RegExp('#(' + IDENT + ')', 'i');
  const CLASS_SEL = new RegExp('\\.(' + IDENT + ')', 'gi');
  const TYPE_SEL = new RegExp('^(?![\\d-])' + IDENT, 'i');
  const PLAIN_SEL = new RegExp('^(?:[.#]' + IDENT + ')+$', 'i');
  /**
   * What an element must have for the selector to select it, read from its last compound: '#id', '.class' or the tag
   * name; '*' when it names none of them, '' when it selects no element (a pseudo-element). Lower case throughout:
   * a document in quirks mode matches classes and ids without regard to case.
   */
  const keyOf = (sel: string): string => {
    let flat = ''; // the last compound, without what is in brackets and parentheses
    let depth = 0;
    let q = '';
    for (let i = 0; i < sel.length; i++) {
      const c = sel.charAt(i);
      if (c === '\\') {
        // an escape: up to six hex digits and the space that ends them, or one character
        let j = i + 1;
        if (HEXD.test(sel.charAt(j))) {
          while (j < i + 7 && HEXD.test(sel.charAt(j))) j++;
          if (/\s/.test(sel.charAt(j))) j++;
        } else j++;
        if (depth === 0 && !q) flat += sel.slice(i, j);
        i = j - 1;
      } else if (q) {
        if (c === q) q = '';
      } else if (c === '"' || c === "'") q = c;
      else if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (depth === 0) {
        if (c === ' ' || c === '>' || c === '+' || c === '~' || c === '\n' || c === '\t') flat = '';
        else flat += c;
      }
    }
    if (flat.indexOf('::') >= 0 || /:(?:before|after|first-line|first-letter)$/i.test(flat)) return '';
    if (flat.indexOf('|') >= 0 || flat.indexOf('&') >= 0) return '*';
    let m = ID_SEL.exec(flat);
    if (m) return '#' + unesc(m[1]).toLowerCase();
    let cls = '';
    CLASS_SEL.lastIndex = 0;
    for (m = CLASS_SEL.exec(flat); m; m = CLASS_SEL.exec(flat)) cls = m[1];
    if (cls) return '.' + unesc(cls).toLowerCase();
    m = TYPE_SEL.exec(flat);
    return m ? unesc(m[0]).toLowerCase() : '*';
  };
  /** a shadow root's selector of its host and nothing else: :host, :host(.x), :host-context(.x) */
  const HOST_ONLY = /^:host(-context)?(?:\(((?:[^()]|\([^()]*\))*)\))?$/i;
  /** a rule's selectors one by one, each with the key it is filed under (':host' for one that selects the host) */
  const partsOf = (r: any): any[] => {
    if (!r.parts) {
      r.parts = [];
      for (const s of splitSel(r.sel)) {
        const sel = s.trim();
        const key = !sel ? '' : HOST_ONLY.test(sel) ? ':host' : keyOf(sel);
        if (key) r.parts.push({ sel, key, spec: -1, r });
      }
    }
    return r.parts;
  };
  /** the selector of a rule nested inside another rule: a parent that is plain classes and ids is written in place */
  const nest = (parent: string, child: string): string => {
    const p = PLAIN_SEL.test(parent) ? parent : ':is(' + parent + ')';
    return splitSel(child)
      .map((c) => (c.indexOf('&') >= 0 ? c.replace(/&/g, p) : p + ' ' + c.trim()))
      .join(',');
  };
  const mediaOk = (view: any, q: string): boolean => {
    q = String(q || '').trim();
    if (!q || q === 'all') return true;
    try {
      if (typeof view.matchMedia === 'function') return !!view.matchMedia(q).matches;
    } catch {}
    return !/^(only\s+)?(print|speech)\b/i.test(q);
  };

  /**
   * One document's (or shadow root's) rules that declare a watched property, and which elements a hiding one could
   * select: `bm` by the class, id or tag its selector ends on, `cand` for a selector that names none (the tree is
   * asked once).
   */
  const readStyles = (root: any): any => {
    const rules: any[] = [];
    const d = root.nodeType === 9 ? root : root.ownerDocument || doc;
    const view = (d && d.defaultView) || win;
    const top: any = { kids: {}, seq: [], rank: 0 }; // where unlayered rules are; the cascade layers hang below it
    let anon = 0;
    /** the cascade layer of that name inside another (a dotted name nests; one without a name is its own) */
    const layerOf = (within: any, name: any): any => {
      let node = within;
      for (const seg of String(name || '').split('.')) {
        const k = seg.trim() || '#' + anon++;
        if (!node.kids[k]) node.seq.push((node.kids[k] = { kids: {}, seq: [], rank: 0 }));
        node = node.kids[k];
      }
      return node;
    };
    let seen = 0;
    let ord = 0;
    let chars = 0;
    /** the rules of a block the engine gives only as text */
    const parse = (css: string): any => {
      try {
        const sheet = new view.CSSStyleSheet();
        sheet.replaceSync(css);
        return sheet.cssRules;
      } catch {
        return null;
      }
    };
    // the imported sheets' text, kept on the window so a page is fetched once; at most 16 a read, each fetched
    // synchronously through the page (so the guard and the page's cookies apply), never cross-origin without CORS
    let fetched = 0;
    let base = String((d && d.baseURI) || '');
    const imported = (href: string, from: string): { css: string } | null => {
      let url = '';
      try {
        url = new view.URL(href, from).href;
      } catch {
        return null;
      }
      let cache: any = view.__agentsurfImports;
      if (!cache) {
        cache = new view.Map();
        try {
          Object.defineProperty(view, '__agentsurfImports', { value: cache, enumerable: false, configurable: true });
        } catch {}
      }
      if (cache.has(url)) return cache.get(url);
      if (fetched >= 16 || !/^https?:/.test(url)) return null;
      fetched++;
      let got: { css: string } | null = null;
      try {
        const x = new view.XMLHttpRequest();
        x.open('GET', url, false);
        x.send();
        if (x.status >= 200 && x.status < 300) got = { css: String(x.responseText || '').slice(0, 2000000) };
      } catch {}
      cache.set(url, got);
      return got;
    };
    /**
     * A sheet's rules, from its source text instead when the engine's rules hold a watched value that is invalid:
     * Lightpanda keeps only the last declaration of a property in a block, valid or not, so `opacity:0;opacity:wrong`
     * reads `opacity: wrong`. The source (a <style>'s text, a linked or imported sheet's, fetched as an @import is)
     * is read again without the invalid declarations, so the last valid one wins as in a browser.
     */
    const sheet = (list: any, source: () => string | null, parent: string, depth: number, lay: any) => {
      const start = rules.length;
      const anonAt = anon;
      const outer = dropped;
      dropped = 0;
      walk(list, parent, depth, lay);
      if (dropped) {
        dropped = 0;
        const src = source();
        const clean = src ? cleanCss(src) : null;
        const again = clean !== null && clean !== src ? parse(clean) : null;
        if (again) {
          rules.length = start;
          anon = anonAt; // an anonymous layer read again is the same layer
          walk(again, parent, depth, lay);
        }
      }
      dropped = outer;
    };
    const walk = (list: any, parent: string, depth: number, lay: any) => {
      for (let i = 0; list && i < list.length && seen < 100000; i++, seen++) {
        const r = list[i];
        let sel = '';
        let css = '';
        let inner: any;
        try {
          if (r.style) {
            if (r.selectorText) sel = parent ? nest(parent, String(r.selectorText)) : String(r.selectorText);
            else if (parent && r.keyText === undefined) sel = parent; // bare declarations in a block inside a rule are the rule's
            if (sel) css = String(r.style.cssText || '');
          }
          inner = r.cssRules || (r.styleSheet && r.styleSheet.cssRules);
        } catch {}
        if (sel) {
          if (css) {
            const dd = declsOf(css);
            if (dd) rules.push({ sel, ord: ord++, lay, d: dd, parts: null });
          }
          if (inner && inner.length && depth < 8) walk(inner, sel, depth + 1, lay);
          continue;
        }
        if (depth >= 8) continue;
        // a block (@media, @supports, @layer, an @import the engine exposes): its rules count while its condition holds
        try {
          const kind = String((r.constructor && r.constructor.name) || '');
          if (inner) {
            const media = r.media && typeof r.media.mediaText === 'string' ? r.media.mediaText : null;
            if (media !== null) {
              if (mediaOk(view, media)) walk(inner, parent, depth + 1, lay);
            } else if (/Supports/.test(kind)) {
              if (!/^\s*not\b/i.test(String(r.conditionText || ''))) walk(inner, parent, depth + 1, lay);
            } else if (/Layer/.test(kind)) walk(inner, parent, depth + 1, layerOf(lay, r.name));
            continue;
          }
          if (r.nameList) {
            for (let j = 0; j < r.nameList.length; j++) layerOf(lay, r.nameList[j]); // @layer a, b; sets their order
            continue;
          }
          const text = String(r.cssText || '');
          chars += text.length;
          // an @import whose sheet the engine does not expose (Lightpanda): its text is fetched and read in its place
          // ([m] keeps the word import out of the built page function, which must not reach outside itself)
          const imp = /^\s*@i[m]port\s+(?:url\(\s*)?(["']?)([^"')\s;]+)\1\s*\)?\s*([^;]*)/i.exec(text);
          if (imp) {
            const cond = imp[3].trim();
            if (/\b(layer|supports)\s*\(/i.test(cond) || !mediaOk(view, cond)) continue;
            const got = imported(String(r.href || imp[2]), base);
            if (got) sheet(parse(got.css), () => got.css, parent, depth + 1, lay);
            continue;
          }
          const m = chars < 8000000 ? /^\s*@(media|supports|layer)\b([^{;]*)(?:;?\s*$|\{([\s\S]*)\}\s*$)/i.exec(text) : null;
          if (!m) continue;
          const at = m[1].toLowerCase();
          if (m[3] === undefined) {
            if (at === 'layer') for (const n of m[2].split(',')) layerOf(lay, n);
            continue;
          }
          if (at === 'media' ? !mediaOk(view, m[2]) : at === 'supports' && /^\s*not\b/i.test(m[2])) continue;
          // inside a rule the block holds that rule's declarations and nested rules: it is read as the rule
          walk(parse(parent ? parent + '{' + m[3] + '}' : m[3]), '', depth + 1, at === 'layer' ? layerOf(lay, m[2]) : lay);
        } catch {}
      }
    };
    const sheets: any[] = [];
    try {
      const own = root.styleSheets;
      if (own) for (let i = 0; i < own.length; i++) sheets.push(own[i]);
      else if (root.nodeType === 11) {
        // a shadow root without styleSheets: its <style> elements
        const st = root.querySelectorAll('style');
        for (let i = 0; i < st.length; i++) if (st[i].sheet) sheets.push(st[i].sheet);
      }
      const adopted = root.adoptedStyleSheets;
      for (let i = 0; adopted && i < adopted.length; i++) sheets.push(adopted[i]);
    } catch {}
    for (const sh of sheets) {
      try {
        if (sh.disabled) continue;
        const own = sh.ownerNode;
        const media = sh.media && typeof sh.media.mediaText === 'string' ? sh.media.mediaText : own && own.getAttribute ? own.getAttribute('media') : '';
        base = String(sh.href || (d && d.baseURI) || '');
        if (!mediaOk(view, media)) continue;
        const at = base;
        sheet(sh.cssRules, () => {
          if (sh.href) {
            const got = imported(String(sh.href), at);
            return got ? got.css : null;
          }
          const text = own && String(own.localName || '').toLowerCase() === 'style' ? String(own.textContent || '') : '';
          return text && text.length < 2000000 ? text : null;
        }, '', 0, top);
      } catch {}
    }
    // layers rank in the order they were first named, a layer's own rules after its sub-layers, unlayered rules last
    let n = 0;
    const rank = (node: any) => {
      for (const k of node.seq) rank(k);
      node.rank = ++n;
    };
    rank(top);
    const bm = new Map<string, number>();
    const cand = new Map<any, number>();
    let every = 0; // hiding declarations too many to ask the tree about: every element is checked for them
    let asked = 0;
    let host = 0; // a shadow root's rules for its host: what they could hide there, -1 when they hide nothing
    for (const r of rules) {
      if (!host && r.sel.indexOf(':host') >= 0) host = -1;
      const m = hiders(r.d);
      if (!m) continue;
      for (const p of partsOf(r)) {
        if (p.key === ':host') host = (host > 0 ? host : 0) | m;
        else if (p.key !== '*') bm.set(p.key, (bm.get(p.key) || 0) | m);
        else if (asked++ < 1000) {
          try {
            const els = root.querySelectorAll(p.sel);
            for (let j = 0; j < els.length; j++) cand.set(els[j], (cand.get(els[j]) || 0) | m);
          } catch {}
        } else every |= m;
      }
    }
    return { rules, bm, cand, every, host, idx: {} };
  };
  /** styleRules: what was read, per document (the page's, each same-origin frame's) and per shadow root */
  const styleScopes = new Map<any, any>();
  // The engine has no default style sheet. What the page did not ask for and a browser gives anyway: padding that
  // keeps a box from being empty unless the page takes it away, a list's indent, and that only these elements take a
  // width and a height as they come: the blocks and the controls and pictures. The engine calls more of them blocks
  // (a table's parts, custom elements); with no display declared, those are taken as inline.
  const UA_BOX: Record<string, 1> = { input: 1, button: 1, select: 1, textarea: 1, fieldset: 1, legend: 1, td: 1, th: 1, dialog: 1 };
  const UA_INDENT: Record<string, 1> = { ul: 1, ol: 1, menu: 1, dir: 1 };
  const UA_SIZED: Record<string, 1> = {};
  for (const k of ('address article aside blockquote body center dd details dialog dir div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 ' +
    'header hgroup html li main menu nav ol p pre search section summary ul button input select textarea img video canvas object embed audio meter progress').split(' ')) UA_SIZED[k] = 1;
  /** selector tests left for this extraction: a page that needs more is read on without the declared style */
  let tests = 1000000;
  /** the rules a scope has for one property (k), by the key each selector is filed under; built when first asked for */
  const indexOf = (scope: any, k: string): Map<string, any[]> => {
    let ix = scope.idx[k];
    if (!ix) {
      // Of two that say it with the same selector, in the same layer and with the same weight, only the later one counts.
      ix = scope.idx[k] = new Map();
      const at = new Map<string, number>();
      for (const r of scope.rules) {
        const v = r.d[k];
        if (v === undefined) continue;
        const pre = (v.charCodeAt(0) === 33 ? '!' : '') + r.lay.rank + ' ';
        for (const p of partsOf(r)) {
          let l = ix.get(p.key);
          if (!l) ix.set(p.key, (l = []));
          const i = at.get(pre + p.sel);
          if (i === undefined) {
            at.set(pre + p.sel, l.length);
            l.push(p);
          } else l[i] = p;
        }
      }
    }
    return ix;
  };
  /** the declaration of k that wins among a scope's rules filed under ks that select the element ('!' in front when !important), '' when none */
  const winner = (scope: any, ks: string[], k: string, hit: (sel: string) => boolean): string => {
    const ix = indexOf(scope, k);
    let best = '';
    let bi = false; // !important
    let bl = 0; // layer
    let bs = -1; // specificity, -1 while nothing matched
    let bo = -1; // order
    for (const key of ks) {
      const parts = ix.get(key);
      for (let i = 0; parts && i < parts.length; i++) {
        const p = parts[i];
        const r = p.r;
        const v = r.d[k];
        const imp = v.charCodeAt(0) === 33;
        if (bi && !imp) continue;
        if (!hit(p.sel)) continue;
        if (p.spec < 0) p.spec = specificity(p.sel);
        // among !important declarations the earlier layer wins, and any layer wins over none
        const l = imp ? -r.lay.rank : r.lay.rank;
        if (bs < 0 || imp !== bi || (l !== bl ? l > bl : p.spec !== bs ? p.spec > bs : r.ord > bo)) {
          best = v;
          bi = imp;
          bl = l;
          bs = p.spec;
          bo = r.ord;
        }
      }
    }
    return best;
  };
  const scopeOf = (root: any): any => {
    let scope = styleScopes.get(root);
    if (!scope) styleScopes.set(root, (scope = readStyles(root)));
    return scope;
  };
  /** the element whose style an element inherits: its parent, or the host at the top of a shadow tree */
  const parentOf = (el: any): any => {
    try {
      const p = el.parentNode;
      return !p ? null : p.nodeType === 1 ? p : p.nodeType === 11 && p.host ? p.host : null;
    } catch {
      return null;
    }
  };
  const HOST_KEYS = [':host'];
  /**
   * The declared style of one element (once per extraction): `mask`, what of it could hide text (T_ bits), and `val`,
   * the declared value of a property that wins the cascade, '' when nothing declares it. The rules are its scope's
   * (its document or shadow root) and, for a shadow host, its shadow root's :host rules; var() is resolved.
   */
  const declMemo = new WeakMap<any, any>();
  const declared = (el: any): any => {
    const known = declMemo.get(el);
    if (known) return known;
    const tag = String(el.localName || '').toLowerCase();
    let root: any = null;
    let css: any = null;
    let shadow: any = null;
    try {
      root = el.getRootNode ? el.getRootNode() : null;
    } catch {}
    try {
      css = el.getAttribute('style');
    } catch {}
    try {
      shadow = el.shadowRoot;
    } catch {}
    if (!root || (root.nodeType !== 9 && root.nodeType !== 11)) root = el.ownerDocument || doc;
    const scope = scopeOf(root);
    let host: any = shadow && shadow.nodeType === 11 ? scopeOf(shadow) : null;
    if (host && !host.host) host = null;
    const own = css ? declsOf(String(css)) : null;
    let mask = (own ? hiders(own) : 0) | scope.every | (scope.cand.size ? scope.cand.get(el) || 0 : 0) | (host && host.host > 0 ? host.host : 0);
    let ks: string[] | null = null;
    /** where the element's rules are filed: its tag, its id and classes, and the rules filed under nothing */
    const keys = (): string[] => {
      if (ks) return ks;
      ks = [tag, '*'];
      try {
        const id = el.getAttribute('id');
        if (id) ks.push('#' + String(id).toLowerCase());
        const cl = el.getAttribute('class');
        if (cl) for (const c of String(cl).split(/\s+/)) if (c) ks.push('.' + c.toLowerCase());
      } catch {}
      return ks;
    };
    if (scope.bm.size) for (const k of keys()) mask |= scope.bm.get(k) || 0;
    const matched = new Map<string, boolean>();
    const hitEl = (sel: string): boolean => {
      let hit = matched.get(sel);
      if (hit === undefined) {
        hit = false;
        tests--;
        try {
          hit = !!el.matches(sel);
        } catch {}
        matched.set(sel, hit);
      }
      return hit;
    };
    /** a :host selector of its shadow root: :host, :host(compound), :host-context(compound) (asked of its own ancestors) */
    const hitHost = (sel: string): boolean => {
      const m = HOST_ONLY.exec(sel);
      if (!m) return false;
      if (!m[2]) return !m[1];
      tests--;
      try {
        return m[1] ? !!el.closest(m[2]) : !!el.matches(m[2]);
      } catch {
        return false;
      }
    };
    const memo: Record<string, string> = {};
    /** the winning declaration, var() not resolved */
    const raw = (k: string): string => {
      const had = memo[k];
      if (had !== undefined) return had;
      let v = winner(scope, keys(), k, hitEl);
      if (host) {
        // the page's rules for the host win over its shadow root's, except an !important there
        const hv = winner(host, HOST_KEYS, k, hitHost);
        if (hv && (hv.charCodeAt(0) === 33 || !v)) v = hv;
      }
      const mine = own ? own[k] : undefined;
      // inline wins over every rule, except a rule's !important over a plain inline value
      return (memo[k] = mine && (mine.charCodeAt(0) === 33 || v.charCodeAt(0) !== 33) ? bare(mine) : bare(v));
    };
    const val = (k: string): string => {
      let v = raw(k);
      // var(--x, fallback): the custom property is inherited, so it is looked for on the element and then up the tree
      for (let i = 0; i < 8 && v.indexOf('var(') >= 0; i++) {
        const next = v.replace(VAR_REF, (all: string, name: string, fb: string | undefined) => {
          for (let e = el, n = 0; e && n < 200; e = parentOf(e), n++) {
            const c = e === el ? raw(name) : declared(e).raw(name);
            if (c !== '' && c !== 'inherit' && c !== 'unset') return c === 'initial' ? (fb !== undefined ? fb.trim() : all) : c;
          }
          return fb !== undefined ? fb.trim() : all;
        });
        if (next === v) break;
        v = next;
      }
      return v;
    };
    const d = { tag, mask, val, raw };
    declMemo.set(el, d);
    return d;
  };
  /** a declared value that sets something: not left out, none or a keyword that undoes it */
  const given = (v: string): boolean => v !== '' && v !== 'none' && v !== 'initial' && v !== 'unset' && v !== 'inherit' && v !== 'revert';

  /** the declared font size is zero, on the element or inherited (em and % are of the parent's, rem of the root's) */
  const fsMemo = new WeakMap<any, boolean>();
  const fsZero = (el: any): boolean => {
    const known = fsMemo.get(el);
    if (known !== undefined) return known;
    let zero = false;
    if (tests > 0) {
      const up = parentOf(el);
      const inherited = up ? fsZero(up) : false;
      const d = declared(el);
      zero = inherited;
      if (inherited || d.mask & T_FS) {
        const v = d.val('fs');
        if (v !== '' && v !== 'inherit' && v !== 'unset') {
          if (px(v) === 0) zero = true;
          else if (/\drem\b/.test(v)) zero = !!el.ownerDocument && el.ownerDocument.documentElement !== el && fsZero(el.ownerDocument.documentElement);
          else zero = /\d(?:em|ex|ch|%)|^(?:smaller|larger)$/.test(v) ? inherited : false;
        }
      }
    }
    fsMemo.set(el, zero);
    return zero;
  };

  /** cascade: the same answers as declared() gives, from the computed style */
  const PROPS: Record<string, string> = { op: 'opacity', clip: 'clip', cp: 'clipPath', pos: 'position', disp: 'display', l: 'left', t: 'top', ml: 'marginLeft', mt: 'marginTop', w: 'width', h: 'height', mw: 'maxWidth', mh: 'maxHeight', nw: 'minWidth', nh: 'minHeight', ox: 'overflowX', oy: 'overflowY', pt: 'paddingTop', pr: 'paddingRight', pb: 'paddingBottom', pl: 'paddingLeft', fg: 'flexGrow', fb: 'flexBasis', an: 'animationName', tf: 'transform', ti: 'textIndent' };
  const INITIAL = /^(?:auto|none|normal|visible|static|0px|0)$/;
  const computed = (cs: any): any => {
    const val = (k: string): string => {
      const v = String((PROPS[k] && cs[PROPS[k]]) || '');
      return INITIAL.test(v) && !/^(?:op|w|h|mw|mh|l|t)$/.test(k) ? '' : v === 'auto' || v === 'none' ? '' : v;
    };
    const d: Record<string, string> = {};
    const ox = val('ox');
    const pos = val('pos');
    const tf = val('tf');
    // the ones that can hide, read only where they could
    if (ox || val('oy')) for (const k of ['w', 'h', 'mw', 'mh', 'ox', 'oy']) d[k] = val(k);
    if (pos) for (const k of ['l', 't', 'ml', 'mt']) d[k] = val(k);
    if (tf) d.tf = tf;
    d.ti = val('ti');
    for (const k in d) if (!d[k]) delete d[k];
    return { mask: hiders(d), val };
  };
  const ruleHides = (el: any, cs: any, tag: string): 0 | 1 | 2 | 4 => {
    if (tests <= 0) return 0;
    const { mask, val } = cascade ? computed(cs) : declared(el);
    const frame = tag === 'iframe' || tag === 'frame';
    const boxed = !!(mask & T_SIZE && mask & T_OVER); // a size alone hides nothing, clipping alone neither
    // font-size is inherited and hides text, not the element: see fsZero
    if (!(mask & ~(T_SIZE | T_OVER | T_FS)) && !boxed && !frame) return 0;
    /** no animation runs on it: one may end anywhere (a fade-in starts at opacity 0), so where it starts says nothing */
    const still = (): boolean => {
      const an = val('an');
      return an === '' || an === 'none';
    };
    if (mask & T_OP && noOpacity(val('op')) && still()) return 1;
    if (mask & T_SC && zeroScale(val('tf')) && still()) return 1;
    if ((mask & T_CLIP && noClip(val('clip'))) || (mask & T_CP && noClipPath(val('cp')))) return 2;
    if (mask & T_TI && far(val('ti'))) return 2; // image-replacement text
    if (frame) {
      // a frame of no size is a tracking pixel: what it holds is not shown
      const side = (k: string, attr: string): number => {
        const v = val(k);
        return v !== '' ? px(v) : parseFloat(el.getAttribute(attr) || '');
      };
      if (side('w', 'width') <= 2 || side('h', 'height') <= 2) return 1;
    }
    if (!boxed && !(mask & (T_L | T_T))) return 0;
    const pos = val('pos');
    const positioned = pos !== '' && pos !== 'static';
    const lifted = pos === 'absolute' || pos === 'fixed';
    if (boxed && (positioned || el.firstChild)) {
      let disp = String((cs && cs.display) || '');
      if (disp === 'block' && !UA_SIZED[tag] && val('disp') === '') disp = 'inline';
      if (disp !== 'contents' && disp !== 'none') {
        // a flex or grid item is a block whatever it is (a span takes a width there)
        const up = parentOf(el);
        const ps = up ? styleOf(up) : null;
        if (ps && /^(?:inline-)?(?:flex|grid)$/.test(String(ps.display || ''))) disp = 'block';
      }
      // an inline box and a table's parts take no width or height (out of the flow, everything is a block)
      if (disp !== 'contents' && (lifted || !(disp === 'inline' || disp.slice(0, 5) === 'table'))) {
        // a flex item that grows is as large as its share, one with a basis as large as that, whatever its width says
        const basis = val('fb');
        const grows = parseFloat(val('fg')) > 0 || (basis !== '' && basis !== 'auto' && px(basis) !== 0);
        const ua = !!UA_BOX[tag]; // padded unless the page says otherwise
        /** no extent along one axis (k: 'w' or 'h') while clipping there: nothing inside it shows */
        const flat = (size: number, max: number, k: string, pad1: string, pad2: string, over: string, indent: boolean): boolean =>
          clipped(val(over)) && ((!!(mask & max) && tiny(val('m' + k))) || (!!(mask & size) && !grows && tiny(val(k)))) && !roomy(val('n' + k)) && !(val(pad1) === '' ? indent : nonZero(val(pad1))) && !(val(pad2) === '' ? ua : nonZero(val(pad2)));
        // a clipped box of no size is the classic sr-only recipe when taken out of the flow; otherwise a collapsed panel
        if ((flat(T_W, T_MW, 'w', 'pl', 'pr', 'ox', ua || !!UA_INDENT[tag]) || flat(T_H, T_MH, 'h', 'pt', 'pb', 'oy', ua)) && still()) return lifted ? 2 : 4;
      }
    }
    if (!positioned) return 0;
    /**
     * how far the box is moved along one axis: its offset, its margin and its transform add up. An offset or margin
     * that cannot be told (left:50% beside margin-left:-1000px, a centred box) leaves it unknown; a translation by a
     * percentage counts as none.
     */
    const offset = (side: string, margin: string, y: number): number => {
      const part = (v: string): number => (v === '' || v === 'auto' ? 0 : px(v));
      return part(val(side)) + part(val(margin)) + shift(val('tf'), y);
    };
    // parked off the top or left edge of the document, where no amount of scrolling reaches it
    if (((mask & T_L && parked(el, offset('l', 'ml', 0), val('w'))) || (mask & T_T && parked(el, offset('t', 'mt', 1), val('h')))) && still()) return 2;
    return 0;
  };

  /** what shows as a picture, whatever the font size (an <img> is drawn, its alt is what it says) */
  const PICTURE: Record<string, 1> = { img: 1, svg: 1, video: 1, canvas: 1, iframe: 1, object: 1, embed: 1 };
  /** font-size:0 hides the text of an element, not a picture (read from the declared style where the engine's computed one does not know it) */
  const noFont = (el: any, cs: any, tag: string): boolean => !PICTURE[tag] && (styleRules ? fsZero(el) : cs.fontSize === '0px');

  /** under visibility:hidden or font-size:0, does a descendant set them back? (the first 400 are asked) */
  // ── ink: text drawn in the colour of what is behind it, or in no colour at all ─────────────────────────────
  // Only with layout (the computed colours are real there). The background is the nearest one an ancestor (or the
  // element) paints; an image or something positioned that may be drawn between (a hero picture, an overlay) leaves
  // it unknown, and text with a shadow, a stroke or a background clipped to it always shows. src/style.ts reads the
  // same from the declared style for the wire tier, with the same threshold.
  const rgba = (v: string): number[] | null => {
    const m = /^rgba?\(([^()]*)\)$/.exec(String(v || '').trim());
    if (!m) return v === 'transparent' ? [0, 0, 0, 0] : null;
    const p = m[1].split(/\s*[,/]\s*|\s+/).filter((x) => x !== '');
    const n = p.map((x) => (x.slice(-1) === '%' ? parseFloat(x) / 100 : parseFloat(x)));
    if (n.length < 3 || n.some((x) => x !== x)) return null;
    return [n[0], n[1], n[2], n.length > 3 ? n[3] : 1];
  };
  const blend = (t: number[], u: number[]): number[] => [t[0] * t[3] + u[0] * (1 - t[3]), t[1] * t[3] + u[1] * (1 - t[3]), t[2] * t[3] + u[2] * (1 - t[3]), 1];
  const lum = (c: number[]): number => {
    const ch = (x: number) => (x / 255 <= 0.03928 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4);
    return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
  };
  /** what an element is drawn inside: its slot when a web component places it, the component when it is at the top of one */
  const drawnIn = (el: any): any => {
    try {
      return el.assignedSlot || el.parentElement || (el.getRootNode && el.getRootNode().host) || null;
    } catch {
      return el.parentElement;
    }
  };
  const INKLESS = 1.06;
  /** a colour as the browser computes it, in any notation (oklch(…), color(srgb …)), as red, green, blue and alpha */
  let pen: any = null;
  const inks = new Map<string, number[] | null>();
  const colour = (v: string): number[] | null => {
    let c = inks.get(v);
    if (c === undefined) {
      c = rgba(v);
      if (!c && v) try {
        const g = penOf();
        g.fillStyle = '#010203';
        g.fillStyle = v;
        if (g.fillStyle !== '#010203') {
          g.clearRect(0, 0, 16, 16);
          g.fillRect(0, 0, 16, 16);
          const d = g.getImageData(0, 0, 1, 1).data;
          c = [d[0], d[1], d[2], d[3] / 255];
        }
      } catch {}
      inks.set(v, c);
    }
    return c;
  };
  /** a canvas of our own, never on the page */
  const penOf = (): any => pen || (pen = new win.OffscreenCanvas(16, 16).getContext('2d', { willReadFrequently: true }));
  /** no person tells the two apart: next to no contrast, and the same hue */
  const alike = (a: number[], b: number[]): boolean => {
    const x = lum(a);
    const y = lum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) < INKLESS && Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])) <= 24;
  };

  /** the nearest colour an element's ancestors paint (null: a picture or gradient is there); over: something else may lie between */
  const behindMemo = new WeakMap<any, { c: number[] | null; over: boolean; text: any }>();
  const behind = (el: any): { c: number[] | null; over: boolean; text: any } => {
    let b = behindMemo.get(el);
    if (b) return b;
    const up = drawnIn(el);
    const s = styled(el);
    b = up ? { ...behind(up) } : { c: baseOf(s), over: viewOf(el) !== win, text: null };
    if (s) {
      if (String(s.webkitBackgroundClip || s.backgroundClip || '') === 'text') b.text = el;
      else if (String(s.backgroundImage || 'none') !== 'none') b.c = null;
      else {
        const c = colour(String(s.backgroundColor || ''));
        if (!c) b.c = null;
        else if (c[3] >= 1) b = { c, over: false, text: b.text };
        else if (c[3] > 0) b.c = b.c ? blend(c, b.c) : null;
      }
      if (String(s.position || 'static') !== 'static') b.over = true;
    }
    behindMemo.set(el, b);
    return b;
  };
  /** what a document is drawn on: white, or the dark grey of a page that asks for a dark scheme only */
  const baseOf = (s: any): number[] => (/^(?:only )?dark$/.test(String((s && s.colorScheme) || '')) ? [18, 18, 18, 1] : [255, 255, 255, 1]);

  // ── what is painted at a spot ──────────────────────────────────────────────────────────────────────────────
  // For the few texts whose ancestors do not settle it (a picture, a gradient, a colour like the text's own): everything
  // drawn under the text at a few points of it, in the order the browser paints it (z-index, stacking contexts, slots,
  // frames), blended with its real opacity. A picture that cannot be read is anything between black and white, so the
  // result is a range: a dark scrim over an unread photo still settles that white text shows.
  type Range = { lo: number[]; hi: number[] };
  /** where an element stands in the painting order: keys to compare entry by entry (level, then document order) */
  type Place = { own: number[] | null; kids: number[]; pos: number[]; alpha: number; odd: boolean; fixed: boolean; flex: boolean };
  type Stage = { rows: Map<number, any[]>; tall: any[]; at: Map<any, number>; end: Map<any, number>; whole: boolean };
  const BAND = 64;
  const stages = new Map<any, Stage>();
  const styles = new Map<any, any>();
  const styled = (el: any): any => {
    let s = styles.get(el);
    if (s === undefined) styles.set(el, (s = styleOf(el)));
    return s;
  };
  const rects = new Map<any, any>();
  const boxOf = (el: any): any => {
    let r = rects.get(el);
    if (r === undefined) rects.set(el, (r = rectOf(el)));
    return r;
  };
  /** every element of a document in the order it is drawn, filed by the strips of the page it reaches into */
  const stageOf = (d: any): Stage => {
    let st = stages.get(d);
    if (st) return st;
    st = { rows: new Map(), tall: [], at: new Map(), end: new Map(), whole: true };
    let i = 0;
    const go = (el: any, depth: number): void => {
      if (i > 30000 || depth > 600) {
        st!.whole = false;
        return;
      }
      st!.at.set(el, ++i);
      const r = boxOf(el);
      if (r && r.width > 0 && r.height > 0) {
        const from = Math.floor(r.top / BAND);
        const to = Math.floor(r.bottom / BAND);
        if (to - from > 12) st!.tall.push(el);
        else
          for (let k = from; k <= to; k++) {
            const row = st!.rows.get(k);
            if (row) row.push(el);
            else st!.rows.set(k, [el]);
          }
      }
      let kids: any = null;
      if (el.localName === 'slot') kids = el.assignedElements ? el.assignedElements() : null;
      if (!kids || !kids.length) kids = (el.shadowRoot || el).children;
      for (let k = 0; k < kids.length; k++) go(kids[k], depth + 1);
      st!.end.set(el, i);
    };
    try {
      go(d.documentElement, 0);
    } catch {
      st.whole = false;
    }
    stages.set(d, st);
    return st;
  };
  const LAYERED = /transform|opacity|filter|perspective|isolation|mask|clip-path/;
  const SVG = 'http://www.w3.org/2000/svg';
  /** elements that paint something of their own besides a background */
  const PAINTS: Record<string, 1> = { img: 1, canvas: 1, video: 1, iframe: 1, frame: 1, object: 1, embed: 1 };
  const given_ = (v: any): boolean => !!v && v !== 'none' && v !== 'normal' && v !== 'auto';
  const places = new Map<any, Place>();
  const TOP: Place = { own: [], kids: [], pos: [], alpha: 1, odd: false, fixed: false, flex: false };
  const placeOf = (el: any, st: Stage): Place => {
    let p = places.get(el);
    if (p) return p;
    const up = drawnIn(el);
    const P = up ? placeOf(up, st) : TOP;
    const s = styled(el);
    const at = st.at.get(el) || 0;
    if (!s) p = { ...P, own: null };
    else {
      const pos = String(s.position || 'static');
      const z = s.zIndex === 'auto' || s.zIndex === '' ? null : parseInt(s.zIndex, 10);
      const o = parseFloat(s.opacity);
      const layer = pos === 'fixed' || pos === 'sticky' || (z !== null && (pos !== 'static' || P.flex)) || o < 1 || given_(s.transform) || given_(s.translate) || given_(s.scale) || given_(s.rotate) || given_(s.filter) || given_(s.backdropFilter) || given_(s.perspective) || given_(s.clipPath) || given_(s.maskImage || s.webkitMaskImage) || given_(s.mixBlendMode) || s.isolation === 'isolate' || LAYERED.test(s.willChange || '') || /paint|layout|strict|content/.test(s.contain || '');
      let own: number[] | null = null;
      if (layer || pos !== 'static') own = P.pos.concat((layer && z) || 0, at);
      else if (s.cssFloat && s.cssFloat !== 'none') own = P.kids.concat(-0.2, at);
      p = {
        own,
        kids: own || P.kids,
        pos: layer ? own! : P.pos,
        alpha: P.alpha * (o >= 0 ? o : 1),
        // drawn through something that changes its colours or its shape: what it looks like cannot be told
        odd: P.odd || given_(s.mixBlendMode) || given_(s.clipPath) || given_(s.maskImage || s.webkitMaskImage) || /brightness|invert|contrast|opacity|hue|sepia|saturate/.test(s.filter || ''),
        fixed: P.fixed || pos === 'fixed',
        flex: /flex|grid/.test(s.display || ''),
      };
    }
    places.set(el, p);
    return p;
  };
  /** does a come before b in the painting order? */
  const before = (a: number[], b: number[]): boolean => {
    for (let i = 0; i < a.length && i < b.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
    return a.length < b.length;
  };
  const ANY: Range = { lo: [0, 0, 0, 1], hi: [255, 255, 255, 1] };
  const over = (c: number[], a: number, u: Range): Range => {
    const k = [c[0], c[1], c[2], c[3] * a];
    return { lo: blend(k, u.lo), hi: blend(k, u.hi) };
  };
  /** something is there and may be any colour, or not be there after all */
  const anything = (a: number, u: Range): Range => ({ lo: blend([0, 0, 0, a], u.lo), hi: blend([255, 255, 255, a], u.hi) });

  /** a list split at its commas outside parentheses and quotes */
  const lists = new Map<string, string[]>();
  const parts = (v: string): string[] => {
    let l = lists.get(v);
    if (!l) lists.set(v, (l = splitSel(v).map((x) => x.trim())));
    return l;
  };
  /**
   * The colour of a gradient at a point of its box (0 to 1 across and down). Null: it cannot be told; then its colours alone
   * decide, when they are all alike.
   */
  const gradients = new Map<string, { kind: string; angle: string; stops: { c: number[]; at: string }[] } | null>();
  const gradientAt = (v: string, w: number, h: number, fx: number, fy: number, simple: boolean): number[] | null => {
    let g = gradients.get(v);
    if (g === undefined) {
      const m = /^(?:-webkit-)?(repeating-)?(linear|radial|conic)-gradient\((.*)\)$/i.exec(v);
      g = null;
      if (m) {
        const xs = parts(m[3]);
        const stops: { c: number[]; at: string }[] = [];
        let head = '';
        let fine = true;
        xs.forEach((x, i) => {
          const q = /^((?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\((?:[^()]|\([^()]*\))*\)|#[0-9a-f]{3,8}|[a-z]+)\s*(.*)$/i.exec(x);
          const c = q ? colour(q[1]) : null;
          if (c) stops.push({ c, at: q![2] });
          else if (i === 0) head = x;
          else if (!/^-?[\d.]+%$/.test(x)) fine = false;
        });
        if (stops.length && fine) g = { kind: (m[1] || '') + m[2].toLowerCase(), angle: head, stops };
      }
      gradients.set(v, g);
    }
    if (!g) return null;
    const first = g.stops[0].c;
    if (g.stops.every((x) => Math.abs(x.c[3] - first[3]) < 0.02 && (first[3] < 0.02 || alike(x.c, first)))) return first;
    if (g.kind !== 'linear' || !simple || !(w > 0) || !(h > 0)) return null;
    let deg = 180;
    const t = /^(-?[\d.]+)deg$/.exec(g.angle);
    if (t) deg = parseFloat(t[1]);
    else if (/^to /.test(g.angle)) {
      const dx = /right/.test(g.angle) ? 1 : /left/.test(g.angle) ? -1 : 0;
      const dy = /bottom/.test(g.angle) ? 1 : /top/.test(g.angle) ? -1 : 0;
      deg = dx && dy ? (Math.atan2(dx * h, -dy * w) * 180) / Math.PI : dx ? dx * 90 : dy > 0 ? 180 : 0;
    } else if (g.angle) return null;
    const rad = (deg * Math.PI) / 180;
    const sx = Math.sin(rad);
    const sy = -Math.cos(rad);
    const len = Math.abs(w * sx) + Math.abs(h * sy);
    const f = ((fx - 0.5) * w * sx + (fy - 0.5) * h * sy) / len + 0.5;
    // where the stops stand; those without a place share the way between their neighbours
    const at = g.stops.map((x) => (/%/.test(x.at) ? parseFloat(x.at) / 100 : /px/.test(x.at) ? parseFloat(x.at) / len : NaN));
    if (at[0] !== at[0]) at[0] = 0;
    if (at[at.length - 1] !== at[at.length - 1]) at[at.length - 1] = 1;
    for (let i = 1; i < at.length; i++) {
      if (at[i] === at[i]) {
        at[i] = Math.max(at[i], at[i - 1]);
        continue;
      }
      let j = i;
      while (at[j] !== at[j]) j++;
      for (let k = i; k < j; k++) at[k] = at[i - 1] + ((at[j] - at[i - 1]) * (k - i + 1)) / (j - i + 1);
    }
    if (f <= at[0]) return first;
    for (let i = 1; i < at.length; i++) {
      if (f > at[i]) continue;
      const k = at[i] > at[i - 1] ? (f - at[i - 1]) / (at[i] - at[i - 1]) : 1;
      const p = g.stops[i - 1].c;
      const q = g.stops[i].c;
      const al = p[3] + (q[3] - p[3]) * k;
      // (blended with the alpha multiplied in, as browsers do)
      return al <= 0 ? [0, 0, 0, 0] : [0, 1, 2].map((n) => (p[n] * p[3] * (1 - k) + q[n] * q[3] * k) / al).concat(al);
    }
    return g.stops[g.stops.length - 1].c;
  };

  /** a picture's pixels, 16 by 16; null when they cannot be read (another site's, not loaded, blocked) */
  const pictures = new Map<any, any>();
  const pixels = (el: any): any => {
    let d = pictures.get(el);
    if (d !== undefined) return d;
    d = null;
    try {
      const tag = el.localName;
      const w = tag === 'canvas' ? el.width : el.naturalWidth;
      const h = tag === 'canvas' ? el.height : el.naturalHeight;
      if (pictures.size < 40 && (tag === 'canvas' || el.complete) && w > 0 && h > 0) {
        const g = penOf();
        g.clearRect(0, 0, 16, 16);
        g.drawImage(el, 0, 0, 16, 16);
        d = g.getImageData(0, 0, 16, 16).data;
        let clear = true;
        for (let i = 3; i < d.length && clear; i += 4) clear = d[i] < 8;
        // all clear: a canvas drawn by the graphics card reads so as well, and so does the 24 by 24 blank that stands for a picture that was not downloaded
        if (clear && (tag === 'canvas' || (w === 24 && h === 24))) d = null;
      }
    } catch {
      d = null;
      pen = null; // (a canvas that took another site's picture can never be read again)
    }
    pictures.set(el, d);
    return d;
  };

  /** what one element paints at x, y, laid over u */
  const painted = (el: any, x: number, y: number, a: number, odd: boolean, u: Range): Range => {
    const s = styled(el);
    const r = boxOf(el);
    const tag = el.localName;
    const start = u;
    if (el.namespaceURI === SVG && tag !== 'svg') {
      const f = String(s.fill || '');
      if (f === 'none' || typeof el.isPointInFill !== 'function') return /^(?:image|foreignObject|use)$/.test(tag) ? anything(a, u) : u;
      const c = colour(f);
      const alpha = a * (parseFloat(s.fillOpacity) >= 0 ? parseFloat(s.fillOpacity) : 1);
      try {
        const m = el.getScreenCTM().inverse();
        const pt = el.ownerSVGElement.createSVGPoint();
        pt.x = x;
        pt.y = y;
        if (!el.isPointInFill(pt.matrixTransform(m))) return u;
      } catch {
        return anything(alpha, u);
      }
      return c && !odd ? over(c, alpha, u) : anything(alpha, u);
    }
    u = backdrop(s, r, x, y, a, u);
    if (tag === 'img') {
      const d = el.getAttribute('src') || el.currentSrc ? pixels(el) : undefined;
      if (d) {
        const i = 4 * (16 * Math.max(0, Math.min(15, Math.floor((16 * (y - r.top)) / r.height))) + Math.max(0, Math.min(15, Math.floor((16 * (x - r.left)) / r.width))));
        u = over([d[i], d[i + 1], d[i + 2], d[i + 3] / 255], a, u);
      } else if (d === null) u = anything(a, u);
    } else if (tag === 'canvas') {
      const d = pixels(el);
      u = d && d[4 * 136 + 3] > 250 ? over([d[544], d[545], d[546], 1], a, u) : anything(a, u);
    } else if (tag === 'video') {
      if (el.currentSrc || el.poster || el.srcObject || el.firstElementChild) u = anything(a, u);
    } else if (tag === 'iframe' || tag === 'frame' || tag === 'object' || tag === 'embed') u = anything(a, u);
    return odd && u !== start ? anything(a, start) : u;
  };
  /** a style's background colour and pictures at x, y of the box r */
  const backdrop = (s: any, r: any, x: number, y: number, a: number, u: Range): Range => {
    if (String(s.webkitBackgroundClip || s.backgroundClip || '') === 'text') return u; // it is the text's colour
    const c = colour(String(s.backgroundColor || ''));
    if (!c) u = anything(a, u);
    else if (c[3] > 0) u = over(c, a, u);
    const img = String(s.backgroundImage || 'none');
    if (img !== 'none') {
      // the box is filled by one copy of it, as far as gradients go
      const simple = /^(?:auto|cover|100%(?: 100%)?)(?:, (?:auto|cover|100%(?: 100%)?))*$/.test(String(s.backgroundSize || 'auto')) && !/fixed/.test(s.backgroundAttachment || '');
      const xs = parts(img);
      for (let i = xs.length - 1; i >= 0; i--) {
        if (xs[i] === 'none') continue;
        const g = gradientAt(xs[i], r.width, r.height, (x - r.left) / r.width, (y - r.top) / r.height, simple);
        // (a pattern may leave the spot free: its colour is there or it is not)
        if (!g) u = anything(a, u);
        else if (simple) u = over(g, a, u);
        else {
          const v = over(g, a, u);
          u = { lo: [0, 1, 2].map((n) => Math.min(u.lo[n], v.lo[n])).concat(1), hi: [0, 1, 2].map((n) => Math.max(u.hi[n], v.hi[n])).concat(1) };
        }
      }
    }
    return u;
  };

  /** the box of ::before or ::after, when it is laid over its element or the box that element is placed in */
  const pseudoBox = (el: any, s: any): any => {
    let a = el;
    while (a && String((styled(a) || {}).position || 'static') === 'static' && !given_((styled(a) || {}).transform)) a = drawnIn(a);
    const b = boxOf(a || el.ownerDocument.documentElement);
    const as = styled(a || el) || {};
    const w = parseFloat(s.width);
    const h = parseFloat(s.height);
    const left = b.left + (parseFloat(as.borderLeftWidth) || 0) + parseFloat(s.left) + (parseFloat(s.marginLeft) || 0);
    const top = b.top + (parseFloat(as.borderTopWidth) || 0) + parseFloat(s.top) + (parseFloat(s.marginTop) || 0);
    return w > 0 && h > 0 && left === left && top === top ? { left, top, width: w, height: h, right: left + w, bottom: top + h } : null;
  };
  const pseudos = new Map<any, { s: any; r: any; key: number[] }[]>();
  const pseudosOf = (el: any, st: Stage): { s: any; r: any; key: number[] }[] => {
    let ps = pseudos.get(el);
    if (ps) return ps;
    ps = [];
    for (const side of ['::before', '::after']) {
      let s: any = null;
      try {
        s = viewOf(el).getComputedStyle(el, side);
      } catch {}
      if (!s || s.content === 'none' || s.content === 'normal' || s.display === 'none' || s.visibility === 'hidden' || !/^(?:absolute|fixed)$/.test(s.position)) continue;
      const none = colour(String(s.backgroundColor || ''));
      if (none && none[3] === 0 && String(s.backgroundImage || 'none') === 'none') continue;
      const r = pseudoBox(el, s);
      if (!r) continue;
      const P = placeOf(el, st);
      const z = parseInt(s.zIndex, 10);
      ps.push({ s, r, key: P.pos.concat(z === z ? z : 0, side === '::before' ? st.at.get(el)! + 0.1 : st.end.get(el)! + 0.1) });
    }
    pseudos.set(el, ps);
    return ps;
  };
  const inside = (r: any, x: number, y: number): boolean => r.left <= x && r.right >= x && r.top <= y && r.bottom >= y;

  /** a gradient of one colour: a point of it speaks for all */
  const fades = (el: any, s: any): boolean => {
    let v = fadeMemo.get(el);
    if (v === undefined) {
      const r = boxOf(el);
      v = parts(String(s.backgroundImage)).every((g) => !/gradient/.test(g) || !!gradientAt(g, r.width, r.height, 0.5, 0.5, false));
      fadeMemo.set(el, v);
    }
    return v;
  };
  const fadeMemo = new Map<any, boolean>();

  /** everything painted under the text of el at x, y */
  /** what an element paints, read once: where it stands in the order (null: only its ::before or ::after shows), and its colour when it is one opaque box */
  type Paint = { key: number[] | null; full?: number[]; shaded: boolean; sides: { s: any; r: any; key: number[] }[] };
  const paints = new Map<any, Paint | null>();
  /** the background of the root, or of the body when the root has none, is painted on the page itself: under everything, however small the box */
  const toCanvas = (c: any): boolean => {
    const d = c.ownerDocument;
    if (c === d.documentElement) return true;
    const h = styled(d.documentElement);
    return c === d.body && !!h && h.backgroundImage === 'none' && h.backgroundColor === 'rgba(0, 0, 0, 0)';
  };
  const paintOf = (c: any, st: Stage): Paint | null => {
    let p = paints.get(c);
    if (p !== undefined) return p;
    p = null;
    const s = styled(c);
    const r = boxOf(c);
    if (s && r && s.visibility === 'visible') {
      const img = s.backgroundImage !== 'none';
      const bg = s.backgroundColor;
      const sides = pseudosOf(c, st);
      const more = !!PAINTS[c.localName] || (c.namespaceURI === SVG && c.localName !== 'svg');
      const own = img || more || bg !== 'rgba(0, 0, 0, 0)';
      if (own || sides.length) {
        p = { key: null, shaded: img && /gradient/.test(s.backgroundImage), sides };
        if (own) {
          const P = placeOf(c, st);
          const flat = more || String(s.display || '').slice(0, 6) === 'inline';
          const up = drawnIn(c);
          p.key = toCanvas(c) ? [-2e9, st.at.get(c) || 0] : P.own ? P.own.concat(-1e9, 0) : (up ? placeOf(up, st).kids : []).concat(flat ? -0.1 : -0.3, st.at.get(c) || 0);
          // what an opaque box of one colour lies on is of no matter
          const f = !img && !more && P.alpha === 1 && !P.odd && s.backgroundClip !== 'text' ? colour(bg) : null;
          if (f && f[3] >= 1) p.full = f;
        }
      }
    }
    paints.set(c, p);
    return p;
  };
  let covered = false; // told by the last under(): a plain opaque box lies over the text there
  let drawn = false; // … and a canvas that reads as empty is under it: a script may have drawn on it, or nothing did
  let even = false; // … and nothing but its own ancestors, in one colour or an unread picture each, is under it
  const under = (el: any, x: number, y: number): Range => {
    const d = el.ownerDocument;
    const st = stageOf(d);
    let cover = false;
    let same = true;
    covered = even = drawn = false;
    if (!st.whole) return ANY;
    const view = viewOf(el);
    const mine = placeOf(el, st);
    const text = mine.kids.concat(-0.1, (st.at.get(el) || 0) + 0.05);
    const kin = new Set<any>();
    for (let a = el; a; a = drawnIn(a)) kin.add(a);
    const found: { key: number[]; put: (u: Range) => Range; full?: number[] }[] = [];
    const tried = new Set<any>();
    const look = (c: any): void => {
      if (tried.has(c)) return;
      tried.add(c);
      const p = paintOf(c, st);
      if (!p) return;
      const r = boxOf(c);
      const P = placeOf(c, st);
      // what is fixed to the window goes along with it: as large as the window, it is under every part of the page
      const loose = P.fixed && !mine.fixed;
      const all = (loose && r.width >= view.innerWidth * 0.9 && r.height >= view.innerHeight * 0.9) || (p.key !== null && p.key[0] === -2e9);
      for (const q of p.sides) {
        if ((!inside(q.r, x, y) && !all) || !before(q.key, text) || shut(c, x, y, kin)) continue;
        same = false;
        found.push({ key: q.key, put: (u) => (P.odd && !kin.has(c) ? anything(P.alpha, u) : backdrop(q.s, q.r, x, y, P.alpha * (parseFloat(q.s.opacity) >= 0 ? parseFloat(q.s.opacity) : 1), u)) });
      }
      if (!p.key || P.alpha === 0 || !(all || (!loose && inside(r, x, y)))) return;
      if (!before(p.key, text)) {
        // over the text: only what is plainly there and opaque counts, and not what is fixed to the window (a cookie notice, a menu bar)
        if (cover || P.fixed || P.odd || P.alpha < 0.97 || el.contains(c)) return;
        const v = painted(c, x, y, P.alpha, false, ANY);
        if (v.hi[0] - v.lo[0] < 8 && (kin.has(c) || lifted(c, kin)) && !shut(c, x, y, kin)) cover = true;
        return;
      }
      if (shut(c, x, y, kin)) return;
      if (c.localName === 'canvas') drawn = true;
      if (!kin.has(c) || (p.shaded && !fades(c, styled(c)))) same = false;
      found.push({ key: p.key, full: p.full, put: (u) => painted(c, all ? r.left + r.width / 2 : x, all ? r.top + r.height / 2 : y, P.alpha, P.odd && !kin.has(c), u) });
    };
    // (its ancestors as well: what ::before of one paints may reach out of its box)
    for (const list of [st.rows.get(Math.floor(y / BAND)) || [], st.tall]) for (const c of list) if (inside(boxOf(c), x, y)) look(c);
    for (const c of kin) look(c);
    if (d.body) look(d.body); // (its text may be placed outside of it)
    for (const c of fixedOf(d, st)) look(c);
    found.sort((p, q) => (before(p.key, q.key) ? -1 : 1));
    let u: Range;
    for (let i = found.length - 1; i >= 0; i--) {
      const f = found[i].full;
      if (!f) continue;
      u = { lo: f, hi: f };
      for (let k = i + 1; k < found.length; k++) u = found[k].put(u);
      covered = cover;
      even = same;
      return u;
    }
    const frame = view !== win ? view.frameElement : null;
    if (frame) {
      const fr = boxOf(frame);
      u = under(frame, fr.left + frame.clientLeft + x, fr.top + frame.clientTop + y);
      u = backdrop(styled(frame), fr, 0, 0, 1, u);
    } else {
      const c = baseOf(styled(d.documentElement));
      u = { lo: c, hi: c };
    }
    for (const f of found) u = f.put(u);
    covered = cover;
    even = same;
    return u;
  };
  /** the opacity of an element with that of everything it is in */
  const solidMemo = new Map<any, number>();
  /** the elements read that are not fully opaque (boxHides) */
  const thin = new Set<any>();
  const solid = (el: any): number => {
    if (!thin.size) return 1;
    let v = solidMemo.get(el);
    if (v === undefined) {
      const up = drawnIn(el);
      const o = thin.has(el) ? parseFloat(styled(el).opacity) : 1;
      solidMemo.set(el, (v = (up ? solid(up) : 1) * (o >= 0 ? o : 1)));
    }
    return v;
  };
  /** the elements fixed to the window that paint something (a page-wide dark layer behind everything) */
  const fixeds = new Map<any, any[]>();
  const fixedOf = (d: any, st: Stage): any[] => {
    let f = fixeds.get(d);
    if (f) return f;
    f = [];
    const v = d.defaultView || win;
    const from = Math.floor(0 / BAND);
    const seen = new Set<any>();
    for (const row of [st.rows.get(from) || [], st.tall]) {
      for (const c of row) {
        const r = boxOf(c);
        if (seen.has(c) || r.width < v.innerWidth * 0.9 || r.height < v.innerHeight * 0.9) continue;
        seen.add(c);
        if (placeOf(c, st).fixed) f.push(c);
      }
    }
    fixeds.set(d, f);
    return f;
  };
  /** is c laid there on purpose (absolute, itself or in something that is)? Sections in the flow overlap by accident, above all while pictures are missing */
  const lifted = (c: any, kin: Set<any>): boolean => {
    for (let a = c; a && !kin.has(a); a = drawnIn(a)) if ((styled(a) || {}).position === 'absolute') return true;
    return false;
  };
  /** is c cut off at x, y by a box around it that the text is not in? */
  const shut = (c: any, x: number, y: number, kin: Set<any>): boolean => {
    let abs = /^(?:absolute|fixed)$/.test(String((styled(c) || {}).position));
    for (let a = drawnIn(c); a && !kin.has(a); a = drawnIn(a)) {
      const s = styled(a);
      if (!s) continue;
      const holder = s.position !== 'static' || given_(s.transform);
      if (abs && !holder) continue;
      if (clipped(String(s.overflowX || '')) && !inside(boxOf(a), x, y)) return true;
      abs = /^(?:absolute|fixed)$/.test(String(s.position));
    }
    return false;
  };

  /** the texts of the page and the placed boxes that paint a colour, noted while it is read; judged when all of it was seen (judgeInks) */
  const inked: { el: any; node: LNode; cs: any; ctl: boolean }[] = [];
  const placed = new Map<any, any[]>();
  /** does anything that is none of its ancestors, or their ::before, lie over or under a text whose own colours are fine? */
  const pseudoPaints = new Map<any, any[]>();
  /** is it fixed to the window, or in something that is? */
  const fixedMemo = new Map<any, boolean>();
  const pinned = (el: any): boolean => {
    let v = fixedMemo.get(el);
    if (v === undefined) {
      const up = drawnIn(el);
      fixedMemo.set(el, (v = (!!up && pinned(up)) || (styled(el) || {}).position === 'fixed'));
    }
    return v;
  };
  const crossed = (el: any): boolean => {
    const r = boxOf(el);
    if (!r) return false;
    let mine: boolean | undefined;
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    for (const c of placed.get(el.ownerDocument) || []) if (inside(boxOf(c), x, y) && !c.contains(el) && !el.contains(c) && (!pinned(c) || (mine ??= pinned(el)))) return true;
    for (let a = el; a; a = drawnIn(a)) {
      const s = styled(a);
      if (!s || s.position === 'static') continue;
      if (parseInt(s.zIndex, 10) < 0) return true; // under the backgrounds of what it is in
      let has = pseudoPaints.get(a);
      if (has === undefined) {
        has = [];
        for (const side of ['::before', '::after']) {
          try {
            const p = viewOf(a).getComputedStyle(a, side);
            if (p.content !== 'none' && p.content !== 'normal' && p.position === 'absolute' && (p.backgroundImage !== 'none' || p.backgroundColor !== 'rgba(0, 0, 0, 0)')) {
              const q = pseudoBox(a, p);
              if (q) has.push(q);
            }
          } catch {}
        }
        pseudoPaints.set(a, has);
      }
      for (const q of has) if (inside(q, x, y)) return true;
      const c = colour(String(s.backgroundColor || ''));
      if (c && c[3] >= 1) break; // what lies behind an opaque box is of no matter
    }
    return false;
  };
  const judgeInks = (): void => {
    for (const t of inked) {
      const v = readInk(t.el, t.cs);
      if (v > 1) t.node.q = v - 1;
      if (v !== 1 || !t.node.c) continue;
      // a control keeps it as its name; anywhere else it is only counted
      const kids = t.node.c;
      const short = t.ctl && kids.length < 4;
      t.node.c = kids.map((k): LNode => (k.t !== '#text' || !/\S/.test(k.x || '') ? k : short ? { t: 'span', sr: 1, c: [k] } : { t: 'span', h: 1, c: [{ t: '#text', x: ' '.repeat(Math.min((k.x || '').length, 4000)) }] }));
    }
  };
  /** 0: a person sees the text of el; 1: it has the colour of what is under it. Not certain: 2, that depends on a picture; 3, a box lies over it, or a canvas that may be empty under it; 4, it is all but transparent */
  const readInk = (el: any, cs: any): 0 | 1 | 2 | 3 | 4 => {
    // a field is seen by its box: editors set its own text in no colour and draw a highlighted copy behind it
    if (!layout || !cs || el.localName === 'textarea' || el.localName === 'input' || el.localName === 'select' || el.isContentEditable) return 0;
    // an element without text of its own shows nothing in its colour: its children are asked themselves
    const own: any[] = [];
    for (let c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 && /\S/.test(c.nodeValue)) own.push(c);
    if (!own.length) return 0;
    const ink = colour(String(cs.webkitTextFillColor || cs.color || ''));
    if (!ink) return 0;
    const b = behind(el);
    if (ink[3] === 0 && !b.text && String(cs.textShadow || 'none') === 'none' && !(parseFloat(cs.webkitTextStrokeWidth) > 0)) return 1;
    if (solid(el) * (b.text ? 1 : Math.max(ink[3], String(cs.textShadow || 'none') === 'none' ? 0 : 1)) < 0.05) return 4; // as good as gone, or on its way in
    const plain = b.c && !b.text && ink[3] > 0.3 && !alike(blend(ink, b.c), b.c);
    if (plain && !(b.over && crossed(el))) return 0;
    // points of the text itself: along its first line, in its middle and at its end
    const pts: number[][] = [];
    try {
      const g = el.ownerDocument.createRange();
      const boxes: any[] = [];
      for (const t of own) {
        g.selectNodeContents(t);
        const rs = g.getClientRects();
        for (let i = 0; i < rs.length && boxes.length < 200; i++) if (rs[i].width > 0 && rs[i].height > 0) boxes.push(rs[i]);
      }
      if (!boxes.length) return 0; // not laid out: other rules say what that means
      const one = (r: any, f: number) => pts.push([r.left + r.width * f, r.top + r.height / 2]);
      one(boxes[0], 0.5);
      one(boxes[0], 0.15);
      one(boxes[0], 0.85);
      if (boxes.length > 1) one(boxes[boxes.length - 1], 0.5);
      if (boxes.length > 2) one(boxes[boxes.length >> 1], 0.5);
    } catch {
      return 0;
    }
    const lines: number[][] = [];
    for (const m of String(cs.textShadow || 'none') === 'none' ? [] : parts(String(cs.textShadow))) {
      const c = colour(m.replace(/(?:\s+-?[\d.]+px)+\s*$/, '').trim());
      if (c) lines.push(c);
    }
    if (parseFloat(cs.webkitTextStrokeWidth) > 0) {
      const c = colour(String(cs.webkitTextStrokeColor || ''));
      if (c) lines.push(c);
    }
    let seen = 0;
    let unsure = 0;
    let lid = 0;
    let canvas = false;
    for (const [x, y] of pts) {
      const u = under(el, x, y);
      if (drawn) canvas = true;
      if (covered) lid++;
      // the usual text in a placed box: what its ancestors say holds at its middle, so it holds
      else if (plain && !unsure && alike(blend(ink, u.lo), u.lo) === false && alike(blend(ink, u.hi), u.hi) === false && alike(u.lo, u.hi)) return 0;
      let marks = ink[3] > 0 ? [ink].concat(lines) : lines;
      if (b.text) {
        // gradient text: its colour is the background of the element that is cut to its letters
        const s = styled(b.text);
        const r = boxOf(b.text);
        const fill = parts(String(s.backgroundImage || 'none')).map((v) => (v === 'none' ? colour(String(s.backgroundColor)) : gradientAt(v, r.width, r.height, (x - r.left) / r.width, (y - r.top) / r.height, true)));
        if (fill.some((c) => !c)) {
          unsure++;
          continue;
        }
        marks = marks.concat(fill as number[][]);
      }
      let no = true;
      let yes = false;
      for (const c of marks) {
        const lo = blend(c, u.lo);
        const hi = blend(c, u.hi);
        const same = alike(lo, u.lo) && alike(hi, u.hi) && alike(u.lo, u.hi);
        if (!same) no = false;
        // outside the whole range of what may be under it
        if (c[3] > 0.3 && !alike(lo, u.lo) && !alike(hi, u.hi) && (lum(c) > lum(u.hi) || lum(c) < lum(u.lo) || alike(u.lo, u.hi))) yes = true;
        else if (!same && alike(u.lo, u.hi)) yes = true;
      }
      const lone = even && !covered && pts[0][0] === x && pts[0][1] === y;
      if (yes) seen++;
      else if (!no) unsure++;
      // only its ancestors are under it, each in one colour: the other points would say the same
      if (lone) return yes ? 0 : no ? 1 : canvas ? 3 : 2;
    }
    const need = pts.length > 3 ? 2 : 1;
    if (seen + unsure < need) return 1;
    if (lid > pts.length - need) return 3;
    // a photo under text that stands well on the page's own colour is no reason for doubt
    if (plain && seen + unsure >= need) return 0;
    return seen >= need ? 0 : seen + unsure >= need ? (canvas ? 3 : 2) : 1;
  };

  const shows = (el: any): boolean => {
    try {
      const all = el.getElementsByTagName('*');
      for (let i = 0; i < all.length && i < 400; i++) {
        const s = styleOf(all[i]);
        if (s && s.display !== 'none' && s.visibility === 'visible' && !noFont(all[i], s, (all[i].localName || '').toLowerCase())) return true;
      }
    } catch {}
    return false;
  };

  /**
   * 0 = visible, 1 = hidden, 2 = screen-reader-only, 3 = its own text is hidden and a descendant shows again,
   * 4 = a clipped box of no size: hidden, except what is positioned out of it (see escapers)
   */
  const hiddenness = (el: any, cs: any, tag: string): 0 | 1 | 2 | 3 | 4 => {
    if (el.hidden && el.getAttribute('hidden') !== 'until-found') return 1;
    if (!layout && !cascade && el.getAttribute('aria-hidden') === 'true') return 1;
    if (!cs) return 0;
    if (cs.display === 'none') return 1;
    // visibility and font-size are inherited, so a descendant may set them back: then only this element's own text is gone
    if (cs.visibility === 'hidden' || cs.visibility === 'collapse' || noFont(el, cs, tag)) return shows(el) && !boxHides(el, cs, tag) ? 3 : 1;
    return boxHides(el, cs, tag);
  };

  /** a clip-path that leaves nothing: a circle of no radius, a polygon of no area */
  const noShape = (v: string): boolean => {
    if (/^(?:circle|ellipse)\(\s*0(?:px|%)?[\s)]/.test(v)) return true;
    const m = /^polygon\((?:\w+,\s*)?(.*)\)$/.exec(v);
    if (!m) return false;
    const ps = m[1].split(',').map((p) => p.trim().split(/\s+/));
    const unit = /%/.test(m[1]) ? /^-?[\d.]+%$|^0(?:px)?$/ : /^-?[\d.]+px$|^0$/;
    if (ps.some((p) => p.length !== 2 || !unit.test(p[0]) || !unit.test(p[1]))) return false;
    let area = 0;
    for (let i = 0; i < ps.length; i++) {
      const q = ps[(i + 1) % ps.length];
      area += parseFloat(ps[i][0]) * parseFloat(q[1]) - parseFloat(q[0]) * parseFloat(ps[i][1]);
    }
    return Math.abs(area) < 1e-6;
  };

  /** the position of the element boxHides() saw last ('' when it did not get that far) */
  let lastPlace = '';
  /** what hides an element and everything in it, whatever its descendants declare */
  const boxHides = (el: any, cs: any, tag: string): 0 | 1 | 2 | 4 => {
    const opacity = cs.opacity;
    if (opacity === '0') return 1;
    if (layout && opacity !== '1') thin.add(el);
    // scaled to nothing (a closed pop-over's resting state): no box to see; an animation may grow it from there
    const transform = String(cs.transform || '');
    if ((zeroScale(transform) || zeroScale(String(cs.scale || ''))) && !(cs.animationName && cs.animationName !== 'none')) return 1;
    if (layout && transform && transform !== 'none' && !(cs.animationName && cs.animationName !== 'none')) {
      // shrunk to a tenth or less: 16 px letters are 1.6 px
      const m = /^matrix\(([^,]+),([^,]+),([^,]+),([^,]+)/.exec(transform);
      if (m && Math.abs(Number(m[1]) * Number(m[4]) - Number(m[2]) * Number(m[3])) <= 0.0101) return 2;
    }
    // a pixel or two high: nobody reads it (an icon's name at most)
    if (layout && !el.firstElementChild && el.firstChild && !PICTURE[tag] && parseFloat(cs.fontSize) <= 2) return 2;
    const place = (lastPlace = String(cs.position || ''));
    // (it cuts only what is placed)
    const clip = layout && place !== 'absolute' && place !== 'fixed' ? '' : cs.clip || '';
    const clipPath = cs.clipPath || '';
    if (layout && clipPath && clipPath !== 'none' && noShape(clipPath)) return 2;
    if (/rect\(\s*0(px)?[, ]+0(px)?[, ]+0(px)?[, ]+0(px)?\s*\)/.test(clip) || /rect\(\s*1px[, ]+1px[, ]+1px[, ]+1px\s*\)/.test(clip) || /inset\(\s*(50|100)%/.test(clipPath)) return 2;
    if (styleRules || cascade) {
      const k = ruleHides(el, cs, tag);
      if (k) return k;
    }
    if (!layout) return 0;
    // closed <details>, content-visibility:hidden and friends: no box at all although display is not none.
    // display:contents has no box either, yet its children are laid out: it is a wrapper, not a hidden thing.
    try {
      // The options of a closed drop-down have no box either: they are the select's choices, not hidden text.
      if (cs.display !== 'contents' && tag !== 'option' && tag !== 'optgroup' && typeof el.checkVisibility === 'function' && !el.checkVisibility()) return 1;
    } catch {}
    const indent = parseFloat(cs.textIndent);
    if (indent <= -999) return 2; // image-replacement text
    const positioned = place !== 'static';
    const ox = cs.overflowX || cs.overflow;
    const oy = cs.overflowY || cs.overflow;
    const frame = tag === 'iframe' || tag === 'frame';
    if (positioned || frame || (el.firstChild && (clipped(ox) || clipped(oy)))) {
      const r = rectOf(el);
      if (r) {
        // the box without its border: <iframe width=0 height=0> is 4x4 with the default border, a clipped box of no height 2px with a 1px one
        const w = r.width - (parseFloat(cs.borderLeftWidth) || 0) - (parseFloat(cs.borderRightWidth) || 0);
        const h = r.height - (parseFloat(cs.borderTopWidth) || 0) - (parseFloat(cs.borderBottomWidth) || 0);
        if (frame && (w <= 2 || h <= 2)) return 1; // tracking pixels
        // not the body: its overflow goes to the viewport, and a page of fixed or absolute boxes leaves it no height
        if (cs.display !== 'contents' && tag !== 'body' && ((w <= 1 && clipped(ox)) || (h <= 1 && clipped(oy)))) {
          // a 1px clipped box is the classic sr-only recipe when positioned; otherwise it is a collapsed panel
          return cs.position === 'absolute' || cs.position === 'fixed' ? 2 : 4;
        }
        if (positioned) {
          // parked off the top or left edge of the document, where no amount of scrolling reaches it
          const v = viewOf(el);
          if (r.right + (v.scrollX || 0) < -1 || r.bottom + (v.scrollY || 0) < -1) return 2;
          // or so far to the right that nobody scrolls there
          if ((cs.position === 'absolute' || cs.position === 'fixed') && r.left + (v.scrollX || 0) > Math.max(6000, 4 * (v.innerWidth || 0))) return 2;
        }
      }
    }
    return 0;
  };

  /**
   * A box's overflow clips what it is the containing block of, and what sits in it in flow. A fixed descendant and an
   * absolute one whose containing block is outside the box are not clipped by it: of a clipped box of no size, those
   * show, unless something else hides them. They go to `escaping`, the elements between them and the box to
   * `carrying`; false when there are none (the first 400 descendants are asked). Inside another such box (within),
   * only what escapes that one too can show.
   */
  const escaping = new WeakSet<any>(); // shows, although inside a clipped box of no size
  const carrying = new WeakSet<any>(); // between such a box and what escapes it: its own text is clipped away
  const escapers = (box: any, within: boolean): boolean => {
    /** is a the containing block of a descendant positioned that way? */
    const holds = (a: any, pos: string): boolean => {
      const s = styleOf(a);
      if (!s) return false;
      const t = s.transform;
      if ((t && t !== 'none') || (s.filter && s.filter !== 'none') || (s.perspective && s.perspective !== 'none') || /paint|layout|strict|content/.test(s.contain || '')) return true;
      if (styleRules && tests > 0) {
        // the engine's computed style does not know them: the declared ones
        const v = declared(a).val;
        if (given(v('tf')) || given(v('fi')) || given(v('pe')) || /paint|layout|strict|content/.test(v('ct')) || /transform|perspective|filter/.test(v('wc'))) return true;
      }
      return pos === 'absolute' && !!s.position && s.position !== 'static';
    };
    let found = false;
    try {
      const all = box.getElementsByTagName('*');
      for (let i = 0; i < all.length && i < 400; i++) {
        const d = all[i];
        const s = styleOf(d);
        const pos = s ? String(s.position || '') : '';
        if ((pos !== 'fixed' && pos !== 'absolute') || (within && !escaping.has(d))) continue;
        let out = true;
        for (let a = d.parentElement; a; a = a.parentElement) {
          if (holds(a, pos)) {
            out = false;
            break;
          }
          if (a === box) break;
        }
        // a screen-reader-only label positioned out of a closed panel still belongs to the panel: only what shows counts
        if (!out || boxHides(d, s, (d.localName || '').toLowerCase())) continue;
        found = true;
        escaping.add(d);
        for (let a = d.parentElement; a && a !== box && !carrying.has(a); a = a.parentElement) carrying.add(a);
      }
    } catch {}
    return found;
  };

  /** a hidden checkbox, radio or file input with a visible label is still operable through that label */
  const reachableByLabel = (el: any): boolean => {
    try {
      const labs = el.labels;
      for (let i = 0; labs && i < labs.length; i++) {
        const l = labs[i];
        if (typeof l.checkVisibility === 'function' ? l.checkVisibility() : true) {
          const r = rectOf(l);
          if (!layout || (r && r.width > 1 && r.height > 1)) return true;
        }
      }
    } catch {}
    return false;
  };

  /**
   * The textarea that takes the keys for an editor or terminal that draws its text itself (Monaco, CodeMirror 5, Ace,
   * xterm): out of sight, and the one way in. Every one of them switches off what a text field would correct.
   */
  const KEY_SINK = 'textarea[autocorrect=off][autocapitalize=off][spellcheck=false]';
  const keySink = (el: any, cs: any): boolean => {
    try {
      if (!layout || !cs || cs.display === 'none' || el.disabled || el.readOnly) return false;
      return el.matches(KEY_SINK) || (el.childElementCount === 1 && el.firstElementChild.matches(KEY_SINK));
    } catch {
      return false;
    }
  };

  /** a see-through check box of some size, over the box the page draws in its place: it takes the click */
  const laidOver = (el: any, cs: any): boolean => {
    if (!cs || cs.opacity !== '0' || cs.display === 'none' || cs.visibility !== 'visible' || cs.pointerEvents === 'none' || drawnTwin(el)) return false;
    const up = el.parentElement && styleOf(el.parentElement);
    if (!layout) return !(parseFloat(cs.width) <= 1 || parseFloat(cs.height) <= 1 || parseFloat(cs.left) < 0 || parseFloat(cs.top) < 0 || (up && up.opacity === '0'));
    const r = rectOf(el);
    return !!r && r.width >= 8 && r.height >= 8 && r.right > 0 && r.bottom + (viewOf(el).scrollY || 0) > 0 && !(up && up.opacity === '0');
  };

  /** a hidden check box whose visible stand-in is beside or around it and is a control of its own (Base UI, Radix) */
  const drawnTwin = (el: any): boolean => {
    try {
      for (const x of [el.previousElementSibling, el.nextElementSibling, el.parentElement]) {
        if (x && x.matches('[role=checkbox],[role=radio],[role=switch]') && styleOf(x).display !== 'none') return true;
      }
    } catch {}
    return false;
  };

  /** does some script listen for clicks on exactly this element? (answered by the engine, see ExtractOptions.probe) */
  const listens = (el: any): boolean => {
    if (!probe || probes > 20000) return false;
    probes++;
    try {
      const V = viewOf(el);
      return !el.dispatchEvent(new V.Event(probe, { bubbles: true, cancelable: true, composed: true }));
    } catch {
      return false;
    }
  };

  const hasText = (n: LNode): boolean => {
    if (n.t === '#text') return !!n.x && /\S/.test(n.x);
    if (n.h) return false;
    if (n.a && (n.a.alt || (n.t === 'input' && n.a.value))) return true;
    if (n.c) for (const c of n.c) if (hasText(c)) return true;
    return false;
  };

  const words = (s: string): string => String(s).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\-.:/]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  const ICON_CLASS = /(?:^|\s)(?:fa[srlbdt]?|bi|mdi|icon|icons|glyphicon|ti|ri|bx|bxs|la|las|lucide|octicon|feather|ion|ph|tabler-icon|codicon|pi|uil|svg-icon|ico)-([a-z][a-z0-9-]*)/gi;
  const ICON_NOISE = /^(solid|regular|light|thin|duotone|brands|sharp|fw|lg|sm|xs|xl|\dx|\d+|spin|pulse|fill|line|outline|filled|rounded|icon|button|btn|wrapper|container|left|right|only)$/i;

  /** Best-effort name for something pressable that shows only an icon. '' when nothing sensible is found. */
  const iconName = (el: any, a: Record<string, string> | undefined): string => {
    try {
      const ids = a && a['aria-labelledby'];
      if (ids) {
        const root = el.getRootNode ? el.getRootNode() : doc;
        let s = '';
        for (const id of ids.split(/\s+/)) {
          const t = id && root.getElementById ? root.getElementById(id) : null;
          if (t) s += ' ' + (t.textContent || '');
        }
        s = s.replace(/\s+/g, ' ').trim();
        if (s) return s.slice(0, 120);
      }
      if (a && a.title) return a.title.slice(0, 120);
      const inner = el.querySelector ? el.querySelector('[aria-label],[title],img[alt]') : null;
      if (inner) {
        const s = inner.getAttribute('aria-label') || inner.getAttribute('title') || inner.getAttribute('alt') || '';
        if (s.trim()) return s.trim().slice(0, 120);
      }
      for (const attr of ['data-tooltip', 'data-title', 'data-original-title', 'data-tip', 'data-bs-original-title', 'data-balloon']) {
        const s = el.getAttribute(attr);
        if (s && s.trim()) return s.trim().slice(0, 120);
      }
      const use = el.querySelector ? el.querySelector('use') : null;
      if (use) {
        const href = use.getAttribute('href') || use.getAttribute('xlink:href') || '';
        const frag = href.slice(href.lastIndexOf('#') + 1).replace(/^(icon|ic|svg|i|sprite|symbol)[-_:]/i, '');
        if (frag && frag.length < 40) return words(frag);
      }
      const marked = el.querySelector ? el.querySelector('[data-icon],[data-lucide],[data-feather],[data-testid$="Icon"]') : null;
      if (marked) {
        const s = marked.getAttribute('data-icon') || marked.getAttribute('data-lucide') || marked.getAttribute('data-feather') || (marked.getAttribute('data-testid') || '').replace(/Icon$/, '');
        if (s && s.length < 40) return words(s);
      }
      let cls = typeof el.className === 'string' ? el.className : (a && a.class) || '';
      const kids = el.querySelectorAll ? el.querySelectorAll('i,span,svg') : [];
      for (let i = 0; i < kids.length && i < 4; i++) cls += ' ' + (kids[i].getAttribute('class') || '');
      ICON_CLASS.lastIndex = 0;
      for (let m = ICON_CLASS.exec(cls); m; m = ICON_CLASS.exec(cls)) {
        const parts = m[1].split('-').filter((p: string) => !ICON_NOISE.test(p));
        if (parts.length) return parts.join(' ').toLowerCase();
      }
      const fallback = (a && (a['data-testid'] || a.name || a.id)) || '';
      if (/^[a-z][a-z _-]{2,38}$/i.test(fallback)) return words(fallback);
    } catch {}
    return '';
  };

  const conv = (el: any, depth: number, flags: number): LNode | null => {
    const tag = (el.localName || '').toLowerCase();
    if (!tag || SKIP[tag]) return null;
    if (count >= maxNodes) {
      truncated = true;
      return null;
    }
    count++;
    const node: LNode = { t: tag };
    let a: Record<string, string> | undefined;
    const attrs = el.attributes;
    if (attrs) {
      for (let i = 0; i < attrs.length; i++) {
        const at = attrs[i];
        if (!ATTRS[at.name]) continue;
        let v: string = at.value;
        if (v.length > 300) {
          if (at.name === 'src' || at.name === 'href') v = /^data:/i.test(v) ? v.slice(0, v.indexOf(',') > 0 && v.indexOf(',') < 80 ? v.indexOf(',') : 40) : v.slice(0, 2000);
          else v = v.slice(0, at.name === 'class' ? 300 : 1000);
        }
        (a ||= {})[at.name] = v;
      }
    }
    if (a) {
      if (tag === 'a' && a.href) {
        try {
          a.href = el.href || a.href; // resolved against the document base
        } catch {}
      }
      for (const k in URL_ATTR) {
        if (a[k] === undefined || /^(data|javascript|blob|about):/i.test(a[k])) continue;
        try {
          a[k] = new win.URL(a[k], el.baseURI).href;
        } catch {}
      }
    }
    // content attributes describe the page as it was served; a live control has moved on
    try {
      if (tag === 'option') {
        if (el.selected) (a ||= {}).selected = '';
        else if (a) delete a.selected;
      } else if (tag === 'input' || tag === 'button' || tag === 'select' || tag === 'textarea') {
        if (a && a.disabled === undefined && el.matches && el.matches(':disabled')) a.disabled = '';
        else if (!a && el.matches && el.matches(':disabled')) a = { disabled: '' };
        if (tag === 'input' && a && 'checked' in a && !el.checked) delete a.checked;
      } else if (tag === 'details' || tag === 'dialog') {
        if (el.open) (a ||= {}).open = '';
        else if (a) delete a.open;
      }
    } catch {}
    if (a) node.a = a;

    const cs = styleOf(el);
    const type = tag === 'input' ? String(el.type || '').toLowerCase() : '';
    lastPlace = '';
    let hid = hiddenness(el, cs, tag);
    const place = lastPlace;
    // a row's name that only assistive technology reads ("Chance of rain"): without it the row is bare figures
    if (hid === 1 && (tag === 'th' || (el.parentElement && el.parentElement.localName === 'th')) && cs && cs.display !== 'none' && cs.visibility === 'visible' && cs.position === 'absolute' && !el.hidden) hid = 2;
    if (hid && (keySink(el, cs) || ((type === 'checkbox' || type === 'radio') && laidOver(el, cs)))) hid = 0;
    let ownText = hid !== 3;
    if (hid === 3) hid = 0;
    let down = flags;
    if (flags & F_CLIP) {
      // inside a clipped box of no size: only what is positioned out of it shows, and the way down to it
      if (escaping.has(el)) down &= ~F_CLIP;
      else if (carrying.has(el)) ownText = false;
      else hid = 1;
    }
    if (hid === 4) {
      if (escapers(el, !!(down & F_CLIP))) {
        hid = 0;
        ownText = false;
        down |= F_CLIP;
      } else hid = 1;
    }
    if (hid && (type === 'checkbox' || type === 'radio' || type === 'file') && reachableByLabel(el) && !drawnTwin(el)) hid = 0;
    if (type === 'hidden') node.h = 1;
    else if (hid === 1) {
      node.h = 1;
      // keep a hidden subtree only as a size marker; its content is never shown
      const t = (el.textContent || '').length;
      if (t) node.c = [{ t: '#text', x: ' '.repeat(Math.min(t, 4000)) }];
      return node;
    } else if (hid === 2) node.sr = 1;

    const role = a ? a.role : undefined;
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      node.n = idOf(el);
      try {
        if (type === 'checkbox' || type === 'radio') node.k = el.checked ? 1 : 0;
        if (type !== 'password' && type !== 'file') node.v = String(el.value ?? '').slice(0, 20000);
        else if (type === 'password') node.v = el.value ? '••••' : '';
      } catch {}
    } else if (NATIVE[tag] || (a && (role || a.onclick || a.tabindex || a.contenteditable || a.jsaction !== undefined || a.draggable === 'true' || a.ondrop !== undefined))) {
      node.n = idOf(el);
    }
    if (a && !NATIVE[tag] && (a.draggable === 'true' || a.ondrop !== undefined)) node.p = 1;
    if (NATIVE[tag] && tag !== 'option') down |= F_NATIVE;
    if (tag === 'pre' || (cs && typeof cs.whiteSpace === 'string' && cs.whiteSpace.slice(0, 3) === 'pre')) down |= F_PRE;
    else if (cs && cs.whiteSpace) down &= ~F_PRE;
    const root = tag === 'body' || tag === 'html';
    if (cs && cs.cursor === 'pointer') {
      // the outermost element with the pointer cursor is the thing to click; its children inherit the cursor
      if (!(flags & (F_POINTER | F_NATIVE)) && !NATIVE[tag] && !root) {
        node.p = 1;
        node.n = idOf(el);
      }
      down |= F_POINTER;
    } else down &= ~F_POINTER;
    // Google-style widgets: `jsaction` names the handler, and aria-label + tabindex is how a div says "I am a control"
    if (!node.p && a && !root && !NATIVE[tag] && !(flags & F_NATIVE) && !(role && !PRESSABLE[role]) && (a.jsaction !== undefined || (a['aria-label'] && a.tabindex !== undefined && Number(a.tabindex) >= 0))) {
      node.p = 1;
      node.n = idOf(el);
    }
    // <a href="#panel"> goes to a part of the page, unless a script listens: then it is a tab, a menu, a button
    // (or nothing of the page has that id)
    if (tag === 'a' && a && a.href && a.href.indexOf('#') > 0) {
      const own = String(el.getAttribute('href'));
      if (own.charAt(0) === '#' && ((probe && listens(el)) || (/^#[\w-]+$/.test(own) && own !== '#top' && !el.ownerDocument.getElementById(own.slice(1)) && !el.ownerDocument.getElementsByName(own.slice(1)).length))) node.p = 1;
    }
    // text an agent asked to click that nothing marks as a control (src/checks/locate.ts, press)
    if (!node.p && reg.press && reg.press.has(el) && !root && !(flags & F_NATIVE)) {
      node.p = 1;
      node.n = idOf(el);
    }
    if (!node.p && !node.n && !root && !(flags & F_NATIVE) && probe && listens(el)) {
      // A listener on a big container is delegation ("clicks anywhere in here"), not a button.
      let size = 0;
      try {
        size = el.getElementsByTagName('*').length;
      } catch {}
      if (size <= 60) {
        node.p = 1;
        node.n = idOf(el);
      }
    }
    if (tag === 'svg') {
      const t = el.querySelector ? el.querySelector('title') : null;
      const name = (t && t.textContent) || el.getAttribute('aria-label') || '';
      if (name) node.c = [{ t: '#text', x: name }];
      if (!el.querySelector || !el.querySelector('[role=slider],[role=spinbutton],[role=button],[role=tab],[role=checkbox],[role=radio]')) return node;
    }
    if (tag === 'canvas' || tag === 'video' || tag === 'audio') return node;

    const kids: LNode[] = [];
    const boxes = layout && !!cs && /flex|grid/.test(String(cs.display || ''));
    const pre = !!(down & F_PRE);
    const pushChildren = (list: any) => {
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (c.nodeType === 3) {
          let x: string = c.nodeValue;
          if (!x || (!ownText && /\S/.test(x))) continue; // the space between two children still separates them
          if (!pre) {
            if (!/\S/.test(x)) {
              // whitespace between elements separates words, but one space says it all
              const last = kids[kids.length - 1];
              if (last && last.t === '#text' && last.x === ' ') continue;
              x = ' ';
            } else if (x.length > 40) x = x.replace(/\s+/g, ' ');
          }
          kids.push({ t: '#text', x });
        } else if (c.nodeType === 1) {
          if ((c.localName || '') === 'slot') {
            let assigned: any[] = [];
            try {
              assigned = c.assignedNodes({ flatten: true });
            } catch {}
            pushChildren(assigned.length ? assigned : c.childNodes);
            continue;
          }
          if (depth < 500) {
            const k = conv(c, depth + 1, down);
            // two boxes side by side with nothing between them in the markup ("1" and "2.27" on a button): not one word
            const last = kids[kids.length - 1];
            if (k && !k.h && layout && last && !(last.t === '#text' && /\s$/.test(last.x || '')) && (boxes || !/^(?:inline|contents|none)$/.test(String((styleOf(c) || {}).display || 'inline')))) kids.push({ t: '#text', x: ' ' });
            if (k) kids.push(k);
          }
        }
      }
    };

    if (tag === 'iframe' || tag === 'frame') {
      // same-origin frames are part of the page; a cross-origin one stays an opaque node with its src
      let inner: any = null;
      try {
        inner = el.contentDocument;
      } catch {}
      if (inner && inner.body) {
        const k = conv(inner.body, depth + 1, 0);
        if (k) kids.push(k);
      }
    } else if (el.shadowRoot) {
      pushChildren(el.shadowRoot.childNodes);
    } else if (tag === 'textarea') {
      // value is carried in node.v
    } else {
      pushChildren(el.childNodes);
    }
    if (kids.length) node.c = kids;
    if (layout && cs) {
      styles.set(el, cs);
      let own = false;
      for (let i = 0; i < kids.length && !own; i++) own = kids[i].t === '#text' && /\S/.test(kids[i].x || '');
      if (own && !node.h && !node.sr) inked.push({ el, node, cs, ctl: !!(flags & F_NATIVE) || !!NATIVE[tag] });
      if (place !== 'static' && (cs.backgroundImage !== 'none' || (colour(cs.backgroundColor) || ANY.lo)[3] > 0.3)) {
        const list = placed.get(el.ownerDocument);
        if (list) list.push(el);
        else placed.set(el.ownerDocument, [el]);
      }
    }

    // An icon-only button is invisible in text. Give it the best name the markup offers.
    if (node.n && !(a && a['aria-label']) && (tag === 'button' || tag === 'a' || tag === 'summary' || node.p || (role && PRESSABLE[role])) && !hasText(node)) {
      const name = iconName(el, a);
      if (name) (node.a ||= {})['aria-label'] = name;
    }
    if (node.n && pressables.length < 1500 && (tag === 'button' || tag === 'a' || tag === 'summary' || node.p || (role && PRESSABLE[role]))) pressables.push({ el, node });
    return node;
  };

  // ── hints for controls that share a name (idea from agent-browser's snapshot.rs hint_collision_groups; own implementation)
  const squashWs = (s: string): string => String(s || '').replace(/\s+/g, ' ').trim();
  const pressables: { el: any; node: LNode }[] = [];
  /** a few words of the row or card the control sits in, without the control's own text */
  const rowHint = (el: any, own: string): string => {
    let cur = el.parentElement;
    for (let i = 0; cur && i < 6 && cur !== doc.body; i++, cur = cur.parentElement) {
      const t = squashWs(cur.textContent);
      if (t.length > 300) return '';
      const rest = own ? squashWs(t.replace(own, ' ')) : t;
      if (rest.length >= 3) return rest.split(' ').slice(0, 5).join(' ').slice(0, 32);
    }
    return '';
  };
  const attrHint = (el: any): string => {
    for (const k of ['data-testid', 'name', 'id']) {
      const v = el.getAttribute && el.getAttribute(k);
      // (an id that a component library made up, "radix-:r1b:", tells nothing)
      if (v && /^[a-z][a-z0-9 _.:-]{2,38}$/i.test(v) && !/\d{3,}|[:_-]_?[rR](?:_\w|\d)|:r\w*:/.test(v)) return words(v);
    }
    return '';
  };
  const innerHint = (el: any): string => {
    const img = el.querySelector && el.querySelector('img');
    if (img) {
      const alt = squashWs(img.getAttribute('alt'));
      if (alt) return alt.slice(0, 32);
      const f = (img.getAttribute('src') || '').split(/[?#]/)[0].split('/').pop() || '';
      const stem = words(f.replace(/\.[a-z0-9]+$/i, ''));
      if (stem && stem.length < 32 && !/\d{4,}/.test(stem)) return stem;
    }
    const t = el.querySelector && el.querySelector('svg title');
    if (t && squashWs(t.textContent)) return squashWs(t.textContent).slice(0, 32);
    const use = el.querySelector && el.querySelector('use');
    const href = use ? use.getAttribute('href') || use.getAttribute('xlink:href') || '' : '';
    return href.indexOf('#') >= 0 ? words(href.slice(href.lastIndexOf('#') + 1)).slice(0, 32) : '';
  };
  const addHints = (): void => {
    const groups = new Map<string, { el: any; node: LNode; own: string }[]>();
    for (const p of pressables) {
      let own = '';
      try {
        own = squashWs(p.el.textContent || (p.node.a && p.node.a['aria-label'])).slice(0, 60);
      } catch {}
      if (!own) continue;
      const key = (p.el.localName || '') + '\n' + own.toLowerCase();
      const g = groups.get(key);
      if (g) g.push({ ...p, own });
      else groups.set(key, [{ ...p, own }]);
    }
    groups.forEach((g) => {
      if (g.length < 2 || g.length > 40) return;
      for (const source of [attrHint, innerHint, (el: any) => rowHint(el, g[0].own)]) {
        let hints: string[] = [];
        try {
          hints = g.map((m) => source(m.el));
        } catch {}
        if (hints.every((h) => h) && new Set(hints).size === hints.length) {
          g.forEach((m, i) => ((m.node.a ||= {})['data-aw-hint'] = hints[i]));
          return;
        }
      }
    });
  };

  const meta: DocMeta = { title: '', scripts: 0, json: [], links: [], noscript: '' };
  try {
    meta.title = String(doc.title || '').replace(/\s+/g, ' ').trim();
    if (!meta.title) {
      const og = doc.querySelector('meta[property="og:title"]');
      if (og) meta.title = String(og.getAttribute('content') || '').trim();
    }
    meta.base = String(doc.baseURI || '');
    meta.lang = doc.documentElement ? doc.documentElement.getAttribute('lang') || undefined : undefined;
    const d = doc.querySelector('meta[name="description"],meta[property="og:description"]');
    if (d) meta.description = d.getAttribute('content') || undefined;
    const ls = doc.querySelectorAll('link[rel="search"],link[rel="alternate"],link[rel="canonical"]');
    for (let i = 0; i < ls.length && i < 20; i++) {
      const l = ls[i];
      meta.links.push({ rel: (l.getAttribute('rel') || '').toLowerCase(), href: l.href || l.getAttribute('href') || '', type: l.getAttribute('type') || undefined, title: l.getAttribute('title') || undefined });
    }
  } catch {}
  try {
    // same rules as the HTTP tier: executable scripts are counted, JSON blobs are carried along
    const ss = doc.querySelectorAll('script');
    let total = 0;
    for (let i = 0; i < ss.length; i++) {
      const s = ss[i];
      const type = String(s.getAttribute('type') || '').toLowerCase();
      const id = String(s.getAttribute('id') || '');
      if (type.indexOf('json') !== -1 || id === '__NEXT_DATA__') {
        const t = String(s.textContent || '');
        if (t.length > 1 && t.length < 4000000 && total + t.length < 6000000 && meta.json.length < 40) {
          total += t.length;
          meta.json.push({ id, type, text: t });
        }
      } else if (!type || type.indexOf('javascript') !== -1 || type === 'module') meta.scripts++;
    }
  } catch {}

  const root: LNode = { t: 'html', c: [] };
  if (doc.body) {
    const b = conv(doc.body, 0, 0);
    if (b) root.c!.push(b);
    if (layout) judgeInks();
  }
  addHints();
  let url = '';
  try {
    url = String(win.location.href);
  } catch {}
  return { root, meta, nodes: count, truncated, url };
}

/** Resolve a node id from the last extraction to its element (or null if it is gone). Self-contained. */
export function nodeById(win: any, id: number): any {
  const reg = win.__aw;
  if (!reg) return null;
  const ref = reg.nodes.get(id);
  const el = ref && ref.deref ? ref.deref() : ref;
  return el && el.isConnected ? el : null;
}
