// HTTP tier: HTML text -> LNode tree. No JavaScript is executed and nothing is laid out, but the page's CSS is
// read: inline styles, <style> elements and the linked sheets the engine fetched are resolved through the cascade
// (src/style.ts) for what hides text from a sighted reader, so text a browser hides is hidden here too. Where a
// sheet could not be read, well-known utility classes and aria-hidden stand in for it.

import { Parser, parseDocument } from 'htmlparser2';
import { ATTRS, type Doc, type DocMeta, type LNode } from './tree.ts';
import { documentSheets, styleSources, Styler, type Sheet, type Styled } from './style.ts';

const DROP = new Set(['style', 'template', 'object', 'embed', 'param', 'source', 'track', 'map', 'area', 'colgroup', 'col']);
const HIDDEN_CLASS = /(?:^|\s)(?:d-none|hidden|is-hidden|u-hidden|hide|invisible|display-none|js-hidden)(?:\s|$)/;
const SHOWN_AT_BREAKPOINT = /(?:^|\s)(?:(?:sm|md|lg|xl|2xl|max-\w+):(?:block|flex|grid|inline|inline-block|inline-flex|table|contents|visible)|d-(?:sm|md|lg|xl|xxl)-(?:block|flex|inline|inline-block|grid|table))(?:\s|$)/;
const SR_CLASS = /(?:^|\s)(?:sr-only|visually-hidden|visuallyhidden|screen-reader-text|screen-reader-only|a11y-hidden|assistive-text|u-visually-hidden|show-for-sr|offscreen)(?:\s|$)/i;
const CLASS_WORD = /[^\s]+/g;

/** a class-name guess (hidden, sr-only ...) counts only for a class no rule of the page's CSS keys on */
const guessed = (c: string, re: RegExp, css: Styler): boolean => {
  if (!re.test(c)) return false;
  for (const m of c.match(CLASS_WORD) ?? []) if (re.test(m) && !css.defines(m)) return true;
  return false;
};

/** what hides an element besides its style: the hidden attribute, and the hints that stand in for unread CSS */
function attrHidden(a: Record<string, string>, css: Styler): boolean {
  if ('hidden' in a && a.hidden !== 'until-found') return true;
  // aria-hidden hides nothing from a sighted reader; with a sheet unread it is still the best hint there is
  if (!css.complete && a['aria-hidden'] === 'true') return true;
  const c = a.class;
  if (c && guessed(c, HIDDEN_CLASS, css) && !SHOWN_AT_BREAKPOINT.test(c)) return true;
  return false;
}

export interface ParseOptions {
  /** the document's URL: linked stylesheets are looked up by absolute URL */
  url?: string;
  /** the linked (and @imported) stylesheets the engine fetched, by absolute URL; null for one it could not read */
  sheets?: Map<string, Sheet | null>;
  /** the document, already parsed (parseDom) */
  dom?: any;
  /** the shared parse of stylesheet sources, when the caller already ran styleSources */
  sources?: ReturnType<typeof styleSources>;
}

const NO_JS = /(^|\s)(client-)?no-?js(?=\s|$)/gi;
/**
 * A page that runs scripts marks the root (or body) `no-js` and its first script turns that into `js` (Modernizr,
 * WordPress themes, MediaWiki's client-nojs): its CSS hides what needs scripts under the first and shows it under the
 * second. The reader this stands in for runs them, so the rules are matched as they are after that switch.
 */
function jsOn(dom: any) {
  const flip = (el: any) => {
    const c = el?.attribs?.class;
    if (c && NO_JS.test(c)) el.attribs.class = c.replace(NO_JS, (_m: string, sp: string, client: string | undefined) => `${sp}${client ?? ''}js`);
    NO_JS.lastIndex = 0;
  };
  for (const n of dom.children ?? []) {
    if (n.type !== 'tag' || n.name !== 'html') continue;
    flip(n);
    for (const k of n.children ?? []) if (k.type === 'tag' && k.name === 'body') flip(k);
  }
}

/** HTML text -> the htmlparser2 document parseHtml reads */
export function parseDom(html: string): any {
  return parseDocument(html, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true });
}

// Plain documents need neither selector matching nor a second, linked DOM for pictures.
// Keep htmlparser2's tokenizer, entity decoding and implied closes. Accept only elements
// with ordinary tree semantics and attributes that can be passed through unchanged.
const PLAIN = new Set('html head body main article section header footer nav aside div span p a br hr h1 h2 h3 h4 h5 h6 b i em strong small pre code blockquote ol ul li dl dt dd table caption thead tbody tfoot tr th td'.split(' '));

