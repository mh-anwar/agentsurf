// A browser session, as data. Everything a worker needs to continue a session is in this record:
// cookies, the current page model, the ref table, what the agent has already been shown.
// No process, no socket, no profile directory.

import { blockHash, blockText } from './blocks.ts';
import type { Arg } from './dsl.ts';
import type { Refs, ViewState } from './render.ts';
import { cutShort, anyField, likeness, loose, nameScore, norm, PART, pasted, withoutRole } from './names.ts';
import { AwError, type Act, type ActKind, type Block, type CookieData, type Page, type Store, type Tier } from './types.ts';

export interface RefEntry {
  f: string;
  k: ActKind;
  l: string;
  /** links keep their target, so a ref from an earlier page can still be followed */
  href?: string;
  /** buttons keep the page they were on (an index into the session's refPages), so their number can be used from another page */
  p?: number;
  /** a picture images() listed under this number: its largest file, the next best one, and the page it is on (an index into refPages) */
  pic?: { u: string; s?: string; p?: number };
}

/** Only temporary file addresses need the identity of the process that served them. */
export type HistoryEntry = string | { url: string; fileOwner: string };

export interface SessionRecord {
  id: string;
  v: 1;
  created: number;
  touched: number;
  page?: Page;
  cookies: CookieData[];
  storage: Record<string, Record<string, string>>;
  refs: RefEntry[];
  /** URLs of the GET pages that buttons were numbered on (RefEntry.p) */
  refPages?: string[];
  view: ViewState;
  /** URLs to return to with back() (GET pages only) */
  history: HistoryEntry[];
  guard?: unknown;
  /** engine pinned by the agent with engine('…'); absent = automatic */
  engine?: Tier;
  /** origins where this session already needed a script engine, and which one */
  tiers?: Record<string, Tier>;
  /** fingerprint of the last field filled (default target for submit() and press('Enter')) */
  lastField?: string;
  /** the last field filled in, once the page was read again at the same address: whose form the agent is in */
  formField?: string;
  /** within(...): steps and expects act inside this scope ('dialog:Report a problem', 'row:Ada', 'css=…') until within() or open() */
  within?: string;
  /** values filled on the current wire-tier page: fingerprint -> value, replayed if the page moves to a script engine */
  dirty?: Record<string, string>;
  /** viewport, device, locale, timezone, location the agent asked for with emulate() */
  emulate?: import('./types.ts').Emulation;
  /** route(), headers(), auth(), init(): request control kept with the session */
  net?: import('./types.ts').NetControl;
  /** engine('mine'): browser pages of this session open in the user's own browser through the extension */
  own?: boolean;
  /** the session holds a sign-in (profile(), login(), a typed {{secret:…}}): it keeps one browser identity, so the
   * lightpanda engine (which always says Lightpanda/1.0) is not used for it automatically */
  signedIn?: boolean;
  /** A failed or paused automatic sign-in needs an explicit retry. */
  yggStopped?: string;
  ygg?: import('./engines/chrome/ygg/profile.ts').Profile;
  /** the sites it signed in to, as far as we know: a password typed there, or a saved sign-in's cookies (registrable domains) */
  signedAt?: string[];
  /** console errors and failed requests of browser pages that profile() or engine() closed in this session; never the
   *  current document's, so only expect(console=…, all=1) and expect(requests=…, all=1) count them */
  earlier?: import('./engines/chrome/page.ts').Problem[];
  /** the site whose published tools (WebMCP) this session was told of */
  toldTools?: string;
  /** Exact origins seeded with a saved profile's localStorage. Ordinary page storage never opts in. */
  profileStorage?: string[];
  /** A sign-in was just loaded: check the next page against its cookies and stored data. */
  profileCheck?: { name: string; domains: string[] };
  /** pages left by back(), most recent last, for forward() */
  forward?: HistoryEntry[];
  /** number of the tab the fields above describe (absent = 1) */
  tab?: number;
  /** the session's other tabs, set aside; they share its cookies and storage */
  tabs?: ParkedTab[];
  /** the previous call, for bug(): the program with secrets masked, and the status lines it produced (never the page) */
  last?: { p: string; ok: boolean; tier?: string; head?: string };
  /** At most four bounded semantic collection baselines, private to this session. */
  collections?: [string, import('./extract/compare.ts').CollectionSnapshot][];
  /**
   * A lazy action (RunOptions.lazy) was dispatched at `at` and the page has not settled since. `light`: it only edited a
   * field (fill, select, check, hover). `unread`: `page` is still the page from before it. `step`: the step that
   * dispatched it ("line 12: click('Pay')"): console errors and failed requests logged while it is pending are its own.
   */
  lazy?: { at: number; light: boolean; unread: boolean; step?: string };
  /** the last open(): the address asked for, where it landed, and when (an agent's open() of it again keeps the page) */
  opened?: { url: string; final: string; at: number };
  /** what the usage log calls this session: random, so it says nothing about the session's name, the machine or the user */
  logId?: string;
  /** sites whose own search did not work in this session: origin -> why, the page (path) it was looked for on, when, and how often (from the second time on it is not tried) */
  noSearch?: Record<string, { why: string; on: string; at: number; tries: number }>;
  /** the address (path) where a new title came without new content (RunCtx.outlastRoute) */
  retitles?: string;
  /** the host whose bot check a wait has already sat through for nothing */
  checked?: string;
  /** the page the engines recognised as a bot wall, and by what */
  wall?: { url: string; title: string; why: string };
  /** src/pagedata: the list last said to be shown in part, and the page last looked at for one */
  data?: { said?: string; looked?: string };
  /** what site memory needs to know of this session (src/sitemem) */
  mem?: import('./sitemem/index.ts').MemState;
  /** what the agent's steps sent and what came back (src/writes): addresses, statuses and hashes, no field values */
  writes?: import('./writes/index.ts').LedgerState;
}

