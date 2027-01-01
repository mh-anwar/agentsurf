// The compiler: an LNode tree (from any engine) -> a Page.
//
// A Page is a flat list of Blocks in reading order. A block is one line of text with inline
// actionables. Everything the agent can read, search, diff or act on is a block, which is what
// makes budgets, "seen" tracking and `find` simple and uniform.
//
// What the compiler decides:
//   - which region a block belongs to (main content vs navigation vs boilerplate vs alerts)
//   - what counts as one line (table rows, list items and repeated "cards" fold into single lines)
//   - which elements are actionable and what they are called
//   - what a sighted user cannot see (dropped, and counted so the agent is told)

import { actionTemplate } from './sitesearch.ts';
import { prepareTables } from './frozen.ts';
import { hash, squash, type Doc, type LNode } from './tree.ts';
import { actText, blockHash, blockText, linkAct, words } from './blocks.ts';
import type { Act, Block, BlockKind, Field, FormDef, Inline, Page, Region, Tier } from './types.ts';

export interface CompileOptions {
  tier: Tier;
  /** block cap (default 6000: pages are stored with the session) */
  maxBlocks?: number;
  status?: number;
  method?: 'GET' | 'POST';
  bytes?: number;
  ms?: number;
}

/** an amount of money */
const PRICED = /[$€£¥₹₩]\s?\d|\d[\d.,]*\s?(?:€|£|₽|zł|kr|Kč|USD|EUR|CAD|GBP)(?!\w)/;

// white space, and an icon font's private-use glyphs (see squash)
const WS = /[\s\uE000-\uF8FF]+/g;

