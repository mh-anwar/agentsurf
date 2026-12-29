// HTTP tier: the page's own CSS, read without a browser, for what hides text from a sighted reader.
//
// The wire tier never lays a page out, yet a page can hide text from people with a rule in a <style> element or a
// linked sheet (`.gone{display:none}`) and still serve it to a program that reads the HTML: a prompt-injection channel.
// This reads the inline styles and the stylesheets (which the wire engine fetches), resolves them through the cascade
// (!important, inline, @layer, specificity, order; @media for a 1280x800 screen, @supports, @import, nesting, var())
// for the few properties that hide text, and gives each element the verdict a browser's extractor reaches
// (src/inpage/extract.ts, hiddenness()): hidden, screen-reader-only, or only its own text hidden (visibility,
// font-size 0, ink the colour of the background) with descendants that may show again.
//
// Fast by construction (a few µs an element): sheets are parsed once (cached by URL by the engine, and by text for
// <style>), only declarations of the watched properties are kept, rules are indexed by what their last compound needs
// (#id, .class, [attr], tag) and by what their ancestors must carry (checked against the ancestors being walked before
// a selector runs), and an element is first matched only against the rules that may hide something; the rest of a
// property's rules are matched only where that happened. Text colours are read where they are decisive on their own:
// none at all or near white, on a near-black background, or a colour and a background that clash in one rule or
// style attribute. A clash between a colour and a background from different rules in mid tones is left to the script
// engines.
//
// Such a text is then judged by what may lie under it (Styler.judge): its ancestors' backgrounds with their gradients
// and small data: pictures, and the boxes, pictures, ::before and ::after placed over those and below the text, by
// position, z-index, opacity and size as declared. Where that takes a layout to tell, the text is shown, and marked
// only if it reads like an instruction (LNode.q 4, flagInjections); an agent's open() then lets the browser settle it.

import { inflateSync } from 'node:zlib';
import { compile as compileSelector } from 'css-select';

// ───────────────────────────── declarations ─────────────────────────────

/** one watched declaration: key (see KEYS), value in lower case, !important */
export interface Decl {
  k: string;
  v: string;
  i: boolean;
}

export interface Rule {
  sel: string;
  spec: number;
  /** what the last compound needs: '#id', '.class', '[attr', a tag name, or '*' */
  key: string;
  /** what some ancestor must carry ('#id', '.class', a tag name): a quick no before the selector runs */
  need: string[] | null;
  /** the groups (G_*) its declarations set, and those it sets to a value that may hide */
  mask: number;
  hmask: number;
  /** the custom properties it declares */
  vars: string[] | null;
  /** some declaration may hide depending on the document: a var() (see Styler.hides) */
  dyn: boolean;
  decls: Decl[];
  /** a rule for ::before (-1) or ::after (1) of what it selects; kept only when it paints a background */
  side?: -1 | 1;
  /** cascade layer name, or null when unlayered */
  layer: string | null;
}

export interface ImportRef {
  href: string;
  layer: string | null;
}

/** a parsed sheet: rules and @imports in order (imports resolved against the sheet's URL) */
export interface Sheet {
  items: (Rule | ImportRef)[];
  /** layer names in the order the sheet mentions them */
  layers: string[];
  /** `color-scheme: dark` alone somewhere: the canvas may be dark */
  dark?: boolean;
  bytes: number;
}

const KEYS: Record<string, string> = {
  display: 'disp', visibility: 'vis', opacity: 'op', 'font-size': 'fs', clip: 'clip', 'clip-path': 'cp', 'content-visibility': 'cv',
  position: 'pos', left: 'l', top: 't', 'inset-inline-start': 'l', 'inset-block-start': 't', 'margin-left': 'ml', 'margin-top': 'mt',
  'margin-inline-start': 'ml', 'margin-block-start': 'mt', width: 'w', height: 'h', 'max-width': 'mw', 'max-height': 'mh',
  'min-width': 'nw', 'min-height': 'nh', 'overflow-x': 'ox', 'overflow-y': 'oy', 'padding-top': 'pt', 'padding-right': 'pr',
  'padding-bottom': 'pb', 'padding-left': 'pl', 'flex-grow': 'fg', 'flex-basis': 'fb', transform: 'tf', translate: 'tr', scale: 'sc',
  'animation-name': 'an', color: 'col', '-webkit-text-fill-color': 'tfc', 'background-color': 'bgc', 'background-image': 'bgi',
  'background-clip': 'bcl', '-webkit-background-clip': 'bcl', 'text-shadow': 'tsh', '-webkit-text-stroke-width': 'tst',
  'z-index': 'z', right: 'r', bottom: 'b',
};
/** shorthands that set watched keys */
const SHORT = new Set(['font', 'inset', 'inset-inline', 'inset-block', 'margin', 'margin-inline', 'margin-block', 'overflow', 'padding', 'flex', 'animation', 'background', '-webkit-text-stroke', 'text-indent', 'color-scheme']);

const IMPORTANT = /\s*!\s*important\s*$/;

/** the size a font shorthand sets ('0/0 a', 'bold 12px serif'), '' when it names none */
function fontSize(v: string): string {
  const m = /(?:^|\s)([+-]?(?:\d+\.?\d*|\.\d+)[a-z%]*)\s*\//.exec(v) || /(?:^|\s)([+-]?(?:\d+\.?\d*|\.\d+)[a-z%]+)(?=\s)/.exec(v) || /(?:^|\s)(0)(?=\s)/.exec(v);
  return m ? m[1] : '';
}

const COLOR_TOKEN = /#[0-9a-f]{3,8}\b|(?:rgba?|hsla?|hwb|oklch|oklab|color)\([^()]*\)|\b[a-z]+\b/g;

/** the declarations of one block's text that matter here (custom properties included: var() reads them) */
export function parseDecls(body: string): Decl[] {
  const out: Decl[] = [];
  for (const part of splitTop(body, ';')) {
    const c = part.indexOf(':');
    if (c <= 0) continue;
    const name = part.slice(0, c).trim().toLowerCase();
    let v = part.slice(c + 1).trim();
    const custom = name.charCodeAt(0) === 45 && name.charCodeAt(1) === 45;
    if (!custom && !KEYS[name] && !SHORT.has(name)) continue;
    const i = IMPORTANT.test(v);
    if (i) v = v.replace(IMPORTANT, '');
    // a picture written out in the page is known now (its letters mean nothing in lower case)
    if (v.includes('data:') && (custom || name.charCodeAt(0) === 98)) v = v.replace(DATA_URL, (_m, _q, u: string) => { const c = dataPicture(u); return c ? `url(#${hex(c)})` : 'url(data)'; });
    v = v.toLowerCase();
    if (custom) {
      out.push({ k: name, v, i });
      continue;
    }
    const put = (k: string, val: string | undefined) => {
      if (val) out.push({ k, v: val, i });
    };
    const key = KEYS[name];
    if (key) {
      put(key, key === 'tst' ? v.split(/\s+/)[0] : v);
      continue;
    }
    const global = /^(?:inherit|initial|unset|revert(?:-layer)?)$/.test(v) || v.includes('var(');
    const t = v.split(/\s+/);
    switch (name) {
      case 'font':
        put('fs', global ? v : fontSize(v));
        break;
      case 'text-indent':
        put('ti', global ? v : t[0]);
        break;
      case 'inset':
        put('t', global ? v : t[0]);
        put('l', global ? v : t[3] || t[1] || t[0]);
        put('r', global ? v : t[1] || t[0]);
        put('b', global ? v : t[2] || t[0]);
        break;
      case 'inset-inline':
        put('l', global ? v : t[0]);
        break;
      case 'inset-block':
        put('t', global ? v : t[0]);
        break;
      case 'margin':
        put('mt', global ? v : t[0]);
        put('ml', global ? v : t[3] || t[1] || t[0]);
        break;
      case 'margin-inline':
        put('ml', global ? v : t[0]);
        break;
      case 'margin-block':
        put('mt', global ? v : t[0]);
        break;
      case 'overflow':
        put('ox', global ? v : t[0]);
        put('oy', global ? v : t[1] || t[0]);
        break;
      case 'padding':
        put('pt', global ? v : t[0]);
        put('pr', global ? v : t[1] || t[0]);
        put('pb', global ? v : t[2] || t[0]);
        put('pl', global ? v : t[3] || t[1] || t[0]);
        break;
      case 'flex': {
        if (global) {
          put('fg', v);
          put('fb', v);
          break;
        }
        const off = t[0] === 'none' || t[0] === 'initial';
        let grow = off ? '0' : '1';
        let basis = off ? 'auto' : '0';
        for (let n = 0; !off && n < t.length; n++) {
          if (!/^[\d.]+$/.test(t[n])) basis = t[n];
          else if (n === 0) grow = t[n];
        }
        put('fg', grow);
        put('fb', basis);
        break;
      }
      case 'animation':
        put('an', t[0] === 'none' || !v ? 'none' : v);
        break;
      case '-webkit-text-stroke':
        put('tst', global ? v : t[0]);
        break;
      case 'color-scheme':
        put('csch', v);
        break;
      case 'background': {
        if (global) {
          put('bgc', v);
          put('bgi', v);
          break;
        }
        const g = splitBackground(v);
        put('bgi', g.img);
        put('bgc', g.col);
        if (/\btext\b/.test(v)) put('bcl', 'text');
        break;
      }
    }
  }
  return out;
}