/** A tab that is not the current one: its page model and history. A live script-engine page stays open under liveId(). */
export interface ParkedTab {
  n: number;
  page?: Page;
  history: HistoryEntry[];
  forward?: HistoryEntry[];
  lastField?: string;
  dirty?: Record<string, string>;
}

export const MAX_TABS = 8;

/** The id engines know the current tab's live page by. Tab 1 is the session id itself. */
export function liveId(rec: Pick<SessionRecord, 'id' | 'tab'>, n: number = rec.tab ?? 1): string {
  return n > 1 ? `${rec.id}~${n}` : rec.id;
}

export const SESSION_NS = 'session';

export function newSession(id: string): SessionRecord {
  const now = Date.now();
  return { id, v: 1, created: now, touched: now, cookies: [], storage: {}, refs: [], view: { seq: 0, seen: {} }, history: [] };
}

/**
 * The session `id`; a new one is a copy of `forkFrom` when given. `refork`: replace `id` with a fresh copy even if it
 * exists, and start empty when `forkFrom` does not exist yet (a parallel call moved aside, see McpCore).
 */
export async function loadSession(store: Store, id: string, forkFrom?: string, refork = false): Promise<SessionRecord> {
  return (await checkoutSession(store, id, forkFrom, refork)).rec;
}

// Keep the exact record that was read for compare-and-set, including the destination of a refork.
export async function checkoutSession(store: Store, id: string, forkFrom?: string, refork = false) {
  const base = await store.get<SessionRecord>(SESSION_NS, id);
  const rec = refork ? undefined : base;
  if (rec && rec.v === 1) return { rec: store.cas ? structuredClone(rec) : rec, base };
  if (forkFrom) {
    const src = await store.get<SessionRecord>(SESSION_NS, forkFrom);
    if (src?.ygg) throw new AwError('policy', 'A Yggdrasil profile cannot be forked.');
    if (!src && refork) return { rec: newSession(id), base };
    if (!src) throw new AwError('bad_request', `cannot fork: no session '${forkFrom}'`);
    // a fork is a copy of the record; a live script-engine page is not copied, it re-opens from cookies
    const copy: SessionRecord = structuredClone(src);
    copy.id = id;
    delete copy.logId;
    copy.created = copy.touched = Date.now();
    return { rec: copy, base };
  }
  return { rec: newSession(id), base };
}

export async function saveSession(store: Store, rec: SessionRecord, ttlSec: number, base: SessionRecord | undefined): Promise<void> {
  rec.touched = Date.now();
  if (!store.cas) return store.set(SESSION_NS, rec.id, rec, ttlSec);
  if (!(await store.cas(SESSION_NS, rec.id, base, rec, ttlSec))) {
    throw new AwError('internal', 'session changed or expired during this call. Check the page before repeating any action');
  }
}

/** The session's ref table: fingerprint <-> small stable integer. */
export class SessionRefs implements Refs {
  entries: RefEntry[];
  private ix = new Map<string, number>();
  /** the URL of the page being shown, when it can be opened again with a plain GET */
  here: () => string | undefined = () => undefined;
  readonly pages: string[];
  constructor(entries: RefEntry[], pages: string[] = []) {
    this.entries = entries;
    this.pages = pages;
    entries.forEach((e, i) => this.ix.set(e.f, i + 1));
  }
  /** Where a button's number was given, if that page can be opened again. */
  pageOf(e: RefEntry): string | undefined {
    return e.p === undefined ? undefined : this.pages[e.p];
  }
  of(a: Act): number {
    let n = this.ix.get(a.f);
    if (n === undefined) {
      const e: RefEntry = { f: a.f, k: a.k, l: a.l };
      if (a.k === 'link' && a.href) e.href = a.href;
      else if (a.k === 'button' || a.k === 'click') {
        const url = this.here();
        if (url) {
          let p = this.pages.lastIndexOf(url);
          if (p < 0) p = this.pages.push(url) - 1;
          e.p = p;
        }
      }
      this.entries.push(e);
      n = this.entries.length;
      this.ix.set(a.f, n);
    }
    return n;
  }
  get(n: number): RefEntry | undefined {
    return this.entries[n - 1];
  }
  numberOf(fp: string): number | undefined {
    return this.ix.get(fp);
  }
}