const BLOCK = new Set(
  ('address article aside blockquote body caption center dd details dialog dir div dl dt fieldset figcaption figure ' +
    'footer form h1 h2 h3 h4 h5 h6 header hgroup hr html legend li main menu nav ol p pre search section summary ' +
    'table tbody td tfoot th thead tr ul optgroup').split(' '),
);
const SKIP = new Set(['head', 'script', 'style', 'template', 'datalist', 'option', 'optgroup', 'colgroup', 'col', 'wbr', 'map', 'area', 'picture', 'source']);
const CARD_HEADINGS = new Set(['h2', 'h3', 'h4', 'h5', 'h6']);
const CARD_LINKS = new Set(['a']);
const FOLD_TAGS = new Set(['div', 'article', 'section', 'a', 'li', 'dd']);
const CONTROL = new Set(['input', 'select', 'textarea', 'button']);
const CLICK_ROLES = new Set(['button', 'link', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'switch', 'checkbox', 'radio', 'treeitem', 'textbox', 'combobox', 'searchbox', 'slider', 'spinbutton']);
const MOUNT_ID = /^(root|app|__next|__nuxt|__layout|__gatsby|___gatsby|svelte|q-app|react-root|main-app|application|app-root|ember-application|vue-app)$/i;
const ALERT_CLASS = /(?:^|\s)(alert|alert-danger|alert-success|alert-warning|alert-info|error|errors|errorlist|flash|flash-message|notice|toast|snackbar|form-error|invalid-feedback|field-error|message-error|notification|validation-summary-errors|error-message)(?:\s|$)/i;
const COOKIE_HINT = /cookie|consent|gdpr|onetrust|cc-window|cmp-container|privacy-banner/i;
/** elements read by their tag that a script can make something to press */
const PRESSED = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'img', 'article', 'section', 'dt', 'dd', 'figure']);
/** what a page has and a cookie banner does not */
const PAGE_PARTS = new Set(['main', 'nav', 'h1']);
const REGION_HINT: [RegExp, Region][] = [
  [/(?:^|\s)(nav|navbar|navigation|breadcrumbs?|topbar|top-bar|site-nav|main-nav|pagination-nav)(?:\s|$)/i, 'nav'],
  [/(?:^|\s)(footer|site-footer|page-footer|global-footer)(?:\s|$)/i, 'footer'],
  [/(?:^|\s)(sidebar|side-bar|site-sidebar|rightbar|leftbar)(?:\s|$)/i, 'aside'],
  [/(?:^|\s)(masthead|site-header|page-header|global-header)(?:\s|$)/i, 'header'],
];
// Present in the HTML but closed until a script opens it, in practically every CSS framework.
const COLLAPSED_MENU = /(?:^|\s)(dropdown-menu|dropdown-content|vector-dropdown-content|submenu|sub-menu|mega-menu|megamenu|menu-dropdown|nav-dropdown|flyout|popover-content)(?:\s|$)/i;
const COLLAPSED_PANEL = /(?:^|\s)(modal|modal-dialog|offcanvas|collapse|popover|tooltip|drawer|lightbox|overlay-panel)(?:\s|$)/i;
const OPENED = /(?:^|\s)(show|open|opened|active|in|visible|is-open|is-active|is-visible|expanded)(?:\s|$)/i;
const SKIP_LINK = /^(skip|jump) (to|navigation|nav|main|content)/i;
const FOOTNOTE = /^\[?\s*(\d{1,3}|[a-z]|note \d+|citation needed|edit)\s*\]?$/i;
// the glyph docs sites put after every heading to link to it (Sphinx ¶, GitHub/MkDocs #, 🔗, §): says nothing
const PERMALINK = /^(?:[#¶§⚓]|🔗)\uFE0F?$/u;
const EMPTY: Record<string, string> = {};

/** ARIA roles of what is ticked rather than pressed */
const TOGGLES: Record<string, Act['k']> = { checkbox: 'check', switch: 'check', menuitemcheckbox: 'check', radio: 'radio', menuitemradio: 'radio' };

/** The table being read: its rows are laid out by column, so a cell that spans rows or columns shifts nothing. */
interface TableState {
  g: number;
  /** its columns are kept, empty cells included */
  data: boolean;
  /** inside <thead> */
  head: boolean;
  /** columns with something in them (undefined: all) */
  used?: boolean[];
  /** column -> the cell above that reaches down into the next `left` rows */
  carry: Map<number, { left: number; i: Inline[] }>;
  /** the header rows so far, not yet written: one entry per column */
  tops: Inline[][][];
  /** some header cell spans rows or columns: the header rows are read as one */
  spans: boolean;
}
const MAX_BLOCKS = 6000;
export const TRUNCATED = 'very large page: truncated (find() still searches all of it)';
const MAX_LABEL = 110;
const MAX_HEADLINE = 300;
const PUNCT_ONLY = /^[\s|·•»«›‹>\-–—*/\\,.:;()\[\]]*$/;

/** Label text without the decoration forms put around it ("Name:", "Email *"). */
function cleanLabel(s: string): string {
  return squash(s).replace(/\s*[:*]+\s*$/, '').trim();
}

export function resolveUrl(href: string, base: string): string | undefined {
  try {
    return new URL(href, base).href;
  } catch {
    return undefined;
  }
}

/** Short human name for an unlabeled link, from its URL. */
function nameFromHref(href: string): string {
  try {
    const u = new URL(href);
    const seg = u.pathname.split('/').filter(Boolean).pop();
    if (!seg) return u.hostname.replace(/^www\./, '');
    return decodeURIComponent(seg).replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[-_+]+/g, ' ').slice(0, 40);
  } catch {
    return 'link';
  }
}

const AD_LABEL = /^\s*advertisement(?:\s*[-–—]\s*(?:continue|scroll) (?:reading )?(?:below|to continue))?\s*$/i;

export function compile(doc: Doc, pageUrl: string, o: CompileOptions): Page {
  const meta = doc.meta;
  const maxBlocks = o.maxBlocks ?? MAX_BLOCKS;
  const live = o.tier !== 'wire';
  const base = (meta.base && resolveUrl(meta.base, pageUrl)) || pageUrl;
  const pageNoHash = pageUrl.split('#')[0];

  prepareTables(doc.root);

  const blocks: Block[] = [];
  const forms: FormDef[] = [];
  // A catalogue may have one form per product. Number only earlier forms with this submission identity.
  const formCounts = new Map<string, number>();
  const notes: string[] = [];
  let hiddenChars = 0;
  let hiddenRuns = 0;
  let actCount = 0;

  // ── pre-pass: ids, label[for], main landmark, memoised word counts ──
  const byId = new Map<string, LNode>();
  const labelFor = new Map<string, string>();
  const labelNode = new Map<string, LNode>();
  const twinOf = new Map<LNode, string>();
  let hasMain = false;
  let hasCanvas = false;
  const wcMemo = new Map<LNode, number>();
  const interMemo = new Map<LNode, boolean>();

  const wc = (n: LNode): number => {
    if (n.t === '#text') return words(n.x ?? '');
    if (n.h) return 0;
    let v = wcMemo.get(n);
    if (v === undefined) {
      v = 0;
      if (n.c) for (const c of n.c) v += wc(c);
      wcMemo.set(n, v);
    }
    return v;
  };
  const isInteractiveTag = (n: LNode) => n.t === 'a' || CONTROL.has(n.t) || n.t === 'label' || n.t === 'summary';
  const containsInteractive = (n: LNode): boolean => {
    let v = interMemo.get(n);
    if (v === undefined) {
      v = false;
      if (n.c) {
        for (const c of n.c) {
          if (c.t === '#text' || c.h) continue;
          if (isInteractiveTag(c) || c.p || (c.a && (c.a.onclick !== undefined || (c.a.role && CLICK_ROLES.has(c.a.role)))) || containsInteractive(c)) {
            v = true;
            break;
          }
        }
      }
      interMemo.set(n, v);
    }
    return v;
  };
  const plainText = (n: LNode, skipControls = false): string => {
    if (n.t === '#text') return n.x ?? '';
    if (n.h) return '';
    if (skipControls && (n.t === 'select' || n.t === 'textarea' || n.t === 'button' || n.t === 'input')) return '';
    let s = '';
    if (n.c) for (const c of n.c) s += plainText(c, skipControls);
    return BLOCK.has(n.t) ? ' ' + s + ' ' : s;
  };

  (function scan(n: LNode, depth: number) {
    if (n.t === '#text') return;
    const a = n.a;
    if (a) {
      if (a.id && !byId.has(a.id)) byId.set(a.id, n);
      if (n.t === 'label' && a.for && !labelFor.has(a.for)) {
        labelFor.set(a.for, cleanLabel(plainText(n, true)));
        labelNode.set(a.for, n);
      }
      if (a.role === 'main') hasMain = true;
    }
    // a restyled check box beside the hidden one it stands for (Base UI, Radix): the label names the hidden one
    if (n.c && n.c.length < 12) {
      const drawn = n.c.find((c) => c.a?.role && TOGGLES[c.a.role]);
      const real = drawn && n.c.find((c) => c !== drawn && c.t === 'input' && c.a?.id && /^(?:checkbox|radio)$/i.test(c.a.type ?? ''));
      if (drawn && real) twinOf.set(drawn, real.a!.id);
    }
    if (n.t === 'main') hasMain = true;
    if (n.t === 'canvas') hasCanvas = true;
    if (n.c && depth < 600) for (const c of n.c) scan(c, depth + 1);
  })(doc.root, 0);

  // ── walker state ──
  let region: Region = hasMain ? 'other' : 'main';
  let sectionDepth = 0; // inside main/article/section: header/footer there are not page landmarks
  let form = -1;
  let flat = 0;
  let sep = ' ';
  let listDepth = 0;
  let wrapLabel: string | null = null;
  let mute = false;
  let inLabel = 0;
  let labelAlt = '';
  let detailsOpen = false;
  let quote = 0;
  let groupSeq = 0;
  let tableG: TableState | null = null;
  const fpSeen = new Map<string, number>();

  let buf: Inline[] = [];
  let bufHas = false;
  let pendingSep = '';

  /** set when an element just closed: the next text starts in a different element */
  let gap = false;
  /** text a person may not see (LNode.q) has gone into the line being built */
  let dim: 0 | 1 | 2 | 3 = 0;
  const pushText = (s: string) => {
    if (mute || !s) return;
    const blank = s.trim() === '';
    if (blank && (!bufHas || pendingSep)) return;
    if (pendingSep) {
      if (bufHas) buf.push(pendingSep);
      pendingSep = '';
    } else if (gap && bufHas) {
      // "GitHub" + "Repository hosting" in sibling elements laid out by CSS: no whitespace in the HTML
      const last = buf[buf.length - 1];
      // ("Platform" + "10", "05:31" + "On time" as well; "H2O" and "5th" are one word)
      if (typeof last === 'string' && ((/[a-z]$/.test(last) && /^[A-Z]/.test(s)) || (/[\d)%]$/.test(last) && /^[A-Z][a-z]/.test(s)) || (/[a-z]{3}$/.test(last) && /^\d/.test(s)))) buf.push(' ');
    }
    gap = false;
    buf.push(s);
    if (!blank) bufHas = true;
  };
  /** the element's test id (data-testid and its cousins), so click(testid='save') can find it */
  const withTid = (act: Act, at: Record<string, string>): Act => {
    const tid = at['data-testid'] ?? at['data-test'] ?? at['data-test-id'] ?? at['data-cy'] ?? at['data-qa'];
    if (tid) act.tid = tid;
    if (at['data-aw-hint'] && (act.k === 'link' || act.k === 'button' || act.k === 'click')) act.h = at['data-aw-hint'];
    return act;
  };
  const pushAct = (a: Act) => {
    if (pendingSep) {
      if (bufHas) buf.push(pendingSep);
      pendingSep = '';
    }
    buf.push(a);
    bufHas = true;
    actCount++;
  };

  /** Merge adjacent strings, collapse whitespace, trim the ends. */
  const normalize = (items: Inline[], keepWs = false): Inline[] => {
    const out: Inline[] = [];
    let s = '';
    for (const x of items) {
      if (typeof x === 'string') s += x;
      else {
        if (s) {
          out.push(keepWs ? s : s.replace(WS, ' '));
          s = '';
        } else if (out.length && typeof out[out.length - 1] !== 'string') out.push(' '); // adjacent controls: CSS spaced them
        out.push(x);
      }
    }
    if (s) out.push(keepWs ? s : s.replace(WS, ' '));
    if (keepWs) return out;
    if (out.length && typeof out[0] === 'string') {
      out[0] = (out[0] as string).trimStart();
      if (!out[0]) out.shift();
    }
    const lastIx = out.length - 1;
    if (lastIx >= 0 && typeof out[lastIx] === 'string') {
      out[lastIx] = (out[lastIx] as string).trimEnd();
      if (!out[lastIx]) out.pop();
    }
    return out;
  };

  const emit = (k: BlockKind, i: Inline[], extra?: Partial<Block>) => {
    if (!i.length || blocks.length >= maxBlocks) return;
    // the label over an empty ad slot
    if (i.length === 1 && k === 'p' && typeof i[0] === 'string' && AD_LABEL.test(i[0])) return;
    const b: Block = { k, r: region, i, hx: '' };
    if (form >= 0) b.fm = form;
    if (extra) Object.assign(b, extra);
    if (dim) b.dim = dim;
    dim = 0;
    blocks.push(b);
  };

  const flush = (k: BlockKind = 'p', extra?: Partial<Block>) => {
    if (bufHas) {
      const i = normalize(buf, k === 'pre');
      if (quote && k === 'p') k = 'q';
      emit(k, i, extra);
    }
    buf = [];
    bufHas = false;
    pendingSep = '';
  };

  /** set after a <dt>: the definition that follows joins the term's line */
  let holdOnce = false;
  const boundary = () => {
    if (holdOnce) {
      holdOnce = false;
      return;
    }
    if (flat) {
      if (bufHas) pendingSep = sep;
    } else flush();
  };

  /** Run `fn` collecting inline content into a fresh buffer instead of emitting blocks. */
  const capture = (fn: () => void, innerSep: string): Inline[] => {
    const sBuf = buf, sHas = bufHas, sPend = pendingSep, sSep = sep, sMute = mute;
    buf = [];
    bufHas = false;
    pendingSep = '';
    sep = innerSep;
    mute = false;
    flat++;
    fn();
    flat--;
    const out = bufHas ? normalize(buf) : [];
    buf = sBuf;
    bufHas = sHas;
    pendingSep = sPend;
    sep = sSep;
    mute = sMute;
    return out;
  };

  const inlineToText = (items: Inline[]): string => {
    let s = '';
    for (const x of items) s += typeof x === 'string' ? x : x.l;
    return squash(s);
  };

  const clip = (s: string, max = MAX_LABEL) => (s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s);

  /** The name of an interactive element: visible text first, then ARIA, then image alt, then title. */
  const labelOf = (n: LNode, a: Record<string, string>, max = MAX_LABEL): string => {
    const sAlt = labelAlt;
    labelAlt = '';
    inLabel++;
    const inner = capture(() => walkChildren(n), ' ');
    inLabel--;
    const alt = labelAlt;
    labelAlt = sAlt;
    // acts created while computing a label are not real: undo their count
    for (const x of inner) if (typeof x !== 'string') actCount--;
    let l = inlineToText(inner);
    if (!l && a['aria-labelledby']) {
      l = squash(a['aria-labelledby'].split(/\s+/).map((id) => (byId.has(id) ? plainText(byId.get(id)!) : '')).join(' '));
    }
    if (!l) l = squash(a['aria-label'] ?? '');
    if (!l) l = squash(alt);
    if (!l) l = squash(a.title ?? '');
    if (!l) {
      // a descendant's title/aria-label (icon fonts, sprite divs)
      const d = findDesc(n, (x) => !!x.a && !!(x.a.title || x.a['aria-label']));
      if (d) l = squash(d.a!.title || d.a!['aria-label'] || '');
    }
    return clip(l, max);
  };

  /**
   * A link or clickable box around a whole card (a house with its price and rooms, a train with its times) is too much
   * for a name: its heading, or its first words, name it and the rest is read as the text it is.
   */
  const cardOf = (n: LNode, max = MAX_LABEL): { l: string; rest: string } | undefined => {
    if (inLabel || mute || wc(n) < 8) return undefined;
    inLabel++;
    const sAlt = labelAlt;
    const all = capture(() => walkChildren(n), ' | ');
    const h = findDesc(n, (x) => CARD_HEADINGS.has(x.t) && wc(x) > 0);
    const head = h ? inlineToText(capture(() => walkChildren(h), ' ')) : '';
    labelAlt = sAlt;
    inLabel--;
    for (const x of all) if (typeof x !== 'string') actCount--;
    const full = inlineToText(all);
    if (full.length <= Math.min(max, MAX_LABEL)) return undefined;
    const parts = full.split(' | ');
    const at = head ? parts.findIndex((p) => p === head) : parts.findIndex((p) => /\p{L}{3}/u.test(p));
    if (at < 0) return undefined;
    if (parts.length < 2) {
      // one run of text: the name ends at a word, and what it leaves out is read after it
      if (full.length <= max) return undefined;
      const cut = full.lastIndexOf(' ', 78);
      return cut > 20 ? { l: full.slice(0, cut) + '…', rest: '…' + full.slice(cut + 1) } : undefined;
    }
    const rest = parts.filter((p, i) => i !== at && p !== parts[at]);
    const name = parts[at];
    if (name.length <= Math.max(max, MAX_LABEL)) return { l: name, rest: rest.join(' | ') };
    // (a first line that is a whole paragraph)
    const cut = name.lastIndexOf(' ', 98);
    return cut > 20 ? { l: name.slice(0, cut) + '…', rest: ['…' + name.slice(cut + 1), ...rest].join(' | ') } : { l: clip(name), rest: rest.join(' | ') };
  };

  const findDesc = (n: LNode, pred: (n: LNode) => boolean, depth = 0): LNode | undefined => {
    if (!n.c || depth > 6) return undefined;
    for (const c of n.c) {
      if (c.t === '#text' || c.h) continue;
      if (pred(c)) return c;
      const r = findDesc(c, pred, depth + 1);
      if (r) return r;
    }
    return undefined;
  };

  const hasTag = (n: LNode, tags: Set<string>, depth = 0): boolean => {
    if (!n.c || depth > 40) return false;
    for (const c of n.c) {
      if (c.t === '#text' || c.h) continue;
      if (tags.has(c.t) || hasTag(c, tags, depth + 1)) return true;
    }
    return false;
  };

  const uniq = (fpBase: string): string => {
    const n = fpSeen.get(fpBase) ?? 0;
    fpSeen.set(fpBase, n + 1);
    return n ? fpBase + '.' + n : fpBase;
  };

  const controlLabel = (a: Record<string, string>, fallback: string): string => {
    let l = '';
    if (a['aria-labelledby']) l = squash(a['aria-labelledby'].split(/\s+/).map((id) => (byId.has(id) ? plainText(byId.get(id)!) : '')).join(' '));
    if (!l && a.id && labelFor.has(a.id)) l = labelFor.get(a.id)!;
    if (!l && wrapLabel) l = wrapLabel;
    if (!l) l = squash(a['aria-label'] ?? '');
    if (!l) l = squash(a.placeholder ?? '');
    if (!l) l = squash(a.title ?? '');
    if (!l) l = squash((a.name ?? '').replace(/[_\-\[\]]+/g, ' '));
    return clip(l || fallback, 80);
  };

  const formKeyOf = () => (form >= 0 ? forms[form].key : '');

  const addField = (f: Field): number => {
    if (form < 0) return -1;
    forms[form].fields.push(f);
    return forms[form].fields.length - 1;
  };

  /** Register fields of a hidden subtree: browsers submit them, the agent never sees them. */
  const collectHiddenFields = (n: LNode) => {
    if (n.t === '#text') return;
    const a = n.a ?? EMPTY;
    if (n.t === 'input' && a.name) {
      const type = (a.type ?? 'text').toLowerCase();
      if (type === 'submit' || type === 'button' || type === 'image' || type === 'reset' || type === 'file') return;
      const f: Field = { name: a.name, type, value: a.value ?? (type === 'checkbox' || type === 'radio' ? 'on' : '') };
      if (type === 'checkbox' || type === 'radio') f.checked = 'checked' in a;
      if ('disabled' in a) f.disabled = true;
      addField(f);
    } else if (n.t === 'textarea' && a.name) {
      addField({ name: a.name, type: 'textarea', value: plainText(n) });
    } else if (n.t === 'select' && a.name) {
      addField(selectField(n, a));
    } else if (n.c) for (const c of n.c) collectHiddenFields(c);
  };

  const selectField = (n: LNode, a: Record<string, string>): Field => {
    const options: NonNullable<Field['options']> = [];
    const gather = (x: LNode) => {
      if (!x.c) return;
      for (const c of x.c) {
        if (c.t === 'option') {
          const ca = c.a ?? EMPTY;
          const l = squash(plainText(c)) || squash(ca.label ?? '');
          const v = ca.value ?? l;
          const opt: { l: string; v: string; s?: boolean } = { l, v };
          if ('selected' in ca) opt.s = true;
          options.push(opt);
        } else if (c.t !== '#text') gather(c);
      }
    };
    gather(n);
    const multiple = 'multiple' in a;
    // a live select reports one value; a list that takes several is read from its options, each of which says if it is chosen
    if (n.v !== undefined && !multiple) for (const op of options) op.s = op.v === n.v ? true : undefined;
    if (!multiple && options.length && !options.some((x) => x.s)) options[0].s = true;
    const sel = options.find((x) => x.s);
    const f: Field = { name: a.name ?? '', type: 'select', value: sel ? sel.v : '', options };
    if (multiple) f.multiple = true;
    if ('disabled' in a) f.disabled = true;
    return f;
  };

  // ── element handlers ──

  const doLink = (n: LNode, a: Record<string, string>) => {
    const raw = (a.href ?? '').trim();
    // a live engine gives the address resolved: "#" is this page and an empty fragment
    const inPage = raw.includes('#') && raw.split('#')[0] === pageNoHash;
    const does = n.p || a.role === 'button' || a.role === 'tab' || a['aria-expanded'] !== undefined || a['aria-haspopup'] !== undefined;
    const scripted = !raw || raw === '#' || /^javascript:/i.test(raw) || (inPage && (raw.endsWith('#') || (live && does)));
    if (scripted) {
      if (a.onclick !== undefined || a.role === 'button' || n.p || live) {
        const l = labelOf(n, a);
        if (l) return void pushAct(withTid(mkClick(n, a, l, 'click'), a));
      }
      return walkChildren(n);
    }
    if (raw.startsWith('#') && !/^#!?\//.test(raw)) {
      // same-page anchor: text only, and not even that for skip links and footnote markers
      const t = squash(plainText(n));
      if (SKIP_LINK.test(t) || FOOTNOTE.test(t) || PERMALINK.test(t)) return;
      return walkChildren(n);
    }
    if (/^(mailto|tel|sms):/i.test(raw)) {
      walkChildren(n);
      const addr = raw.replace(/^\w+:/, '').split('?')[0];
      if (addr && !mute && !inlineToText(buf).includes(addr)) pushText(' <' + addr + '>');
      return;
    }
    const href = resolveUrl(raw, base);
    if (!href || !/^https?:/i.test(href)) return walkChildren(n);
    // "#/active" is an address of an app that keeps its routes in the fragment, not a place on this page
    if (href.split('#')[0] === pageNoHash && href.includes('#') && !/#!?\//.test(href)) return PERMALINK.test(squash(plainText(n))) ? undefined : walkChildren(n);
    const card = cardOf(n, MAX_HEADLINE);
    // a headline is read nowhere else: it is not cut like the name of a button
    let l = card?.l ?? labelOf(n, a, MAX_HEADLINE);
    if (!l) l = nameFromHref(href);
    const act = linkAct(l, href);
    if (n.n !== undefined) act.n = n.n;
    seenName(n, act);
    if (a['aria-current'] && a['aria-current'] !== 'false') act.on = true;
    pushAct(withTid(act, a));
    if (card) pushText(' | ' + card.rest);
  };

  /** "Brand" of a control whose name goes on in words for screen readers only ("Brand filter"): what a person reads on it is a name too */
  const seenName = (n: LNode, act: Act): void => {
    if (!findDesc(n, (x) => !!x.sr)) return;
    const seen = (x: LNode): string => (x.t === '#text' ? x.x ?? '' : x.h || x.sr ? '' : (x.c ?? []).map(seen).join(BLOCK.has(x.t) ? ' ' : ''));
    const s = clip(squash(seen(n)), 80);
    if (s && s !== act.l) act.al = [...(act.al ?? []), s];
  };

  const mkClick = (n: LNode, a: Record<string, string>, l: string, k: Act['k']): Act => {
    const act: Act = { f: uniq('J' + hash(k + '\n' + l + '\n' + region + '\n' + formKeyOf())), k, l, js: true };
    if (n.n !== undefined) act.n = n.n;
    seenName(n, act);
    if (a['aria-disabled'] === 'true' || 'disabled' in a) act.dis = true;
    if (opensList(a)) act.pop = true;
    if (a['aria-selected'] === 'true' || a['aria-pressed'] === 'true' || a['aria-checked'] === 'true' || a['aria-expanded'] === 'true') act.on = true;
    return act;
  };

  /** a drop-down that is no <select>: a div or button of role=combobox, or one that says it opens a listbox */
  const opensList = (a: Record<string, string>): boolean => a.role === 'combobox' || a['aria-haspopup'] === 'listbox';

  /**
   * The name of a drop-down or a restyled check box stands beside it, not in it: "Fruit: Apple", as its text alone
   * ("Apple") is its value, and a <label for> on a button is written nowhere else.
   */
  const named = (n: LNode, a: Record<string, string>, l: string): string => {
    const own = [a['aria-labelledby'] ? squash(a['aria-labelledby'].split(/\s+/).map((id) => (byId.has(id) && id !== a.id ? plainText(byId.get(id)!) : '')).join(' ')) : '', (a.id && labelFor.get(a.id)) || labelFor.get(twinOf.get(n) ?? '') || '', wrapLabel ?? '', opensList(a) ? squash(a['aria-label'] ?? '') : ''].find(Boolean);
    const name = cleanLabel(own ?? '');
    l = l.replace(/[\u200b\ufeff]/g, '').trim(); // what an empty one holds to keep its height
    return !name || l.toLowerCase().includes(name.toLowerCase()) ? l : !l || name.toLowerCase().includes(l.toLowerCase()) ? name : name + ': ' + l;
  };

  const doButton = (n: LNode, a: Record<string, string>, isInput: boolean) => {
    const type = (a.type ?? (isInput ? 'text' : 'submit')).toLowerCase();
    if (type === 'reset') return;
    const card = isInput ? undefined : cardOf(n, 80);
    let l = card ? card.l : isInput ? squash(a.value ?? '') || squash(a.alt ?? '') || squash(a['aria-label'] ?? '') || squash(a.title ?? '') : labelOf(n, a);
    if (!l) l = isInput ? (type === 'submit' ? 'Submit' : '') : squash(a.value ?? '') || squash((a.name ?? '').replace(/[_\-]+/g, ' '));
    if (!isInput) l = named(n, a, l);
    const toggle = TOGGLES[a.role ?? ''];
    if (l && toggle) return void pushAct(withTid(mkClick(n, a, clip(l, 80), toggle), a));
    const submits = !opensList(a) && (type === 'submit' || type === 'image');
    if (!l) {
      // an icon-only button with no accessible name: useless without scripting, guessable with it
      if (!live && !(submits && form >= 0)) return;
      const hint = submits && form >= 0 ? '' : iconHint(n, a);
      l = submits && form >= 0 ? 'Submit' : hint ? hint + ' (icon)' : 'unlabeled button';
    }
    l = clip(l, card ? MAX_LABEL : 80);
    if (submits && form >= 0 && !forms[form].js) {
      const fi = addField({ name: a.name ?? '', type: 'submit', value: a.value ?? '', label: l });
      const act: Act = { f: 'S' + hash(formKeyOf() + '\n' + (a.name ?? '') + '\n' + (a.value ?? '') + '\n' + l), k: 'button', l, form, fi };
      act.f = uniq(act.f);
      if (a.formaction) act.href = resolveUrl(a.formaction, base);
      if (a.formmethod) act.type = a.formmethod.toUpperCase();
      if (n.n !== undefined) act.n = n.n;
      if ('disabled' in a) act.dis = true;
      return void pushAct(withTid(act, a));
    }
    pushAct(withTid(mkClick(n, a, l, 'button'), a));
    if (card) pushText(' | ' + card.rest);
  };

  const doInput = (n: LNode, a: Record<string, string>) => {
    const type = (a.type ?? 'text').toLowerCase();
    if (type === 'submit' || type === 'button' || type === 'image' || type === 'reset') return doButton(n, a, true);
    if (type === 'hidden') return;
    const name = a.name ?? '';
    if (type === 'checkbox' || type === 'radio') {
      const on = n.k !== undefined ? n.k === 1 : 'checked' in a;
      const value = a.value ?? 'on';
      let l = controlLabel(a, type);
      if (type === 'radio' && name && l === squash(name.replace(/[_\-\[\]]+/g, ' '))) l = clip(l + ' ' + value, 80);
      const fi = addField({ name, type, value, checked: on, label: l, disabled: 'disabled' in a || undefined });
      const act: Act = { f: uniq('F' + hash(formKeyOf() + '\n' + name + '\n' + type + '\n' + value + '\n' + l)), k: type === 'radio' ? 'radio' : 'check', l };
      if (on) act.on = true;
      wire(act, n, a, fi);
      return void pushAct(withTid(act, a));
    }
    if (type === 'file') {
      const l = controlLabel(a, 'file');
      const act: Act = { f: uniq('F' + hash(formKeyOf() + '\n' + name + '\nfile')), k: 'file', l, js: true };
      if (n.n !== undefined) act.n = n.n;
      return void pushAct(withTid(act, a));
    }
    const value = n.v ?? a.value ?? '';
    const l = controlLabel(a, type === 'text' ? 'input' : type);
    const fi = addField({ name, type, value, label: l, disabled: 'disabled' in a || undefined });
    const act: Act = { f: uniq('F' + hash(formKeyOf() + '\n' + name + '\n' + type + '\n' + l)), k: 'input', l };
    if (type !== 'text') act.type = type;
    if (value) act.val = type === 'password' ? '••••' : clip(value, 60);
    if (opensList(a)) act.pop = true;
    wire(act, n, a, fi);
    pushAct(withTid(act, a));
  };

  /** Attach form linkage (wire tier) or the live node id, and decide whether the control needs scripting. */
  const wire = (act: Act, n: LNode, a: Record<string, string>, fi: number) => {
    if (n.n !== undefined) act.n = n.n;
    if ('disabled' in a) act.dis = true;
    const al = [a.placeholder, a['aria-label'], a.title].map((x) => clip(squash(x ?? ''), 80)).filter((x, i, xs) => x && x !== act.l && xs.indexOf(x) === i);
    // Keep the semantic label even on masked code fields with only a generic prompt.
    if (act.k === 'input' && /(?:^|\s)one-time-code(?:\s|$)/i.test(a.autocomplete ?? '')) al.push('one-time code');
    if (al.length) act.al = al;
    if (form >= 0 && fi >= 0 && !forms[form].js) {
      act.form = form;
      act.fi = fi;
    } else act.js = true;
  };

  const doSelect = (n: LNode, a: Record<string, string>) => {
    const f = selectField(n, a);
    const l = controlLabel(a, 'select');
    f.label = l;
    const fi = addField(f);
    const act: Act = { f: uniq('F' + hash(formKeyOf() + '\n' + (a.name ?? '') + '\nselect\n' + l)), k: 'select', l };
    const opts = f.options ?? [];
    const sel = opts.filter((x) => x.s).map((x) => x.l);
    if (sel.length) act.val = clip(sel.join(', '), 60);
    act.opts = opts.slice(0, 14).map((x) => clip(x.l, 30));
    if (opts.length > 14) act.opts.push('…+' + (opts.length - 14));
    wire(act, n, a, fi);
    pushAct(withTid(act, a));
  };

  const doTextarea = (n: LNode, a: Record<string, string>) => {
    const value = n.v ?? plainText(n);
    const l = controlLabel(a, 'textarea');
    const fi = addField({ name: a.name ?? '', type: 'textarea', value, label: l, disabled: 'disabled' in a || undefined });
    const act: Act = { f: uniq('F' + hash(formKeyOf() + '\n' + (a.name ?? '') + '\ntextarea\n' + l)), k: 'textarea', l };
    if (value.trim()) act.val = clip(squash(value), 60);
    wire(act, n, a, fi);
    pushAct(withTid(act, a));
  };

  const containsControl = (n: LNode, depth = 0): boolean => {
    if (!n.c || depth > 8) return false;
    for (const c of n.c) {
      if (c.t === '#text') continue;
      if (c.t === 'input' ? (c.a?.type ?? '').toLowerCase() !== 'hidden' : c.t === 'select' || c.t === 'textarea') return true;
      if (containsControl(c, depth + 1)) return true;
    }
    return false;
  };

  const doLabel = (n: LNode, a: Record<string, string>) => {
    if (containsControl(n)) {
      const sL = wrapLabel, sM = mute;
      wrapLabel = clip(cleanLabel(plainText(n, true)), 80) || null;
      mute = true;
      walkChildren(n);
      wrapLabel = sL;
      mute = sM;
      return;
    }
    // its text is the control's label (only the first label naming a control: real pages reuse ids by mistake)
    if (a.for && labelNode.get(a.for) === n && byId.has(a.for) && CONTROL.has(byId.get(a.for)!.t)) return;
    walkChildren(n);
  };

  const doList = (n: LNode, a: Record<string, string>) => {
    boundary();
    if (flat) return walkChildren(n);
    const g = ++groupSeq;
    const ordered = n.t === 'ol';
    let ord = ordered ? Number(a.start) || 1 : 0;
    const start = blocks.length;
    listDepth++;
    if (n.c) {
      for (const c of n.c) {
        if (c.t === 'li' && !c.h) doItem(c, g, ordered ? ord++ : undefined);
        else walk(c);
      }
    }
    flush();
    listDepth--;
    if (listDepth === 0 && (region === 'main' || region === 'other') && menuTree(start)) {
      for (let i = start; i < blocks.length; i++) blocks[i].r = 'nav';
    }
    compactList(start, g);
  };

  /** A nested list in which every item is just a link is a site menu, wherever it sits in the markup. */
  const menuTree = (start: number): boolean => {
    if (blocks.length - start < 8) return false;
    let deep = false;
    for (let i = start; i < blocks.length; i++) {
      const b = blocks[i];
      if ((b.lv ?? 1) >= 2) deep = true;
      let acts = 0;
      let w = 0;
      for (const x of b.i) {
        if (typeof x === 'string') w += PUNCT_ONLY.test(x) ? 0 : words(x);
        else acts++;
      }
      if (acts < 1 || w > 1) return false;
    }
    return deep;
  };

  const NESTED = new Set(['ul', 'ol', 'table', 'pre', 'dl']);
  const TABLED = new Set(['table', 'pre', 'dl', 'nav']);

  /** a list of a few plain words inside a record ("1972 · 2h 55m · R" under a film's title) is part of its line */
  const factsOnly = (n: LNode): boolean => {
    if (hasTag(n, TABLED)) return false;
    let ok = true;
    const visit = (x: LNode) => {
      for (const c of x.c ?? []) {
        if (c.t === '#text' || c.h || !ok) continue;
        if (c.t === 'ul' || c.t === 'ol') ok = wc(c) <= 20 && !containsInteractive(c);
        else visit(c);
      }
    };
    visit(n);
    return ok;
  };

  const doItem = (n: LNode, g: number, ord: number | undefined) => {
    flush();
    const extra: Partial<Block> = { g, lv: listDepth };
    if (ord !== undefined) extra.ord = ord;
    if (wc(n) <= 70 && (!hasTag(n, NESTED) || (containsInteractive(n) && factsOnly(n)))) {
      // the item may be the control itself: an option, a suggestion under a search box
      const a = n.a ?? EMPTY;
      const own = n.p || a.onclick !== undefined || (a.role && CLICK_ROLES.has(a.role));
      const i = capture(() => (own ? handle({ ...n, t: 'div' }, 'div', a) : walkChildren(n)), ' | ');
      if (i.length) emit('li', i, extra);
      return;
    }
    const at = blocks.length;
    walkChildren(n);
    flush();
    const first = blocks[at];
    if (first && first.k === 'p' && first.lv === undefined) Object.assign(first, { k: 'li' as BlockKind }, extra);
  };

  /** A list whose items are all tiny (menus, tag clouds, pagers) becomes a few dense lines. */
  const compactList = (start: number, g: number) => {
    const items = blocks.slice(start);
    if (items.length < 2) return;
    let withAct = 0;
    for (const b of items) {
      if (b.k !== 'li' || b.g !== g || b.ord !== undefined) return;
      let w = 0;
      let acts = 0;
      for (const x of b.i) {
        if (typeof x === 'string') {
          // Numeric data beside a link (prices, counts, measurements) is a record,
          // even when the whole row is short. Keep its boundary for extraction.
          if (/\d/.test(x)) return;
          w += words(x);
        } else {
          acts++;
          w += words(x.l);
        }
      }
      if (w > 5 || acts > 2) return;
      if (acts) withAct++;
    }
    if (withAct < items.length * 0.6 && items.length > 8) return;
    blocks.length = start;
    const PER = 12;
    for (let i = 0; i < items.length; i += PER) {
      const line: Inline[] = [];
      for (const b of items.slice(i, i + PER)) {
        if (line.length) line.push(b.i.length === 1 && typeof b.i[0] !== 'string' && typeof line[line.length - 1] !== 'string' ? ' ' : ' · ');
        line.push(...b.i);
      }
      const merged: Block = { k: 'p', r: items[0].r, i: normalize(line), hx: '' };
      if (items[0].fm !== undefined) merged.fm = items[0].fm;
      for (const b of items.slice(i, i + PER)) if (b.dim && merged.dim !== 2) merged.dim = b.dim;
      blocks.push(merged);
    }
  };

  const TR = new Set(['tr', 'table']);

  const TH = new Set(['th']);

  /** a table without <th> is data all the same when its rows have one shape: which of its columns hold anything */
  const plainColumns = (n: LNode): boolean[] | undefined => {
    const used: boolean[] = [];
    let rows = 0;
    let width = 0;
    const visit = (x: LNode): boolean => {
      for (const c of x.c ?? []) {
        if (c.h) continue;
        if (c.t === 'thead' || c.t === 'tbody' || c.t === 'tfoot') {
          if (!visit(c)) return false;
        } else if (c.t === 'tr') {
          const tds = (c.c ?? []).filter((d) => d.t === 'td' && !d.h);
          if (tds.length === 1) continue; // a caption or a group's name across the table
          width ||= tds.length;
          if (tds.length !== width || width < 3 || hasTag(c, TR)) return false;
          rows++;
          for (let i = 0; i < tds.length; i++) {
            const d = tds[i];
            // A text-only cell needs no subtree memo or interactivity scan.
            const leaf = d.c?.length === 1 && d.c[0].t === '#text';
            const count = leaf ? words(d.c![0].x ?? '') : wc(d);
            if (count > 40) return false;
            used[i] ||= count > 0 || (!leaf && containsInteractive(d));
          }
        }
      }
      return true;
    };
    return visit(n) && rows >= 3 ? used : undefined;
  };

  const doTable = (n: LNode) => {
    boundary();
    if (flat) return walkChildren(n);
    const saved = tableG;
    const th = hasTag(n, TH);
    const used = th ? undefined : plainColumns(n);
    tableG = { g: ++groupSeq, data: th || !!used, used, head: false, carry: new Map(), tops: [], spans: false };
    walkChildren(n);
    flushHead();
    flush();
    tableG = saved;
  };

  const rowLine = (cols: Inline[][]): Inline[] => {
    const line: Inline[] = [];
    cols.forEach((c, i) => {
      if (i) line.push(' | ');
      line.push(...c);
    });
    while (line.length && typeof line[line.length - 1] === 'string' && /^[\s|]*$/.test(line[line.length - 1] as string)) line.pop();
    return line;
  };

  /**
   * Writes the header rows. Two of them under spanning cells ("Seasonally adjusted" over six months) are one header:
   * each column gets every name above it, or its figures could not be told from its neighbour's.
   */
  const flushHead = () => {
    const t = tableG;
    if (!t || !t.tops.length) return;
    let rows = t.tops;
    t.tops = [];
    // a name across the whole table is its title, not a column's
    const width = Math.max(...rows.map((r) => r.length));
    const put = (cols: Inline[][]) => emit('row', normalize(rowLine(cols)), { g: t.g, hd: true });
    while (rows.length > 1 && rows[0].length === width && rows[0].every((c) => c === rows[0][0])) put([rows.shift()![0]]);
    if (rows.length > 1 && t.spans) {
      const said = new Set<Inline[]>();
      const cols: Inline[][] = [];
      for (let k = 0; k < width; k++) {
        const own = [...new Set(rows.map((r) => r[k]).filter((c) => c?.length))];
        // said again for the next column it spans, as words: the controls in it are listed once
        cols.push(own.flatMap((c, i) => [...(i ? [' '] : []), ...(said.has(c) ? [inlineToText(c)] : c)]));
        for (const c of own) said.add(c);
      }
      rows = [cols];
    } else rows = rows.map((r) => r.map((c, k) => (k && c === r[k - 1] ? [] : c)));
    for (const r of rows) put(r);
  };

  /** a row of data whose cell is a little table of its own (a player's picture, name and position): still one row */
  const namePlate = (n: LNode): boolean => {
    if (!tableG?.data || wc(n) > 60 || (n.c ?? []).filter((c) => c.t === 'td' && !c.h).length < 3) return false;
    return !findDesc(n, (x) => x.t === 'table' && (hasTag(x, TH) || wc(x) > 25));
  };

  /** a table row that is itself the control (Google's `tr[aria-label][jsaction]`): its name stands in front of its cells */
  const rowAct = (n: LNode): Act | undefined => {
    const a = n.a;
    if (!n.p || n.n === undefined || !a || !a['aria-label'] || containsInteractive(n) || wc(n) > 40) return undefined;
    const l = clip(squash(a['aria-label']));
    return l ? withTid(mkClick(n, a, l, 'click'), a) : undefined;
  };

  /** a row that shows "1" and is named "1 stars, 112 reviews" (a bar chart as a table): the name says it, the bar cannot be read */
  const rowName = (n: LNode): string => {
    const l = squash(n.a?.['aria-label'] ?? '');
    return l && l.length <= 80 && wc(n) <= 2 && words(l) > wc(n) && !n.p && !containsInteractive(n) ? l : '';
  };

  /** what a cell that shows no text says: a tick's hidden "Yes", the name of its picture ("3 stars") */
  const saysOnly = (n: LNode): string => {
    const d = findDesc({ t: 'td', c: [n] }, (x) => !!(x.a?.['aria-label'] || x.a?.title || (x.t === 'img' && x.a?.alt) || (x.t === 'svg' && x.c)));
    return clip(squash(plainText(n)) || squash(d?.a?.['aria-label'] ?? d?.a?.alt ?? d?.a?.title ?? ''), 60);
  };

  const pictured = (n: LNode): string => {
    const a = findDesc(n, (x) => (x.t === 'img' ? (x.a?.alt ?? '').length >= 4 : x.a?.role === 'img' && !!x.a['aria-label']))?.a;
    return squash(a?.alt ?? a?.['aria-label'] ?? '');
  };

  const doRow = (n: LNode) => {
    const named = rowName(n);
    if (named) {
      boundary();
      pushText(named);
      return boundary();
    }
    if (flat || !tableG) {
      boundary();
      const ra = rowAct(n);
      if (ra) pushAct(ra);
      walkChildren(n);
      boundary();
      return;
    }
    flush();
    // Once the view is full, plain data cells cannot add actions, fields or hidden text.
    // Keep walking structured rows for those side effects even after the block cap.
    if (blocks.length >= maxBlocks && !live && !n.p && tableG.data && !tableG.head && !tableG.carry.size && !tableG.tops.length &&
        n.c?.every((c) => c.t === 'td' && !c.a && !c.h && !c.p && c.c?.length === 1 && c.c[0].t === '#text')) return;
    if ((hasTag(n, TR) && !namePlate(n)) || (!tableG.data && wc(n) > 160)) {
      flushHead();
      return walkChildren(n); // layout row
    }
    const t = tableG;
    const cols: Inline[][] = [];
    let any = false;
    let allTh = true;
    let cells = 0;
    let nth = -1;
    let spans = false;
    /** the columns that a cell of an earlier row reaches down into, up to the next free one */
    const carried = () => {
      for (let c = t.carry.get(cols.length); c; c = t.carry.get(cols.length)) {
        if (--c.left <= 0) t.carry.delete(cols.length);
        cols.push(c.i);
      }
    };
    for (const c of n.c ?? []) {
      if (c.t !== 'td' && c.t !== 'th') continue;
      if (c.h) {
        collectHiddenFields(c);
        continue;
      }
      if (c.t === 'td' && c.a?.role !== 'columnheader') allTh = false;
      nth++;
      let ci: Inline[];
      if (c.sr) ci = [];
      else if (!c.q && c.c?.length === 1 && c.c[0].t === '#text') {
        // The capture buffer would collapse the same whitespace twice for a single string.
        const value = squash(c.c[0].x ?? '');
        ci = value ? [value] : [];
        if (value) gap = false;
      } else ci = capture(() => walkChildren(c), ' ');
      // a cell to press: a day of a calendar, a column's name that sorts by it
      if (c.p && c.n !== undefined && !n.p && ci.length && wc(c) <= 12 && !ci.some((x) => typeof x !== 'string')) ci = [mkClick(c, c.a ?? EMPTY, clip(inlineToText(ci)), 'click')];
      if (t.data) {
        // "6°" under a picture of the sun: the picture says "Sunny"
        const bare = ci.length === 1 && typeof ci[0] === 'string' && !/\p{L}{2}/u.test(ci[0]);
        const said = !ci.length ? saysOnly(c) : bare ? pictured(c) : '';
        if (said) ci = [clip(said, 60) + (ci.length ? ' ' + ci[0] : '')];
      }
      if (!ci.length && !t.data) continue;
      if (t.data) carried();
      const at = cols.length;
      cells++;
      if (ci.length) any = true;
      else if (t.used && !t.used[nth]) continue;
      cols.push(ci);
      if (!t.data) continue;
      const wide = Math.min(Number(c.a?.colspan) || 1, 60);
      const deep = Math.min(Number(c.a?.rowspan) || 1, 200);
      if (wide > 1 || deep > 1) spans = true;
      const top = t.head || c.t === 'th';
      for (let k = 1; k < wide; k++) cols.push(top ? ci : []);
      if (deep > 1) {
        // below, the cell is said again in words, unless it is long
        const words = inlineToText(ci);
        for (let k = 0; k < wide; k++) t.carry.set(at + k, { left: deep - 1, i: top ? cols[at + k] : k || words.length > 60 ? [] : [words] });
      }
    }
    if (t.data && cells) carried();
    if (!any) return;
    const head = cells > 0 && (allTh || t.head);
    // A full-width label after the column names starts a group of data rows.
    // Folding it into every column would also label all the groups that follow.
    const groupLabel = cells === 1 && cols.length > 1 && cols.every(c => c === cols[0]);
    if (head && t.data && (t.head || cells > 1 || (t.tops.length && !groupLabel))) {
      const first = blocks[blocks.length - 1]?.g !== t.g;
      if (t.head || first || t.tops.length) {
        t.tops.push(cols);
        t.spans ||= spans;
        return;
      }
    }
    flushHead();
    const line = rowLine(cols.map((c, k) => (k && c.length && c === cols[k - 1] ? [] : c)));
    const ra = rowAct(n);
    if (ra) line.unshift(ra, ' ');
    else if (n.p && n.n !== undefined && !line.some((x) => typeof x !== 'string')) {
      // a row that opens something when clicked: its first cell of words is the control
      const at = line.findIndex((x) => typeof x === 'string' && /\p{L}/u.test(x));
      if (at >= 0) line[at] = mkClick(n, n.a ?? EMPTY, clip(squash(line[at] as string)), 'click');
    }
    const extra: Partial<Block> = { g: t.g };
    if (head) extra.hd = true;
    emit('row', normalize(line), extra);
  };

  const doForm = (n: LNode, a: Record<string, string>) => {
    boundary();
    const rawAction = (a.action ?? '').trim();
    const method: 'GET' | 'POST' = (a.method ?? 'get').toLowerCase() === 'post' ? 'POST' : 'GET';
    const js = /^javascript:/i.test(rawAction) || rawAction === '#' || (a.method ?? '').toLowerCase() === 'dialog';
    const action = (rawAction && !js ? resolveUrl(rawAction, base) : undefined) ?? pageNoHash;
    let path = action;
    try {
      path = new URL(action).pathname;
    } catch {}
    // identity = what the form submits, not where it sits: the 2nd "Add to cart" form on two
    // listings are different products (hidden fields carry the id); per-request tokens are ignored
    const hidden: string[] = [];
    (function scan(x: LNode) {
      if (x.t === 'input' && (x.a?.type ?? '').toLowerCase() === 'hidden' && x.a?.name && !VOLATILE_FIELD.test(x.a.name)) hidden.push(x.a.name + '=' + (x.a.value ?? ''));
      if (x.c && x.t !== 'form') for (const c of x.c) scan(c);
    })({ ...n, t: 'div' });
    const keyBase = method + ' ' + path + (hidden.length ? ' ' + hash(hidden.sort().join('&')) : '');
    const ordinal = formCounts.get(keyBase) ?? 0;
    formCounts.set(keyBase, ordinal + 1);
    const def: FormDef = { key: keyBase + '#' + ordinal, action, method, enctype: (a.enctype ?? 'application/x-www-form-urlencoded').toLowerCase(), fields: [] };
    if (js) def.js = true;
    if (flat) {
      // a form inside a folded record still needs its model so its button can submit
      forms.push(def);
      const s = form;
      form = forms.length - 1;
      walkChildren(n);
      form = s;
      boundary();
      return;
    }
    forms.push(def);
    const sForm = form;
    form = forms.length - 1;
    walkChildren(n);
    flush();
    form = sForm;
  };

  const doPre = (n: LNode) => {
    boundary();
    let t = plainTextRaw(n).replace(/\r/g, '').replace(/^\n+|\s+$/g, '');
    if (!t) return;
    if (flat) return pushText(squash(t));
    if (n.q || findDesc(n, (x) => !!x.q)) dim = 2;
    if (t.length > 8000) t = t.slice(0, 8000) + `\n… (${t.length - 8000} more characters)`;
    emit('pre', [t]);
  };
  const plainTextRaw = (n: LNode): string => {
    if (n.t === '#text') return n.x ?? '';
    if (n.h) return '';
    if (n.t === 'br') return '\n';
    let s = '';
    if (n.c) for (const c of n.c) s += plainTextRaw(c);
    return s;
  };

  /** Three or more sibling elements with the same shape and little text each are records: one line each. */
  const foldPlan = (n: LNode): Set<LNode> | null => {
    const kids = n.c;
    if (!kids) return null;
    // Semantic article cards stay records even when a search or final page has only one.
    // Keep long-form articles as prose; only compact, linked, heading-bearing items qualify.
    const cards = kids.filter(c => c.t === 'article' && !c.h && wc(c) > 0 && wc(c) <= 90
      && hasTag(c, CARD_HEADINGS) && hasTag(c, CARD_LINKS) && !hasTag(c, NESTED));
    if (cards.length) return new Set(cards);
    if (kids.length < 3) return null;
    const counts = new Map<string, number>();
    let els = 0;
    for (const c of kids) {
      if (c.t === '#text') {
        // loose text between the children means this is prose with inline links, not a set of records
        if ((c.x ?? '').trim().length > 1) return null;
        continue;
      }
      if (c.h) continue;
      els++;
      if (!FOLD_TAGS.has(c.t)) continue;
      const cls = c.a?.class ? c.a.class.trim().split(/\s+/)[0] : '';
      const s = c.t + '.' + cls;
      counts.set(s, (counts.get(s) ?? 0) + 1);
    }
    if (els < 3) return null;
    let best = '';
    let bestN = 0;
    for (const [s, k] of counts) if (k > bestN) [best, bestN] = [s, k];
    if (bestN < 3 || bestN < els * 0.6) return null;
    const out = new Set<LNode>();
    let wordy = 0;
    let slight = 0;
    let big = 0;
    let priced = 0;
    for (const c of kids) {
      if (c.t === '#text' || c.h || !FOLD_TAGS.has(c.t)) continue;
      const cls = c.a?.class ? c.a.class.trim().split(/\s+/)[0] : '';
      if (c.t + '.' + cls !== best) continue;
      const w = wc(c);
      if (w > 90 || hasTag(c, NESTED)) {
        // a shop's cards run longer (a feature list, shipping terms): still one line each when they are priced items
        if (w > 320 || hasTag(c, TR)) return null;
        big++;
      }
      if (PRICED.test(plainText(c)) && hasTag(c, CARD_LINKS)) priced++;
      if (c.t === 'a' && !isBlockish(c)) return null; // plain inline links are a menu, not cards
      if (w > 0) wordy++;
      if (w <= 4) slight++;
      out.add(c);
    }
    if (big && priced < out.size * 0.7) return null;
    // children of a few words each are a menu or a tag list: let them flow and merge instead
    if (slight >= out.size * 0.8) return null;
    return wordy >= 3 ? out : null;
  };

  function walkChildren(n: LNode) {
    const kids = n.c;
    if (!kids) return;
    if (!flat && !inLabel && BLOCK.has(n.t) && n.t !== 'ul' && n.t !== 'ol' && n.t !== 'tr' && n.t !== 'tbody' && n.t !== 'table') {
      const plan = foldPlan(n);
      if (plan) {
        const g = ++groupSeq;
        for (const c of kids) {
          if (plan.has(c)) {
            flush();
            const sRegion = region;
            const cr = c.a ? hintRegion(c, c.a) : undefined;
            if (cr) region = cr;
            const i = capture(() => (c.t === 'a' ? walk(c) : walkChildren(c)), ' | ');
            if (i.length) emit('row', i, { g });
            region = sRegion;
          } else walk(c);
        }
        return;
      }
    }
    for (const c of kids) {
      if (n.q && c.t === '#text' && !mute && /\S/.test(c.x ?? '')) dim = n.q === 4 ? dim || 3 : n.q === 1 && dim !== 2 ? 1 : 2;
      walk(c);
    }
  }

  const hintRegion = (n: LNode, a: Record<string, string>): Region | undefined => {
    const idc = (a.id ?? '') + ' ' + (a.class ?? '');
    if (idc.length < 2) return undefined;
    if (COOKIE_HINT.test(idc) && wc(n) < 260 && wc(n) > 3 && !holdsPage(n)) return 'cookie';
    if (!live && a.class && !OPENED.test(a.class)) {
      if (COLLAPSED_MENU.test(a.class)) return 'nav';
      if (COLLAPSED_PANEL.test(a.class) && n.t !== 'body') return 'aside';
    }
    if (!live && (n.t === 'ul' || n.t === 'div') && n.c && n.c.length > 6 && languageList(n)) return 'footer';
    if (a.class && ALERT_CLASS.test(a.class) && wc(n) <= 80 && wc(n) > 0) return 'dialog';
    if (n.t === 'div' || n.t === 'section' || n.t === 'ul' || n.t === 'td' || n.t === 'table' || n.t === 'span') {
      for (const [re, r] of REGION_HINT) if (re.test(idc)) return r;
    }
    return undefined;
  };

  /**
   * The page itself, not a banner on it: sites mark the body or the wrapper of everything with the state of their cookie
   * notice ("enable-cookie-control", "cookie-bar-open"), and on a short page that would hide all there is.
   */
  const holdsPage = (n: LNode): boolean => n.t === 'body' || n.t === 'html' || n.t === 'main' || hasTag(n, PAGE_PARTS) || !!findDesc(n, (x) => x.a?.role === 'main' || x.a?.role === 'navigation' || x.a?.role === 'search');

  /** A list of links to translations of this page. */
  const languageList = (n: LNode): boolean => {
    let hits = 0;
    let seen = 0;
    const scan = (x: LNode, depth: number) => {
      if (seen > 40 || depth > 3 || !x.c) return;
      for (const c of x.c) {
        if (c.t === 'a') {
          seen++;
          if (c.a?.hreflang) hits++;
        } else if (c.t !== '#text') scan(c, depth + 1);
      }
    };
    scan(n, 0);
    return hits >= 5 && hits >= seen * 0.7;
  };

  const landmark = (n: LNode, a: Record<string, string>): Region | undefined => {
    const tag = n.t;
    const role = a.role;
    if (tag === 'nav' || role === 'navigation') return 'nav';
    if (tag === 'aside' || role === 'complementary') return 'aside';
    if (tag === 'main' || role === 'main') return 'main';
    if (role === 'dialog' || role === 'alertdialog' || role === 'alert' || role === 'status') return wc(n) ? 'dialog' : undefined;
    if (tag === 'dialog') return 'dialog';
    if ((tag === 'header' || role === 'banner') && sectionDepth === 0) return 'header';
    if ((tag === 'footer' || role === 'contentinfo') && sectionDepth === 0) return 'footer';
    return hintRegion(n, a);
  };

  function walk(n: LNode) {
    if (n.t === '#text') {
      const inElement = gap;
      pushText((n.x ?? '').replace(WS, ' '));
      if (!inElement) gap = false;
      return;
    }
    walkEl(n);
    gap = n.t !== 'sub' && n.t !== 'sup';
  }

  function walkEl(n: LNode) {
    if (n.h) {
      const w = wc0(n);
      if (w) {
        hiddenChars += w;
        if (w >= 12) hiddenRuns++;
      }
      if (form >= 0 && !live) collectHiddenFields(n);
      return;
    }
    const tag = n.t;
    if (SKIP.has(tag)) return;
    const a = n.a ?? EMPTY;
    if (n.sr && !inLabel) return; // screen-reader-only text is a label, never content
    if (tag === 'dialog' && !live && !('open' in a)) return;

    // landmarks and region hints
    if (!flat && !inLabel) {
      const r = landmark(n, a);
      if (r && r !== region && region !== 'dialog' && region !== 'cookie') {
        flush();
        const sRegion = region;
        const sDepth = sectionDepth;
        region = r;
        if (r === 'main') sectionDepth++;
        handle(n, tag, a);
        flush();
        region = sRegion;
        sectionDepth = sDepth;
        return;
      }
    }
    handle(n, tag, a);
  }

  /** Text length of a hidden subtree (the live extractor replaces it with a whitespace marker). */
  const wc0 = (n: LNode): number => {
    if (n.t === '#text') return (n.x ?? '').length;
    let s = 0;
    if (n.c) for (const c of n.c) s += c.t === '#text' ? (c.x ?? '').trim().length || (c.x ?? '').length : wc0(c);
    return s;
  };

  function handle(n: LNode, tag: string, a: Record<string, string>) {
    // <div role="heading" aria-level="1">: a heading by ARIA is a heading (level 2 when none is given)
    if (a.role === 'heading' && !/^h[1-6]$/.test(tag) && !flat) {
      const lv = Math.min(6, Math.max(1, Math.round(Number(a['aria-level'])) || 2));
      boundary();
      walkChildren(n);
      return flush('h', { lv });
    }
    // a heading that folds its section, a picture or a card that opens something: its handler is on an element that is no
    // control by its tag
    if (live && n.p && n.n !== undefined && !inLabel && PRESSED.has(tag) && !containsInteractive(n)) {
      const card = wc(n) > 40 ? cardOf(n) : undefined;
      const l = card?.l ?? (wc(n) <= 40 ? (tag === 'img' ? clip(squash(a.alt ?? '')) : labelOf(n, a)) : '');
      if (l) {
        const h = /^h([1-6])$/.exec(tag);
        if (tag !== 'img') boundary();
        pushAct(withTid(mkClick(n, a, l, 'click'), a));
        if (card) pushText(' | ' + card.rest);
        if (h && !flat) return flush('h', { lv: Number(h[1]) });
        if (tag !== 'img') boundary();
        return;
      }
    }
    switch (tag) {
      case 'a':
        return doLink(n, a);
      case 'button':
        return doButton(n, a, false);
      case 'input':
        return doInput(n, a);
      case 'select':
        return doSelect(n, a);
      case 'textarea':
        return doTextarea(n, a);
      case 'label':
        return doLabel(n, a);
      case 'img': {
        const alt = squash(a.alt ?? '');
        if (inLabel) {
          if (!labelAlt) labelAlt = alt;
          return;
        }
        if (alt.length >= 4 && !flat) pushText(' (image: ' + clip(alt, 100) + ') ');
        return;
      }
      case 'svg': {
        if (inLabel && !labelAlt && n.c) labelAlt = squash(plainText(n));
        // a widget drawn in SVG (a slider's rail and thumb): its controls are read like any other's
        if (!inLabel && n.c?.some((c) => c.t !== '#text')) walkChildren(n);
        return;
      }
      case 'br':
        return pushText(' ');
      case 'hr':
        return boundary();
      case 'ul':
      case 'ol':
      case 'menu':
        return doList(n, a);
      case 'li':
        // an <li> outside a list
        boundary();
        walkChildren(n);
        return boundary();
      case 'table':
        return doTable(n);
      case 'thead': {
        if (tableG) tableG.head = true;
        walkChildren(n);
        if (tableG) {
          tableG.head = false;
          tableG.carry.clear(); // a cell reaches no further than its row group
        }
        return;
      }
      case 'tr':
        return doRow(n);
      case 'form':
        return doForm(n, a);
      case 'pre':
        return doPre(n);
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6': {
        boundary();
        walkChildren(n);
        if (flat) boundary();
        else flush('h', { lv: Math.min(6, Math.max(1, Math.round(Number(a['aria-level'])) || tag.charCodeAt(1) - 48)) });
        return;
      }
      case 'blockquote': {
        boundary();
        quote++;
        walkChildren(n);
        boundary();
        quote--;
        return;
      }
      case 'dt': {
        holdOnce = false;
        boundary();
        walkChildren(n);
        if (bufHas) {
          if (!/[:\uff1a]\s*$/.test(inlineToText(buf))) pushText(': ');
          else pushText(' ');
          holdOnce = true;
        }
        return;
      }
      case 'dd': {
        walkChildren(n);
        holdOnce = false;
        return boundary();
      }
      case 'article':
      case 'section': {
        boundary();
        sectionDepth++;
        walkChildren(n);
        sectionDepth--;
        return boundary();
      }
      case 'iframe':
      case 'frame': {
        if (n.c && n.c.length) {
          boundary();
          walkChildren(n);
          return boundary();
        }
        const src = a.src ? resolveUrl(a.src, base) : undefined;
        if (src && /^https?:/.test(src) && (a.title || sameSite(src, pageUrl))) {
          boundary();
          pushAct(linkAct('frame: ' + clip(squash(a.title ?? '') || nameFromHref(src), 60), src));
          boundary();
        }
        return;
      }
      case 'canvas':
      case 'video':
      case 'audio':
        return;
      case 'details': {
        const was = detailsOpen;
        detailsOpen = 'open' in a;
        boundary();
        walkChildren(n);
        boundary();
        detailsOpen = was;
        return;
      }
      case 'summary': {
        boundary();
        // in a browser what it folds away is not shown, so it is the control that shows it (plain HTTP reads both)
        const l = live && n.n !== undefined && !inLabel && !containsInteractive(n) && wc(n) <= 40 ? labelOf(n, a) : '';
        if (l) {
          const act = mkClick(n, a, l, 'click');
          if (detailsOpen) act.on = true;
          pushAct(withTid(act, a));
          const h = findDesc(n, (x) => /^h[1-6]$/.test(x.t));
          if (h && !flat) return flush('h', { lv: Number(h.t[1]) });
        } else walkChildren(n);
        return boundary();
      }
      case 'noscript':
        if (live) return;
        return walkChildren(n);
    }

    // a slider or stepper made of divs: a field, with the value it stands at
    if ((a.role === 'slider' || a.role === 'spinbutton') && !containsControl(n)) {
      const l = controlLabel(a, a.role);
      const act: Act = { f: uniq('J' + hash(a.role + '\n' + l + '\n' + region)), k: 'input', l, js: true };
      if (a.role === 'slider') act.type = 'slider';
      const v = squash(a['aria-valuetext'] ?? a['aria-valuenow'] ?? '');
      if (v && v !== 'Empty') act.val = clip(v, 60);
      if (a['aria-disabled'] === 'true') act.dis = true;
      if (n.n !== undefined) act.n = n.n;
      return void pushAct(withTid(act, a));
    }
    // a gauge says its figure to assistive technology only
    if ((a.role === 'progressbar' || a.role === 'meter' || tag === 'progress' || tag === 'meter') && !inLabel && !wc(n)) {
      const v = squash(a['aria-valuetext'] ?? a['aria-valuenow'] ?? a.value ?? '');
      const max = a['aria-valuemax'] ?? a.max;
      if (v) pushText(` ${squash(a['aria-label'] ?? '')} ${v}${max && !/%|\D{3}/.test(v) ? (max === '100' ? '%' : '/' + max) : ''} `);
      return;
    }
    // a picture made of glyphs (stars drawn in spans): its name is all it says
    if (a.role === 'img' && a['aria-label'] && !wc(n)) {
      const alt = squash(a['aria-label']);
      if (inLabel) labelAlt ||= alt;
      else if (/\d/.test(alt)) pushText(' ' + clip(alt) + ' ');
      else if (alt.length >= 4 && !flat) pushText(' (image: ' + clip(alt, 100) + ') ');
      return;
    }

    // non-native clickables
    const role = a.role;
    if ((role && CLICK_ROLES.has(role)) || a.onclick !== undefined || n.p || a.contenteditable === 'true' || a.contenteditable === '') {
      if (role === 'textbox' || role === 'searchbox' || a.contenteditable === 'true' || a.contenteditable === '') {
        if (!containsInteractive(n)) {
          const l = controlLabel(a, 'text');
          const act: Act = { f: uniq('J' + hash('textarea\n' + l + '\n' + region)), k: 'textarea', l, js: true };
          const v = squash(plainText(n));
          if (v) act.val = clip(v, 60);
          if (n.n !== undefined) act.n = n.n;
          return void pushAct(withTid(act, a));
        }
      } else if (!containsInteractive(n) && wc(n) <= 40) {
        // a jsaction / aria-label + tabindex element is named by its aria-label ("1 stars, 112 reviews"), not by the bare "1" it shows
        const card = a['aria-label'] || TOGGLES[role ?? ''] ? undefined : cardOf(n);
        const l = card ? card.l : (a.jsaction !== undefined || (!role && a.tabindex !== undefined)) && a['aria-label'] ? clip(squash(a['aria-label'])) : clip(named(n, a, labelOf(n, a)));
        if (l) {
          const k: Act['k'] = TOGGLES[role ?? ''] ?? (role === 'button' ? 'button' : 'click');
          if (BLOCK.has(tag)) boundary();
          pushAct(withTid(mkClick(n, a, l, k), a));
          if (card) pushText(' | ' + card.rest);
          else if (l === squash(a['aria-label'] ?? '')) {
            // named "Exchange rates" and showing "USD 5.64": what it shows is read as well
            const shows = squash(plainText(n));
            const said = l.toLowerCase();
            if (shows && !shows.toLowerCase().split(' ').every((w) => said.includes(w))) pushText(' ' + shows);
          }
          if (BLOCK.has(tag)) boundary();
          return;
        }
      } else if (live && n.p && n.n !== undefined && wc(n) <= 200 && !containsInteractive(n)) {
        // a clickable box around a whole card: its heading names it, the rest is read as the text it is
        const card = cardOf(n);
        if (card) {
          boundary();
          pushAct(withTid(mkClick(n, a, card.l, 'click'), a));
          pushText(' | ' + card.rest);
          return boundary();
        }
      }
    }

    if (BLOCK.has(tag) || (tag.includes('-') && isBlockish(n))) {
      boundary();
      walkChildren(n);
      boundary();
      return;
    }
    walkChildren(n);
  }

  const isBlockish = (n: LNode): boolean => {
    if (!n.c) return false;
    let els = 0;
    for (const c of n.c) {
      if (c.t === '#text') continue;
      els++;
      if (BLOCK.has(c.t)) return true;
    }
    return els >= 3;
  };

  walk(doc.root);
  flush();

  // ── post-processing ──
  const out = postProcess(blocks);
  let wordCount = 0;
  for (const b of out) {
    if (live) dropEchoedHints(b);
    b.hx = blockHash(b);
    if (b.r === 'main' || b.r === 'other' || b.r === 'dialog') wordCount += words(blockText(b));
  }

  if (hiddenRuns) notes.push(`${hiddenRuns} hidden text ${hiddenRuns === 1 ? 'block' : 'blocks'} not shown`);
  if (hasCanvas) notes.push('page draws on a canvas: its content is not in the text view');
  if (blocks.length >= maxBlocks) notes.push(TRUNCATED);
  for (const f of forms) {
    try {
      if (new URL(f.action).origin !== new URL(pageUrl).origin && f.method === 'POST') {
        notes.push(`a form here posts to another site: ${new URL(f.action).origin}`);
        break;
      }
    } catch {}
  }

  const page: Page = {
    url: pageUrl,
    status: o.status ?? 200,
    title: squash(meta.title),
    tier: o.tier,
    kind: 'html',
    method: o.method ?? 'GET',
    blocks: out,
    forms,
    notes,
    stats: { bytes: o.bytes ?? 0, ms: o.ms ?? 0, hidden: hiddenChars, scripts: meta.scripts, words: wordCount, acts: actCount, ...(meta.jsBytes ? { js: meta.jsBytes } : {}) },
  };
  const search = meta.json.length ? actionTemplate(meta.json, pageUrl) : undefined;
  if (meta.description || meta.lang || meta.links.length || search) page.meta = { description: meta.description, lang: meta.lang, links: meta.links, ...(search ? { search } : {}) };
  if (!live) page.shell = looksLikeShell(doc, wordCount, actCount) || asksForScripts(out, meta.scripts, wordCount);
  return page;
}

