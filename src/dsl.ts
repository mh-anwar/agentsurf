// The program language. A program is a few steps; each step is a verb with arguments:
//
//     open('shop.example/x'); fill('Search', 'usb hub'); submit(); find('price')
//
// It is parsed, never evaluated: there is nothing to sandbox, the same program runs on every
// engine, and a program is plain data that can be stored and replayed.
//
// The parser is deliberately forgiving, because the cheapest failure is the one that does not
// happen. It accepts call syntax or shell syntax, any quote style, `await`, `page.` prefixes,
// Playwright spellings (goto, getByRole(...).click(), locator('text=…')), and named arguments.

import { AwError } from './types.ts';

export type Arg = string | number | boolean;

export interface Step {
  verb: string;
  args: Arg[];
  opts: Record<string, Arg>;
  /** JSON source is exact. Never try to repair its escapes. */
  jsonSource?: boolean;
  /** the step as written, for error messages */
  src: string;
}

const ALIAS: Record<string, string> = {
  goto: 'open', navigate: 'open', visit: 'open', go: 'open', load: 'open', get: 'open', browse: 'open', nav: 'open',
  type: 'fill', enter: 'fill', input: 'fill', set: 'fill', write: 'fill', settext: 'fill', presssequentially: 'fill', setvalue: 'fill',
  tap: 'click', press_button: 'click', clickon: 'click', follow: 'click',
  choose: 'select', pick: 'select', selectoption: 'select', option: 'select',
  tick: 'check', setchecked: 'check', untick: 'uncheck',
  grep: 'find', locate: 'find', lookup: 'find', query: 'find', findtext: 'find',
  text: 'read', content: 'read', gettext: 'read', innertext: 'read', textcontent: 'read', more: 'read', next: 'read',
  snapshot: 'view', observe: 'view', page: 'view', show: 'view', state: 'view', fresh: 'view', ariasnapshot: 'view',
  screenshot: 'shot', capture: 'shot',
  key: 'press', keypress: 'press', keyboard: 'press', hit: 'press',
  sleep: 'wait', pause: 'wait', waitfor: 'wait', waitfortimeout: 'wait', waitforselector: 'wait', waitfortext: 'wait', waitforloadstate: 'wait', waitforurl: 'wait',
  assert: 'expect', should: 'expect', verify: 'expect', tohavetext: 'expect', tobevisible: 'expect', tocontaintext: 'expect',
  goback: 'back', go_back: 'back', previous: 'back',
  refresh: 'reload',
  google: 'search', websearch: 'search', web_search: 'search',
  urls: 'links', hrefs: 'links',
  pictures: 'images', photos: 'images', listimages: 'images', getimages: 'images', imgs: 'images', savefile: 'download', downloadfile: 'download', downloads: 'download', saveimages: 'download',
  headings: 'outline', toc: 'outline',
  geturl: 'url', currenturl: 'url', getcurrenturl: 'url', pageurl: 'url', address: 'url', location: 'url', title: 'url', gettitle: 'url', pagetitle: 'url',
  gethtml: 'html', innerhtml: 'html', outerhtml: 'html', pagesource: 'html', source: 'html', markup: 'html',
  scrollto: 'scroll', scrollintoview: 'scroll',
  use: 'engine', tier: 'engine',
  setinputfiles: 'upload', attach: 'upload',
  eval: 'js', evaluate: 'js', evaluatescript: 'js', runjs: 'js', executescript: 'js', runcode: 'js', javascript: 'js', script: 'js',
  consolelogs: 'console', consolemessages: 'console', listconsolemessages: 'console', logs: 'console', consoleerrors: 'console',
  requests: 'network', networkrequests: 'network', listnetworkrequests: 'network', har: 'network',
  handledialog: 'dialog', acceptdialog: 'dialog', dialogs: 'dialog',
  resize: 'emulate', viewport: 'emulate', setviewportsize: 'emulate', setviewport: 'emulate', device: 'emulate', resizepage: 'emulate', geolocation: 'emulate', setgeolocation: 'emulate', timezone: 'emulate', locale: 'emulate', emulatemedia: 'emulate', setdevice: 'emulate',
  forward: 'forward', goforward: 'forward', go_forward: 'forward',
  archive: 'archived', wayback: 'archived', archivedcopy: 'archived', cachedcopy: 'archived',
  dragto: 'drag', draganddrop: 'drag', dragndrop: 'drag',
  dblclick: 'click', doubleclick: 'click', rightclick: 'click', contextclick: 'click', contextmenu: 'click',
  pdf: 'shot', savepdf: 'shot', screencast: 'shot',
  takeover: 'handoff', askuser: 'handoff', askhuman: 'handoff', human: 'handoff', handover: 'handoff',
  reportbug: 'bug', bugreport: 'bug',
  performance: 'perf', vitals: 'perf', webvitals: 'perf', web_vitals: 'perf', metrics: 'perf',
  a11y: 'audit', accessibility: 'audit', axe: 'audit', horizontaloverflow: 'overflow', startrecording: 'record', screenrecord: 'record', man: 'help', docs: 'help', usage: 'help', verbs: 'help', commands: 'help',
  listtabs: 'tabs', tablist: 'tabs', pages: 'tabs', listpages: 'tabs', switchtab: 'tab', selecttab: 'tab', selectpage: 'tab', switchto: 'tab', newpage: 'newtab', opentab: 'newtab', createtab: 'newtab',
  mock: 'route', mockroute: 'route', unroute: 'route', intercept: 'route', routefromhar: 'route', mockrequest: 'route', blockrequest: 'route', listroutes: 'routes',
  setextrahttpheaders: 'headers', sethttpheaders: 'headers', extraheaders: 'headers', setheaders: 'headers', requestheaders: 'headers',
  sethttpcredentials: 'auth', httpcredentials: 'auth', basicauth: 'auth', setcredentials: 'auth', httpauth: 'auth',
  addinitscript: 'init', initscript: 'init', evaluateonnewdocument: 'init',
  dropfile: 'drop', dropfiles: 'drop',
  storagestate: 'profile', loadstate: 'profile', usestate: 'profile', usesession: 'profile', signin_as: 'profile', signinas: 'profile', loginas: 'profile',
};