export interface Resolved {
  act: Act;
  block: Block;
  index: number;
}

/** Characters between the end of `near` in a block and an act in it (acts before the text cost extra). */
function inlineDistance(block: Block, act: Act, near: string): number {
  let text = '';
  let at = -1;
  for (const x of block.i) {
    if (x === act) at = text.length;
    text += typeof x === 'string' ? x : ` ${x.l} `;
  }
  const lower = text.toLowerCase();
  let best = Infinity;
  for (let i = lower.indexOf(near); i >= 0; i = lower.indexOf(near, i + 1)) {
    const end = i + near.length;
    const d = at >= end ? at - end : (i - at) + 5000;
    best = Math.min(best, d);
  }
  return best;
}

export function allActs(page: Page): Resolved[] {
  const out: Resolved[] = [];
  page.blocks.forEach((block, index) => {
    for (const x of block.i) if (typeof x !== 'string') out.push({ act: x, block, index });
  });
  return out;
}

export function actByFp(page: Page, fp: string): Resolved | undefined {
  for (let index = 0; index < page.blocks.length; index++) {
    const block = page.blocks[index];
    for (const x of block.i) if (typeof x !== 'string' && x.f === fp) return { act: x, block, index };
  }
  return undefined;
}

/**
 * A numbered control the page has drawn again (a filter was applied, the list was sorted): its fingerprint is new, but
 * the page has exactly one control of that kind with that very label. Two of them, or none: the number is stale. Never
 * a button: the one "Add to cart" left on a filtered list may be another item's.
 */
export function sameControl(page: Page, e: RefEntry): Resolved | undefined {
  const label = e.l.trim();
  if (label.length < 2 || e.k === 'button' || e.k === 'click') return undefined;
  const same = allActs(page).filter((r) => r.act.k === e.k && r.act.l.trim() === label && (!e.href || r.act.href === e.href));
  return same.length === 1 ? same[0] : undefined;
}

/** After changing an actionable's state in place, its line has a new identity. */
export function rehash(block: Block) {
  block.hx = blockHash(block);
}

const CLICKABLE = new Set<ActKind>(['link', 'button', 'click', 'check', 'radio']);
const FILLABLE = new Set<ActKind>(['input', 'textarea', 'select', 'file']);
const TOGGLE = new Set<ActKind>(['check', 'radio']);

export function kindsFor(verb: string): Set<ActKind> | undefined {
  switch (verb) {
    case 'click':
    case 'hover':
      return CLICKABLE;
    case 'fill':
      return new Set<ActKind>(['input', 'textarea']);
    case 'select':
      return new Set<ActKind>(['select', 'radio']);
    case 'check':
    case 'uncheck':
      return TOGGLE;
    case 'upload':
      return new Set<ActKind>(['file']);
    default:
      return undefined;
  }
}

function fieldName(page: Page, a: Act): string {
  if (a.form === undefined || a.fi === undefined) return '';
  return page.forms[a.form]?.fields[a.fi]?.name ?? '';
}

function context(r: Resolved, a: Act): string {
  let t = blockText({ i: r.block.i.filter((x) => x !== a) }).replace(/^[\s|]+|[\s|]+$/g, '');
  if (t.length > 70) t = t.slice(0, 69) + '…';
  return t;
}

/** The words just before a control on its line, up to the control before it: what a reader takes for its label. */
function captionOf(r: Resolved): string {
  let text = '';
  for (const x of r.block.i) {
    if (x === r.act) break;
    text = typeof x === 'string' ? text + x : '';
  }
  return norm(text.replace(/[|:*]+/g, ' '));
}

/** The words just after a control on its line, up to the next control: how a check box without a label is named. */
function trailerOf(r: Resolved): string {
  let text = '';
  let i = r.block.i.indexOf(r.act) + 1;
  for (; i < r.block.i.length && typeof r.block.i[i] === 'string'; i++) text += r.block.i[i];
  // words in front of a field are the field's
  const next = r.block.i[i];
  if (next && typeof next !== 'string' && FILLABLE.has(next.k)) return '';
  return norm(text.replace(/[|:*]+/g, ' '));
}

export interface ResolveOpts {
  verb: string;
  near?: string;
  nth?: number;
  /** only the control with exactly this test id */
  testid?: string;
  /** only controls of this ARIA role: click(role='button', name='Save') */
  role?: string;
  /** select only: undefined = try native selects, then (false/true) the buttons that open a custom list */
  wide?: boolean;
  /** the form the agent filled in last: among several matches, its submit button is meant */
  form?: number;
  /** an agent's step, not a test's: a name nothing has exactly may still find the one control it can only mean */
  agent?: boolean;
  /** told what was taken when the name was not the control's own */
  say?: (what: string) => void;
}