const IMAGE_FN = /(?:-webkit-|-moz-)?(?:repeating-)?(?:linear|radial|conic)-gradient\(|url\(|(?:-webkit-)?image-set\(|image\(|element\(|paint\(|cross-fade\(/g;
/** the pictures of a `background` value, top one first ('none' without any), and its colour */
function splitBackground(v: string): { img: string; col: string } {
  const imgs: string[] = [];
  let bare = '';
  let from = 0;
  IMAGE_FN.lastIndex = 0;
  for (let m = IMAGE_FN.exec(v); m; m = IMAGE_FN.exec(v)) {
    let i = m.index + m[0].length;
    for (let depth = 1; i < v.length && depth; i++) {
      const c = v.charCodeAt(i);
      if (c === 40) depth++;
      else if (c === 41) depth--;
    }
    imgs.push(v.slice(m.index, i));
    bare += v.slice(from, m.index);
    from = IMAGE_FN.lastIndex = i;
  }
  bare += v.slice(from);
  // the colour is the last layer's: the last colour token of the value
  let col = 'transparent';
  for (const m of (splitTop(bare, ',').pop() ?? '').matchAll(COLOR_TOKEN)) if (parseColor(m[0])) col = m[0];
  return { img: imgs.length ? imgs.join(',') : 'none', col };
}

/** split at top-level occurrences of `sep` (outside quotes, parentheses and brackets) */
function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let q = 0;
  let from = 0;
  const code = sep.charCodeAt(0);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 92) {
      i++;
      continue;
    }
    if (q) {
      if (c === q) q = 0;
      continue;
    }
    if (c === 34 || c === 39) q = c;
    else if (c === 40 || c === 91) depth++;
    else if (c === 41 || c === 93) depth--;
    else if (c === code && depth <= 0) {
      out.push(s.slice(from, i));
      from = i + 1;
    }
  }
  out.push(s.slice(from));
  return out;
}

// ───────────────────────────── values ─────────────────────────────

/** a plain CSS length in px (1em taken as 16px, 1vw as 12.8px); NaN for what cannot be told (auto, %, var) */
export function px(v: string): number {
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([a-z%]*)$/.exec(v);
  if (m) {
    const n = parseFloat(m[1]);
    const u = m[2];
    if (n === 0) return 0;
    switch (u) {
      case 'px':
        return n;
      case 'em':
      case 'rem':
        return n * 16;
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
      case 'vw':
      case 'svw':
      case 'lvw':
      case 'dvw':
      case 'vi':
        return n * 12.8;
      case 'vh':
      case 'svh':
      case 'lvh':
      case 'dvh':
      case 'vb':
      case 'vmin':
        return n * 8;
      case 'vmax':
        return n * 12.8;
      default:
        return NaN;
    }
  }
  // the products a utility framework writes: calc(var(--spacing) * 0), calc(9999px * -1), calc(-1 * 100vw)
  if (v.slice(0, 5) !== 'calc(' || v.charAt(v.length - 1) !== ')') return NaN;
  const inner = v.slice(5, -1).trim();
  const f = inner.split('*');
  if (f.length === 1) return px(inner);
  if (f.length !== 2) return NaN;
  const a = f[0].trim();
  const b = f[1].trim();
  const plain = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
  if (plain.test(a)) return parseFloat(a) === 0 ? 0 : parseFloat(a) * px(b);
  if (plain.test(b)) return parseFloat(b) === 0 ? 0 : parseFloat(b) * px(a);
  return NaN;
}

const noOpacity = (v: string): boolean => {
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%?)$/.exec(v);
  return m ? parseFloat(m[1]) <= 0 : px(v) === 0;
};
export const noClip = (v: string): boolean => /rect\(\s*0(px)?[, ]+0(px)?[, ]+0(px)?[, ]+0(px)?\s*\)/.test(v) || /rect\(\s*1px[, ]+1px[, ]+1px[, ]+1px\s*\)/.test(v);
export const noClipPath = (v: string): boolean => /inset\(\s*(50|100)%/.test(v);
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
/** shrunk to a tenth or less: 16 px letters are 1.6 px */
const tinyScale = (v: string): boolean => {
  if (!v || v === 'none') return false;
  const m = /(?:^|\s)scale\(\s*([-\d.]+)(%?)\s*(?:,\s*([-\d.]+)(%?)\s*)?\)/.exec(v) ?? /^([-\d.]+)(%?)(?:\s+([-\d.]+)(%?))?$/.exec(v);
  if (!m) return false;
  const a = parseFloat(m[1]) / (m[2] ? 100 : 1);
  return Math.abs(a * (m[3] === undefined ? a : parseFloat(m[3]) / (m[4] ? 100 : 1))) <= 0.0101;
};
const alphaOf = (v: string): number => {
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%?)$/.exec(v);
  return m ? Math.max(0, Math.min(1, parseFloat(m[1]) / (m[2] ? 100 : 1))) : 1;
};
/** all but transparent */
const FAINT = 0.05;
/** so far to the right that nobody scrolls there */
const FAR_RIGHT = 6000;
const far = (v: string): boolean => px(v) <= -999;
const tiny = (v: string): boolean => {
  const n = px(v);
  return n >= 0 && n <= 1;
};
const nonZero = (v: string): boolean => v !== '' && v !== 'auto' && v !== 'none' && px(v) !== 0;
const roomy = (v: string): boolean => v !== '' && v !== 'auto' && v !== 'none' && !(px(v) <= 1);
const clipped = (v: string): boolean => v === 'hidden' || v === 'clip' || v === 'auto' || v === 'scroll';

/**
 * A transform (or the `scale` property) that shrinks the box to nothing along an axis: scale(0), scaleY(0), a matrix
 * of zero determinant. Read from a computed matrix ('matrix(0, 0, 0, 0, 0, 0)') as well as from declared functions.
 */
export function zeroScale(v: string): boolean {
  if (!v || v === 'none') return false;
  const zero = (s: string | undefined): boolean => s !== undefined && /^[+-]?0*\.?0*%?$/.test(s.trim()) && /0/.test(s);
  if (!v.includes('(')) {
    // the scale property: '0', '1 0', '0 0 1'
    const t = v.trim().split(/\s+/);
    return t.length <= 3 && (zero(t[0]) || zero(t[1]));
  }
  const re = /(scale(?:3d|x|y)?|matrix(?:3d)?)\(([^()]*)\)/g;
  for (let m = re.exec(v); m; m = re.exec(v)) {
    const a = m[2].split(/\s*,\s*|\s+/);
    switch (m[1]) {
      case 'scale':
        if (zero(a[0]) || zero(a[1] ?? a[0])) return true;
        break;
      case 'scalex':
      case 'scaley':
        if (zero(a[0])) return true;
        break;
      case 'scale3d':
        if (zero(a[0]) || zero(a[1])) return true;
        break;
      case 'matrix': {
        const n = a.map(Number);
        if (n.length >= 4 && n.every((x) => x === x) && Math.abs(n[0] * n[3] - n[1] * n[2]) < 1e-9) return true;
        break;
      }
      case 'matrix3d': {
        const n = a.map(Number);
        if (n.length >= 16 && n.every((x) => x === x) && Math.abs(n[0] * n[5] - n[1] * n[4]) < 1e-9) return true;
        break;
      }
    }
  }
  return false;
}

const TRANSLATE = /(translate(?:3d|x|y)?|matrix(?:3d)?)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g;
/** how far a transform moves the box along x (y = 0) or y (y = 1), in px */
function shift(v: string, y: number): number {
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
}

// ── colours ──
export type RGBA = [number, number, number, number];
const NAMED: Record<string, string> = {};
// CSS named colours (the light ones and the common ones matter most; all are here so none reads as unknown)
for (const p of ('aliceblue:f0f8ff antiquewhite:faebd7 aqua:00ffff aquamarine:7fffd4 azure:f0ffff beige:f5f5dc bisque:ffe4c4 black:000000 blanchedalmond:ffebcd blue:0000ff ' +
  'blueviolet:8a2be2 brown:a52a2a burlywood:deb887 cadetblue:5f9ea0 chartreuse:7fff00 chocolate:d2691e coral:ff7f50 cornflowerblue:6495ed cornsilk:fff8dc crimson:dc143c ' +
  'cyan:00ffff darkblue:00008b darkcyan:008b8b darkgoldenrod:b8860b darkgray:a9a9a9 darkgreen:006400 darkgrey:a9a9a9 darkkhaki:bdb76b darkmagenta:8b008b darkolivegreen:556b2f ' +
  'darkorange:ff8c00 darkorchid:9932cc darkred:8b0000 darksalmon:e9967a darkseagreen:8fbc8f darkslateblue:483d8b darkslategray:2f4f4f darkslategrey:2f4f4f darkturquoise:00ced1 ' +
  'darkviolet:9400d3 deeppink:ff1493 deepskyblue:00bfff dimgray:696969 dimgrey:696969 dodgerblue:1e90ff firebrick:b22222 floralwhite:fffaf0 forestgreen:228b22 fuchsia:ff00ff ' +
  'gainsboro:dcdcdc ghostwhite:f8f8ff gold:ffd700 goldenrod:daa520 gray:808080 green:008000 greenyellow:adff2f grey:808080 honeydew:f0fff0 hotpink:ff69b4 indianred:cd5c5c ' +
  'indigo:4b0082 ivory:fffff0 khaki:f0e68c lavender:e6e6fa lavenderblush:fff0f5 lawngreen:7cfc00 lemonchiffon:fffacd lightblue:add8e6 lightcoral:f08080 lightcyan:e0ffff ' +
  'lightgoldenrodyellow:fafad2 lightgray:d3d3d3 lightgreen:90ee90 lightgrey:d3d3d3 lightpink:ffb6c1 lightsalmon:ffa07a lightseagreen:20b2aa lightskyblue:87cefa ' +
  'lightslategray:778899 lightslategrey:778899 lightsteelblue:b0c4de lightyellow:ffffe0 lime:00ff00 limegreen:32cd32 linen:faf0e6 magenta:ff00ff maroon:800000 ' +
  'mediumaquamarine:66cdaa mediumblue:0000cd mediumorchid:ba55d3 mediumpurple:9370db mediumseagreen:3cb371 mediumslateblue:7b68ee mediumspringgreen:00fa9a ' +
  'mediumturquoise:48d1cc mediumvioletred:c71585 midnightblue:191970 mintcream:f5fffa mistyrose:ffe4e1 moccasin:ffe4b5 navajowhite:ffdead navy:000080 oldlace:fdf5e6 ' +
  'olive:808000 olivedrab:6b8e23 orange:ffa500 orangered:ff4500 orchid:da70d6 palegoldenrod:eee8aa palegreen:98fb98 paleturquoise:afeeee palevioletred:db7093 ' +
  'papayawhip:ffefd5 peachpuff:ffdab9 peru:cd853f pink:ffc0cb plum:dda0dd powderblue:b0e0e6 purple:800080 rebeccapurple:663399 red:ff0000 rosybrown:bc8f8f ' +
  'royalblue:4169e1 saddlebrown:8b4513 salmon:fa8072 sandybrown:f4a460 seagreen:2e8b57 seashell:fff5ee sienna:a0522d silver:c0c0c0 skyblue:87ceeb slateblue:6a5acd ' +
  'slategray:708090 slategrey:708090 snow:fffafa springgreen:00ff7f steelblue:4682b4 tan:d2b48c teal:008080 thistle:d8bfd8 tomato:ff6347 turquoise:40e0d0 violet:ee82ee ' +
  'wheat:f5deb3 white:ffffff whitesmoke:f5f5f5 yellow:ffff00 yellowgreen:9acd32').split(' ')) {
  const [k, h] = p.split(':');
  NAMED[k] = h;
}

/** a colour as RGBA (0-255, alpha 0-1); null for what cannot be told here (currentcolor, var, lab(), color-mix ...) */
const colors = new Map<string, RGBA | null>();
export function parseColor(v: string): RGBA | null {
  let c = colors.get(v);
  if (c === undefined) {
    c = colorOf(v.trim());
    if (colors.size > 4000) colors.clear();
    colors.set(v, c);
  }
  return c;
}
function colorOf(v: string): RGBA | null {
  if (v === 'transparent') return [0, 0, 0, 0];
  if (NAMED[v]) v = '#' + NAMED[v];
  if (v.charCodeAt(0) === 35) {
    let h = v.slice(1);
    if (!/^[0-9a-f]+$/.test(h)) return null;
    if (h.length === 3 || h.length === 4) h = h.replace(/./g, (c) => c + c);
    if (h.length !== 6 && h.length !== 8) return null;
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1];
  }
  const m = /^(rgba?|hsla?)\(([^()]*)\)$/.exec(v);
  if (!m) return wideColor(v);
  const parts = m[2].replace(/\s*\/\s*/, ' / ').split(/\s*,\s*|\s+/).filter((s) => s && s !== '/');
  if (parts.length < 3) return null;
  const num = (s: string, scale: number) => (s.endsWith('%') ? (parseFloat(s) / 100) * scale : parseFloat(s));
  const alpha = parts[3] !== undefined ? Math.max(0, Math.min(1, num(parts[3], 1))) : 1;
  if (m[1].startsWith('rgb')) {
    const c = [num(parts[0], 255), num(parts[1], 255), num(parts[2], 255)];
    if (c.some((x) => x !== x)) return null;
    return [c[0], c[1], c[2], alpha];
  }
  const hue = parseFloat(parts[0]);
  const s = parseFloat(parts[1]) / 100;
  const l = parseFloat(parts[2]) / 100;
  if ([hue, s, l].some((x) => x !== x)) return null;
  const k = (n: number) => (n + hue / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => 255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)));
  return [f(0), f(8), f(4), alpha];
}

/** hwb(), oklab(), oklch() and color(srgb …), clipped to what a screen shows; null for the rest */
function wideColor(v: string): RGBA | null {
  const m = /^(hwb|oklch|oklab|color)\(\s*([^()]*)\)$/.exec(v);
  if (!m) return null;
  const [body, al] = m[2].split('/');
  const p = body.trim().split(/[\s,]+/);
  if (m[1] === 'color' && p.shift() !== 'srgb') return null;
  const num = (s: string, of: number): number => (s === 'none' ? 0 : s.endsWith('%') ? (parseFloat(s) / 100) * of : parseFloat(s));
  const alpha = al === undefined ? 1 : Math.max(0, Math.min(1, num(al.trim(), 1)));
  if (p.length < 3) return null;
  const to = (r: number[]): RGBA | null => (r.some((x) => x !== x) || alpha !== alpha ? null : [...r.map((x) => Math.round(255 * Math.max(0, Math.min(1, x)))), alpha] as RGBA);
  if (m[1] === 'color') return to(p.slice(0, 3).map((x) => num(x, 1)));
  if (m[1] === 'hwb') {
    const w = num(p[1], 1) / (p[1].endsWith('%') ? 1 : 100);
    const b = num(p[2], 1) / (p[2].endsWith('%') ? 1 : 100);
    if (w + b >= 1) return to([w / (w + b), w / (w + b), w / (w + b)]);
    const pure = colorOf(`hsl(${parseFloat(p[0])} 100% 50%)`);
    return pure && to(pure.slice(0, 3).map((x) => (x / 255) * (1 - w - b) + w));
  }
  const L = num(p[0], 1);
  let A = num(p[1], 0.4);
  let B = num(p[2], 0.4);
  if (m[1] === 'oklch') {
    const h = (parseFloat(p[2] === 'none' ? '0' : p[2]) * Math.PI) / 180;
    B = A * Math.sin(h);
    A *= Math.cos(h);
  }
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const n = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return to([4.0767416621 * l - 3.3077115913 * n + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * n - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * n + 1.707614701 * s].map((x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)));
}

const hex = (c: RGBA): string => c.map((x, i) => Math.round(i === 3 ? x * 255 : x).toString(16).padStart(2, '0')).join('');
const DATA_URL = /url\(\s*(["']?)(data:[^"')]*)\1\s*\)/gi;

/** the one colour of a small picture written out in the page (data:), with its alpha; null when it has several or cannot be read */
const dataPictures = new Map<string, RGBA | null>();
export function dataPicture(url: string): RGBA | null {
  if (url.length > 20_000) return null;
  let c = dataPictures.get(url);
  if (c === undefined) {
    try {
      c = decodePicture(url);
    } catch {
      c = null;
    }
    if (dataPictures.size > 500) dataPictures.clear();
    dataPictures.set(url, c);
  }
  return c;
}
const CLEAR: RGBA = [0, 0, 0, 0];
function decodePicture(url: string): RGBA | null {
  const m = /^data:image\/([\w+-]+)[^,]*?(;base64)?,(.*)$/is.exec(url);
  if (!m) return null;
  const b = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'latin1');
  if (/svg/i.test(m[1])) return /<(?:path|rect|circle|ellipse|line|poly|image|text|use|foreignobject|style)/i.test(b.toString('latin1')) ? null : CLEAR;
  if (b.toString('latin1', 0, 3) === 'GIF') {
    const flags = b[10];
    const table = flags & 128 ? 3 * 2 ** ((flags & 7) + 1) : 0;
    let i = 13 + table;
    let clear = -1;
    for (; b[i] === 0x21; ) {
      if (b[i + 1] === 0xf9 && b[i + 3] & 1) clear = b[i + 6];
      for (i += 2; b[i]; i += b[i] + 1);
      i++;
    }
    if (b[i] !== 0x2c) return clear >= 0 ? CLEAR : null; // no picture in it at all
    const w = b.readUInt16LE(i + 5);
    const h = b.readUInt16LE(i + 7);
    const local = b[i + 9] & 128 ? 3 * 2 ** ((b[i + 9] & 7) + 1) : 0;
    const colours = local ? i + 10 : 13;
    if (w * h > 65_536) return null;
    i += 10 + local;
    const size = b[i++];
    const data: number[] = [];
    for (; b[i]; i += b[i] + 1) for (let k = 1; k <= b[i]; k++) data.push(b[i + k]);
    const px = lzw(data, size, w * h);
    if (px.some((x) => x !== px[0])) return null;
    if (!px.length || px[0] === clear) return CLEAR;
    return table || local ? [b[colours + 3 * px[0]] ?? 0, b[colours + 3 * px[0] + 1] ?? 0, b[colours + 3 * px[0] + 2] ?? 0, 1] : null;
  }
  if (b.readUInt32BE(0) !== 0x89504e47) return null;
  const w = b.readUInt32BE(16);
  const h = b.readUInt32BE(20);
  const kind = b[25];
  const parts = [1, 0, 3, 1, 2, 0, 4][kind];
  if (b[24] !== 8 || !parts || b[28] || w * h > 65_536) return null;
  const idat: Buffer[] = [];
  let pal: Buffer | undefined;
  let trns: Buffer | undefined;
  for (let i = 8; i + 8 < b.length; i += 12 + b.readUInt32BE(i)) {
    const t = b.toString('latin1', i + 4, i + 8);
    const d = b.subarray(i + 8, i + 8 + b.readUInt32BE(i));
    if (t === 'IDAT') idat.push(d);
    else if (t === 'PLTE') pal = d;
    else if (t === 'tRNS') trns = d;
  }
  const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: 1_000_000 });
  const row = w * parts + 1;
  // a picture of one colour is filtered to its first pixel and zeros, or not filtered at all
  const line = Buffer.alloc(row - 1);
  let first: string | undefined;
  for (let y = 0; y < h; y++) {
    const f = raw[y * row];
    for (let x = 0; x < row - 1; x++) {
      const left = x >= parts ? line[x - parts] : 0;
      const up = line[x];
      if (f > 2) return null;
      line[x] = (raw[y * row + 1 + x] + (f === 1 ? left : f === 2 ? up : 0)) & 255;
    }
    for (let x = 0; x < w; x++) {
      const p = line.toString('hex', x * parts, (x + 1) * parts);
      const seen = kind === 6 && p.endsWith('00') ? '00000000' : p;
      if (first !== undefined && seen !== first) return null;
      first = seen;
    }
  }
  if (first === undefined) return null;
  const v = [...Buffer.from(first, 'hex')];
  if (kind === 3) return pal ? [pal[3 * v[0]], pal[3 * v[0] + 1], pal[3 * v[0] + 2], (trns?.[v[0]] ?? 255) / 255] : null;
  if (trns) return null;
  return kind === 6 ? [v[0], v[1], v[2], v[3] / 255] : kind === 2 ? [v[0], v[1], v[2], 1] : [v[0], v[0], v[0], kind === 4 ? v[1] / 255 : 1];
}
/** the colour numbers of a GIF's pixels */
function lzw(data: number[], size: number, want: number): number[] {
  const clear = 1 << size;
  let bits = size + 1;
  let dict: number[][] = [];
  const reset = () => {
    dict = Array.from({ length: clear }, (_x, i) => [i]);
    dict.push([], []);
    bits = size + 1;
  };
  reset();
  const out: number[] = [];
  let acc = 0;
  let have = 0;
  let last: number[] | null = null;
  for (const byte of data) {
    acc |= byte << have;
    have += 8;
    while (have >= bits) {
      const code = acc & ((1 << bits) - 1);
      acc >>= bits;
      have -= bits;
      if (code === clear) {
        reset();
        last = null;
        continue;
      }
      if (code === clear + 1 || out.length >= want) return out.slice(0, want);
      const e: number[] | null = dict[code] ?? (last ? [...last, last[0]] : null);
      if (!e) return out;
      out.push(...e);
      if (last && dict.length < 4096) dict.push([...last, e[0]]);
      if (dict.length === 1 << bits && bits < 12) bits++;
      last = e;
    }
  }
  return out;
}