export const VERBS = new Set([
  'open', 'back', 'reload', 'search',
  'view', 'read', 'find', 'links', 'outline', 'shot', 'url', 'html',
  'click', 'fill', 'select', 'check', 'uncheck', 'submit', 'press', 'hover', 'scroll', 'upload', 'wait',
  'expect', 'engine', 'confirm', 'js', 'console', 'network', 'dialog', 'emulate', 'forward', 'drag',
  'extract', 'each', 'fork', 'watch', 'cookies', 'profile', 'login', 'agent', 'signin', 'tab', 'tabs', 'newtab', 'bug', 'help', 'handoff',
  'route', 'routes', 'headers', 'auth', 'init', 'drop', 'tools', 'call', 'within', 'peek', 'rehearse', 'archived',
]);

/** Playwright locator builders: the string they carry is the target. */
const LOCATORS = new Set(['getbytext', 'getbyrole', 'getbylabel', 'getbyplaceholder', 'getbytitle', 'getbyalttext', 'getbytestid', 'locator', 'first', 'last', 'nth', 'filter', 'text', 'role', 'label', '$', 'queryselector', 'frame', 'framelocator']);
const NOISE_PREFIX = new Set(['page', 'browser', 'web', 'tab', 'this', 'context', 'window', 'document', 'agent', 'keyboard', 'mouse']);

// ───────────────────────────── tokenizer ─────────────────────────────

type Tok =
  | { t: 'str'; v: string }
  | { t: 'num'; v: number; raw: string }
  | { t: 'word'; v: string }
  | { t: 'p'; v: string }; // punctuation: ( ) { } [ ] , . = :

/** What may follow a closing quote: a space, or punctuation that ends or separates a value. */
const AFTER_QUOTE = ' \t\r\n,)]}.;:=|';

/**
 * The ' at `j`, inside a '…' value, is an apostrophe and not the closing quote: a letter follows it at once ('men's shoes'),
 * which nothing may after a closing quote; or, within a call, it ends a plural and more words follow before the real
 * closing quote ('runners' shoes').
 */
function apostrophe(src: string, j: number, inCall: boolean): boolean {
  if (src[j] !== "'" || !/[\p{L}\p{N}]/u.test(src[j - 1] ?? '')) return false;
  if (/\p{L}/u.test(src[j + 1] ?? '')) return src.indexOf("'", j + 1) > 0;
  const rest = src.slice(j + 1, j + 400);
  return inCall && /s/i.test(src[j - 1]) && /^ +[\p{L}\p{N}]/u.test(rest) && !/^ +\w+\s*[=:(]/.test(rest) && /^[^'",;()]*'\s*[,)]/.test(rest);
}

/**
 * `problems` collects quote mistakes (a quote never closed, text glued to a closing quote: 'O'Brien'); a caller that
 * reads the step as arguments reports them, one that keeps the text as code (js) ignores them.
 */
function tokenize(src: string, problems: string[] = []): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
      i++;
      continue;
    }
    if (c === '"' || c === "'" || c === '`' || c === '“' || c === '‘') {
      const close = c === '“' ? '”' : c === '‘' ? '’' : c;
      let j = i + 1;
      let s = '';
      const inCall = toks.some((t) => t.t === 'p' && t.v === '(');
      while (j < n && (src[j] !== close || (c === "'" && apostrophe(src, j, inCall)))) {
        if (src[j] === '\\' && j + 1 < n) {
          const e = src[j + 1];
          // \n, \t, an escaped quote or backslash; any other escape keeps its backslash, so name='/^\d+ items$/' is a pattern
          s += e === 'n' ? '\n' : e === 't' ? '\t' : e === '\\' || e === close || e === "'" || e === '"' || e === '`' ? e : '\\' + e;
          j += 2;
        } else s += src[j++];
      }
      if (j >= n) problems.push(`the quote ${c} at character ${i + 1} is never closed`);
      else if (j + 1 < n && !AFTER_QUOTE.includes(src[j + 1])) problems.push(`the quote closing at character ${j + 1} is followed by ${JSON.stringify(src[j + 1])}: a quote inside a value ends it`);
      toks.push({ t: 'str', v: s });
      i = j + 1;
      continue;
    }
    if ('(){}[],=:'.includes(c)) {
      // "=>" and "==" are not ours; treat "=" and ":" as the named-argument separator
      toks.push({ t: 'p', v: c });
      i++;
      continue;
    }
    // a bare word: runs until whitespace or punctuation. Dots stay inside (urls, page.goto).
    let j = i;
    let depthGuard = 0;
    while (j < n && (!' \t\r\n(),{}[]"\'`'.includes(src[j]) || (src[j] === "'" && j > i && /\w/.test(src[j - 1]) && /[A-Za-z]/.test(src[j + 1] ?? ''))) && depthGuard++ < 4000) {
      if (src[j] === '=' && j > i && /^[A-Za-z_]\w*$/.test(src.slice(i, j))) break; // name=value
      if (src[j] === ':' && j > i && /^[A-Za-z_]\w*$/.test(src.slice(i, j)) && src[j + 1] !== '/') break; // name: value (not http://)
      j++;
    }
    const w = src.slice(i, j);
    if (/^-?\d+(\.\d+)?$/.test(w)) toks.push({ t: 'num', v: Number(w), raw: w });
    else toks.push({ t: 'word', v: w });
    i = j;
  }
  return toks;
}