export function parsePlainHtml(html: string): Doc | undefined {
  // Avoid starting a second parse on pages likely to need the cascade or a script engine.
  if (/<(?:style|script|link|img|meta|svg)\b|\s(?:style|class)\s*=/i.test(html)) return;
  const root: LNode = { t: 'html', c: [] };
  const stack = [root];
  let last: LNode | undefined;
  let fallback = false;
  const boundary = () => { last = undefined; };
  const stop = () => {
    fallback = true;
    parser.pause();
  };
  const parser = new Parser({
    onopentag(t, attrs) {
      if (!PLAIN.has(t) || stack.length > 600) return stop();
      const node: LNode = { t };
      for (const key in attrs) {
        if (key === 'class' || !ATTRS.has(key)) return stop();
        node.a = attrs;
      }
      (stack[stack.length - 1].c ??= []).push(node);
      stack.push(node);
      boundary();
    },
    onclosetag() {
      stack.pop();
      boundary();
    },
    ontext(x) {
      if (last) last.x += x;
      else if (x) (stack[stack.length - 1].c ??= []).push(last = { t: '#text', x });
    },
    oncomment: boundary,
    onprocessinginstruction: boundary,
  });
  parser.end(html);
  if (!fallback) return { root, meta: { title: '', scripts: 0, json: [], links: [], noscript: '' } };
}