function sameSite(a: string, b: string): boolean {
  try {
    return new URL(a).host === new URL(b).host;
  } catch {
    return false;
  }
}

const ASKS_FOR_JS = /\b(?:please |you (?:need|must|have) to )?(?:enable|activate|turn on|allow) javascript\b|\bjavascript (?:is |must be )?(?:required|disabled|turned off|not enabled)\b|\brequires javascript\b/i;

/** A short page whose visible content tells the reader to enable JavaScript (search pages, widgets). */
function asksForScripts(blocks: Block[], scripts: number, wordCount: number): boolean {
  if (!scripts || wordCount >= 300) return false;
  return blocks.some((b) => (b.r === 'main' || b.r === 'other' || b.r === 'dialog') && ASKS_FOR_JS.test(blockText(b)));
}

const GENERIC_CLASS = /^(?:btn|button|icon|icons?-?btn|btn-?icon|icon-?button|small|sm|lg|xs|primary|secondary|tertiary|ghost|outline|flat|round(?:ed)?|circle|active|inline|block|flex|grid|d-\w+|p[xy]?-\d|m[xy]?-\d|text-\w+|bg-\w+|svg|fa|fas|far|fab|material-icons|js-.*|is-.*|has-.*|[a-z]{1,2}\d*|.*[A-Z0-9]{4,}.*)$/;