/** Split a program into statements on ';', newlines and a comma between two calls, outside quotes and brackets. */
export function splitStatements(src: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      cur += c;
      if (c === '\\' && i + 1 < src.length) cur += src[++i];
      else if (c === quote && !(c === "'" && !JS_HEAD.test(cur.trim()) && apostrophe(src, i, depth > 0))) quote = '';
      continue;
    }
    // an apostrophe inside a bare word (Don't, it's) opens nothing, as in the tokenizer
    const inWord = c === "'" && i > 0 && /\w/.test(src[i - 1]) && /[A-Za-z]/.test(src[i + 1] ?? '');
    if ((c === '"' || c === "'" || c === '`') && !inWord) {
      quote = c;
      cur += c;
      continue;
    }
    if (c === '(' || c === '{' || c === '[') depth++;
    else if (c === ')' || c === '}' || c === ']') depth = Math.max(0, depth - 1);
    if ((c === ';' || c === '\n') && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
      continue;
    }
    // open('a'), click('Buy'): a comma right after a finished call, with another call after it, separates steps
    if (c === ',' && depth === 0 && /\)\s*$/.test(cur) && /^\s*(?:await\s+)?[A-Za-z_$][\w.$]*\s*\(/.test(src.slice(i + 1))) {
      out.push(cur.trim());
      cur = '';
      continue;
    }
    // shell-style pipes between steps: open x | find y
    if (c === '|' && depth === 0 && src[i + 1] === ' ' && src[i - 1] === ' ') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// ───────────────────────────── parser ─────────────────────────────

interface Call {
  name: string;
  args: Arg[];
  opts: Record<string, Arg>;
  /** nested calls among the arguments, flattened to their carried string */
}

/** Deepest nesting of brackets and calls a step may have (real steps reach 4). */
const MAX_DEPTH = 24;

class P {
  toks: Tok[];
  i = 0;
  src: string;
  constructor(toks: Tok[], src = '') {
    this.toks = toks;
    this.src = src;
  }
  peek(k = 0): Tok | undefined {
    return this.toks[this.i + k];
  }
  isP(v: string, k = 0): boolean {
    const t = this.toks[this.i + k];
    return !!t && t.t === 'p' && t.v === v;
  }

  /** how deep the values being read are nested: a program is a few steps, never a tower of brackets */
  private depth = 0;

  /** value := string | number | word | call | { k: v, ... } | [ v, ... ] */
  value(opts: Record<string, Arg>): Arg | undefined {
    if (++this.depth > MAX_DEPTH) throw new AwError('bad_request', `nested more than ${MAX_DEPTH} levels deep in: ${this.src.slice(0, 60)}…`, "a step takes plain values: click('Save'), fill('Email', 'a@b.co'), getByRole('button', { name: 'Save' }); close every ( [ { you open");
    try {
      return this.value1(opts);
    } finally {
      this.depth--;
    }
  }

  private value1(opts: Record<string, Arg>): Arg | undefined {
    const t = this.peek();
    if (!t) return undefined;
    if (t.t === 'str') {
      this.i++;
      return t.v;
    }
    if (t.t === 'num') {
      this.i++;
      // a number that would not print back as written (02134, 007, 10.50, a 20-digit id) is text: fill('Zip', 02134) types 02134
      return String(t.v) === t.raw ? t.v : t.raw;
    }
    if (t.t === 'p' && t.v === '{') {
      this.i++;
      this.object(opts);
      return undefined;
    }
    if (t.t === 'p' && t.v === '[') {
      // a list: its first scalar is the value; as a positional argument the others follow it
      // (select(t, ['Chess', 'Hiking']) is select(t, 'Chess', 'Hiking'))
      this.i++;
      let first: Arg | undefined;
      while (this.peek() && !this.isP(']')) {
        if (this.isP(',')) {
          this.i++;
          continue;
        }
        const v = this.value(opts);
        if (first === undefined && v !== undefined) first = v;
        else if (v !== undefined) this.rest.push(v);
        if (v === undefined && !this.isP(']') && !this.isP(',')) this.i++;
      }
      this.i++;
      return first;
    }
    if (t.t === 'word') {
      if (this.isP('(', 1)) {
        // nested call: getByRole('button', { name: 'Sign in' }) carries a target string
        const chain = this.chain();
        return carried(chain);
      }
      this.i++;
      if (t.v === 'true') return true;
      if (t.v === 'false') return false;
      return t.v;
    }
    return undefined;
  }

  object(opts: Record<string, Arg>) {
    while (this.peek() && !this.isP('}')) {
      if (this.isP(',')) {
        this.i++;
        continue;
      }
      const k = this.peek()!;
      if ((k.t === 'word' || k.t === 'str') && (this.isP(':', 1) || this.isP('=', 1))) {
        this.i += 2;
        const v = this.value(opts);
        if (v !== undefined) opts[String(k.v).toLowerCase()] = v;
      } else this.i++;
    }
    this.i++;
  }

  /** the items after the first of a list being read as a positional argument */
  private rest: Arg[] = [];