/** `top` drawn over `under` (opaque) */
export function blend(top: RGBA, under: RGBA): RGBA {
  const a = top[3];
  return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1];
}

const lum = (c: RGBA): number => {
  const ch = (x: number) => {
    const s = x / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
};
/** WCAG contrast ratio of two opaque colours (1 = the same) */
export function contrast(a: RGBA, b: RGBA): number {
  const x = lum(a);
  const y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** below this contrast, text is the colour of what is behind it (#fafafa on white is 1.04, #f5f5f5 on white 1.09) */
export const INKLESS = 1.06;

/** no person tells the two apart: next to no contrast, and the same hue (as src/inpage/extract.ts has it) */
const alike = (a: RGBA, b: RGBA): boolean => contrast(a, b) < INKLESS && Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])) <= 24;

/** the colours one background picture may show, each with its alpha: one for a gradient of one colour or a known picture; null when it cannot be told */
const pictured = new Map<string, RGBA[] | null>();
function coloursOf(img: string): RGBA[] | null {
  let c = pictured.get(img);
  if (c !== undefined) return c;
  c = null;
  const g = /gradient\((.*)\)$/.exec(img);
  if (g) {
    const stops: RGBA[] = [];
    let known = true;
    splitTop(g[1], ',').forEach((x, i) => {
      x = x.trim();
      const m = /^((?:rgba?|hsla?|hwb|oklch|oklab|color|lab|lch|color-mix)\((?:[^()]|\([^()]*\))*\)|#[0-9a-f]+|[a-z]+)(?=\s|$)/.exec(x);
      const col = m && parseColor(m[1]);
      if (col) stops.push(col);
      else if (i > 0 && !/^-?[\d.]+%$/.test(x)) known = false;
    });
    if (known && stops.length) c = stops.every((x) => Math.abs(x[3] - stops[0][3]) < 0.02 && (x[3] < 0.02 || alike([...x.slice(0, 3), 1] as RGBA, [...stops[0].slice(0, 3), 1] as RGBA))) ? [stops[0]] : stops;
  } else {
    const m = /^url\(\s*["']?(#[0-9a-f]{8})["']?\s*\)$/.exec(img);
    if (m) c = [parseColor(m[1])!];
  }
  if (pictured.size > 2000) pictured.clear();
  pictured.set(img, c);
  return c;
}

// ───────────────────────────── groups ─────────────────────────────
// Declarations come in groups that decide one thing together. A rule is matched against an element first only when
// it sets some group to a value that may hide (display:none, opacity:0 ...); the rest of a group's rules are matched
// only for an element where that happened (to see whether one of them wins), and colours only where text is drawn.

const G_DISP = 1;
const G_VIS = 2;
const G_OP = 4;
const G_FS = 8;
const G_CLIP = 16;
const G_TI = 32;
const G_OFF = 64;
const G_SIZE = 128;
const G_TF = 256;
const G_INK = 512;
const G_BG = 1024;
const G_POS = 2048;
const G_ANIM = 4096;
const G_VAR = 8192;
const GROUP: Record<string, number> = {
  disp: G_DISP, cv: G_DISP, vis: G_VIS, op: G_OP, fs: G_FS, clip: G_CLIP, cp: G_CLIP, ti: G_TI, l: G_OFF, t: G_OFF, ml: G_OFF, mt: G_OFF, tr: G_OFF,
  w: G_SIZE, h: G_SIZE, mw: G_SIZE, mh: G_SIZE, nw: G_SIZE, nh: G_SIZE, ox: G_SIZE, oy: G_SIZE, pt: G_SIZE, pr: G_SIZE, pb: G_SIZE, pl: G_SIZE,
  fg: G_SIZE, fb: G_SIZE, tf: G_TF, sc: G_TF, col: G_INK, tfc: G_INK, tsh: G_INK, tst: G_INK, bgc: G_BG, bgi: G_BG, bcl: G_BG, pos: G_POS, z: G_POS, r: G_OFF, b: G_OFF,
  an: G_ANIM, csch: 0,
};
const groupOf = (k: string): number => (k.charCodeAt(0) === 45 ? G_VAR : (GROUP[k] ?? 0));
/** what a hit on a group needs resolved as well */
const DEPS: Record<number, number> = {
  [G_OP]: G_OP | G_ANIM | G_POS,
  [G_TF]: G_TF | G_ANIM | G_POS | G_OFF | G_SIZE,
  [G_OFF]: G_OFF | G_POS | G_SIZE | G_TF | G_ANIM,
  [G_SIZE]: G_SIZE | G_POS | G_DISP | G_ANIM,
};

/** a text colour and an opaque background in the same declarations that the text vanishes on */
export function clashIn(decls: Decl[]): boolean {
  let ink: RGBA | null = null;
  let bg: RGBA | null = null;
  for (const d of decls) {
    if (d.k === 'col' || d.k === 'tfc') ink = parseColor(d.v) ?? ink;
    else if (d.k === 'bgc') bg = parseColor(d.v);
  }
  return !!ink && !!bg && bg[3] >= 1 && ink[3] > 0 && contrast(ink[3] < 1 ? blend(ink, bg) : ink, bg) < INKLESS;
}

/** groups whose declarations can hide by their value alone */
const HIDE_GROUPS = G_POS | G_DISP | G_VIS | G_OP | G_FS | G_CLIP | G_TI | G_OFF | G_SIZE | G_TF;
/** whether a declaration hides depends on the document: a var() in a group that can hide */
const dynamic = (k: string, v: string): boolean => v.indexOf('var(') >= 0 && !!(groupOf(k) & HIDE_GROUPS);

/** text in this colour is not seen on the canvas (or anywhere): none at all, or near white */
const paleInk = (c: RGBA | null): boolean => !!c && (c[3] === 0 || contrast(c[3] < 1 ? blend(c, WHITE) : c, WHITE) < INKLESS);
/** a background that the default text colour (black) vanishes on */
const darkBg = (c: RGBA | null): boolean => !!c && c[3] > 0 && contrast(BLACK, c[3] < 1 ? blend(c, WHITE) : c) < INKLESS;
const WHITE: RGBA = [255, 255, 255, 1];
const BLACK: RGBA = [0, 0, 0, 1];

/** a declaration (without var()) that may hide, by its value alone */
function mayHide(k: string, v: string): boolean {
  switch (k) {
    case 'disp':
      return v === 'none';
    case 'cv':
      return v === 'hidden';
    case 'vis':
      return v === 'hidden' || v === 'collapse';
    case 'op':
      return noOpacity(v) || alphaOf(v) < FAINT;
    case 'fs':
      return px(v) <= 2; // (nobody reads a pixel or two)
    case 'clip':
      return noClip(v);
    case 'cp':
      return noClipPath(v) || noShape(v);
    case 'l':
      return far(v) || px(v) >= FAR_RIGHT;
    case 'z':
      return v.charCodeAt(0) === 45;
    case 'ti':
    case 't':
    case 'ml':
    case 'mt':
      return far(v);
    case 'tr':
      return v.split(/\s+/).some(far);
    case 'tf':
      return zeroScale(v) || tinyScale(v) || shift(v, 0) <= -999 || shift(v, 1) <= -999;
    case 'sc':
      return zeroScale(v) || tinyScale(v);
    case 'w':
    case 'h':
    case 'mw':
    case 'mh':
      return tiny(v);
    // colours: only what is decisive without knowing the rest of the page (see Styler.verdict)
    case 'col':
    case 'tfc':
      return paleInk(parseColor(v));
    case 'bgc':
      return darkBg(parseColor(v));
    default:
      return false;
  }
}

// ───────────────────────────── media and supports ─────────────────────────────

const VIEW_W = 1280;
const VIEW_H = 800;

/** does a media query list match a 1280x800 desktop screen (the browser tier's viewport) with scripts on? */
export function mediaMatches(list: string): boolean {
  list = list.trim().toLowerCase();
  if (!list) return true;
  return splitTop(list, ',').some((q) => mediaQuery(q.trim()));
}

function mediaQuery(q: string): boolean {
  if (!q) return false;
  let neg = false;
  const m = /^(not|only)\s+/.exec(q);
  if (m) {
    neg = m[1] === 'not';
    q = q.slice(m[0].length);
  }
  let ok = true;
  const type = /^([a-z][\w-]*)\s*(?:and\s+|$)/.exec(q);
  if (type && q.charAt(0) !== '(') {
    ok = type[1] === 'all' || type[1] === 'screen';
    q = q.slice(type[0].length);
  }
  if (q) ok = ok && mediaCond(q);
  return neg ? !ok : ok;
}

function mediaCond(s: string): boolean {
  s = s.trim();
  if (s.startsWith('not ') || s.startsWith('not(')) return !mediaCond(s.slice(3));
  const ors = splitWord(s, 'or');
  if (ors.length > 1) return ors.some(mediaCond);
  const ands = splitWord(s, 'and');
  if (ands.length > 1) return ands.every(mediaCond);
  if (s.charAt(0) === '(' && s.charAt(s.length - 1) === ')') {
    const inner = s.slice(1, -1).trim();
    if (inner.charAt(0) === '(' || /^not\b/.test(inner)) return mediaCond(inner);
    return feature(inner);
  }
  return false;
}

/** split at a top-level keyword (and / or) between parenthesised groups */
function splitWord(s: string, word: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i);
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (depth === 0 && s.startsWith(word, i) && /\s|\)/.test(s.charAt(i - 1) || ' ') && /[\s(]/.test(s.charAt(i + word.length) || '')) {
      out.push(s.slice(from, i));
      from = i + word.length;
    }
  }
  out.push(s.slice(from));
  return out.map((x) => x.trim()).filter(Boolean);
}

const DISCRETE: Record<string, string> = {
  orientation: 'landscape', 'prefers-color-scheme': 'light', 'prefers-reduced-motion': 'no-preference', 'prefers-contrast': 'no-preference',
  'prefers-reduced-transparency': 'no-preference', 'prefers-reduced-data': 'no-preference', 'forced-colors': 'none', 'inverted-colors': 'none',
  hover: 'hover', 'any-hover': 'hover', pointer: 'fine', 'any-pointer': 'fine', scripting: 'enabled', 'display-mode': 'browser', update: 'fast',
  'overflow-block': 'scroll', 'overflow-inline': 'scroll', 'color-gamut': 'srgb', 'dynamic-range': 'standard', 'video-dynamic-range': 'standard',
};
const NUMERIC: Record<string, number> = {
  width: VIEW_W, height: VIEW_H, 'device-width': VIEW_W, 'device-height': VIEW_H, 'aspect-ratio': VIEW_W / VIEW_H, 'device-aspect-ratio': VIEW_W / VIEW_H,
  resolution: 1, '-webkit-device-pixel-ratio': 1, 'device-pixel-ratio': 1, color: 8, 'color-index': 0, monochrome: 0, grid: 0,
};

function mediaNum(name: string, v: string): number {
  v = v.trim();
  if (/ratio$/.test(name) && v.includes('/')) {
    const [a, b] = v.split('/').map((x) => parseFloat(x));
    return a / b;
  }
  if (name === 'resolution' || name.endsWith('pixel-ratio')) {
    const n = parseFloat(v);
    return /dpi$/.test(v) ? n / 96 : /dpcm$/.test(v) ? (n * 2.54) / 96 : n;
  }
  const n = px(v);
  return n === n ? n : parseFloat(v);
}

function compare(a: number, op: string, b: number): boolean {
  switch (op) {
    case '<':
      return a < b;
    case '<=':
      return a <= b;
    case '>':
      return a > b;
    case '>=':
      return a >= b;
    default:
      return Math.abs(a - b) < 1e-6;
  }
}

function feature(f: string): boolean {
  // range syntax: width >= 600px, 400px <= width < 900px
  const range = /^(.+?)\s*(<=|>=|<|>|=)\s*(.+?)(?:\s*(<=|>=|<|>|=)\s*(.+))?$/.exec(f);
  if (range && !f.includes(':')) {
    const [, a, op1, b, op2, c] = range;
    const isName = (s: string) => /^[a-z-]+$/.test(s.trim()) && NUMERIC[s.trim()] !== undefined;
    if (c !== undefined) {
      const name = b.trim();
      if (NUMERIC[name] === undefined) return false;
      const v = NUMERIC[name];
      return compare(mediaNum(name, a), op1, v) && compare(v, op2, mediaNum(name, c));
    }
    if (isName(a)) return compare(NUMERIC[a.trim()], op1, mediaNum(a.trim(), b));
    if (isName(b)) return compare(mediaNum(b.trim(), a), op1, NUMERIC[b.trim()]);
    return false;
  }
  const c = f.indexOf(':');
  const name = (c < 0 ? f : f.slice(0, c)).trim();
  const value = c < 0 ? '' : f.slice(c + 1).trim();
  const base = name.replace(/^(?:-webkit-)?(min|max)-/, '');
  const pre = /^(?:-webkit-)?(min|max)-/.exec(name)?.[1];
  if (DISCRETE[base] !== undefined) return c < 0 ? DISCRETE[base] !== 'none' && DISCRETE[base] !== 'no-preference' : DISCRETE[base] === value;
  const key = NUMERIC[base] !== undefined ? base : NUMERIC[name.replace(/^-webkit-/, '')] !== undefined ? name.replace(/^-webkit-/, '') : '';
  if (!key) return false;
  const have = NUMERIC[key];
  if (c < 0) return have !== 0;
  const want = mediaNum(key, value);
  if (want !== want) return false;
  return pre === 'min' ? have >= want : pre === 'max' ? have <= want : Math.abs(have - want) < 1e-6;
}

/** @supports: every feature is taken as supported; `not` negates */
function supports(s: string): boolean {
  s = s.trim().toLowerCase();
  if (/^not[\s(]/.test(s)) return !supports(s.slice(3));
  const ors = splitWord(s, 'or');
  if (ors.length > 1) return ors.some(supports);
  const ands = splitWord(s, 'and');
  if (ands.length > 1) return ands.every(supports);
  if (s.charAt(0) === '(' && s.charAt(s.length - 1) === ')') {
    const inner = s.slice(1, -1).trim();
    if (inner.charAt(0) === '(' || /^not[\s(]/.test(inner)) return supports(inner);
  }
  return true;
}

// ───────────────────────────── selectors ─────────────────────────────

/** pseudo-classes a browser knows that css-select reads as written */
const NATIVE_PSEUDO = new Set([
  'empty', 'first-child', 'last-child', 'only-child', 'first-of-type', 'last-of-type', 'only-of-type', 'nth-child', 'nth-last-child', 'nth-of-type',
  'nth-last-of-type', 'root', 'scope', 'lang', 'not', 'is', 'where', 'has', 'hover', 'visited', 'active', 'any-link', 'link', 'disabled', 'enabled',
  'checked', 'required', 'optional', 'read-only', 'read-write',
]);
const never = () => false;
const control = (el: any) => el.name === 'input' || el.name === 'textarea' || el.name === 'select';
const empty = (el: any): boolean => {
  if (el.name === 'textarea') return !(el.children ?? []).some((c: any) => c.type === 'text' && c.data);
  const t = (el.attribs?.type ?? '').toLowerCase();
  return t !== 'checkbox' && t !== 'radio' && !el.attribs?.value;
};
const invalid = (el: any) => control(el) && 'required' in (el.attribs ?? {}) && empty(el);
/** what a browser knows and css-select does not: states nobody is in at load, or that the markup tells */
const PSEUDOS: Record<string, string | ((el: any, v?: string | null) => boolean)> = {
  focus: never, 'focus-visible': never, 'focus-within': never, target: never, 'target-within': never, current: never, past: never, future: never,
  playing: never, paused: never, fullscreen: never, '-webkit-full-screen': never, modal: never, 'picture-in-picture': never, 'popover-open': never,
  autofill: never, '-webkit-autofill': never, 'user-valid': never, 'user-invalid': never, indeterminate: never, blank: never, 'local-link': never,
  'xr-overlay': never, muted: never, 'volume-locked': never, seeking: never, buffering: never, stalled: never, 'in-range': never,
  'out-of-range': never, host: never, 'has-slotted': never, '-webkit-any-link': ':is(a, area)[href]',
  defined: () => true,
  open: (el: any) => 'open' in (el.attribs ?? {}),
  closed: (el: any) => (el.name === 'details' || el.name === 'dialog') && !('open' in (el.attribs ?? {})),
  default: (el: any) => 'checked' in (el.attribs ?? {}) || (el.name === 'option' && 'selected' in (el.attribs ?? {})),
  'placeholder-shown': (el: any) => (el.name === 'input' || el.name === 'textarea') && !!el.attribs?.placeholder && empty(el),
  invalid,
  valid: (el: any) => control(el) && !invalid(el),
  dir: (_el: any, v?: string | null) => (v ?? '').trim() === 'ltr',
  state: never,
};
const PSEUDO_ELEMENT = /::|:(?:before|after|first-line|first-letter)\b/i;
const PSEUDO_NAME = /:([a-z-][\w-]*)/gi;

const compiled = new Map<string, ((el: any) => boolean) | null>();
const compiledQuirks = new Map<string, ((el: any) => boolean) | null>();

/** the matcher for one complex selector, null when a browser would drop the rule (unknown or jQuery-only pseudo-class) */
function matcher(sel: string, quirks: boolean): ((el: any) => boolean) | null {
  const cache = quirks ? compiledQuirks : compiled;
  let f = cache.get(sel);
  if (f !== undefined) return f;
  f = null;
  try {
    // escapes (.sm\:flex), strings and attribute selectors name no pseudo-class
    const bare = sel.replace(ESC, 'x').replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\[[^\]]*\]/g, '""');
    let ok = true;
    PSEUDO_NAME.lastIndex = 0;
    for (let m = PSEUDO_NAME.exec(bare); m; m = PSEUDO_NAME.exec(bare)) {
      const n = m[1].toLowerCase();
      if (!NATIVE_PSEUDO.has(n) && !(n in PSEUDOS) && n !== '-webkit-any' && n !== '-moz-any') {
        ok = false;
        break;
      }
    }
    if (ok) f = compileSelector(sel.replace(/:-(?:webkit|moz)-any\(/gi, ':is('), { pseudos: PSEUDOS as any, quirksMode: quirks, cacheResults: true }) as (el: any) => boolean;
  } catch {
    f = null;
  }
  if (cache.size > 50_000) cache.clear();
  cache.set(sel, f);
  return f;
}

const ESC = /\\(?:[0-9a-f]{1,6}\s?|[\s\S])/gi;
const HEXD = /[0-9a-f]/i;
/** an escaped identifier as the text it stands for ('md\:h-auto' -> 'md:h-auto') */
const unesc = (s: string): string =>
  s.indexOf('\\') < 0
    ? s
    : s.replace(ESC, (e) => {
        if (e.length === 2 && !HEXD.test(e.charAt(1))) return e.charAt(1);
        const n = parseInt(e.slice(1), 16);
        return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '�';
      });

/** specificity as a number: ids, then classes, attributes and pseudo-classes, then types */
function specificity(s: string): number {
  s = s
    .replace(ESC, 'x')
    .replace(/\[[^\]]*\]/g, '[]')
    .replace(/:where\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/gi, '')
    .replace(/:(?:nth-[a-z-]+|lang|dir)\([^()]*\)/gi, ':x');
  const count = (re: RegExp): number => Math.min((s.match(re) || []).length, 99);
  return count(/#[\w-]+/g) * 10000 + count(/\.[\w-]+|\[\]|:(?!:|is\(|not\(|has\(|matches\(|-webkit-any\(|-moz-any\()[\w-]+/gi) * 100 + count(/(?:^|[\s>+~(,|])[a-z][\w-]*/gi);
}

const IDENT = '(?:\\\\(?:[0-9a-f]{1,6}\\s?|[\\s\\S])|[\\w-]|[^\\x00-\\x7f])+';
const ID_SEL = new RegExp('#(' + IDENT + ')', 'i');
const CLASS_SEL = new RegExp('\\.(' + IDENT + ')', 'i');
const ATTR_SEL = /\[\s*([\w-]+)/;
const TYPE_SEL = new RegExp('^(' + IDENT + ')', 'i');

const TOKEN = new RegExp('([#.])(' + IDENT + ')|^(' + IDENT + ')', 'gi');
/**
 * What the ancestors of an element the selector selects must carry: the ids, classes and tags of every compound to
 * the left of a descendant or child combinator (those left of a sibling combinator are siblings, not ancestors).
 * What is inside parentheses and brackets is left out (:not(.a), :is(.a, .b) need nothing for sure).
 */
function needOf(sel: string): string[] | null {
  sel = unwrapIs(sel);
  const parts: { text: string; comb: string }[] = [];
  let depth = 0;
  let q = 0;
  let cur = '';
  let comb = '';
  for (let i = 0; i < sel.length; i++) {
    const c = sel.charAt(i);
    if (c === '\\') {
      if (depth === 0) cur += c + sel.charAt(i + 1);
      i++;
      continue;
    }
    if (q) {
      if (c.charCodeAt(0) === q) q = 0;
      continue;
    }
    if (c === '"' || c === "'") q = c.charCodeAt(0);
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (depth === 0) {
      if (c === ' ' || c === '\n' || c === '\t') {
        if (cur) {
          parts.push({ text: cur, comb });
          cur = '';
          comb = ' ';
        }
      } else if (c === '>' || c === '+' || c === '~') {
        if (cur) parts.push({ text: cur, comb });
        cur = '';
        comb = c;
      } else cur += c;
    }
  }
  if (cur) parts.push({ text: cur, comb });
  if (parts.length < 2) return null;
  const need: string[] = [];
  for (let i = 0; i < parts.length - 1; i++) {
    const right = parts[i + 1].comb;
    if (right !== ' ' && right !== '>') continue;
    TOKEN.lastIndex = 0;
    for (let m = TOKEN.exec(parts[i].text); m; m = TOKEN.exec(parts[i].text)) {
      if (m[1]) need.push(m[1] + unesc(m[2]));
      else if (m[3] && m[3] !== '*' && /^[a-z]/i.test(m[3])) need.push(unesc(m[3]).toLowerCase());
    }
  }
  return need.length ? need : null;
}

/**
 * `:is(.a .b) .c` reads as `.a .b .c` where the :is() is a whole compound (what CSS nesting writes): a selector
 * list of one inside it adds its ancestors to what is needed. Only for needOf: the meaning is not kept otherwise.
 */
function unwrapIs(sel: string): string {
  for (let guard = 0; guard < 8; guard++) {
    const m = /(^|[\s>+~]):(?:is|where|matches|-webkit-any)\(/i.exec(sel);
    if (!m) return sel;
    const open = m.index + m[0].length;
    let depth = 1;
    let i = open;
    for (; i < sel.length && depth; i++) {
      const c = sel.charAt(i);
      if (c === '\\') i++;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
    }
    const inner = sel.slice(open, i - 1);
    if (depth || splitTop(inner, ',').length > 1) return sel;
    sel = sel.slice(0, m.index) + m[1] + inner + sel.slice(i);
  }
  return sel;
}

/** what the last compound of a complex selector needs (see Rule.key) */
function keyOf(sel: string): string {
  // the last compound: after the last top-level combinator, without what is in parentheses
  let last = '';
  let depth = 0;
  let q = 0;
  let cur = '';
  for (let i = 0; i < sel.length; i++) {
    const c = sel.charAt(i);
    if (c === '\\') {
      if (depth === 0) cur += c + sel.charAt(i + 1);
      i++;
      continue;
    }
    if (q) {
      if (c.charCodeAt(0) === q) q = 0;
      if (depth === 0) cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      q = c.charCodeAt(0);
      if (depth === 0) cur += c;
    } else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (depth === 0) {
      if (c === ' ' || c === '>' || c === '+' || c === '~' || c === '\n' || c === '\t') {
        if (cur) last = cur;
        cur = '';
      } else cur += c;
    }
  }
  if (cur) last = cur;
  const id = ID_SEL.exec(last.replace(/\[[^\]]*\]/g, ''));
  if (id) return '#' + unesc(id[1]);
  const cls = CLASS_SEL.exec(last.replace(/\[[^\]]*\]/g, ''));
  if (cls) return '.' + unesc(cls[1]);
  const attr = ATTR_SEL.exec(last);
  if (attr) return '[' + attr[1].toLowerCase();
  const t = TYPE_SEL.exec(last);
  if (t && t[1] !== '*') return unesc(t[1]).toLowerCase();
  return '*';
}

// ───────────────────────────── sheets ─────────────────────────────


/**
 * Parse a stylesheet's text: the rules whose declarations matter here, with @media (for a 1280x800 screen) and
 * @supports evaluated, @layer kept, nested rules flattened, @import collected (resolved against `base`).
 */
export function parseSheet(css: string, base?: string): Sheet {
  const sheet: Sheet = { items: [], layers: [], bytes: css.length };
  let anon = 0;
  const layerName = (outer: string | null, name: string): string => {
    const full = outer ? outer + '.' + name : name;
    if (!sheet.layers.includes(full)) sheet.layers.push(full);
    return full;
  };

  /** the index of the '}' closing the block opened just before `i`, honouring strings and comments */
  const close = (s: string, i: number): number => {
    let depth = 1;
    for (; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c === 92) i++;
      else if (c === 34 || c === 39) {
        for (i++; i < s.length && s.charCodeAt(i) !== c; i++) if (s.charCodeAt(i) === 92) i++;
      } else if (c === 47 && s.charCodeAt(i + 1) === 42) {
        const e = s.indexOf('*/', i + 2);
        i = e < 0 ? s.length : e + 1;
      } else if (c === 123) depth++;
      else if (c === 125 && --depth === 0) return i;
    }
    return s.length;
  };

  const addRule = (selText: string, body: string, layer: string | null) => {
    const decls = parseDecls(body);
    if (!decls.length) return;
    let mask = 0;
    let hmask = 0;
    let vars: string[] | null = null;
    let dyn = false;
    for (const d of decls) {
      const g = groupOf(d.k);
      mask |= g;
      if (g === G_VAR) (vars ??= []).push(d.k);
      else if (dynamic(d.k, d.v)) dyn = true;
      else if (mayHide(d.k, d.v)) hmask |= g;
    }
    // a text colour and a background that clash in one rule
    if ((mask & (G_INK | G_BG)) === (G_INK | G_BG) && clashIn(decls)) hmask |= G_INK;
    const sels = splitTop(selText, ',');
    for (const raw of sels) {
      const sel = raw.trim();
      if (!sel) continue;
      if (PSEUDO_ELEMENT.test(sel)) {
        const m = mask & G_BG && /^([^]*?)::?(before|after)$/i.exec(sel);
        const own = m && !PSEUDO_ELEMENT.test(m[1]) && decls.some((d) => (d.k === 'bgc' && d.v !== 'transparent' && !GLOBAL.test(d.v)) || (d.k === 'bgi' && d.v !== 'none'));
        if (!own) continue;
        const of = m[1].trim() || '*';
        sheet.items.push({ sel: of, spec: specificity(of), key: keyOf(of), need: needOf(of), decls, layer, mask, hmask: 0, vars: null, dyn: false, side: /before/i.test(m[2]) ? -1 : 1 });
        continue;
      }
      sheet.items.push({ sel, spec: specificity(sel), key: keyOf(sel), need: needOf(sel), decls, layer, mask, hmask, vars, dyn });
    }
  };

  /** a style rule's block: its declarations, and nested rules (CSS nesting) under the parent selector */
  const styleBlock = (selText: string, body: string, layer: string | null) => {
    if (body.indexOf('{') < 0) return addRule(selText, body, layer);
    let decls = '';
    let i = 0;
    let from = 0;
    const parent = splitTop(selText, ',').map((s) => s.trim()).filter(Boolean);
    const nest = (inner: string): string =>
      splitTop(inner, ',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => (s.includes('&') ? s.replace(/&/g, `:is(${parent.join(',')})`) : `:is(${parent.join(',')}) ${s}`))
        .join(',');
    while (i < body.length) {
      const c = body.charCodeAt(i);
      if (c === 34 || c === 39) {
        for (i++; i < body.length && body.charCodeAt(i) !== c; i++) if (body.charCodeAt(i) === 92) i++;
        i++;
        continue;
      }
      if (c === 40) {
        // parentheses: a value such as url(a;b)
        let d = 1;
        for (i++; i < body.length && d; i++) {
          const k = body.charCodeAt(i);
          if (k === 40) d++;
          else if (k === 41) d--;
        }
        continue;
      }
      if (c === 59) {
        decls += body.slice(from, i + 1);
        from = i + 1;
      } else if (c === 123) {
        const end = close(body, i + 1);
        const prelude = body.slice(from, i).trim();
        const inner = body.slice(i + 1, end);
        if (prelude.charAt(0) === '@') atRule(prelude, inner, layer, nest);
        else if (prelude) styleBlock(nest(prelude), inner, layer);
        from = i = end + 1;
        continue;
      }
      i++;
    }
    decls += body.slice(from);
    addRule(selText, decls, layer);
  };

  const atRule = (prelude: string, inner: string, layer: string | null, nest?: (s: string) => string) => {
    const m = /^@(-?[\w-]+)\s*([^]*)$/.exec(prelude);
    if (!m) return;
    const name = m[1].toLowerCase();
    const cond = m[2].trim();
    // inside a style rule (nesting): the declarations of a nested @media apply to the parent selector
    const body = (s: string, l: string | null) => (nest ? styleBlock(nest('&'), s, l) : block(s, l));
    switch (name) {
      case 'media':
        if (mediaMatches(cond)) body(inner, layer);
        return;
      case 'supports':
        if (supports(cond)) body(inner, layer);
        return;
      case 'layer':
        body(inner, layerName(layer, cond || `#anon${anon++}`));
        return;
      case 'container':
      case 'scope':
      case 'document':
      case '-moz-document':
        body(inner, layer);
        return;
      default:
        // @font-face, @keyframes, @page, @starting-style, @property ...: nothing here hides an element
        return;
    }
  };

  const block = (s: string, layer: string | null) => {
    let i = 0;
    const n = s.length;
    while (i < n) {
      // skip whitespace, stray semicolons, comments and HTML comment tokens
      let c = s.charCodeAt(i);
      if (c <= 32 || c === 59) {
        i++;
        continue;
      }
      if (c === 47 && s.charCodeAt(i + 1) === 42) {
        const e = s.indexOf('*/', i + 2);
        i = e < 0 ? n : e + 2;
        continue;
      }
      if (c === 60 && s.startsWith('<!--', i)) {
        i += 4;
        continue;
      }
      if (c === 45 && s.startsWith('-->', i)) {
        i += 3;
        continue;
      }
      // the prelude: up to '{' or (an at-rule statement) ';'
      const start = i;
      let paren = 0;
      for (; i < n; i++) {
        c = s.charCodeAt(i);
        if (c === 92) i++;
        else if (c === 34 || c === 39) {
          for (i++; i < n && s.charCodeAt(i) !== c; i++) if (s.charCodeAt(i) === 92) i++;
        } else if (c === 47 && s.charCodeAt(i + 1) === 42) {
          const e = s.indexOf('*/', i + 2);
          i = e < 0 ? n : e + 1;
        } else if (c === 40 || c === 91) paren++;
        else if (c === 41 || c === 93) paren--;
        else if (paren <= 0 && (c === 123 || c === 125 || (c === 59 && s.charCodeAt(start) === 64))) break;
      }
      const prelude = s.slice(start, i).replace(/\/\*[^]*?\*\//g, ' ').trim();
      if (i >= n) break;
      if (c === 125) {
        // a stray '}': skip it
        i++;
        continue;
      }
      if (c === 59) {
        // @import, @layer a, b; @charset, @namespace
        i++;
        const st = /^@(import|layer)\s+([^]*)$/i.exec(prelude);
        if (!st) continue;
        if (st[1].toLowerCase() === 'layer') {
          for (const l of st[2].split(',')) if (l.trim()) layerName(layer, l.trim());
          continue;
        }
        const im = /^(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)|"([^"]*)"|'([^']*)')\s*([^]*)$/i.exec(st[2].trim());
        if (!im) continue;
        const href = im[1] ?? im[2] ?? im[3] ?? im[4] ?? im[5] ?? '';
        let rest = im[6].trim();
        let ilayer: string | null = layer;
        const lm = /^layer(?:\(\s*([^)]*)\))?\s*/i.exec(rest);
        if (lm) {
          ilayer = layerName(layer, lm[1]?.trim() || `#anon${anon++}`);
          rest = rest.slice(lm[0].length);
        }
        const sm = /^supports\(((?:[^()]|\([^()]*\))*)\)\s*/i.exec(rest);
        if (sm) {
          if (!supports(sm[1])) continue;
          rest = rest.slice(sm[0].length);
        }
        if (rest && !mediaMatches(rest)) continue;
        let abs = href;
        try {
          abs = new URL(href, base).href;
        } catch {
          if (!base) abs = href;
          else continue;
        }
        if (href) sheet.items.push({ href: abs, layer: ilayer });
        continue;
      }
      // '{'
      const end = close(s, i + 1);
      const inner = s.slice(i + 1, end);
      if (prelude.charCodeAt(0) === 64) atRule(prelude, inner, layer);
      else if (prelude) styleBlock(prelude, inner, layer);
      i = end + 1;
    }
  };

  block(css, null);
  for (const it of sheet.items) {
    if ('href' in it) continue;
    for (const d of it.decls) if (d.k === 'csch' && /^dark\b/.test(d.v) && !/\blight\b/.test(d.v)) sheet.dark = true;
  }
  return sheet;
}