/** A name for an icon-only control from what its markup says: <title>, sprite id, data-icon, meaningful classes. */
/** A class a CSS-in-JS build made up ("kJhfsn", "ccoxQn"): mixed case with next to no vowels, and no word in it. */
const hashed = (c: string): boolean => /^[A-Za-z]{5,8}$/.test(c) && /[a-z][A-Z]|[A-Z]{2}/.test(c) && (c.match(/[aeiouy]/gi)?.length ?? 0) <= 1 && !/btn|nav|prev|next|txt|img|svg|menu|plus|star/i.test(c);

function iconHint(n: LNode, a: Record<string, string>): string {
  const pick: string[] = [];
  const fromClasses = (c: string | undefined) => {
    for (const t of (c ?? '').split(/\s+/)) {
      const w = t.replace(/^(?:fa|icon|ico|bi|mdi|glyphicon|ti|ri|lucide|feather)-/, '').replace(/[-_]+/g, ' ').trim();
      if (w && !hashed(t) && !(/\d/.test(t) && t.length > 4) && !GENERIC_CLASS.test(t) && !GENERIC_CLASS.test(w) && w.length <= 24 && !pick.includes(w)) pick.push(w);
    }
  };
  for (const k of ['data-icon', 'data-action', 'data-testid', 'data-test', 'name', 'id']) {
    const v = a[k];
    if (v && v.length <= 32 && !/\d{3,}/.test(v)) pick.push(v.replace(/[-_]+/g, ' '));
  }
  (function scan(x: LNode, depth: number) {
    if (depth > 4 || pick.length > 2) return;
    if (x.t === 'title' && x.c) pick.unshift(x.c.map((c) => c.x ?? '').join('').trim());
    const href = x.a?.href ?? x.a?.['xlink:href'];
    if (x.t === 'use' && href?.includes('#')) pick.unshift(href.split('#').pop()!.replace(/^(?:icon|i)[-_]/, '').replace(/[-_]+/g, ' '));
    if (x.t === 'i' || x.t === 'span' || x.t === 'svg') fromClasses(x.a?.class);
    if (x.c) for (const c of x.c) scan(c, depth + 1);
  })(n, 0);
  fromClasses(a.class);
  return squash(pick.filter(Boolean).slice(0, 2).join(' ')).slice(0, 40);
}