/** query parameters that only track how a link was reached, never which page it opens */
const TRACKING = /^(utm_.*|ref|ref_|_ref|gclid|fbclid|msclkid|mc_cid|mc_eid|spm|pd_rd_.*|pf_rd_.*|_encoding|qid|sr|dib|dib_tag|crid|sprefix|psc|smid|sp_csd|spc|sp_cr|trk)$/i;
/** parameters of a redirect wrapper (/click?url=/the/page) that hold where it leads */
const WRAPPED = /^(url|u|dest|destination|redirect|redirect_url|redirect_uri|target|to)$/i;

/**
 * Where a link leads, for telling apart candidates that share a label: a redirect wrapper's destination, path segments
 * that carry parameters (/ref=sr_1_3) and tracking parameters dropped. Anything else that differs keeps links apart.
 */
export function destKey(href: string, depth = 0): string {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return href;
  }
  if (depth < 2) {
    for (const [k, v] of u.searchParams) {
      if (!WRAPPED.test(k) || !/^(\/[^/]|https?:\/\/)/i.test(v)) continue;
      try {
        return destKey(new URL(v, u.origin).href, depth + 1);
      } catch {
        // not a URL after all
      }
    }
  }
  const path = u.pathname.split('/').filter((s) => s && !s.includes('=')).join('/');
  const params = [...u.searchParams].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `${u.origin}/${path}${params.length ? '?' + new URLSearchParams(params).toString() : ''}`;
}

/** ARIA role -> the kinds of control agentsurf gives that role. */
const ROLE_KINDS: Record<string, ActKind[]> = {
  button: ['button', 'click'],
  link: ['link'],
  slider: ['input'],
  spinbutton: ['input'],
  textbox: ['input', 'textarea'],
  searchbox: ['input'],
  checkbox: ['check'],
  switch: ['check'],
  radio: ['radio'],
  combobox: ['select', 'input', 'click', 'button'],
  listbox: ['select'],
  tab: ['click', 'button', 'link'],
  menuitem: ['click', 'button', 'link'],
  option: ['click'],
};

/**
 * Turn what the agent wrote (a number, or visible text) into one actionable on the current page.
 * Never guesses between distinct candidates: ambiguity is an error that lists them.
 */