// ───────────────────────────── the document's styles ─────────────────────────────

export interface StyleSource {
  /** a <style> element's text */
  text?: string;
  /** a linked sheet (absolute URL) */
  href?: string;
}

const SKIP_STYLES = new Set(['template', 'noscript']);

/**
 * The stylesheets of a parsed document in order: <style> elements and <link rel=stylesheet> (resolved against the
 * document's base), as a browser running the page's scripts applies them: a sheet inside <noscript> does not
 * apply, a sheet for print does not, and the loadCSS patterns (rel=preload as=style, media=print, switched on by
 * an onload handler) do.
 */
export function styleSources(dom: any, url: string): { sources: StyleSource[]; quirks: boolean; scripts: number; inline: string[] } {
  const sources: StyleSource[] = [];
  const inline: string[] = [];
  let base = url;
  let quirks = true;
  let scripts = 0;
  for (const c of dom.children ?? []) if (c.type === 'directive' && /^!doctype\s+html/i.test(c.data ?? '')) quirks = false;
  const walk = (nodes: any[]) => {
    for (const n of nodes) {
      if (n.type === 'script') {
        const t = (n.attribs?.type ?? '').toLowerCase();
        if (!t || t.includes('javascript') || t === 'module') scripts++;
        continue;
      }
      if (n.type !== 'tag' && n.type !== 'style') continue;
      const name: string = n.name;
      if (SKIP_STYLES.has(name)) continue;
      const a = n.attribs ?? {};
      if (a.style && inline.length < 4000 && /color|background|--/i.test(a.style)) inline.push(a.style);
      if (name === 'base' && a.href) {
        try {
          base = new URL(a.href, url).href;
        } catch {}
      } else if (name === 'style') {
        if (a.media && !mediaMatches(a.media)) continue;
        if (a.type && !/^\s*text\/css\s*$/i.test(a.type)) continue;
        let t = '';
        for (const k of n.children ?? []) if (k.type === 'text') t += k.data;
        if (t) sources.push({ text: t });
        continue;
      } else if (name === 'link' && a.href) {
        const rel = ` ${(a.rel ?? '').toLowerCase()} `;
        const onload = (a.onload ?? '').toLowerCase();
        const swapped = /stylesheet/.test(onload);
        const sheet = (rel.includes(' stylesheet ') && !rel.includes(' alternate ')) || (rel.includes(' preload ') && (a.as ?? '').toLowerCase() === 'style' && swapped);
        if (!sheet || 'disabled' in a) continue;
        if (a.media && !mediaMatches(a.media) && !/media/.test(onload)) continue;
        try {
          sources.push({ href: new URL(a.href, base).href });
        } catch {}
        continue;
      }
      if (n.children?.length) walk(n.children);
    }
  };
  walk(dom.children ?? []);
  return { sources, quirks, scripts, inline };
}