const VOLATILE_FIELD = /csrf|xsrf|token|nonce|authenticity|session|timestamp|^_|captcha|state$/i;

function looksLikeShell(doc: Doc, wordCount: number, actCount: number): boolean {
  const meta = doc.meta;
  if (!meta.scripts) return false;
  if (wordCount >= 120) return false;
  if (/enable javascript|requires javascript|javascript is (?:required|disabled|not enabled)|turn on javascript|need to enable js|without javascript/i.test(meta.noscript) && wordCount < 80) return true;
  // an empty framework mount point
  let mount = false;
  (function scan(n: LNode, depth: number) {
    if (mount || n.t === '#text' || depth > 8) return;
    if (n.a?.id && MOUNT_ID.test(n.a.id)) {
      let w = 0;
      (function count(x: LNode) {
        if (x.t === '#text') w += words(x.x ?? '');
        else if (!x.h && x.c) for (const c of x.c) count(c);
      })(n);
      if (w < 8) mount = true;
      return;
    }
    if (n.c) for (const c of n.c) scan(c, depth + 1);
  })(doc.root, 0);
  if (mount) return true;
  return wordCount < 25 && actCount < 8;
}

const hintWords = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * A live engine names same-named controls by the first few words of their row, cut at 32 characters
 * ("upvote (1. Rust in producti)", "hide (90 points by ann 1)"). When the control's own line holds those words in
 * that order, the hint is a copy of the line next to it: drop it. Kept when the line does not say it, when it is
 * all the line says word for word ("[Remove (USB hub $12)]" reads as a name), or when another control of that
 * name shares the line.
 */