  args(end: string | null): { args: Arg[]; opts: Record<string, Arg> } {
    const args: Arg[] = [];
    const opts: Record<string, Arg> = {};
    while (this.peek() && !(end && this.isP(end))) {
      if (this.isP(',')) {
        this.i++;
        continue;
      }
      const t = this.peek()!;
      // name=value / name: value
      if (t.t === 'word' && /^[A-Za-z_]\w*$/.test(t.v) && (this.isP('=', 1) || this.isP(':', 1))) {
        this.i += 2;
        const v = this.value(opts);
        if (v !== undefined) opts[t.v.toLowerCase()] = v;
        continue;
      }
      const before = this.i;
      const outer = this.rest;
      this.rest = [];
      const v = this.value(opts);
      if (v !== undefined) args.push(v, ...this.rest);
      this.rest = outer;
      if (this.i === before) this.i++; // never stall
    }
    if (end) this.i++;
    return { args, opts };
  }

  /** a.b(args).c(args) ... */
  chain(): Call[] {
    const calls: Call[] = [];
    for (;;) {
      const t = this.peek();
      if (!t || t.t !== 'word') break;
      this.i++;
      // split dotted names that are not URLs: page.keyboard.press
      const parts = t.v.split('.').filter(Boolean);
      const last = parts.pop() ?? '';
      for (const p of parts) calls.push({ name: p, args: [], opts: {} });
      if (this.isP('(')) {
        this.i++;
        const { args, opts } = this.args(')');
        calls.push({ name: last, args, opts });
      } else {
        calls.push({ name: last, args: [], opts: {} });
      }
      // `.next(` arrives as a word starting with '.'
      const nx = this.peek();
      if (nx && nx.t === 'word' && nx.v.startsWith('.')) {
        nx.v = nx.v.slice(1);
        if (!nx.v) this.i++;
        continue;
      }
      break;
    }
    return calls;
  }
}

/** The target string a locator chain carries: getByRole('button', { name: 'X' }) -> 'X'. */
function carried(chain: Call[]): Arg | undefined {
  let out: Arg | undefined;
  let css = false;
  for (const c of chain) {
    const n = c.name.toLowerCase();
    css = false;
    if (c.opts.name !== undefined) out = c.opts.name;
    else if (c.opts.hastext !== undefined) out = c.opts.hastext;
    else if (n === 'getbyrole') out = out ?? c.args[1] ?? c.args[0];
    else if (c.args.length && typeof c.args[0] !== 'boolean') {
      out = c.args[0];
      css = CSS_LOCATORS.has(n);
    }
  }
  if (typeof out !== 'string') return out;
  // a selector stays a selector: locator('#buy-now') is css=#buy-now, not the words "buy now"
  const sel = cssOf(out, css);
  return sel !== undefined ? `css=${sel}` : cleanSelector(out);
}

/** Playwright's locator() and friends take CSS, so even a bare tag (locator('h1')) is a selector there. */
const CSS_LOCATORS = new Set(['locator', '$', '$$', 'queryselector', 'queryselectorall']);

const HTML_TAGS = ['a', 'button', 'input', 'select', 'textarea', 'form', 'label', 'li', 'ul', 'ol', 'nav', 'header', 'footer', 'main', 'section', 'article', 'aside', 'div', 'span', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'tr', 'td', 'th', 'tbody', 'thead', 'img', 'option', 'dialog', 'details', 'summary', 'body', 'svg', 'iframe', 'video', 'canvas'];
const TAG = `(?:${HTML_TAGS.join('|')})`;
const SIMPLE = String.raw`[\w#.\[\]="'*^$|~:()@>+-]`;

/**
 * The CSS selector a target string spells, if it is one: '#buy-now', '.card .btn', 'input[name=q]', 'nav > a',
 * 'css=…'. Text that merely looks like a name ('Sign in', 'e.g.') is not. fromLocator: it came from locator('…'),
 * which is always CSS, so a bare tag ('h1', 'nav a') counts too. Selectors that find text ('text=', ':has-text()')
 * and numbered controls ('#12') are not css.
 */