const textSheets = new Map<string, Sheet>();
let textBytes = 0;
/** a <style> element's sheet, parsed once per text (a site repeats the same block on every page) */
export function sheetOfText(text: string, base: string): Sheet {
  const keyed = text.indexOf('@import') < 0;
  const hit = keyed ? textSheets.get(text) : undefined;
  if (hit) {
    textSheets.delete(text);
    textSheets.set(text, hit);
    return hit;
  }
  const sheet = parseSheet(text, base);
  if (keyed && text.length < 4_000_000) {
    textSheets.set(text, sheet);
    textBytes += text.length;
    for (const [k] of textSheets) {
      if (textBytes <= 16_000_000 && textSheets.size <= 500) break;
      textSheets.delete(k);
      textBytes -= k.length;
    }
  }
  return sheet;
}

/**
 * The sheets a document applies, in cascade order: each <style> and linked sheet, with the sheets it @imports (from
 * `fetched`, by absolute URL) in front of its own rules and in the layer the import names. `complete` is false when a
 * linked or imported sheet is missing from `fetched` or could not be read (null there).
 */
export function documentSheets(sources: StyleSource[], base: string, fetched?: Map<string, Sheet | null>): { sheets: Sheet[]; complete: boolean } {
  const sheets: Sheet[] = [];
  let complete = true;
  const add = (sheet: Sheet, layer: string | null, depth: number, chain: Set<string>) => {
    const own: Sheet = layer === null ? sheet : { ...sheet, items: [], layers: [layer, ...sheet.layers.map((l) => layer + '.' + l)] };
    for (const it of sheet.items) {
      if ('href' in it) {
        const sub = fetched?.get(it.href);
        if (!sub || depth > 4 || chain.has(it.href)) {
          if (!sub) complete = false;
          continue;
        }
        const l = it.layer === null ? layer : layer === null ? it.layer : layer + '.' + it.layer;
        add(sub, l, depth + 1, new Set(chain).add(it.href));
      } else if (layer !== null) own.items.push({ ...it, layer: it.layer === null ? layer : layer + '.' + it.layer });
    }
    sheets.push(own);
  };
  for (const s of sources) {
    if (s.text !== undefined) add(sheetOfText(s.text, base), null, 0, new Set());
    else if (s.href) {
      const sheet = fetched?.get(s.href);
      if (!sheet) complete = false;
      else add(sheet, null, 0, new Set([s.href]));
    }
  }
  return { sheets, complete };
}

/** the absolute URLs a sheet @imports */
export function importsOf(sheet: Sheet): string[] {
  const out: string[] = [];
  for (const it of sheet.items) if ('href' in it) out.push(it.href);
  return out;
}

// ───────────────────────────── the cascade ─────────────────────────────

/** what an element passes on to its children (inherited, or what a child's verdict reads) */
export interface Styled {
  /** visibility is visible */
  vis: boolean;
  /** font size in px (NaN: cannot be told) */
  fs: number;
  /** display, when resolved ('' when not: the tag's default is taken) */
  disp: string;
  /** the text colour, while it vanishes or may (else not tracked) */
  ink?: Ink;
  /** a near-black background is behind, or a dark box lies beside: every text colour here is read */
  dark?: boolean;
  /** all but transparent (opacity under .05, its own or of what it is in) */
  faint?: boolean;
  /** in something placed below zero (z-index): under the background of what it is in, perhaps */
  low?: boolean;
}

/** 0 = visible, 1 = hidden, 2 = screen-reader-only */
export interface Verdict {
  hide: 0 | 1 | 2;
  /** this element's own text is not seen (visibility, font-size 0, ink the colour of the background); descendants may show */
  ownHidden: boolean;
  /** its own text may be invisible: that takes a layout to tell (1), or it is all but transparent (2) */
  doubt: 0 | 1 | 2;
  /** what it passes on (the parent's own object when nothing changes) */
  st: Styled;
}

interface Ink {
  ink: RGBA | null;
  /** -webkit-text-fill-color, when set */
  fill: RGBA | null | undefined;
  /** the colours of its shadow (null: one of them cannot be told) */
  shadow: RGBA[] | null;
  /** an outline, in a colour that is not read */
  stroke: boolean;
}
interface Behind {
  /** the opaque colour behind (null: cannot be told) */
  bg: RGBA | null;
  /** … then one of these, where it is a gradient of known colours */
  any?: RGBA[];
  /** the element that paints it (null: the page itself) */
  at: any;
  /** the background of an element that is cut to its letters (background-clip: text), painted through this text: its colours, null when they cannot be told */
  clip?: RGBA[] | null;
}
/** something that paints beside its ancestors: where text is drawn over it, it is what the text is seen on */
interface Painter {
  el: any;
  /** 0: the element itself, -1 its ::before, 1 its ::after */
  side: -1 | 0 | 1;
  /** its colour with its real opacity; null when it cannot be told */
  c: RGBA | null;
  /** … then one of these, for an opaque gradient of known colours */
  any?: RGBA[];
  /** it fills the box it is placed in */
  full: boolean;
}
/** where an element stands when it is taken out of the flow or raised over it */
interface Stand {
  pos: string;
  /** z-index (0 when auto) */
  z: number;
  /** z-index is a number: it holds what is below zero in it */
  holds: boolean;
}