function dropEchoedHints(b: Block) {
  for (const x of b.i) {
    if (typeof x === 'string' || !x.h) continue;
    const hw = hintWords(x.h);
    if (hw.length < 2) continue;
    const name = x.l.toLowerCase();
    let rest = '';
    let twin = false;
    for (const y of b.i) {
      if (y === x) continue;
      if (typeof y === 'string') rest += ' ' + y;
      else {
        if (y.l.toLowerCase() === name) twin = true;
        rest += ' ' + actText(y);
      }
    }
    if (twin) continue;
    // compared without the spaces: the engine reads text as the DOM joins it ("DocsAPICLI" for three nav
    // links), and a hint cut at a length ends in part of a word; both are still a run of the line's letters
    const rw = hintWords(rest);
    const hj = hw.join('');
    const rj = rw.join('');
    if (hj.length < 6 || !rj.includes(hj)) continue;
    // all the line says, word for word: a clean name, kept ([Remove (USB hub $12)])
    if (rj === hj && rw.join(' ') === hw.join(' ')) continue;
    delete x.h;
  }
}

/**
 * A code editor draws each line of its text as a block of its own, and its line numbers as well. Five numbers 1, 2,
 * 3 … that are lines of their own are dropped, and one-line code blocks in a row are one piece of code.
 */