export function cssOf(raw: string, fromLocator = false): string | undefined {
  const s = raw.trim();
  const ex = /^css\s*=\s*(\S.*)$/is.exec(s);
  if (ex) return ex[1].trim();
  if (!s || /^(?:text|label|placeholder|title|alt|name|id|role|aria-label|data-testid|xpath)\s*=/i.test(s) || /:has-text\(|:text(?:-is)?\(|>>/.test(s)) return undefined;
  if (/^@?e?\d+$/.test(s) || /^#e?\d+$/.test(s)) return undefined; // a numbered control
  const chars = new RegExp(`^${SIMPLE}(?:${SIMPLE}|\\s)*$`);
  if (!chars.test(s)) return undefined;
  if (/^#[A-Za-z_][\w-]*(?:[.#:\[>+~\s]|$)/.test(s)) return s;
  if (/^\.[A-Za-z_-][\w-]*(?:[.#:\[>+~\s]|$)/.test(s)) return s;
  // [Grammar]4 and [Grammar] are copied from the page view; [required] and [data-id] are selectors
  if (/^\[[^\]=]*\]\s*\d+$/.test(s) || (!fromLocator && /^\[[A-Z]\w*\]$/.test(s))) return undefined;
  if (/^\[[\w-]+(?:[*^$~|]?=[^\]]*)?\]/.test(s)) return s;
  if (new RegExp(`^${TAG}[#.\\[:]${SIMPLE}*(?:\\s.*)?$`).test(s)) return s;
  const part = `[\\w#.\\[\\]="'*:-]+`;
  if (new RegExp(`^${part}(?:\\s*[>+~]\\s*${part})+$`).test(s) && s.split(/\s*[>+~]\s*/).some((x) => /^[#.\[]/.test(x) || new RegExp(`^${TAG}\\b`).test(x))) return s;
  if (fromLocator && /^[a-z]/.test(s) && /[#.\[>+~:]/.test(s)) return s;
  if (fromLocator && new RegExp(`^${TAG}(?:\\s+[a-z][a-z0-9-]*)*$`).test(s)) return s;
  return undefined;
}

/** Strip the selector engines models reach for; what remains is matched as visible text or a field name. */
export function cleanSelector(s: string): string {
  let t = s.trim();
  t = t.replace(/^(text|label|placeholder|title|alt|name|id|role|aria-label|data-testid)\s*=\s*/i, '');
  const hasText = /:has-text\((['"])(.*?)\1\)/.exec(t) ?? /:text(?:-is)?\((['"])(.*?)\1\)/.exec(t);
  if (hasText) return hasText[2];
  const attr = /\[(?:name|id|aria-label|placeholder|title|value|data-testid)\s*[*^$~|]?=\s*(['"]?)(.*?)\1\]/.exec(t);
  if (attr) return attr[2];
  if (/^#[\w-]+$/.test(t)) return t.slice(1).replace(/[-_]+/g, ' ');
  if (/^@?e?\d+$/.test(t) && /\d/.test(t)) return t.replace(/\D/g, ''); // @e12, e12, @12
  return t.replace(/^['"]|['"]$/g, '');
}

function toRef(a: Arg): Arg {
  if (typeof a === 'string') {
    const m = /^[@#\[]?e?(\d{1,6})\]?$/.exec(a.trim());
    if (m) return Number(m[1]);
    return cleanSelector(a);
  }
  return a;
}

export function canonical(name: string): string {
  const n = name.toLowerCase().replace(/[^a-z_$]/g, '');
  return ALIAS[n] ?? n;
}

/** `click(5)  # filled by hand` / `open('a') // then`: a comment after a finished call is not part of the step. */
function withoutTrailingComment(s: string): string {
  if (JS_HEAD.test(s)) return s;
  let quote = '';
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote && !(c === "'" && apostrophe(s, i, depth > 0))) quote = '';
    } else if (c === '"' || c === "'" || c === '`') {
      if (!(c === "'" && i > 0 && /\w/.test(s[i - 1]) && /[A-Za-z]/.test(s[i + 1] ?? ''))) quote = c;
    } else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0 && /\s/.test(c) && /^\s+(#|\/\/)/.test(s.slice(i)) && /\)\s*$/.test(s.slice(0, i))) return s.slice(0, i).trimEnd();
  }
  return s;
}

/** the verbs whose argument is code, not a value: their quotes are the code's own */
const JS_HEAD = /^(?:[\w$]+\.)*(?:js|eval|evaluate|evaluatescript|runjs|executescript|runcode|javascript|script|peek|init|addinitscript|initscript|evaluateonnewdocument)\b/i;

function parseStatement(src: string): Step | undefined {
  let s = src.trim().replace(/^(await|return|const \w+ =|let \w+ =|var \w+ =)\s+/i, '').replace(/^\d+[.)]\s+/, '');
  if (!s || s.startsWith('//') || s.startsWith('#')) return undefined;
  // expect(page.getByText('x')).toBeVisible() -> expect('x')
  s = withoutTrailingComment(s);
  // Skip the forgiving tokenizer for generated source, which may be a large bundle.
  const generated = /^([\w.$]+)\s*\(\s*json\s*=\s*/.exec(s);
  const verbName = generated && canonical(generated[1].split('.').pop()!);
  if (generated && (verbName === 'js' || verbName === 'peek' || verbName === 'init')) {
    const verb = verbName;
    const raw = s.slice(generated[0].length, -1);
    let code: unknown;
    if (s.endsWith(')') && raw.startsWith('"')) {
      try {
        code = JSON.parse(raw);
      } catch {
        // Give malformed strings and wrong argument types the same usage hint.
      }
    }
    if (typeof code !== 'string' || !code.trim()) throw new AwError('bad_request', `${verb}(json=…) needs a nonempty JSON string`, 'encode the source with JSON.stringify(source)');
    return { verb, args: [code], opts: {}, src, jsonSource: true };
  }
  const problems: string[] = [];
  const toks = tokenize(s, problems);
  if (!toks.length) return undefined;
  // js('…') keeps its code as written; any other step with a quote gone wrong is refused, not split at the stray quote
  if (problems.length && !JS_HEAD.test(s)) {
    throw new AwError('bad_request', `quote problem in ${src.length > 100 ? src.slice(0, 100) + '…' : src}: ${problems[0]}`, "put a value that holds an apostrophe in double quotes, fill('Name', \"O'Brien\"), or escape it, fill('Name', 'O\\'Brien'); close every quote you open");
  }
  const p = new P(toks, s);
  const first = toks[0];
  if (first.t !== 'word') throw new AwError('bad_request', `cannot read step: ${src}`, hintFor());

  const callStyle = toks.some((t, i) => t.t === 'p' && t.v === '(' && i > 0 && toks[i - 1].t === 'word');
  if (!callStyle) {
    // shell style: verb arg rest-of-line
    p.i = 1;
    const raw = first.v.split('.').pop() ?? first.v;
    const verb = canonical(raw);
    if (verb === 'js' || verb === 'peek' || (verb === 'init' && !/^\s*\S+\s+off\b/.test(src))) return jsStep(src, verb);
    const { args, opts } = p.args(null);
    return shape(verb, joinShell(verb, args), opts, src, raw);
  }

  const whole = p.chain();
  // whatever the step does not read is an error, not something dropped: open('a') click('b') would run only open
  const left = p.peek();
  if (left && !JS_HEAD.test(s)) {
    const shown = left.t === 'str' ? JSON.stringify(left.v) : String(left.v);
    throw new AwError('bad_request', `cannot read ${shown} after ${whole.length ? whole[whole.length - 1].name + '(…)' : 'the step'} in: ${src.length > 100 ? src.slice(0, 100) + '…' : src}`, "one step per statement: separate steps with ';' or a new line (open('a'); click('Buy')), and quote a text that holds spaces or brackets: click('Buy (now)')");
  }
  const chain = whole.filter((c) => !(NOISE_PREFIX.has(c.name.toLowerCase()) && !c.args.length));
  if (!chain.length) throw new AwError('bad_request', `cannot read step: ${src}`, hintFor());
  const pw = playwrightExpect(chain, src);
  if (pw) return pw;
  // the last call that is a known verb is the action; locator calls before it carry the target
  let actionIx = -1;
  for (let k = chain.length - 1; k >= 0; k--) {
    if (VERBS.has(canonical(chain[k].name))) {
      actionIx = k;
      break;
    }
  }
  if (actionIx < 0) {
    const known = chain.find((c) => LOCATORS.has(c.name.toLowerCase()));
    throw new AwError('bad_request', `unknown verb '${chain[chain.length - 1].name}'` + (known ? '' : ''), hintFor(chain[chain.length - 1].name));
  }
  const action = chain[actionIx];
  const verb = canonical(action.name);
  if ((verb === 'js' || verb === 'peek' || verb === 'init') && actionIx === 0 && !(verb === 'init' && /^\s*(?:await\s+)?[\w.$]+\s*\(\s*(?:off\b|\))/.test(src))) return jsStep(src, verb);
  const before = chain.slice(0, actionIx).filter((c) => LOCATORS.has(c.name.toLowerCase()) || c.args.length);
  const target = before.length ? carried(before) : undefined;
  const args = [...action.args];
  if (target !== undefined) args.unshift(target);
  const opts = { ...action.opts };
  // expect(locator).toHaveText('x'): the matcher's argument is what must be present
  const after = chain.slice(actionIx + 1);
  if (verb === 'expect') for (const c of after) if (c.args.length && typeof c.args[0] === 'string') args.push(c.args[0]);
  return shape(verb, args, opts, src, action.name);
}

const EXPECT_FORMS = "expect('text') is present · expect(not='text') is absent · expect(role='button', name='Save', disabled=1) a state (checked= disabled= enabled= focused= value= attr='k=v') · expect(css='#total', hidden=1) · expect(url='/cart') · expect(title='Cart') · expect('Item', n=3)";

/**
 * Playwright's expect(locator).not.toBeVisible() / .toHaveText('x') / .toHaveCount(3) ...: a matcher this DSL has a form
 * for becomes that form (the `.not` turns it into its negative); any other is refused, never dropped, because
 * expect('Total') for expect(...).not.toBeVisible() would assert the opposite of what was written.
 */
function playwrightExpect(chain: Call[], src: string): Step | undefined {
  if (chain[0].name.toLowerCase() !== 'expect' || chain.length < 2) return undefined;
  let subject = chain[0];
  let rest = chain.slice(1);
  const soft = rest[0].name.toLowerCase() === 'soft'; // expect.soft(locator)
  if (soft) {
    subject = rest[0];
    rest = rest.slice(1);
  }
  if (!rest.some((c) => /^(not|to[a-z]+)$/i.test(c.name))) return undefined;
  let not = false;
  let m: Call | undefined;
  for (const c of rest) {
    const n = c.name.toLowerCase();
    if (n === 'not') not = !not;
    else if (/^to[a-z]+$/.test(n) && !m) m = c;
    else throw new AwError('bad_request', `cannot read ${c.name} in: ${src}`, `write the assertion in this DSL: ${EXPECT_FORMS}`);
  }
  const unsupported = (why: string) => new AwError('bad_request', `${why}: ${src}`, `this DSL cannot say that; ${EXPECT_FORMS}`);
  if (!m) throw unsupported('expect(…).not needs a matcher');
  const name = m.name.toLowerCase();
  const subj = subject.args[0];
  const opts: Record<string, Arg> = { ...subject.opts };
  if (m.opts.timeout !== undefined) opts.timeout = m.opts.timeout;
  if (soft) opts.soft = 1;
  const arg = m.args[0];
  const isCss = typeof subj === 'string' && /^css\s*=/i.test(subj);
  const sel = isCss ? cssOf(subj as string)! : undefined;
  /** the element the assertion is about: its css, else its text */
  const aim = (): [Arg[], Record<string, Arg>] => {
    if (sel !== undefined) return [[], { css: sel }];
    if (typeof subj === 'string' && subj !== 'page') return [[subj], {}];
    throw unsupported(`${m!.name} needs an element: expect(page.getByText('…')) or expect(page.locator('…'))`);
  };
  const named = (): Record<string, Arg> => {
    if (sel !== undefined) return { css: sel };
    if (typeof subj === 'string' && subj !== 'page') return { name: subj };
    throw unsupported(`${m!.name} needs an element: expect(page.getByText('…')) or expect(page.locator('…'))`);
  };
  const text = (): string => {
    if (typeof arg !== 'string' || m!.args.length !== 1) throw unsupported(`${m!.name}() takes one text or pattern here`);
    return arg;
  };
  const done = (args: Arg[], o: Record<string, Arg>) => shape('expect', args, { ...opts, ...o }, src, 'expect');
  switch (name) {
    case 'tobevisible':
    case 'tobehidden': {
      const absent = (name === 'tobehidden') !== not; // not.toBeVisible() and toBeHidden() both say: not on the page
      const [a, o] = aim();
      if (!absent) return done(a, o);
      return sel !== undefined ? done([], { ...o, hidden: 1 }) : done([], { not: a[0] });
    }
    case 'tohavetext':
    case 'tocontaintext': {
      const x = text();
      const [a, o] = aim();
      if (not) return sel !== undefined ? done([], { not: x, in: `css=${sel}` }) : done([], { not: x });
      return sel !== undefined ? done([], { ...o, text: x }) : done([...a, x], {});
    }
    case 'tohaveurl':
    case 'tohavetitle': {
      if (not) throw unsupported(`there is no negative ${name === 'tohaveurl' ? 'url' : 'title'} assertion`);
      return done([], { [name === 'tohaveurl' ? 'url' : 'title']: text() });
    }
    case 'tohavecount': {
      if (not || typeof arg !== 'number') throw unsupported('toHaveCount takes one number, and has no negative');
      const [a, o] = aim();
      return done(a, { ...o, n: arg });
    }
    case 'tobechecked':
    case 'tobedisabled':
    case 'tobeenabled':
    case 'tobefocused': {
      if (m.args.length) throw unsupported(`${m.name}() with an argument`);
      const key = name.slice(4); // tobechecked -> checked
      return done([], { ...named(), [key]: not ? 0 : 1 });
    }
    case 'tohavevalue': {
      if (not) throw unsupported('toHaveValue has no negative');
      return done([], { ...named(), value: text() });
    }
    case 'tohaveattribute': {
      if (not || typeof m.args[0] !== 'string' || typeof m.args[1] !== 'string') throw unsupported('toHaveAttribute takes a name and a value, and has no negative');
      return done([], { ...named(), attr: `${m.args[0]}=${m.args[1]}` });
    }
    default:
      throw unsupported(`${m.name}() has no form in this DSL`);
  }
}

const ONE_ARG = new Set(['open', 'find', 'read', 'search', 'expect', 'links', 'view', 'wait', 'engine', 'confirm', 'scroll', 'check', 'uncheck', 'submit', 'hover', 'html']);

function joinShell(verb: string, args: Arg[]): Arg[] {
  if (args.length <= 1) return args;
  const allWords = args.every((a) => typeof a !== 'boolean');
  if (!allWords) return args;
  if (ONE_ARG.has(verb) || (verb === 'click' && typeof args[0] !== 'number')) return [args.join(' ')];
  if (verb === 'fill' || verb === 'select' || verb === 'press' || verb === 'click') return [args[0], args.slice(1).join(' ')];
  return args;
}

/** verbs whose arguments are quantities: wait(1.50), scroll(600.0), emulate(390, 844.0) */
const NUMERIC = new Set(['wait', 'scroll', 'shot', 'emulate', 'tab', 'back', 'forward']);

const TARGETED = new Set(['click', 'fill', 'select', 'check', 'uncheck', 'hover', 'submit', 'upload']);

/**
 * js('code'): the code is kept as written. The general tokenizer would eat the backslashes of a
 * regex and split on quotes, so this one reads the first quoted string (or the whole rest of the
 * step, for the shell form) and unescapes only the quote that delimits it.
 */
function jsStep(src: string, verb = 'js'): Step {
  const m = /^\s*(?:await\s+)?[\w.$]+\s*(?:\(\s*)?/.exec(src);
  let rest = src.slice(m ? m[0].length : 0);
  const paren = !!m && m[0].includes('(');
  if (paren) rest = rest.replace(/\)\s*$/, '');
  const q = rest[0];
  let code = rest;
  if (q === '"' || q === "'" || q === '`') {
    let j = 1;
    let out = '';
    while (j < rest.length && rest[j] !== q) {
      if (rest[j] === '\\' && rest[j + 1] === q) {
        out += q;
        j += 2;
      } else if (rest[j] === '\\' && rest[j + 1] === '\\' && rest[j + 2] === '\\' && rest[j + 3] === q) {
        // \\\" in the step is \" in the code: a quote escaped inside a string of the code (JSON pasted into js("…"))
        out += '\\' + q;
        j += 4;
      } else out += rest[j++];
    }
    code = j >= rest.length ? rest.slice(1) : out;
  }
  code = code.trim();
  if (!code) throw new AwError('bad_request', verb === 'init' ? "init needs code: init('window.__TEST__ = true')" : "js needs code: js('document.title')");
  return { verb, args: [code], opts: {}, src };
}

function shape(verb: string, args: Arg[], opts: Record<string, Arg>, src: string, raw = ''): Step {
  if (!VERBS.has(verb)) throw new AwError('bad_request', `unknown verb '${verb}'`, hintFor(verb));
  const r = raw.toLowerCase().replace(/[^a-z]/g, '');
  if (verb === 'click') {
    if (r === 'dblclick' || r === 'doubleclick') opts.double = 1;
    else if (r === 'rightclick' || r === 'contextclick' || r === 'contextmenu') opts.button = 'right';
  } else if (verb === 'shot' && (r === 'pdf' || r === 'savepdf')) opts.pdf = 1;
  else if (verb === 'route' && r === 'unroute') opts.off = 1;
  else if (verb === 'route' && r === 'routefromhar' && typeof args[0] === 'string') opts.har = args.shift()!;
  else if (verb === 'wait' && r === 'waitforurl' && typeof args[0] === 'string') opts.url = args.shift()!;
  else if (verb === 'network' && r === 'har' && typeof args[0] === 'string') opts.har = args.shift()!;
  else if (verb === 'emulate') {
    // viewport(390, 844) / device('iPhone 15') / timezone('Europe/Paris') / locale('fr-FR') / geolocation(48.8, 2.3)
    if (r === 'timezone' && typeof args[0] === 'string') (opts.tz = args.shift()!);
    else if (r === 'locale' && typeof args[0] === 'string') (opts.locale = args.shift()!);
    else if ((r === 'geolocation' || r === 'setgeolocation') && args.length >= 2 && typeof args[0] === 'number') opts.geo = `${args.shift()},${args.shift()}`;
  }
  // 10.50 was kept as text so that fill('Price', 10.50) types it as written; a step that takes a number wants the number
  if (NUMERIC.has(verb)) args = args.map((a) => (typeof a === 'string' && /^-?\d+\.\d*0$/.test(a) ? Number(a) : a));
  // click(role='button', name='Save'): the name is the target
  if (TARGETED.has(verb) && opts.role !== undefined && opts.name !== undefined) {
    args.unshift(opts.name);
    delete opts.name;
  }
  // click('#buy-now') / click('css=.card .btn'): a CSS selector is the element, found with css= (never the words "buy now")
  const explicitTarget = opts.css !== undefined || opts.label !== undefined || opts.testid !== undefined || opts.test_id !== undefined;
  if (TARGETED.has(verb) && typeof args[0] === 'string' && !explicitTarget && opts.role === undefined) {
    if (/^\s*(\/\/|xpath\s*=)/i.test(args[0])) throw new AwError('bad_request', `XPath is not supported: ${verb}(${JSON.stringify(args[0])})`, `name the control by its text, role or a CSS selector: ${verb}('Save'), ${verb}(role='button', name='Save'), ${verb}(css='form > button')`);
    const sel = cssOf(args[0]);
    if (sel !== undefined) {
      opts.css = sel;
      args.shift();
    }
  }
  if ((verb === 'drag' || verb === 'press') && args.some((a) => typeof a === 'string' && cssOf(a) !== undefined)) {
    throw new AwError('bad_request', `${verb} takes numbers or visible text, not a CSS selector: ${src}`, verb === 'drag' ? "number the controls (view() shows them): drag(12, 15), or name them: drag('Card A', 'Column B')" : "press('Enter', 12) or press('Enter', 'Search'); click(css='…') first to focus an element found by selector");
  }
  // expect(page.locator('h1')).toHaveText('x'): the element is css=, what it must say is text=
  if (verb === 'expect' && typeof args[0] === 'string' && opts.css === undefined && /^css\s*=/i.test(args[0])) {
    opts.css = cssOf(args.shift() as string)!;
    if (args.length && opts.text === undefined) opts.text = args.shift()!;
  }
  // click('2') may mean the control numbered 2 or the one that reads "2" (a page link): the quotes are remembered
  // (not when css=, label= or testid= names the control: then the first argument is the value, fill('#zip', '02134'))
  const named = explicitTarget || opts.css !== undefined || opts.role !== undefined;
  if (TARGETED.has(verb) && !named && typeof args[0] === 'string' && /^\d{1,6}$/.test(args[0].trim())) opts._quoted = true;
  if (TARGETED.has(verb) && !named && args.length) args[0] = toRef(args[0]);
  if (verb === 'drag') args = args.slice(0, 2).map(toRef);
  if (verb === 'shot' && typeof args[0] === 'string' && /^\d+$/.test(args[0])) args[0] = Number(args[0]);
  if (verb === 'press' && args.length > 1) {
    const KEY = /^(enter|return|tab|escape|esc|space|backspace|delete|arrow|page|home|end|f\d|control|ctrl|shift|alt|meta|cmd)/i;
    const isKey = (a: Arg) => typeof a === 'string' && KEY.test(a);
    if (isKey(args[1]) && !isKey(args[0])) args = [args[1], toRef(args[0])]; // press(target, key) -> press(key, target)
    else args[1] = toRef(args[1]);
  }
  return { verb, args, opts, src };
}

function hintFor(verb?: string): string {
  let h = "verbs: open(url) find('words') read() click(n|'text') fill(n|'label','value') select(n,'option') check(n) submit() press('Enter') back() expect('text') search('query') records('words') each('link words', find='words') view() links() shot() · help() lists the rest";
  if (verb) {
    const v = verb.toLowerCase();
    let best = '';
    let bestD = 3;
    for (const k of VERBS) {
      const d = distance(v, k);
      if (d < bestD) [best, bestD] = [k, d];
    }
    if (best) h = `did you mean ${best}()? ` + h;
  }
  return h;
}

export function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => i);
  for (let j = 1; j <= b.length; j++) {
    let prev = dp[0];
    dp[0] = j;
    for (let i = 1; i <= a.length; i++) {
      const cur = dp[i];
      dp[i] = Math.min(dp[i] + 1, dp[i - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return dp[a.length];
}

export function parseProgram(src: string): Step[] {
  const text = src.trim();
  if (!text) throw new AwError('bad_request', 'empty program', hintFor());
  // a bare URL is the most common thing a model sends: treat it as open(url)
  if (/^(https?:\/\/|www\.)\S+$/i.test(text) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(text)) return [{ verb: 'open', args: [text], opts: {}, src: text }];
  const steps: Step[] = [];
  for (const st of splitStatements(text)) {
    const s = parseStatement(st);
    if (s) steps.push(s);
  }
  if (!steps.length) throw new AwError('bad_request', 'no steps in program', hintFor());
  if (steps.length > 40) throw new AwError('bad_request', `too many steps (${steps.length}); the limit is 40 per call`);
  return steps;
}