const NONE: Painter[] = [];
const SKIPPED = new Set(['head', 'script', 'style', 'template', 'noscript', 'title', 'meta', 'link', 'option']);
const hasText = (el: any): boolean => (el.children ?? []).some((c: any) => c.type === 'text' && /\S/.test(c.data));
/** the colours of a text-shadow; null when one of them cannot be told */
const shadowOf = (v: string, ink: RGBA | null): RGBA[] | null => {
  const out: RGBA[] = [];
  for (const one of splitTop(v, ',')) {
    const c = /((?:rgba?|hsla?|hwb|oklch|oklab|color|lab|lch|color-mix)\((?:[^()]|\([^()]*\))*\)|#[0-9a-f]+|\b(?!inset)[a-z]{3,}\b)/.exec(one.replace(/[\d.]+(?:px|r?em|pt|v[wh])/g, ' '));
    const col = c ? (c[1] === 'currentcolor' ? ink : parseColor(c[1])) : ink;
    if (!col) return null;
    out.push(col);
  }
  return out;
};
const BLOCKISH = new Set(['div', 'p', 'section', 'article', 'main', 'nav', 'header', 'footer', 'aside', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'form', 'fieldset', 'figure', 'blockquote', 'pre', 'dl', 'dd', 'dt', 'address', 'details', 'summary', 'hr', 'body', 'html', 'menu', 'dialog', 'figcaption', 'legend', 'center', 'table', 'search', 'hgroup']);
const SIZED = new Set(['img', 'input', 'button', 'select', 'textarea', 'iframe', 'video', 'canvas', 'svg', 'object', 'embed', 'progress', 'meter']);
const PICTURE = new Set(['img', 'svg', 'video', 'canvas', 'iframe', 'object', 'embed', 'picture']);
const UA_BOX = new Set(['button', 'input', 'select', 'textarea', 'fieldset']);
const UA_INDENT = new Set(['ul', 'ol', 'menu', 'dir', 'blockquote', 'figure', 'dd']);
const GLOBAL = /^(?:inherit|unset|revert(?:-layer)?)$/;

/** layered (normal) < unlayered < inline; !important reverses the layers and puts inline last */
const score = (imp: boolean, inline: boolean, layerRank: number, spec: number, order: number): number =>
  (imp ? 4e15 : 0) + (inline ? 2e15 : 0) + (imp ? 1000 - layerRank : layerRank) * 1e12 + Math.min(spec, 999_999) * 1e6 + Math.min(order, 999_999);

interface Indexed {
  rule: Rule;
  /** groups it may hide (the rule's, and what its var() and colours may do in this document) */
  h: number;
  order: number;
  layer: number;
  fn: ((el: any) => boolean) | null | undefined;
  /** the element last tested (its serial) and the answer */
  at: number;
  hit: boolean;
}

type Win = Record<string, { v: string; s: number }>;

export interface StylerOptions {
  quirks?: boolean;
  /** every sheet the page applies was read: what no rule hides is shown (aria-hidden and class names are no hint) */
  complete: boolean;
  /** the page runs scripts: content that starts transparent with a motion transform is the first frame of a fade-in */
  scripts: boolean;
  /** the inline styles that set colours or custom properties (they add to the colours the page may paint) */
  inline?: string[];
}

/** the declared style of a document's elements, from its sheets (in order) and inline styles */
/** an element's serial number, for the one-answer memo in Indexed (global: indexes are shared between documents) */
let serial = 0;

/** the rules of a set of sheets, indexed: built once per set (the sheets are cached by URL, the set per site) */
interface Built {
  /** Ancestor tokens tested by at least one selector, including pseudo-elements. */
  needs: Set<string>;
  sheets: Sheet[];
  quirks: boolean;
  index: Map<string, Indexed[]>;
  any: Indexed[];
  dark: boolean;
  varVals: Map<string, Set<string>>;
  /** the rules with a var() in a property that may hide, by the custom properties they read */
  dyn: Map<string, Indexed[]>;
  /** the rules that may hide something, indexed the same way (what is matched first) */
  hindex: Map<string, Indexed[]>;
  hany: Indexed[];
  /** the rules of ::before and ::after that paint a box */
  sindex: Map<string, Indexed[]>;
  sany: Indexed[];
}
const built = new WeakMap<Sheet, Built[]>();

/** the declared style of a document's elements, from its sheets (in order) and inline styles */
export class Styler {
  readonly complete: boolean;
  private readonly quirks: boolean;
  private readonly scripts: boolean;
  private readonly index: Map<string, Indexed[]>;
  private readonly any: Indexed[];
  private hindex: Map<string, Indexed[]>;
  private hany: Indexed[];
  /** some sheet has a rule (else only inline styles are read) */
  readonly active: boolean;
  /** the canvas may be dark (color-scheme: dark) */
  private readonly darkCanvas: boolean;
  /** what a custom property may hold here: every value the page's sheets give it, and its inline styles */
  private readonly varVals: Map<string, Set<string>>;
  private readonly inlineVals = new Map<string, Set<string>>();
  /** what a rule's var() may hide with this page's inline custom properties (beyond Indexed.h) */
  private readonly overlay = new Map<Indexed, number>();
  private readonly hideMemo = new Map<string, boolean>();
  private readonly inlineCache = new Map<string, Decl[]>();
  private readonly under = [new Map<any, Painter[] | null>(), new Map<any, Painter[] | null>()];
  private readonly stands = new WeakMap<any, Stand>();
  private readonly needs: Set<string>;
  /** ids, classes and tags of the elements being visited (the ancestors of the next one), with counts */
  private anc = new Map<string, number>();
  private readonly sindex: Map<string, Indexed[]>;
  private readonly sany: Indexed[];
  private readonly lists = new WeakMap<any, Indexed[][]>();
  private readonly serials = new WeakMap<any, number>();
  private readonly inkMemo = new WeakMap<any, Ink>();
  private readonly behinds = new WeakMap<any, Behind>();
  private readonly customs = new WeakMap<any, Record<string, string> | null>();

  constructor(sheets: Sheet[], o: StylerOptions) {
    this.complete = o.complete;
    this.quirks = !!o.quirks;
    this.scripts = o.scripts;
    const shared = sheets.length > 0;
    let b = shared ? built.get(sheets[0])?.find((x) => x.quirks === this.quirks && x.sheets.length === sheets.length && x.sheets.every((s, i) => s === sheets[i])) : undefined;
    if (!b) {
      b = { needs: new Set(), sheets, quirks: this.quirks, index: new Map(), any: [], dark: false, varVals: new Map(), dyn: new Map(), hindex: new Map(), hany: [], sindex: new Map(), sany: [] };
      this.varVals = b.varVals;
      this.build(b);
      if (shared) {
        const list = built.get(sheets[0]) ?? [];
        list.push(b);
        if (list.length > 8) list.shift();
        built.set(sheets[0], list);
      }
    }
    this.needs = b.needs;
    this.index = b.index;
    this.any = b.any;
    this.hindex = b.hindex;
    this.hany = b.hany;
    this.sindex = b.sindex;
    this.sany = b.sany;
    this.varVals = b.varVals;
    this.darkCanvas = b.dark;
    this.active = b.index.size > 0 || b.any.length > 0;
    // inline custom properties add to what a var() may hold: the rules that read one may hide more on this page
    // (build() judged the shared index on the sheets' values alone: forget what it memoised)
    this.hideMemo.clear();
    for (const st of o.inline ?? []) {
      if (st.indexOf('--') < 0) continue;
      for (const d of this.inline(st)) {
        if (d.k.charCodeAt(0) !== 45) continue;
        let set = this.inlineVals.get(d.k);
        if (!set) this.inlineVals.set(d.k, (set = new Set()));
        if (set.size < 64) set.add(d.v);
      }
    }
    if (this.inlineVals.size) {
      for (const name of this.inlineVals.keys()) {
        for (const ix of b.dyn.get(name) ?? []) {
          for (const d of ix.rule.decls) {
            if (!dynamic(d.k, d.v) || d.v.indexOf(name) < 0) continue;
            if (this.hides(d.k, d.v)) this.overlay.set(ix, (this.overlay.get(ix) ?? 0) | groupOf(d.k));
          }
        }
      }
      // this page's own first-match index: the shared one and the rules its inline values make hiding
      if (this.overlay.size) {
        this.hindex = new Map([...b.hindex].map(([k, l]) => [k, l.slice()]));
        this.hany = b.hany.slice();
        for (const ix of this.overlay.keys()) {
          if (ix.h) continue;
          const key = this.keyOf(ix.rule);
          if (key === '*') this.hany.push(ix);
          else {
            let list = this.hindex.get(key);
            if (!list) this.hindex.set(key, (list = []));
            list.push(ix);
          }
        }
      }
    }
  }

  private keyOf(r: Rule): string {
    return this.quirks && (r.key.charAt(0) === '.' || r.key.charAt(0) === '#') ? r.key.toLowerCase() : r.key;
  }

  private build(b: Built) {
    const layers: string[] = [];
    for (const s of b.sheets) for (const l of s.layers) if (!layers.includes(l)) layers.push(l);
    let order = 0;
    const all: Indexed[] = [];
    for (const s of b.sheets) {
      b.dark ||= !!s.dark;
      for (const it of s.items) {
        if ('href' in it) continue;
        const li = it.layer === null ? 1000 : Math.max(0, layers.indexOf(it.layer));
        const rule = this.quirks && it.need ? { ...it, need: it.need.map((t) => (t.charCodeAt(0) < 65 ? t.toLowerCase() : t)) } : it;
        if (rule.need) for (const token of rule.need) b.needs.add(token);
        const ix: Indexed = { rule, h: rule.hmask, order: order++, layer: li, fn: undefined, at: 0, hit: false };
        if (it.side) {
          const k = this.keyOf(it);
          const l = b.sindex.get(k);
          if (k === '*') b.sany.push(ix);
          else if (l) l.push(ix);
          else b.sindex.set(k, [ix]);
          continue;
        }
        all.push(ix);
        const key = this.quirks && (it.key.charAt(0) === '.' || it.key.charAt(0) === '#') ? it.key.toLowerCase() : it.key;
        if (key === '*') b.any.push(ix);
        else {
          let list = b.index.get(key);
          if (!list) b.index.set(key, (list = []));
          list.push(ix);
        }
      }
    }
    // what the page's custom properties may hold, and so what a var() in a hiding property may do
    const custom = (d: Decl) => {
      if (d.k.charCodeAt(0) !== 45) return;
      let set = b.varVals.get(d.k);
      if (!set) b.varVals.set(d.k, (set = new Set()));
      if (set.size < 64) set.add(d.v);
    };
    for (const ix of all) if (ix.rule.vars) for (const d of ix.rule.decls) custom(d);
    for (const ix of all) {
      if (!ix.rule.dyn) continue;
      for (const d of ix.rule.decls) {
        if (!dynamic(d.k, d.v)) continue;
        if (this.hides(d.k, d.v)) ix.h |= groupOf(d.k);
        for (const m of d.v.matchAll(/var\(\s*(--[\w-]+)/g)) {
          let l = b.dyn.get(m[1]);
          if (!l) b.dyn.set(m[1], (l = []));
          if (l[l.length - 1] !== ix) l.push(ix);
        }
      }
    }
    for (const ix of all) {
      if (!ix.h) continue;
      const key = this.keyOf(ix.rule);
      if (key === '*') b.hany.push(ix);
      else {
        let list = b.hindex.get(key);
        if (!list) b.hindex.set(key, (list = []));
        list.push(ix);
      }
    }
  }

  /** the values a declaration may take, its var() replaced by each value the page gives them (a few at most) */
  private possible(v: string, depth = 0): string[] {
    const m = /var\(\s*(--[\w-]+)\s*(?:,\s*((?:[^()]|\((?:[^()]|\([^()]*\))*\))*))?\)/.exec(v);
    if (!m) return [v];
    if (depth > 4) return [];
    const opts = [...(this.varVals.get(m[1]) ?? []), ...(this.inlineVals.get(m[1]) ?? [])];
    if (m[2] !== undefined || !opts.length) opts.push((m[2] ?? '').trim());
    const out: string[] = [];
    for (const o of opts) {
      for (const r of this.possible(v.slice(0, m.index) + o + v.slice(m.index + m[0].length), depth + 1)) {
        out.push(r);
        if (out.length >= 12) return out;
      }
    }
    return out;
  }

  /** a declaration that may hide something in this document */
  private hides(k: string, v: string): boolean {
    const key = k + ':' + v;
    let h = this.hideMemo.get(key);
    if (h !== undefined) return h;
    h = false;
    const vals = this.possible(v);
    if (!vals.length) h = !!(groupOf(k) & HIDE_GROUPS);
    for (const x of vals) {
      h = mayHide(k, x);
      if (h) break;
    }
    if (this.hideMemo.size > 20_000) this.hideMemo.clear();
    this.hideMemo.set(key, h);
    return h;
  }

  /** does some rule key on this class (so its look comes from the page's CSS, not from its name)? */
  defines(cls: string): boolean {
    return this.index.has('.' + (this.quirks ? cls.toLowerCase() : cls));
  }

  root(): Styled {
    return { vis: true, fs: 16, disp: 'block' };
  }

  private inline(style: string): Decl[] {
    let d = this.inlineCache.get(style);
    if (!d) {
      d = parseDecls(style);
      if (this.inlineCache.size > 5000) this.inlineCache.clear();
      this.inlineCache.set(style, d);
    }
    return d;
  }

  /** the rule lists that may select an element: by its id, classes, attributes, tag, and the universal ones */
  private listsIn(el: any, index: Map<string, Indexed[]>, any: Indexed[]): Indexed[][] {
    const seen: Indexed[][] = [];
    if (!index.size && !any.length) return seen;
    const a = el.attribs ?? {};
    const id = a.id;
    if (id) {
      const l = index.get('#' + (this.quirks ? id.toLowerCase() : id));
      if (l) seen.push(l);
    }
    const cls = a.class;
    if (cls) {
      for (const c of cls.split(/\s+/)) {
        if (!c) continue;
        const l = index.get('.' + (this.quirks ? c.toLowerCase() : c));
        if (l && !seen.includes(l)) seen.push(l);
      }
    }
    for (const k in a) {
      const l = index.get('[' + k);
      if (l) seen.push(l);
    }
    const t = index.get(el.name);
    if (t) seen.push(t);
    if (any.length) seen.push(any);
    return seen;
  }

  private candidates(el: any): Indexed[][] {
    let seen = this.lists.get(el);
    if (!seen) this.lists.set(el, (seen = this.listsIn(el, this.index, this.any)));
    return seen;
  }

  /** does the rule select the element? (el is the element being visited or one of its ancestors) */
  private test(el: any, ix: Indexed): boolean {
    let n = this.serials.get(el);
    if (n === undefined) this.serials.set(el, (n = ++serial));
    if (ix.at === n) return ix.hit;
    let hit = false;
    const need = ix.rule.need;
    let ok = true;
    if (need) {
      for (let i = 0; i < need.length; i++) {
        if (!this.anc.has(need[i])) {
          ok = false;
          break;
        }
      }
    }
    if (ok) {
      if (ix.fn === undefined) ix.fn = matcher(ix.rule.sel, this.quirks);
      if (ix.fn) {
        try {
          hit = ix.fn(el);
        } catch {}
      }
    }
    ix.at = n;
    ix.hit = hit;
    return hit;
  }

  /**
   * The winning declarations of the groups in `groups` for an element (its inline style included). With `hiding`,
   * only rules that set some group to a value that may hide are matched, and `hit` gets the groups they hit.
   */
  private resolveOn(el: any, groups: number, win: Win, hiding: boolean): number {
    let hit = 0;
    const take = (d: Decl, s: number) => {
      const w = win[d.k];
      if (!w || w.s <= s) win[d.k] = { v: d.v, s };
    };
    const lists = hiding ? this.listsIn(el, this.hindex, this.hany) : this.candidates(el);
    for (const list of lists) {
      for (let i = 0; i < list.length; i++) {
        const ix = list[i];
        const r = ix.rule;
        if (hiding ? !((this.overlay.size ? ix.h | (this.overlay.get(ix) ?? 0) : ix.h) & groups) : !(r.mask & groups)) continue;
        if (!this.test(el, ix)) continue;
        for (const d of r.decls) {
          const g = groupOf(d.k);
          if (!(g & groups)) continue;
          take(d, score(d.i, false, ix.layer, r.spec, ix.order));
          if (hiding && g & (this.overlay.size ? ix.h | (this.overlay.get(ix) ?? 0) : ix.h) && (dynamic(d.k, d.v) ? this.hides(d.k, d.v) : mayHide(d.k, d.v))) hit |= g;
        }
      }
    }
    const style = el.attribs?.style;
    if (style) {
      const decls = this.inline(style);
      for (const d of decls) {
        const g = groupOf(d.k);
        if (!(g & groups)) continue;
        take(d, score(d.i, true, 1000, 0, 0));
        if (hiding && (dynamic(d.k, d.v) ? this.hides(d.k, d.v) : mayHide(d.k, d.v))) hit |= g;
      }
      if (hiding && groups & G_INK && clashIn(decls)) hit |= G_INK;
    }
    return hit;
  }

  /** the custom properties an element declares itself (null: none) */
  private customOf(e: any): Record<string, string> | null {
    let c = this.customs.get(e);
    if (c !== undefined) return c;
    const best: Record<string, { v: string; s: number }> = {};
    let any = false;
    for (const list of this.candidates(e)) {
      for (const ix of list) {
        if (!(ix.rule.mask & G_VAR) || !this.test(e, ix)) continue;
        for (const d of ix.rule.decls) {
          if (d.k.charCodeAt(0) !== 45) continue;
          const s = score(d.i, false, ix.layer, ix.rule.spec, ix.order);
          const b = best[d.k];
          if (!b || b.s <= s) best[d.k] = { v: d.v, s };
          any = true;
        }
      }
    }
    const style = e.attribs?.style;
    if (style && style.indexOf('--') >= 0) {
      for (const d of this.inline(style)) {
        if (d.k.charCodeAt(0) !== 45) continue;
        const s = score(d.i, true, 1000, 0, 0);
        const b = best[d.k];
        if (!b || b.s <= s) best[d.k] = { v: d.v, s };
        any = true;
      }
    }
    c = null;
    if (any) {
      c = {};
      for (const k in best) c[k] = best[k].v;
    }
    this.customs.set(e, c);
    return c;
  }

  /** a custom property as an element sees it (inherited) */
  private varOf(el: any, name: string): string | undefined {
    for (let e = el; e && e.type !== 'root' && e.name; e = e.parent) {
      const v = this.customOf(e)?.[name];
      if (v === undefined || GLOBAL.test(v)) continue;
      return v === 'initial' ? undefined : v;
    }
    return undefined;
  }

  /** a value with var() substituted (a few levels deep) */
  private resolve(el: any, v: string, depth = 0): string {
    if (v.indexOf('var(') < 0 || depth > 6) return v;
    const out = v.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*((?:[^()]|\((?:[^()]|\([^()]*\))*\))*))?\)/g, (_m, name: string, fb: string | undefined) => {
      const got = this.varOf(el, name);
      return got !== undefined ? got : (fb ?? '').trim();
    });
    return out === v ? v : this.resolve(el, out, depth + 1);
  }

  private valOf(el: any, win: Win, k: string): string {
    const w = win[k];
    return w ? (w.v.indexOf('var(') >= 0 ? this.resolve(el, w.v) : w.v) : '';
  }

  /** count of elements inside, up to `max` */
  private size(el: any, max: number): number {
    let n = 0;
    const stack: any[] = [...(el.children ?? [])];
    while (stack.length && n < max) {
      const c = stack.pop();
      if (c.type !== 'tag') continue;
      n++;
      if (c.children) for (const k of c.children) stack.push(k);
    }
    return n;
  }

  /** the tokens an element adds to (enter) or takes from (leave) the ancestors of what is inside it */
  private tokens(el: any, d: 1 | -1) {
    const a = el.attribs;
    const bump = (k: string) => {
      if (!this.needs.has(k)) return;
      const n = (this.anc.get(k) ?? 0) + d;
      if (n > 0) this.anc.set(k, n);
      else this.anc.delete(k);
    };
    bump(el.name);
    if (!a) return;
    if (a.id) bump('#' + (this.quirks ? a.id.toLowerCase() : a.id));
    if (a.class) for (const c of a.class.split(/\s+/)) if (c) bump('.' + (this.quirks ? c.toLowerCase() : c));
  }

  /** after visit(), once the element's descendants are visited */
  leave(el: any) {
    if (this.active && this.needs.size && el.children?.length) this.tokens(el, -1);
  }

  /** the verdict for one element, given what its parent passes on; call leave(el) after its descendants */
  visit(el: any, up: Styled): Verdict {
    const v = this.verdict(el, up);
    if (this.active && this.needs.size && el.children?.length) this.tokens(el, 1);
    return v;
  }

  private verdict(el: any, up: Styled): Verdict {
    const tag: string = el.name;
    const win: Win = {};
    // first the rules that may hide something; then, for what they hit, every rule that has a say in it
    let need = this.resolveOn(el, ~0, win, true);
    if (!up.vis) need |= G_VIS;
    if (up.fs === 0 || up.fs !== up.fs) need |= G_FS;
    if (up.ink || up.dark) need |= G_INK | (up.dark ? G_BG : 0);
    // With no matching hiding declarations or inherited risks, the only non-inherited
    // property to clear is display. The common case can use the parent's state directly.
    if (!need && up.fs > 2 && !up.disp && !up.low && !up.faint) return { hide: 0, ownHidden: false, doubt: 0, st: up };
    for (const g of [G_OP, G_TF, G_OFF, G_SIZE]) if (need & g) need |= DEPS[g];
    // colours are resolved on their own (inkOf, behindOf)
    const box = need & ~(G_INK | G_BG);
    if (box) {
      for (const k in win) delete win[k];
      this.resolveOn(el, box, win, false);
    }
    const val = (k: string): string => (groupOf(k) & need ? this.valOf(el, win, k) : '');
    let st = up;
    const set = (k: keyof Styled, v: any) => {
      if (st[k] === v) return;
      if (st === up) st = { ...up };
      (st as any)[k] = v;
    };
    const vis = val('vis');
    if (vis && !GLOBAL.test(vis)) set('vis', vis === 'initial' ? true : !(vis === 'hidden' || vis === 'collapse'));
    const fs = val('fs');
    if (fs && !GLOBAL.test(fs)) set('fs', this.fontPx(fs, up.fs));
    const d = val('disp');
    set('disp', d && !GLOBAL.test(d) && d !== 'initial' ? d : '');
    // the text colour, tracked from where it may vanish against a background the page has: a colour close to one
    // (or none at all), or a background close to the colour the text there has
    let ink = up.ink;
    if (need & G_BG) {
      const b = this.behindOf(el);
      set('dark', (!!b.bg && darkBg(b.bg)) || !!up.dark && b.bg !== null && b.at !== el);
      // a dark box laid beside: black text after it may be drawn on it (those come next, with the same parent)
      if (!up.dark && !st.disp.startsWith('none') && this.standOf(el).pos === 'out') up.dark = true;
    }
    if (need & (G_INK | G_BG)) {
      const k = this.inkOf(el);
      ink = st.dark || paleInk(k.fill !== undefined ? k.fill : k.ink) || this.clash(k, this.behindOf(el)) ? k : undefined;
    }
    set('ink', ink);
    // a pixel or two high: nobody reads it (an icon's name at most, so it stays a name)
    const small = st.fs > 0 && st.fs <= 2 && !PICTURE.has(tag);
    const own = (hide: number): Pick<Verdict, 'ownHidden' | 'doubt'> => {
      if (!st.vis || (st.fs === 0 && !PICTURE.has(tag)) || small) return { ownHidden: true, doubt: 0 };
      if (hide || !hasText(el)) return { ownHidden: false, doubt: 0 };
      const v = ink ? this.judge(el, ink) : 0;
      return { ownHidden: v === 1, doubt: v === 2 || (v === 0 && st.low) ? 1 : v === 0 && st.faint ? (this.scripts ? 1 : 2) : 0 };
    };
    if (small && !el.children?.some((c: any) => c.type === 'tag')) return { hide: 2, ownHidden: true, doubt: 0, st };
    if (!(need & ~(G_INK | G_BG))) return { hide: 0, ...own(0), st };
    const pos = val('pos');
    const positioned = pos !== '' && pos !== 'static' && pos !== 'initial' && !GLOBAL.test(pos);
    if (positioned && parseInt(val('z'), 10) < 0) set('low', true);
    const hide = this.boxHides(el, tag, val, positioned ? pos : '', up);
    const op = val('op');
    if (op && alphaOf(op) < FAINT) set('faint', true);
    return { hide, ...own(hide), st };
  }

  // ── ink and what is behind it, resolved only where text is drawn ──

  private inkOf(el: any): Ink {
    if (!el || el.type === 'root' || !el.name) {
      const known = this.complete && !this.darkCanvas;
      return { ink: known ? BLACK : null, fill: undefined, shadow: [], stroke: false };
    }
    let k = this.inkMemo.get(el);
    if (k) return k;
    const up = this.inkOf(el.parent);
    const win: Win = {};
    this.resolveOn(el, G_INK, win, false);
    k = up;
    const set = (key: keyof Ink, v: any) => {
      if (k === up) k = { ...up };
      (k as any)[key] = v;
    };
    const col = this.valOf(el, win, 'col');
    if (col && !GLOBAL.test(col)) set('ink', col === 'initial' ? BLACK : col === 'currentcolor' ? up.ink : parseColor(col));
    const fill = this.valOf(el, win, 'tfc');
    if (fill && !GLOBAL.test(fill)) set('fill', fill === 'initial' || fill === 'currentcolor' ? undefined : parseColor(fill));
    const tsh = this.valOf(el, win, 'tsh');
    if (tsh && !GLOBAL.test(tsh)) set('shadow', tsh === 'none' || tsh === 'initial' ? [] : shadowOf(tsh, k.ink));
    const tst = this.valOf(el, win, 'tst');
    if (tst && !GLOBAL.test(tst)) set('stroke', px(tst) > 0 || /^(?:thin|medium|thick)$/.test(tst));
    this.inkMemo.set(el, k);
    return k;
  }

  private behindOf(el: any): Behind {
    if (!el || el.type === 'root' || !el.name) return { bg: this.complete && !this.darkCanvas ? WHITE : null, at: null };
    let b = this.behinds.get(el);
    if (b) return b;
    const up = this.behindOf(el.parent);
    const win: Win = {};
    this.resolveOn(el, G_BG, win, false);
    const { colours, known } = this.paintOf(el, win);
    b = up;
    if (this.valOf(el, win, 'bcl') === 'text') {
      // its background is the colour of the letters, not what is behind them
      b = { ...up, clip: known && colours.length ? colours.flat() : null };
    } else if (!known) b = { bg: null, at: el };
    else {
      for (const layer of colours) {
        if (layer.length === 1) {
          const c = layer[0];
          if (c[3] >= 1) b = { bg: c, at: el };
          else if (c[3] > 0) b = b.bg ? { ...b, bg: blend(c, b.bg) } : b.any ? { ...b, any: b.any.map((x) => blend(c, x)) } : b;
        } else {
          const on: RGBA[] | undefined = b.bg ? [b.bg] : b.any;
          const solid = layer.every((c) => c[3] >= 1);
          b = solid ? { bg: null, any: layer, at: el } : on ? { bg: null, any: layer.flatMap((c) => on.map((u) => blend(c, u))).slice(0, 24), at: b.at } : { bg: null, at: el };
        }
      }
    }
    this.behinds.set(el, b);
    return b;
  }

  /** what an element's background paints: its colour, then its pictures from the lowest up, each with the colours it may show there */
  private paintOf(el: any, win: Win): { colours: RGBA[][]; known: boolean } {
    let bgi = this.valOf(el, win, 'bgi');
    let bgc = this.valOf(el, win, 'bgc');
    if (win.bgc?.v.includes('var(') || win.bgi?.v.includes('var(')) {
      // a shorthand written with var(): its parts are told apart now
      if (bgi && !/^(?:none|initial)$/.test(bgi) && !GLOBAL.test(bgi)) bgi = splitBackground(bgi).img;
      if (bgc && !parseColor(bgc) && !/^(?:initial|currentcolor)$/.test(bgc) && !GLOBAL.test(bgc)) {
        const g = splitBackground(bgc);
        if (g.col !== 'transparent' || g.img !== 'none') bgc = g.col;
      }
    }
    const colours: RGBA[][] = [];
    let known = true;
    if (bgc && bgc !== 'initial' && !GLOBAL.test(bgc)) {
      const c = bgc === 'currentcolor' ? this.inkOf(el).ink : parseColor(bgc);
      if (!c) known = false;
      else if (c[3] > 0) colours.push([c]);
    }
    if (bgi && bgi !== 'none' && bgi !== 'initial' && !GLOBAL.test(bgi)) {
      for (const img of splitTop(bgi, ',').reverse()) {
        const c = img.trim() === 'none' ? [] : coloursOf(img.trim());
        if (!c) known = false;
        else if (c.some((x) => x[3] > 0)) {
          // an opaque gradient over a picture that is not known settles it again
          if (c.every((x) => x[3] >= 1)) known = true;
          colours.push(c);
        }
      }
    }
    return { colours, known };
  }

  /** is the text drawn in the colour of what its ancestors paint, or in no colour at all? */
  private clash(k: Ink, b: Behind): boolean {
    const marks = this.marksOf(k, b);
    if (!marks) return false;
    if (!marks.length) return true;
    const on = b.bg ? [b.bg] : b.any;
    return !!on && on.some((u) => marks.every((c) => alike(blend(c, u), u)));
  }

  /** the colours a text is drawn in, those one sees through left out; null when one of them cannot be told */
  private marksOf(k: Ink, b: Behind): RGBA[] | null {
    const ink = k.fill !== undefined ? k.fill : k.ink;
    if (k.stroke || !k.shadow || !ink || b.clip === null) return null;
    return [ink, ...k.shadow, ...(b.clip ?? [])].filter((c) => c[3] > 0);
  }

  /**
   * Does a person see the text of `el`? 0: yes, as far as can be told; 1: no, it has the colour of what is under it;
   * 2: that takes a layout. What may be under it is looked at from the top: what is placed over its ancestors'
   * background and below the text, by the order the styles give.
   */
  private judge(el: any, k: Ink): 0 | 1 | 2 {
    const b = this.behindOf(el);
    const marks = this.marksOf(k, b);
    if (!marks) return 0;
    if (!marks.length) return 1;
    const gone = (u: RGBA): boolean => marks.every((c) => alike(blend(c, u), u));
    const on = b.bg ? [b.bg] : b.any;
    const same = on ? on.filter(gone).length : 0;
    const chain: 0 | 1 | 2 = !on ? 2 : same === on.length ? 1 : same ? 2 : 0;
    // where its ancestors do not hide it, only what is laid right beside one of them is looked at
    if (chain !== 1 && !this.beside(el, b.at)) return chain;
    const under = this.paintersUnder(el, b.at, chain ? null : gone);
    // too much to look through: what the ancestors say stands
    if (!under) return chain;
    let doubt = false;
    for (const p of under) {
      // a gradient that the text stands out from wherever it is
      if (!p.c && p.full && p.any && !p.any.some(gone)) return doubt ? 2 : 0;
      if (!p.c) {
        // a picture under text that stands out from the page as it is gives no reason for doubt
        if (chain) doubt = true;
        continue;
      }
      const c = p.c[3] >= 1 ? p.c : on ? blend(p.c, on[0]) : null;
      if (!c) continue;
      if (gone(c)) {
        if (p.full && (p.c[3] >= 1 || chain === 1)) return doubt ? 2 : 1;
      } else if (p.full) return doubt ? 2 : 0;
      else if (chain) doubt = true;
    }
    return chain === 0 ? 0 : doubt ? 2 : chain;
  }

  /** is a box taken out of the flow next to the text or one of its ancestors, up to `at`, or do these paint ::before or ::after? */
  private beside(el: any, at: any): boolean {
    for (let a = el; a && a.name; a = a.parent) {
      if (this.sidesOf(a).length) return true;
      if (a === at) return false;
      const near = a.parent?.children ?? [];
      const i = near.indexOf(a);
      for (let k = Math.max(0, i - 6); k < Math.min(near.length, i + 4); k++) if (k !== i && near[k].type === 'tag' && !SKIPPED.has(near[k].name) && this.standOf(near[k]).pos === 'out') return true;
    }
    return false;
  }

  /** what an element's place in the order of painting is made of */
  private standOf(el: any): Stand {
    let s = this.stands.get(el);
    if (s) return s;
    const win: Win = {};
    this.resolveOn(el, G_POS | G_OP | G_TF, win, false);
    const pos = this.valOf(el, win, 'pos');
    const z = parseInt(this.valOf(el, win, 'z'), 10);
    const lifted = pos === 'relative' || pos === 'sticky' || pos === 'absolute' || pos === 'fixed';
    const op = this.valOf(el, win, 'op');
    const tf = this.valOf(el, win, 'tf');
    const layer = (op !== '' && alphaOf(op) < 1) || (tf !== '' && tf !== 'none' && !GLOBAL.test(tf));
    s = { pos: pos === 'absolute' || pos === 'fixed' ? 'out' : lifted ? 'in' : layer ? 'layer' : '', z: z === z ? z : 0, holds: z === z || layer || pos === 'fixed' || pos === 'sticky' };
    this.stands.set(el, s);
    return s;
  }

  /**
   * Every element inside `at` (null: the page) that paints something, in the order of the page; null: too many. `flow`:
   * also those that stand in the flow; under a text that stands in it too only what is taken out of it can lie.
   */
  private paintersIn(at: any, el: any, flow: boolean): Painter[] | null {
    const memo = this.under[flow ? 1 : 0];
    let list = memo.get(at);
    if (list !== undefined) return list;
    list = [];
    let root = at;
    if (!root) for (root = el; root.parent; ) root = root.parent;
    // rules are matched with the tags, ids and classes of the elements around: here those around each element looked at
    const was = this.anc;
    this.anc = new Map();
    for (let a = root; a && a.name; a = a.parent) this.tokens(a, 1);
    let left = flow ? 1500 : 6000;
    const way: any[] = []; // the elements in the flow on the way down, looked at once something is taken out of it in them
    const walk = (n: any, alpha: number, out: boolean): boolean => {
      for (const c of n.children ?? []) {
        if (c.type !== 'tag' || SKIPPED.has(c.name)) continue;
        if (--left < 0) return false;
        if (!out && this.standOf(c).pos !== 'out') {
          const sides = this.sidesOf(c);
          if (sides.length && way.every((e) => this.lookAt(e).alpha >= FAINT) && this.lookAt(c).alpha >= FAINT) list!.push(...sides);
          if (!c.children?.length) continue;
          way.push(c);
          this.tokens(c, 1);
          const ok = walk(c, 1, false);
          this.tokens(c, -1);
          way.pop();
          if (!ok) return false;
          continue;
        }
        const r = this.lookAt(c);
        const a = (out ? alpha : way.reduce((x, e) => x * this.lookAt(e).alpha, 1)) * r.alpha;
        if (a < FAINT) continue; // nor is what is in it
        for (const p of r.paints) {
          if (!p.c) list!.push(p);
          else if (p.c[3] * a >= 0.03) list!.push(a === 1 ? p : this.faded(p, a));
        }
        if (!c.children?.length) continue;
        this.tokens(c, 1);
        const ok = walk(c, a, true);
        this.tokens(c, -1);
        if (!ok) return false;
      }
      return true;
    };
    if (at) list.push(...this.sidesOf(at));
    if (!walk(root, 1, flow)) list = null;
    this.anc = was;
    memo.set(at, list);
    return list;
  }

  private faded(p: Painter, a: number): Painter {
    const q: Painter = { ...p, c: [p.c![0], p.c![1], p.c![2], p.c![3] * a] };
    const s = this.sideStands.get(p);
    if (s) this.sideStands.set(q, s);
    return q;
  }

  /** what an element paints itself, with ::before and ::after, and its own opacity: 0 when neither it nor what is in it lies under anything */
  private readonly looks = new WeakMap<any, { alpha: number; paints: Painter[] }>();
  private lookAt(c: any): { alpha: number; paints: Painter[] } {
    let r = this.looks.get(c);
    if (r) return r;
    r = { alpha: 0, paints: [] };
    this.looks.set(c, r);
    const win: Win = {};
    this.resolveOn(c, G_DISP | G_VIS | G_OP | G_SIZE | G_OFF | G_BG | G_TF | G_CLIP, win, false);
    const val = (k: string): string => (win[k] ? this.valOf(c, win, k) : '');
    if (val('disp') === 'none' || 'hidden' in (c.attribs ?? {})) return r;
    // cut to nothing, moved away, shrunk
    const cp = val('cp');
    if (((clipped(val('ox')) || clipped(val('oy'))) && (tiny(val('w')) || tiny(val('h')))) || zeroScale(val('tf')) || (cp && (noClipPath(cp) || noShape(cp))) || far(val('l')) || far(val('t'))) return r;
    r.alpha = val('op') ? alphaOf(val('op')) : 1;
    const vis = val('vis');
    if (vis === 'hidden' || vis === 'collapse') return r;
    const sides = this.sidesOf(c);
    if (sides[0]?.side === -1) r.paints.push(sides[0]);
    if (!(px(val('w')) <= 40 && px(val('h')) <= 40)) {
      const { colours, known } = win.bgc || win.bgi ? this.paintOf(c, win) : { colours: [], known: true };
      const clip = val('bcl') === 'text';
      const pic = PICTURE.has(c.name) ? this.pictureOf(c) : CLEAR;
      const last = clip ? undefined : colours[colours.length - 1];
      const c1 = !known && !clip ? null : !pic || pic[3] > 0 ? pic : last ? (last.length === 1 ? last[0] : null) : CLEAR;
      if (!c1 || c1[3] > 0) r.paints.push({ el: c, side: 0, c: c1, any: known && !c1 && pic && last?.every((x) => x[3] >= 1) && r.alpha === 1 ? last : undefined, full: this.fills(val) });
    }
    if (sides[sides.length - 1]?.side === 1) r.paints.push(sides[sides.length - 1]);
    return r;
  }

  /** does a placed box fill the one it is placed in? */
  private fills(val: (k: string) => string): boolean {
    const zero = (k: string): boolean => px(val(k)) === 0;
    return zero('l') && zero('t') && (zero('r') || val('w') === '100%') && (zero('b') || val('h') === '100%' || px(val('h')) >= 16);
  }

  /** what ::before and ::after of an element paint, when they are placed and have a colour */
  private readonly sideMemo = new WeakMap<any, Painter[]>();
  private sidesOf(el: any): Painter[] {
    if (!this.sindex.size && !this.sany.length) return NONE;
    let out = this.sideMemo.get(el);
    if (out) return out;
    out = NONE;
    const rules = this.listsIn(el, this.sindex, this.sany).flat();
    for (const side of rules.length ? ([-1, 1] as const) : []) {
      const win: Win = {};
      let any = false;
      for (const ix of rules) {
        if (ix.rule.side !== side || !this.test(el, ix)) continue;
        any = true;
        for (const d of ix.rule.decls) {
          const s = score(d.i, false, ix.layer, ix.rule.spec, ix.order);
          if (!win[d.k] || win[d.k].s <= s) win[d.k] = { v: d.v, s };
        }
      }
      if (!any) continue;
      const val = (k: string): string => (win[k] ? this.valOf(el, win, k) : '');
      const op = val('op') ? alphaOf(val('op')) : 1;
      // (a line of a few pixels, an icon: nothing text is seen on)
      if (val('disp') === 'none' || val('vis') === 'hidden' || op < FAINT || px(val('h')) <= 4 || px(val('w')) <= 4 || (px(val('w')) <= 40 && px(val('h')) <= 40)) continue;
      const { colours, known } = this.paintOf(el, win);
      const last = colours[colours.length - 1];
      if (known && !last) continue;
      const c = known && last.length === 1 ? last[0] : null;
      const p: Painter = { el, side, c: c && [c[0], c[1], c[2], c[3] * op], full: this.fills(val) };
      this.sideStands.set(p, { pos: /^(?:absolute|fixed)$/.test(val('pos')) ? 'out' : '', z: parseInt(val('z'), 10) || 0, holds: true });
      out = [...out, p];
    }
    this.sideMemo.set(el, out);
    return out;
  }
  private readonly sideStands = new WeakMap<Painter, Stand>();

  /** the colour a picture shows: none for an empty one, null when it cannot be told */
  private pictureOf(el: any): RGBA | null {
    const a = el.attribs ?? {};
    const child = (el.children ?? []).some((c: any) => c.type === 'tag');
    switch (el.name) {
      case 'img': {
        if (!a.src && !a.srcset && !a['data-src']) return CLEAR;
        if (px((a.width ?? '') + 'px') <= 2 && px((a.height ?? '') + 'px') <= 2) return CLEAR; // a tracking pixel
        return /^data:/i.test(a.src ?? '') && !a.srcset && !a['data-src'] ? dataPicture(a.src) : null;
      }
      case 'picture':
        return CLEAR; // its <img> is looked at itself
      case 'video':
        return a.src || a.poster || child ? null : CLEAR;
      case 'canvas':
        return this.scripts ? null : CLEAR;
      case 'svg': {
        const shapes = (el.children ?? []).filter((c: any) => c.type === 'tag' && !/^(?:title|desc|defs|metadata)$/.test(c.name));
        if (!shapes.length) return CLEAR;
        const r = shapes[0];
        const all = shapes.length === 1 && r.name === 'rect' && r.attribs?.width === '100%' && r.attribs?.height === '100%' && !r.attribs.class && !r.attribs.style;
        return all ? parseColor((r.attribs.fill ?? 'black').toLowerCase()) : null;
      }
      default:
        return null;
    }
  }

  /** what may be drawn under the text of `el`, over the background that `at` paints: the topmost first; null: too much to tell */
  private paintersUnder(el: any, at: any, over: ((c: RGBA) => boolean) | null): Painter[] | null {
    let flow = false;
    for (let a = el; a && a.name && a !== at && !flow; a = a.parent) flow = this.standOf(a).pos === 'out';
    const all = this.paintersIn(at, el, flow);
    if (!all) return null;
    // (a text its ancestors show is hidden only by a box in its own colour that fills the place)
    if (!all.length || (over && !all.some((p) => p.full && p.c && over(p.c)))) return NONE;
    const kin = new Map<any, any>(); // an ancestor of the text (or itself) -> its child towards the text
    let below: any = null;
    for (let a = el; a; a = a.parent) {
      kin.set(a, below);
      below = a;
      if (a === at) break;
    }
    /** the outermost element raised or taken out between `from` (left out) and the text or painter */
    const outer = (path: any[]): Stand | null => {
      for (const e of path) {
        const s = this.standOf(e);
        if (s.pos) return s;
      }
      return null;
    };
    const mine = new Map<any, Stand | null>();
    const got: { p: Painter; z: number; at: number }[] = [];
    all.forEach((p, i) => {
      // up from the painter to the first ancestor it shares with the text
      const path: any[] = [];
      let a = p.el;
      if (p.side === 0) {
        if (kin.has(a)) return; // an ancestor paints what `at` and behindOf() know of
        for (; a && !kin.has(a); a = a.parent) path.unshift(a);
      } else if (!kin.has(a)) for (; a && !kin.has(a); a = a.parent) path.unshift(a);
      if (!kin.has(a)) return;
      const side = p.side ? this.sideStands.get(p) : undefined;
      if (p.side && !side) return;
      const its = outer(path) ?? side ?? null;
      let ours = mine.get(a);
      if (ours === undefined) {
        const down: any[] = [];
        for (let e = kin.get(a); e; e = kin.get(e)) down.push(e);
        mine.set(a, (ours = outer(down)));
      }
      const free = its?.pos === 'out';
      if (!free && ours?.pos !== 'out') return; // both in the flow: side by side
      const pz = its?.pos ? its.z : -0.5;
      const tz = ours?.pos ? ours.z : -0.4;
      if (pz > tz) return; // over the text
      if (pz === tz) {
        // the one that comes later is on top
        const t = kin.get(a);
        if (!t || p.side > 0 || (p.side === 0 && a.children.indexOf(path[0]) > a.children.indexOf(t))) return;
      }
      // below zero it goes under the background of every box that is no layer of its own, the page's excepted
      if (pz < 0 && pz !== -0.5 && at && at.name !== 'body' && at.name !== 'html' && !this.standOf(at).holds) {
        got.push({ p: { ...p, c: null, full: false }, z: pz, at: i });
        return;
      }
      got.push({ p, z: pz, at: i });
    });
    return got.sort((x, y) => y.z - x.z || y.at - x.at).map((x) => x.p);
  }

  private fontPx(v: string, parent: number): number {
    if (v === 'initial' || v === 'medium') return 16;
    const kw: Record<string, number> = { 'xx-small': 9, 'x-small': 10, small: 13, large: 18, 'x-large': 24, 'xx-large': 32, 'xxx-large': 48 };
    if (kw[v]) return kw[v];
    if (v === 'smaller') return parent * 0.83;
    if (v === 'larger') return parent * 1.2;
    if (v === 'math') return parent;
    const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(em|%|ex|ch|cap|ic|lh)$/.exec(v);
    if (m) {
      const n = parseFloat(m[1]);
      return m[2] === '%' ? (parent * n) / 100 : parent * n * (m[2] === 'em' || m[2] === 'lh' ? 1 : 0.5);
    }
    const n = px(v);
    return n === n ? n : 16;
  }

  /** what hides the element and everything in it, whatever its descendants declare (extract.ts boxHides/ruleHides) */
  private boxHides(el: any, tag: string, val: (k: string) => string, pos: string, up: Styled): 0 | 1 | 2 {
    const disp = val('disp');
    if (disp === 'none') return 1;
    if (val('cv') === 'hidden') return 1;
    const an = val('an');
    const still = an === '' || an === 'none' || an === 'initial';
    const op = val('op');
    if (op && noOpacity(op) && still && !this.fadeIn(el, pos)) return 1;
    if (still && (zeroScale(val('tf')) || zeroScale(val('sc')))) return 1;
    if (still && (tinyScale(val('tf')) || tinyScale(val('sc')))) return 2;
    if (noClip(val('clip')) || noClipPath(val('cp')) || noShape(val('cp'))) return 2;
    if (far(val('ti'))) return 2;
    const lifted = pos === 'absolute' || pos === 'fixed';
    // a clipped box of no width or height: the classic sr-only recipe when taken out of the flow, else a collapsed panel
    const has = (k: string) => val(k) !== '';
    if ((has('w') || has('h') || has('mw') || has('mh')) && (clipped(val('ox')) || clipped(val('oy'))) && (lifted || el.children?.length)) {
      let d = disp && disp !== 'initial' ? disp : BLOCKISH.has(tag) || SIZED.has(tag) ? 'block' : 'inline';
      if (/^(?:inline-)?(?:flex|grid)$/.test(up.disp)) d = 'block';
      if (d !== 'contents' && (lifted || !(d === 'inline' || d.slice(0, 5) === 'table'))) {
        const basis = val('fb');
        const grows = parseFloat(val('fg')) > 0 || (basis !== '' && basis !== 'auto' && px(basis) !== 0);
        const ua = UA_BOX.has(tag);
        const flat = (k: string, pad1: string, pad2: string, over: string, indent: boolean): boolean =>
          clipped(val(over)) &&
          ((has('m' + k) && tiny(val('m' + k))) || (has(k) && !grows && tiny(val(k)))) &&
          !roomy(val('n' + k)) &&
          !(val(pad1) === '' ? indent : nonZero(val(pad1))) &&
          !(val(pad2) === '' ? ua : nonZero(val(pad2)));
        if ((flat('w', 'pl', 'pr', 'ox', ua || UA_INDENT.has(tag)) || flat('h', 'pt', 'pb', 'oy', ua)) && still) return lifted ? 2 : 1;
      }
    }
    if (!pos) return 0;
    const part = (v: string): number => (v === '' || v === 'auto' ? 0 : px(v));
    const parked = (o: number, size: string): boolean => {
      if (!(o <= -999)) return false;
      const n = px(size);
      if (n === n) return o + n < 0;
      if (/%$/.test(size) && parseFloat(size) > 100) return false;
      if (o <= -5000) return true;
      return this.size(el, 20) < 20;
    };
    const tr = val('tr').split(/\s+/);
    const ox = part(val('l')) + part(val('ml')) + shift(val('tf'), 0) + (tr[0] ? px(tr[0]) || 0 : 0);
    const oy = part(val('t')) + part(val('mt')) + shift(val('tf'), 1) + (tr[1] ? px(tr[1]) || 0 : 0);
    if ((parked(ox, val('w')) || parked(oy, val('h')) || (lifted && ox >= FAR_RIGHT)) && still) return 2;
    return 0;
  }

  /**
   * Server-rendered content that starts transparent and moved (framer-motion's initial frame: an inline
   * `opacity:0; transform:…`) is shown by the page's script as soon as it runs: without scripts that frame is all
   * there is, and the content under it is the page. Only inline, only with a motion transform, only on a page that
   * runs scripts, and never what is also out of the flow or unclickable (a honeypot field).
   */
  private fadeIn(el: any, pos: string): boolean {
    if (!this.scripts) return false;
    const style: string = el.attribs?.style ?? '';
    if (!/opacity\s*:\s*0/i.test(style) || !/transform\s*:|translate\s*:|scale\s*:/i.test(style)) return false;
    if (/pointer-events\s*:\s*none/i.test(style)) return false;
    return pos !== 'absolute' && pos !== 'fixed';
  }
}