const STATE_ASSIGN = /(?:^|[;\s,])(?:window\.|self\.|globalThis\.|var\s+|let\s+|const\s+)?([A-Za-z_$][\w$.]*)\s*=\s*(?=[\[{])/g;
const STATE_NAME = /state|data|props|payload|initial|preload|apollo|redux|nuxt|store|config|items|results|products|quotes|entries|bootstrap/i;

/**
 * Pages that render in the browser often ship their data as a JSON literal assigned in an inline
 * script (`window.__INITIAL_STATE__ = {...}`, `var data = [...]`). Capture literals that are valid
 * JSON so the content can be recovered without executing anything.
 */
function inlineState(js: string, meta: DocMeta) {
  if (js.length < 40 || js.length > 3_000_000) return;
  STATE_ASSIGN.lastIndex = 0;
  let m: RegExpExecArray | null;
  let tries = 0;
  while ((m = STATE_ASSIGN.exec(js)) && tries < 8) {
    const name = m[1];
    if (!STATE_NAME.test(name)) continue;
    tries++;
    const start = STATE_ASSIGN.lastIndex;
    const end = balancedEnd(js, start);
    if (end < 0 || end - start < 30) continue;
    const text = js.slice(start, end);
    try {
      JSON.parse(text);
    } catch {
      continue;
    }
    meta.json.push({ id: name, type: 'js-assign', text });
    STATE_ASSIGN.lastIndex = end;
  }
}

const DEFINE_ELEMENT = /customElements\.define\(\s*['"]([a-z][\w.]*-[\w.-]*)['"]/g;

/** Index just past the bracket that closes the one at `start`, respecting strings; -1 if unbalanced. */
function balancedEnd(s: string, start: number): number {
  let depth = 0;
  let inStr = false;
  for (let i = start; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (inStr) {
      if (c === 92) i++;
      else if (c === 34) inStr = false;
      continue;
    }
    if (c === 34) inStr = true;
    else if (c === 123 || c === 91) depth++;
    else if (c === 125 || c === 93) {
      if (--depth === 0) return i + 1;
    } else if (c === 39 || c === 96) return -1; // single quotes or templates: not JSON
  }
  return -1;
}

export function parseHtml(html: string, o: ParseOptions = {}): Doc {
  const dom = o.dom ?? parseDom(html);
  const url = o.url ?? 'http://localhost/';
  const src = o.sources ?? styleSources(dom, url);
  if (src.scripts) jsOn(dom);
  const { sheets, complete } = documentSheets(src.sources, url, o.sheets);
  const css = new Styler(sheets, { complete, quirks: src.quirks, scripts: src.scripts > 0, inline: src.inline });
  const meta: DocMeta = { title: '', scripts: 0, json: [], links: [], noscript: '' };
  const root: LNode = { t: 'html', c: [] };
  let ogTitle = '';
  /** custom elements on the page, and those an inline script that attaches shadow roots defines */
  const custom = new Set<string>();
  const defined = new Set<string>();

  const rawText = (el: any): string => {
    let s = '';
    for (const c of el.children ?? []) s += c.type === 'text' ? c.data : rawText(c);
    return s;
  };

  /**
   * `up`: what the parent passes on (null inside a hidden subtree, which is kept only for its size and its form
   * fields); `own`: the parent's own text shows. Returns whether some element in `nodes` shows.
   */
  const muted = new WeakSet<LNode>();
  const conv = (nodes: any[], out: LNode[], depth: number, inNoscript: boolean, up: Styled | null, own: boolean): boolean => {
    let shows = false;
    for (const n of nodes) {
      if (n.type === 'text') {
        if (!n.data) continue;
        const t: LNode = { t: '#text', x: n.data };
        // text its element does not show: dropped below unless the element turns out hidden as a whole
        if (!own && /\S/.test(n.data)) muted.add(t);
        out.push(t);
        continue;
      }
      if (n.type === 'script') {
        const type = (n.attribs?.type ?? '').toLowerCase();
        const id = n.attribs?.id ?? '';
        if (type.includes('json') || id === '__NEXT_DATA__') {
          const t = rawText(n);
          if (t.length > 1 && t.length < 4_000_000) meta.json.push({ id, type, text: t });
        } else if (!type || type.includes('javascript') || type === 'module') {
          meta.scripts++;
          if (!n.attribs?.src) {
            const js = rawText(n);
            meta.jsBytes = (meta.jsBytes ?? 0) + js.length;
            if (meta.json.length < 12) inlineState(js, meta);
            if (js.includes('modelContext') || js.includes('toolManager.registerTool')) meta.webmcp = true;
            if (js.includes('attachShadow')) for (const m of js.matchAll(DEFINE_ELEMENT)) defined.add(m[1]);
          }
        }
        continue;
      }
      if (n.type !== 'tag') continue; // comments, directives, style
      const tag: string = n.name;
      if (DROP.has(tag)) continue;
      const at: Record<string, string> = n.attribs ?? {};
      if (tag === 'title' && !meta.title && depth < 4) { meta.title = rawText(n).replace(/\s+/g, ' ').trim(); continue; }
      if (tag === 'base') { if (at.href && !meta.base) meta.base = at.href; continue; }
      if (tag === 'meta') {
        const key = (at.name ?? at.property ?? at['http-equiv'] ?? '').toLowerCase();
        if (key === 'description' || key === 'og:description') meta.description ??= at.content;
        else if (key === 'og:title') ogTitle = at.content ?? '';
        else if (key === 'refresh') {
          const m = /url\s*=\s*['"]?([^'";]+)/i.exec(at.content ?? '');
          // a redirect, not a "this page reloads every minute": only short delays count
          if (m && !inNoscript && !(parseFloat(at.content ?? '') > 10)) meta.refresh = m[1].trim();
        }
        continue;
      }
      if (tag === 'link') {
        const rel = (at.rel ?? '').toLowerCase();
        if (at.href && (rel === 'search' || rel === 'alternate' || rel === 'canonical')) {
          meta.links.push({ rel, href: at.href, type: at.type, title: at.title });
        }
        continue;
      }
      if (tag === 'html' && at.lang) meta.lang = at.lang;
      if (tag.includes('-')) custom.add(tag);

      const node: LNode = { t: tag };
      let a: Record<string, string> | undefined;
      for (const k in at) {
        if (ATTRS.has(k)) (a ??= {})[k] = at[k];
      }
      if (a) node.a = a;
      let down: Styled | null = null;
      let ownText = true;
      if (up) {
        const v = css.visit(n, up);
        // a row's name that only assistive technology reads ("Chance of rain"): without it the row is bare figures
        if ((tag === 'th' || n.parent?.name === 'th') && v.hide === 1 && at.class && SR_CLASS.test(at.class)) node.sr = 1;
        else if (attrHidden(at, css) || v.hide === 1) node.h = 1;
        else if (v.hide === 2 || (at.class && guessed(at.class, SR_CLASS, css))) node.sr = 1;
        else {
          down = v.st;
          ownText = !v.ownHidden;
          if (v.doubt) node.q = v.doubt === 2 ? 3 : 4;
        }
      }
      if (tag === 'input' && (at.type ?? '').toLowerCase() === 'hidden') node.h = 1;

      if (tag === 'noscript') {
        // htmlparser2 parses <noscript> children as markup, which is what a no-JS client sees; a browser running
        // scripts (the reader this stands in for) shows none of it: kept for "needs JavaScript" detection only
        meta.noscript += ' ' + rawText(n).slice(0, 2000);
        node.h = 1;
        down = null;
      }
      if (node.h) down = null;
      if (tag === 'svg') {
        // keep only an accessible name for the icon
        const title = findTitle(n);
        if (title) node.c = [{ t: '#text', x: title }];
        out.push(node);
        if (down) shows = true;
        if (up) css.leave(n);
        continue;
      }
      let inner = false;
      if (n.children?.length && depth < 600) {
        const kids: LNode[] = [];
        inner = conv(n.children, kids, depth + 1, inNoscript || tag === 'noscript', down, ownText || !down);
        if (kids.length) node.c = kids;
      }
      if (up) css.leave(n);
      if (down && !ownText) {
        if (!inner) {
          // its own text is not seen and nothing inside sets it back: hidden, as a browser's extractor has it
          node.h = 1;
          down = null;
        } else if (node.c) {
          node.c = node.c.filter((k) => !muted.has(k));
          if (!node.c.length) delete node.c;
        }
      }
      if (down && (ownText || inner)) shows = true;
      out.push(node);
    }
    return shows;
  };

  const findTitle = (svg: any): string => {
    for (const c of svg.children ?? []) {
      if (c.type === 'tag' && c.name === 'title') return rawText(c).trim();
    }
    return '';
  };

  conv(dom.children as any[], root.c!, 0, false, css.root(), true);
  if (!meta.title) meta.title = ogTitle;
  if ([...defined].some((t) => custom.has(t))) meta.shadow = true;
  return { root, meta };
}