function joinCode(blocks: Block[]): Block[] {
  const num = (b: Block | undefined) => (b && b.k === 'p' && b.i.length === 1 && typeof b.i[0] === 'string' && /^\d+$/.test(b.i[0]) ? Number(b.i[0]) : NaN);
  const line = (b: Block | undefined) => !!b && b.k === 'pre' && !(b.i[0] as string).includes('\n');
  const out: Block[] = [];
  for (let i = 0; i < blocks.length; i++) {
    let j = i;
    if (num(blocks[i]) === 1) {
      while (num(blocks[j]) === j - i + 1) j++;
      if (j - i >= 5) {
        i = j - 1;
        continue;
      }
    }
    // with a number in front of each line, or without
    const step = num(blocks[i]) === 1 && line(blocks[i + 1]) ? 2 : line(blocks[i]) ? 1 : 0;
    const code: string[] = [];
    for (j = i; step && line(blocks[j + step - 1]) && (step === 1 || num(blocks[j]) === code.length + 1); j += step) code.push(blocks[j + step - 1].i[0] as string);
    if (code.length >= 3) {
      out.push({ ...blocks[i + step - 1], i: [code.join('\n')] });
      i = j - 1;
    } else out.push(blocks[i]);
  }
  return out;
}

function postProcess(blocks: Block[]): Block[] {
  const out: Block[] = [];
  const tiny = (b: Block): boolean => {
    if (b.k !== 'p' || b.g !== undefined) return false;
    let w = 0;
    let acts = 0;
    for (const x of b.i) {
      if (typeof x === 'string') w += PUNCT_ONLY.test(x) ? 0 : words(x);
      else acts++;
    }
    return acts >= 1 && acts <= 3 && w <= 2;
  };
  let run = 0; // number of blocks merged into the last output block
  const alone = new Set<string>();
  for (const b of joinCode(blocks)) {
    // the copies a carousel makes of its slides, to go round: a line that is only a link it already gave says nothing new
    if (b.k === 'p' && b.g === undefined && b.i.length === 1 && typeof b.i[0] !== 'string' && b.i[0].k === 'link' && b.i[0].l.length >= 20) {
      if (alone.has(b.r + b.i[0].f)) continue;
      alone.add(b.r + b.i[0].f);
    }
    // drop lines that are only separators
    if (b.i.every((x) => typeof x === 'string' && PUNCT_ONLY.test(x))) continue;
    dedupeLinks(b);
    const prev = out[out.length - 1];
    if (prev && run > 0 && run < 12 && tiny(b) && prev.r === b.r && prev.fm === b.fm && prev.k === 'p' && prev.g === undefined) {
      prev.i.push(' ', ...b.i);
      if (b.dim && prev.dim !== 2) prev.dim = b.dim;
      dedupeLinks(prev);
      run++;
      continue;
    }
    out.push(b);
    run = tiny(b) ? 1 : 0;
  }
  return out;
}