export function resolveTarget(page: Page, refs: SessionRefs, target: Arg, o: ResolveOpts): Resolved | { portable: RefEntry; n: number } {
  // select('Sort', 'Price') on a custom dropdown: no native select by that name, so look at the buttons that open one
  if (o.verb === 'select' && !o.role && o.wide === undefined && typeof target === 'string') {
    try {
      return resolveTarget(page, refs, target, { ...o, wide: false });
    } catch (e) {
      if (!(e instanceof AwError) || !/^nothing /.test(e.message)) throw e;
      try {
        return resolveTarget(page, refs, target, { ...o, wide: true });
      } catch {
        throw e;
      }
    }
  }
  let kinds = kindsFor(o.verb);
  if (o.wide) kinds = new Set<ActKind>([...(kinds ?? []), 'click', 'button']);
  if (o.role) {
    const of = ROLE_KINDS[o.role.toLowerCase()];
    if (!of) throw new AwError('bad_request', `role='${o.role}' is not one agentsurf knows: ${Object.keys(ROLE_KINDS).join(', ')}`);
    kinds = new Set(of);
  }
  if (typeof target === 'number') {
    const e = refs.get(target);
    if (!e) throw new AwError('bad_request', `there is no ${target}: numbers come from the page view`, 'view() shows the current page');
    const r = actByFp(page, e.f) ?? sameControl(page, e);
    if (r) return r;
    if (e.href && (o.verb === 'click' || o.verb === 'open')) return { portable: e, n: target };
    throw new AwError('bad_request', `${target} ([${e.l}]) is not on this page any more`, "use the visible text, or view() for the current numbers");
  }
  // [Label]12, copied from the page view: the number, if it is that control's; else the label
  const copied = pasted(target as string);
  if (copied && !allActs(page).some((r) => norm(r.act.l) === norm(target as string))) {
    const e = copied.n !== undefined ? refs.get(copied.n) : undefined;
    const same = (a: string, b: string) => nameScore(a, b) >= 66 || nameScore(b, a) >= 66 || cutShort(a, b);
    return resolveTarget(page, refs, e && same(e.l, copied.name) ? copied.n! : copied.name, o);
  }
  const want = norm(String(target));
  if (!want) throw new AwError('bad_request', `${o.verb} needs a target: a number from the page or the visible text`);
  const pool = allActs(page).filter((r) => !kinds || kinds.has(r.act.k) || (o.verb === 'select' && r.act.pop) || (!o.role && o.verb === 'fill' && FILLABLE.has(r.act.k)));
  if (o.role && want === '*') {
    // role alone: fine when the page has one such control (or nth= picks one)
    const distinct = [...new Map(pool.map((r) => [r.act.f, r])).values()];
    if (distinct.length === 1) return distinct[0];
    if (o.nth && o.nth >= 1 && o.nth <= distinct.length) return distinct[o.nth - 1];
    throw new AwError('bad_request', distinct.length ? `${distinct.length} controls have role='${o.role}'; add name='its text' or nth=N` : `nothing on this page has role='${o.role}'`, distinct.length ? listCandidates(distinct, refs, page) : 'view() shows the page');
  }
  let best = 0;
  const scored: { r: Resolved; s: number }[] = [];
  for (const r of pool) {
    let s = nameScore(r.act.l, target as string);
    for (const alt of r.act.al ?? []) s = Math.max(s, nameScore(alt, target as string));
    // a test id is an exact name the page's author gave the control
    if (r.act.tid && (o.testid ? r.act.tid === o.testid : norm(r.act.tid) === want)) s = Math.max(s, 95);
    else if (o.testid) continue;
    const fname = norm(fieldName(page, r.act));
    if (fname && fname === want) s = Math.max(s, 90);
    if (r.act.href && want.length > 5) s = Math.max(s, addressScore(r.act.href, String(target)));
    // the same words in another case are the same name, but for links, which are safe to tell apart by it
    if (s > 100 && r.act.k !== 'link') s = 100;
    if (!s || (o.agent && s <= PART)) continue;
    if (r.act.dis) s -= 20;
    scored.push({ r, s });
    if (s > best) best = s;
  }
  if (!scored.length && !o.testid && (o.verb === 'fill' || o.verb === 'select')) {
    // A field named only by the text beside it ("username: | {acct}", a table-layout form): that text is its label
    const by = pool.filter((r) => captionOf(r) === want);
    const near = by.length ? by : pool.filter((r) => captionOf(r).includes(want));
    if (near.length === 1) return near[0];
    // or the line of its own just above it (a placeholder or a label that no markup ties to the field)
    const under = pool.filter((r) => r.block.i[0] === r.act && r.index > 0 && norm(blockText(page.blocks[r.index - 1]).replace(/[:*]+\s*$/, '')) === want);
    if (under.length === 1) return under[0];
  }
  if (!scored.length && !o.testid && !o.role && (o.verb === 'click' || o.verb === 'check' || o.verb === 'uncheck')) {
    // a check box named only by the words after it
    const after = pool.filter((r) => TOGGLE.has(r.act.k) && trailerOf(r) === want);
    if (after.length === 1) return after[0];
  }
  if (!scored.length && o.verb === 'click' && !o.role && !o.testid) {
    // click('Date') on a field: to put the cursor in it, or to open what it opens
    try {
      return resolveTarget(page, refs, target, { ...o, verb: 'fill' });
    } catch (e) {
      if (e instanceof AwError && !/^nothing /.test(e.message)) throw e;
    }
  }
  if (!scored.length && o.agent && !o.testid && !o.role) {
    const r = meant(page, refs, pool, target as string, o);
    if (r) return r;
  }
  if (!scored.length) {
    let sugg = suggestions(pool, target as string, refs);
    if (sugg) sugg = `. Closest: ${sugg}`;
    else if (o.verb === 'fill' && pool.length) sugg = `. Fields here: ${pool.slice(0, 6).map((r) => `[${r.act.l}]${refs.of(r.act)}`).join(' ')}`;
    // the name of a choice in a list, taken for a field or a button
    const lists = pool.length || o.verb !== 'select' ? allActs(page).filter((r) => r.act.k === 'select' && r.act.opts?.some((x) => loose(x) === loose(target as string))) : [];
    const text = o.agent && o.verb !== 'select' && lists.length === 1 ? `'${target}' is a choice in the list {${lists[0].act.l}}: select(${refs.of(lists[0].act)}, '${String(target).replace(/'/g, "\\'")}')` : asText(page, target as string, refs);
    throw new AwError('bad_request', `nothing ${o.verb === 'fill' ? 'fillable' : 'clickable'} matches '${target}'${sugg}`, text || "find('words') searches the page; view() shows all of it");
  }
  // letter for letter tells links apart, never a link from the button that says the same
  if (best > 100 && scored.some((x) => x.s === 100 && x.r.act.k !== 'link')) {
    for (const x of scored) x.s = Math.min(x.s, 100);
    best = 100;
  }
  // fill() types: a box to type in goes before a list to choose from
  if (o.verb === 'fill' && scored.some((x) => x.s === best && x.r.act.k !== 'select')) for (const x of scored) if (x.r.act.k === 'select') x.s = 0;
  // one word that starts one name and stands in others ("History": "History of lighthouses", "View history") tells them
  // apart no better than chance
  const word = o.agent && best >= 64 && best <= 70 && !/\s/.test(want);
  // distinct candidates at the best score
  const top: Resolved[] = [];
  const seen = new Set<string>();
  for (const x of word ? [...scored].sort((a, b) => b.s - a.s) : scored) {
    if (x.s !== best && !(word && (x.s === 70 || x.s === 50 || (best < 70 && x.s >= 46)))) continue;
    // links that lead to the same page (a listing and its sponsored copy, tracking parameters aside) are one target
    const key = sameAs(page, x.r);
    if (seen.has(key)) continue;
    seen.add(key);
    top.push(x.r);
  }
  if (top.length === 1) {
    // near='Fjord Kettle' with the kettle on another page: the one "Add to cart" here belongs to something else
    if (o.near && !mentions(page, o.near)) throw new AwError('bad_request', `'${o.near}' is not on this page, so the one '${target}' here may belong to something else`, listCandidates(top, refs, page) + "\nleave out near= if that is the one you mean");
    return top[0];
  }
  if (o.nth && o.nth >= 1 && o.nth <= top.length) return top[o.nth - 1];
  if (o.near) {
    const near = o.near.toLowerCase();
    const hits: number[] = [];
    page.blocks.forEach((b, i) => {
      if (blockText(b).toLowerCase().includes(near)) hits.push(i);
    });
    if (hits.length) {
      // distance in lines, then (same line: several cards flattened together) in characters:
      // a control usually follows its item's name, so one after the text wins over one before it
      const cost = (r: Resolved): number => {
        let d = Infinity;
        for (const h of hits) {
          if (h === r.index) {
            d = Math.min(d, inlineDistance(r.block, r.act, near));
            continue;
          }
          const lo = Math.min(h, r.index);
          const hi = Math.max(h, r.index);
          // a heading in between means the control belongs to another item
          let headings = 0;
          for (let i = lo + 1; i <= hi; i++) if (page.blocks[i].k === 'h' && i !== h) headings++;
          d = Math.min(d, (hi - lo) * 100000 + (r.index < h ? 250000 : 0) + headings * 1000000);
        }
        return d;
      };
      const ranked = top.map((r) => ({ r, d: cost(r) })).sort((a, b) => a.d - b.d);
      if (ranked[0].d <= 8 * 100000 + 250000 && (ranked.length === 1 || ranked[1].d > ranked[0].d)) return ranked[0].r;
    }
    throw new AwError('bad_request', `'${target}' matches ${top.length} things and none is near '${o.near}'`, listCandidates(top, refs, page));
  }
  // a form's submit shown twice (above and below its fields) is one target; so is, of several, the one in the form
  // the agent has just filled in
  const inForm = top.filter((r) => r.act.form !== undefined && r.act.k === 'button' && (o.form === undefined || r.act.form === o.form));
  if (inForm.length && inForm.every((r) => r.act.form === inForm[0].act.form && r.act.type === inForm[0].act.type) && (inForm.length === 1 || sameSubmit(page, inForm)) && (inForm.length === top.length || o.form !== undefined)) return inForm[0];
  const main = o.agent && new Set(top.map((r) => loose(r.act.l))).size > 1 ? undefined : primaryControl(page, top);
  if (main) return main;
  // a link that stands in the footer once more: the one on the page itself
  const above = top.filter((r) => r.block.r !== 'footer');
  if (o.agent && above.length === 1 && top.every((r) => r.act.k === 'link')) {
    o.say?.(`took [${above[0].act.l}]${refs.of(above[0].act)}, not the one of that name in the footer`);
    return above[0];
  }
  throw new AwError('bad_request', `'${target}' matches ${top.length} things; use the number, or near='text on the same line'`, listCandidates(top, refs, page));
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** Controls with one key are one target: links to one page, and a search box shown twice (above and below the page). */
function sameAs(page: Page, r: Resolved): string {
  if (r.act.k === 'link' && r.act.href) return 'L' + destKey(r.act.href);
  const f = r.act.form !== undefined ? page.forms[r.act.form] : undefined;
  const name = fieldName(page, r.act);
  if (r.act.k !== 'input' || !f || f.js || f.method !== 'GET' || !name || f.fields.filter((x) => !/^(hidden|submit|button)$/.test(x.type)).length !== 1) return r.act.f;
  return `F${f.action} ${name}`;
}

/**
 * A target written as an address or a piece of one ('/dp/B01', 'example.org/x', the last part of the path). Not words that
 * happen to be in an address: on a page of search results every link carries the words searched for.
 */
function addressScore(href: string, target: string): number {
  const t = target.toLowerCase().trim();
  if (/\s/.test(t)) return 0;
  const h = href.toLowerCase();
  if (/[/?=]/.test(t) || /\.[a-z]{2,}$/.test(t)) return h.includes(t) ? 60 : 0;
  return h.split(/[?#]/)[0].split('/').slice(3).includes(t) ? 45 : 0;
}

/** Nothing has the name an agent wrote. The one control it can only mean, or nothing: never one of several. */
function meant(page: Page, refs: SessionRefs, pool: Resolved[], target: string, o: ResolveOpts): Resolved | undefined {
  const one = (rs: Resolved[]): Resolved | undefined => (new Set(rs.map((r) => sameAs(page, r))).size === 1 ? rs[0] : undefined);
  const took = (r: Resolved | undefined): Resolved | undefined => {
    if (r) o.say?.(`took [${r.act.l.length > 80 ? r.act.l.slice(0, 79) + '…' : r.act.l}]${refs.of(r.act)} for '${target.length > 60 ? target.slice(0, 59) + '…' : target}'`);
    return r;
  };
  const bare = withoutRole(target);
  if (bare) {
    const named = pool.filter((r) => nameScore(r.act.l, bare) >= 97 || r.act.al?.some((a) => nameScore(a, bare) >= 97));
    if (one(named)) return one(named);
  }
  // a list named by what it stands at: select('Any price', 'Under $50')
  if (o.verb === 'select') {
    const at = pool.filter((r) => r.act.k === 'select' && r.act.val !== undefined && loose(r.act.val) === loose(target));
    if (one(at)) return one(at);
  }
  // a name cut short: links only, a button is pressed by its own name
  const links = pool.filter((r) => r.act.k === 'link' && !r.act.dis);
  const cut = one(links.filter((r) => cutShort(r.act.l, target)));
  if (cut) return took(cut);
  if (o.verb === 'click') {
    // 'View cart' for the link [Cart (1)]
    const place = /^(?:view|open|show|see|visit|go to)\s+(?:the |my |your )?(\S.*)$/i.exec(target.trim())?.[1];
    const to = place && one(links.filter((r) => nameScore(r.act.l, place) >= 96));
    if (to) return took(to);
    // a page's title as a search result gives it, "Academic Calendars - University of Rochester", on that very site
    const [first, ...site] = target.split(/\s+[-\u2013\u2014|\u00b7]\s+/);
    const here = loose(`${page.title} ${hostOf(page.url).replace(/\./g, ' ')}`).split(' ');
    if (site.length && loose(first).includes(' ') && loose(site.join(' ')).split(' ').every((w) => here.includes(w))) {
      const page1 = one(links.filter((r) => nameScore(r.act.l, first) >= 70));
      if (page1) return took(page1);
    }
  }
  if (o.verb === 'fill' && anyField(target, hostOf(page.url))) {
    const fields = pool.filter((r) => (r.act.k === 'input' || r.act.k === 'textarea') && !r.act.dis && (r.act.type === undefined || /^(text|search|url)$/.test(r.act.type)));
    const search = fields.filter((r) => r.act.type === 'search' || /search|query|keyword|\bfind\b/.test(norm([r.act.l, ...(r.act.al ?? []), fieldName(page, r.act)].join(' '))));
    return took(one(search) ?? (fields.length === 1 ? fields[0] : undefined));
  }
  return undefined;
}

/** words that say "a list", not which */
const ANY_LIST = /^(?:select|choose|pick|option|options|list|menu|dropdown|drop|down|filter|filters|by|the|a|an|of|for)$/;

/**
 * select('Year', '2010') where the years are links or buttons and not a list: the one control with that very name, if it
 * stands under words that name the choice. `fresh`: what opened when the control was clicked, so where it stands says enough.
 */
export function offered(page: Page, target: string, want: string, fresh?: Set<string>): Resolved | undefined {
  const hits = allActs(page).filter((r) => (r.act.k === 'link' || r.act.k === 'button' || r.act.k === 'click' || r.act.k === 'radio') && !r.act.dis && (fresh ? !fresh.has(r.act.f) : r.block.r !== 'footer') && nameScore(r.act.l, want) >= 97);
  if (new Set(hits.map((r) => sameAs(page, r))).size !== 1) return undefined;
  if (fresh) return hits[0];
  const words = loose(target).split(' ').filter((w) => w.length > 2 && !ANY_LIST.test(w)).map((w) => w.replace(/s$/, ''));
  // the line it stands on and the four lines of text above it; the other choices in between are no text
  const text = (b: Block) => b.i.filter((x) => typeof x === 'string').join(' ').trim();
  const lines = [text(hits[0].block)];
  for (let i = hits[0].index - 1, far = 0; i >= 0 && far < 4 && hits[0].index - i < 60; i--) if (text(page.blocks[i])) lines.push(text(page.blocks[i])), far++;
  const about = loose(lines.join(' ')).split(' ');
  return words.length && words.every((w) => about.some((a) => a === w || a === w + 's')) ? hits[0] : undefined;
}

/** Every word of `near` is somewhere on the page (its title counts): loose on wording, not on what is there. */
function mentions(page: Page, near: string): boolean {
  const words = (x: string) => x.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const here = new Set(words(page.title + ' ' + page.blocks.map((b) => blockText(b)).join(' ')));
  return words(near).every((w) => here.has(w));
}

/** Submit buttons of one form that send the same thing: none carries a name and value of its own. */
function sameSubmit(page: Page, rs: Resolved[]): boolean {
  return rs.every((r) => r.act.js === undefined && r.act.href === undefined && !fieldName(page, r.act));
}

/**
 * A detail page (one product, one article) has its own control under the page title and the same
 * control repeated on related-item cards further down. The page's own one wins when it is the only
 * candidate in the title's section and is not itself one of a repeated group of items.
 */
function primaryControl(page: Page, top: Resolved[]): Resolved | undefined {
  const bs = page.blocks;
  const isH1 = (b: Block) => b.k === 'h' && (b.lv ?? 9) === 1;
  let h = bs.findIndex((b) => isH1(b) && b.r === 'main');
  if (h < 0) h = bs.findIndex(isH1);
  if (h < 0 || bs.filter(isH1).length > 1) return undefined;
  let end = bs.length;
  for (let i = h + 1; i < bs.length; i++) {
    if (bs[i].k === 'h' && (bs[i].lv ?? 9) <= 2) {
      end = i;
      break;
    }
  }
  const inside = top.filter((r) => r.index > h && r.index < end && r.block.r !== 'nav' && r.block.r !== 'header' && r.block.r !== 'footer');
  if (inside.length !== 1 || inside[0].block.g !== undefined) return undefined;
  // the others must sit after the section (related items), not before it (a site-wide bar)
  if (top.some((r) => r !== inside[0] && r.index < h && r.block.r === 'main')) return undefined;
  return inside[0];
}

/** The words are on the page, but as text: the line they are in, with the controls it has. */
function asText(page: Page, target: string, refs: SessionRefs): string {
  const want = ` ${loose(target)} `;
  if (want.length < 6) return '';
  const lines = page.blocks.filter((b) => b.r !== 'cookie' && ` ${loose(b.i.filter((x) => typeof x === 'string').join(' '))} `.includes(want));
  if (!lines.length) return '';
  const b = lines.sort((x, y) => blockText(x).length - blockText(y).length)[0];
  const line = blockText(b);
  const acts = b.i.filter((x): x is Act => typeof x !== 'string').slice(0, 3).map((a) => `[${a.l.slice(0, 40)}]${refs.of(a)}`);
  return `it is text here, not a control: "${line.length > 90 ? line.slice(0, 89) + '…' : line}"${acts.length ? ` (on that line: ${acts.join(' ')})` : ''}`;
}

/** The candidates, each with what tells it from the others: its line, else the heading above it, else where it leads. */
function listCandidates(top: Resolved[], refs: SessionRefs, page: Page): string {
  const shown = top.slice(0, 8);
  const under = (r: Resolved): string => {
    for (let i = r.index; i >= 0; i--) if (page.blocks[i].k === 'h') return blockText({ i: page.blocks[i].i.filter((x) => typeof x === 'string') }) || blockText(page.blocks[i]);
    return '';
  };
  const leads = (r: Resolved): string => {
    if (r.act.k !== 'link' || !r.act.href) return '';
    try {
      const u = new URL(destKey(r.act.href));
      const own = shown.every((x) => x.act.href?.startsWith(u.origin + '/')) ? '' : u.host;
      const s = own + u.pathname + u.search;
      return s.length > 60 ? '…' + s.slice(-59) : s;
    } catch {
      return '';
    }
  };
  const region = (r: Resolved): string => (r.block.r === 'main' || r.block.r === 'other' || shown.every((x) => x.block.r === r.block.r) ? '' : ` (${r.block.r})`);
  // several of them on one line (rows run together): the words just before each
  const before = (r: Resolved): string => {
    if (!shown.some((x) => x !== r && x.block === r.block)) return '';
    const at = r.block.i.indexOf(r.act);
    const t = at > 0 ? r.block.i[at - 1] : '';
    return (typeof t === 'string' ? t : t.l).replace(/^[\s|·]+|[\s|·]+$/g, '').slice(-60);
  };
  const said: string[] = shown.map(() => '');
  for (const tell of [(r: Resolved) => (before(r) ? `after "${before(r)}"` : context(r, r.act) ? `in "${context(r, r.act)}"` : ''), (r: Resolved) => (under(r) ? `under "${under(r).slice(0, 60)}"` : ''), (r: Resolved) => (leads(r) ? `→ ${leads(r)}` : '')]) {
    const whole = shown.map((r, i) => r.act.l + region(r) + said[i]);
    if (said.every(Boolean) && new Set(whole).size === whole.length) break;
    const next = shown.map(tell);
    // what says the same of all of them says nothing
    if (new Set(next).size > 1 || !said.some(Boolean)) next.forEach((x, i) => whole.filter((w) => w === whole[i]).length > 1 || !said[i] ? (said[i] = x || said[i]) : 0);
  }
  const lines = shown.map((r, i) => `[${r.act.l}]${refs.of(r.act)}${region(r)}${said[i] ? ' ' + said[i] : ''}`);
  if (top.length > 8) lines.push(`… +${top.length - 8} more`);
  return lines.join('\n');
}

function suggestions(pool: Resolved[], want: string, refs: SessionRefs): string {
  const names = new Map<string, Resolved>();
  for (const r of pool) if (!names.has(loose(r.act.l))) names.set(loose(r.act.l), r);
  const seen = new Map<string, number>();
  for (const l of names.keys()) for (const w of new Set(l.split(' '))) seen.set(w, (seen.get(w) ?? 0) + 1);
  const rare = (w: string): number => Math.log(2 + names.size / (1 + (seen.get(w) ?? 0)));
  const best = [...names.values()].map((r) => ({ r, s: likeness(r.act.l, want, rare) })).filter((x) => x.s >= 0.25).sort((a, b) => b.s - a.s);
  return best.slice(0, 4).filter((x) => x.s >= best[0].s * 0.6).map(({ r }) => `[${r.act.l}]${refs.of(r.act)}`).join(' ');
}