/** Compare each repeated link with the earliest surviving name for that address on this line. */
function dedupeLinks(b: Block) {
  let seen: Map<string, { positions: number[]; head: number; linked: boolean }> | undefined;
  let hasLink = false;
  for (let i = 0; i < b.i.length; i++) {
    const x = b.i[i];
    if (typeof x === 'string' || !x.href) continue;
    // A submit button can have the same destination. It can be the first name, but only links trigger deduplication.
    const link = x.k === 'link';
    hasLink ||= link;
    seen ??= new Map();
    const entry = seen.get(x.href);
    if (!entry) {
      seen.set(x.href, { positions: [i], head: 0, linked: link });
      continue;
    }
    if (link && entry.linked) {
      const at = entry.positions[entry.head];
      const first = b.i[at] as Act;
      const fa = first.l.toLowerCase().replace(/[.\u2026\s]+$/, '');
      const xa = x.l.toLowerCase().replace(/[.\u2026\s]+$/, '');
      if (fa.includes(xa)) {
        b.i[i] = '';
        continue;
      }
      if (xa.includes(fa)) {
        b.i[at] = '';
        // A distinct name between the two links now wins the next comparison.
        entry.head++;
      }
    }
    entry.positions.push(i);
    entry.linked ||= link;
  }
  if (hasLink) {
    // tidy the holes left by removed duplicates
    const cleaned: Inline[] = [];
    for (const x of b.i) {
      if (x === '') continue;
      const last = cleaned[cleaned.length - 1];
      if (typeof x === 'string' && typeof last === 'string') cleaned[cleaned.length - 1] = (last + x).replace(/\s+/g, ' ').replace(/ \|(?: \|)+ /g, ' | ');
      else cleaned.push(x);
    }
    // a separator left dangling at either end of the line
    if (typeof cleaned[0] === 'string') cleaned[0] = (cleaned[0] as string).replace(/^\s*\|\s*/, '');
    const li = cleaned.length - 1;
    if (li >= 0 && typeof cleaned[li] === 'string') cleaned[li] = (cleaned[li] as string).replace(/\s*\|\s*$/, '');
    b.i = cleaned.filter((y) => y !== '');
  }
}
