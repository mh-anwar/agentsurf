// Verb pack: the data behind the page.
//
//   data()                                  the JSON this page's own scripts loaded with GET: name, rows, fields
//   data('products')                        its rows, each field name printed once
//   data('products', find='usb hub')        only the rows with all the words
//   data('products', page=2, limit=100)     the same address asked again by the page with other query parameters
//   data('products', set='filter[a]=1')     … for names that are not plain words, or are options here
//   data('products', fields='name,price')   these fields only
//
// A script-built list often shows 20 of the 200 rows it loaded, or cuts what a row says. Reading what the page read costs
// one step instead of scrolling and paging. What may be asked again, and how, is decided in source.ts and the engines.
// find() and records() that miss say in one line when the answer is in this data.

import { sameWord, terms, renderLine } from '../render.ts';
import { isObj, JsonWriter, parseJson, type J, type JObj } from '../readers/json.ts';
import { Emitter } from '../readers/util.ts';
import { flagInjections, type RunCtx, type RuntimeImpl, type VerbHandler } from '../runtime.ts';
import type { Step } from '../dsl.ts';
import { estimateTokens } from '../tokens.ts';
import { blockText } from '../blocks.ts';
import { registrable } from '../net/psl.ts';
import { AwError, type Page } from '../types.ts';
import { actsNotReads, type PageData } from './source.ts';

/** options of the step itself; any other name is a query parameter */
const OWN = new Set(['find', 'fields', 'set', 'confirm', '_quoted', '_fp']);
const PAGING = /^(?:page|p|pg|offset|start|skip|from|cursor|after|limit|size|per_?page|page_?size|page_?(?:no|num|number|index)|rows|count|take|first)$/i;
const TOTAL = /^(?:total|count|total_?(?:count|results|items|hits|rows|records|elements|size)?|num_?(?:found|results|hits)|nb_?hits|hits|results_?count|found)$/i;
/** fields whose value is a credential, whatever it looks like ("nextPageToken" pages, it does not sign in) */
const SECRET = /(?:token|secret|passw(?:or)?d|passphrase|pwd|api[-_]?key|access[-_]?key|private[-_]?key|session[-_]?(?:id|key)|sid|cookie|signature|credentials?|authorization|jwt|otp|cvv2?|cvc2?|nonce)$/i;
const PAGE_TOKEN = /^(?:next|prev|previous|page|cursor|continuation)/i;
const JWT = /\beyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]*)?/g;
const MASK = '***';

const str = (a: unknown) => (a === undefined || a === null ? '' : String(a));
const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const siteOf = (url: string) => registrable(new URL(url).hostname);
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

export function register(rt: RuntimeImpl): void {
  rt.register('data', data);
  for (const verb of ['find', 'records']) {
    const own = rt.verbHandler(verb);
    if (own) rt.register(verb, withHint(own));
  }
  rt.hooks.push({ step: (rc, step) => void lastVerb.set(rc, step.verb), end: sayPart });
}

// ───────────────────────────── one answer ─────────────────────────────

export interface Source {
  id: string;
  url: string;
  /** what data('…') calls it: the end of its path, as much as makes it unlike the others */
  name: string;
  value: J;
  /** the list of records in it, if there is one */
  rows?: JObj[];
  /** what the answer says there are in all, when that is more than `rows` */
  total?: number;
  /** the page shows what is in it, as far as text can tell */
  shown?: boolean;
  /** fields worth knowing of that the rows on the page have and the page does not show, and the field that names a row */
  extra?: { fields: string[]; by: string };
  /** how many of the rows are in the page's text */
  onPage?: number;
  /** from the page's own site */
  own?: boolean;
  /** 0 for the answer that came last, then 1, 2 … */
  age?: number;
  /** what an id in its address stands for, by another answer of this page: "ITV1" for /channels/htpp/schedule */
  whose?: string;
  /** short values beside the list: page, next, total */
  beside: [string, string][];
  raw: string;
}

/** A credential by its field's name. A short word called "token" or "signature" is not one ({ token: 'USDC' }). */
function secretField(k: string, x: J): boolean {
  if (!SECRET.test(k) || PAGE_TOKEN.test(k) || x === null || typeof x === 'boolean' || x === '') return false;
  return /pass|pwd|secret|otp|cv[vc]/i.test(k) || typeof x === 'object' || String(x).length >= 8;
}

/** Credentials by the name of their field, and anything shaped like a JWT. */
export function maskValue(v: J, depth = 0): J {
  if (typeof v === 'string') return v.length > 20 && v.includes('eyJ') ? v.replace(JWT, MASK) : v;
  if (v === null || typeof v !== 'object' || depth > 40) return v;
  if (Array.isArray(v)) return v.map((x) => maskValue(x, depth + 1));
  // (fromEntries: a key called __proto__ stays a key)
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, secretField(k, x) ? MASK : maskValue(x, depth + 1)]));
}

/** The query as it may be shown: credentials and long opaque values masked. */
export function shownQuery(url: string): string {
  const u = new URL(url);
  const out: string[] = [];
  for (const [k, v] of u.searchParams) {
    const opaque = v.length > 60 || (v.length >= 20 && /\d/.test(v) && /[a-z]/i.test(v) && !/[\s,]/.test(v));
    out.push(`${k}=${(SECRET.test(k) || /^(?:key|sig|auth|hash)$/i.test(k)) && !PAGE_TOKEN.test(k) ? MASK : opaque ? '…' : v}`);
  }
  return out.length ? '?' + out.join('&') : '';
}

/** The biggest list of records in an answer, near its top. */
function mainList(v: J): { rows: JObj[]; parent?: JObj } | undefined {
  let best: { rows: JObj[]; parent?: JObj; w: number } | undefined;
  const look = (x: J, parent: JObj | undefined, depth: number) => {
    if (depth > 5 || x === null || typeof x !== 'object') return;
    if (Array.isArray(x)) {
      // GraphQL connections: edges [{ node: {…} }]
      const rows = x.filter(isObj).map((r) => (isObj(r.node) && Object.keys(r).length <= 2 ? r.node : r));
      if (rows.length && rows.length >= x.length * 0.8) {
        const w = rows.length * Math.min(8, Object.keys(rows[0]).length) * (depth <= 3 ? 1 : 0.5);
        if (!best || w > best.w) best = { rows, parent, w };
      }
      return;
    }
    for (const c of Object.values(x)) look(c, x, depth + 1);
  };
  look(v, undefined, 0);
  return best;
}

export function toSource(d: PageData & { text: string }): Source | undefined {
  let value: J;
  try {
    value = maskValue(parseJson(d.text).value);
  } catch {
    return undefined;
  }
  if (value === null || typeof value !== 'object') return undefined;
  const list = mainList(value);
  const src: Source = { id: d.id, url: d.url, name: '', value, beside: [], raw: d.text };
  // one row is a list only when the answer is about lists
  if (list && (list.rows.length > 1 || Array.isArray(value) || Object.keys(value).length <= 4)) {
    src.rows = list.rows;
    // counts stand beside the list, or beside what holds it ({ data: [...], meta: { total: 340 } })
    const near = new Map<string, J>();
    const take = (o: JObj | undefined, deep: boolean) => {
      for (const [k, x] of Object.entries(o ?? {})) {
        if (isObj(x)) {
          if (deep) take(x, false);
        } else if (x !== null && !Array.isArray(x) && !near.has(k)) near.set(k, x);
      }
    };
    take(list.parent, true);
    if (isObj(value) && value !== list.parent) take(value, true);
    for (const [k, x] of near) {
      if (TOTAL.test(k) && typeof x === 'number' && x > src.rows.length) src.total ??= x;
      if ((TOTAL.test(k) || PAGING.test(k) || /next|cursor|more/i.test(k)) && String(x).length <= 80 && src.beside.length < 5) src.beside.push([k, String(x)]);
    }
  }
  return src;
}

/** Short names, unlike each other: "products", "v2/products" next to "v1/products". */
function nameAll(list: Source[]): Source[] {
  const segs = list.map((s) => new URL(s.url).pathname.split('/').filter(Boolean));
  list.forEach((s, i) => {
    const mine = segs[i];
    let n = 1;
    // an id says nothing alone: "products/12"
    while (n < mine.length && !/[a-z]{2}/i.test(mine[mine.length - n])) n++;
    const at = (x: string[], k: number) => x.slice(-k).join('/');
    while (n < mine.length && segs.some((o, j) => j !== i && at(o, n) === at(mine, n))) n++;
    s.name = clip(at(mine, n) || new URL(s.url).host, 60);
  });
  return list;
}

/** Does the page show this answer? Half of its first rows (or two values of an object) are words of the page. */
export function isShown(s: Source, text: string): boolean {
  if (!s.rows) return isObj(s.value) && Object.values(s.value).filter((v) => typeof v === 'string' && names(v) && text.includes(v.trim().toLowerCase())).length >= 2;
  // by the field that tells the rows apart (a name, a title): "keyboards" on every row says nothing about one of them
  const some = s.rows.slice(0, 500);
  let best = 0;
  let by = '';
  for (const k of Object.keys(s.rows[0])) {
    const vs = some.map((r) => r[k]).filter((v): v is string => typeof v === 'string' && names(v));
    if (vs.length < some.length * 0.8 || new Set(vs).size < vs.length * 0.8) continue;
    const on = vs.filter((v) => text.includes(v.trim().toLowerCase())).length;
    if (on > best) [best, by] = [on, k];
  }
  s.onPage = best;
  const shown = best * 2 >= Math.min(some.length, 6);
  if (shown && best >= 3) {
    const fields = beyond(some.filter((r) => typeof r[by] === 'string' && text.includes((r[by] as string).trim().toLowerCase())).slice(0, 40), text);
    if (fields.length) s.extra = { fields, by };
  }
  return shown;
}

/** fields people ask for by these names; dates are left out, because a page writes them another way than its data does */
const CLEAR = /(?:^|[_.])(?:(?:min|max|lowest|highest|sale|list|regular|original|unit|base)[a-z]*_)*(?:[a-z]+_)?(?:price|cost|fee|fare|salary|wage|rating|score|review_count|reviews|stock|inventory|quantity|capacity|seats|phone|telephone|email|address|discount|calories|mileage)(?:_(?:min|max|from|to|low|high|value|average|avg|count|range))?$/;
const snake = (k: string): string => k.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

/** What of a value a page could show, as it would be written: 3350 as "3350", "3,350" and "33.50". */
function written(v: J): string[] {
  if (typeof v === 'number') return [String(v), v.toFixed(2), v.toLocaleString('en-US'), ...(Number.isInteger(v) && v >= 100 ? [(v / 100).toFixed(2)] : [])];
  if (typeof v === 'string') return v.trim() ? [v.trim().toLowerCase()] : [];
  return v !== null && typeof v === 'object' ? Object.values(v).flatMap((x) => (x !== null && typeof x === 'object' ? [] : written(x))) : [];
}

/** At most three fields with a clear name whose values stand in many of these rows and nowhere on the page. */
export function beyond(rows: JObj[], text: string): string[] {
  const at = new Map<string, { has: number; hidden: number; values: Set<string> }>();
  const look = (o: JObj, depth: number): void => {
    for (const [k, v] of Object.entries(o)) {
      if (v === null || typeof v === 'boolean' || v === MASK) continue;
      const nested = isObj(v) && Object.values(v).some((x) => isObj(x));
      if (CLEAR.test(snake(k)) && !Array.isArray(v) && !nested) {
        const said = written(v);
        if (!said.length || said[0].length > 60 || /^https?:/.test(said[0])) continue;
        let f = at.get(k);
        if (!f) at.set(k, (f = { has: 0, hidden: 0, values: new Set() }));
        f.has++;
        f.values.add(said.join(' '));
        if (!said.some((x) => text.includes(x))) f.hidden++;
      } else if (isObj(v) && depth < 3) look(v, depth + 1);
    }
  };
  for (const r of rows) look(r, 0);
  // available_max_price beside max_price tells little more
  for (const k of [...at.keys()]) if ([...at.keys()].some((x) => x !== k && snake(k).endsWith('_' + snake(x)))) at.delete(k);
  const out = [...at].filter(([, f]) => f.values.size > 1 && f.hidden >= 2 && f.hidden * 3 >= f.has && f.has * 2 >= rows.length).map(([k]) => k);
  return out.length <= 5 ? out.slice(0, 3) : [];
}

/** The call that shows them says which they are. */
function sayExtra(s: Source): string | undefined {
  return s.extra && `in its data and not on the page: data(${quote(s.name)}, fields=${quote([s.extra.by, ...s.extra.fields].join(','))})`;
}

/** A field by its name, or by the last part of its name when it stands deeper in the row (ticket.max_price). */
function fieldOf(o: JObj, want: string, depth = 0): J | undefined {
  const own = Object.keys(o).find((k) => k.toLowerCase() === want);
  if (own !== undefined) return o[own];
  const dot = want.indexOf('.');
  if (dot > 0) {
    const head = Object.keys(o).find((k) => k.toLowerCase() === want.slice(0, dot));
    return head !== undefined && isObj(o[head]) ? fieldOf(o[head], want.slice(dot + 1), 3) : undefined;
  }
  if (depth < 3) for (const v of Object.values(o)) {
    const x = isObj(v) ? fieldOf(v, want, depth + 1) : undefined;
    if (x !== undefined) return x;
  }
  return undefined;
}
/** the last part of an address with letters in it: what several answers of one kind share (/a1/schedule, /b2/schedule) */
const kind = (s: Source): string => new URL(s.url).host + ' ' + (new URL(s.url).pathname.split('/').filter((x) => /[a-z]{2}/i.test(x)).pop() ?? '');

const ID_FIELD = /^(?:_?id|uuid|guid|slug|code|key|sid)$/i;
const NAME_FIELD = /^(?:name|title|label|display_?name|full_?name)$/i;

/** id -> name, for every object of these answers that has both */
export function namesOfIds(srcs: Pick<Source, 'value'>[]): Map<string, string> {
  const out = new Map<string, string>();
  let left = 20_000;
  const look = (v: J, depth: number): void => {
    if (v === null || typeof v !== 'object' || depth > 8 || left-- < 0) return;
    if (!Array.isArray(v)) {
      const es = Object.entries(v);
      const name = es.find(([k, x]) => NAME_FIELD.test(k) && typeof x === 'string' && x.trim() && x.length <= 80)?.[1] as string | undefined;
      if (name) for (const [k, x] of es) if (ID_FIELD.test(k) && (typeof x === 'string' || typeof x === 'number') && String(x).length > 1 && !out.has(String(x))) out.set(String(x), name.trim());
    }
    for (const c of Object.values(v)) look(c, depth + 1);
  };
  for (const s of srcs) look(s.value, 0);
  return out;
}

const names = (v: string) => v.length > 3 && v.length < 200 && !/^https?:|^[0-9a-f-]{16,}$/i.test(v);

export const pageText = (page: Pick<Page, 'blocks' | 'title'>) => [page.title, ...page.blocks.map(blockText)].join('\n').toLowerCase();

/** What the live page has loaded: what it shows first, then its own site's, lists before objects. Empty without scripts. */
export async function sources(rc: RunCtx): Promise<Source[]> {
  const p = rc.rec.page;
  if (!p || !rc.isLive()) return [];
  const eng = rc.engine(p.tier);
  if (!eng.pageData || !eng.live?.(rc.ctx.id)) return [];
  const got = await eng.pageData(rc.ctx);
  const out = got.filter((d): d is PageData & { text: string } => d.text !== undefined).flatMap((d, age) => {
    const s = toSource({ ...d, text: rc.guard.redact(d.text) });
    return s ? [{ ...s, age }] : [];
  });
  const text = pageText(p);
  const site = siteOf(p.url);
  for (const s of out) {
    s.shown = isShown(s, text);
    s.own = siteOf(s.url) === site;
  }
  // answers of one kind (a schedule for each channel) stand together, the last one that came first
  const kinds = new Map<string, Source[]>();
  for (const s of out) kinds.set(kind(s), [...(kinds.get(kind(s)) ?? []), s]);
  const ids = [...kinds.values()].some((k) => k.length > 1) ? namesOfIds(out) : undefined;
  if (ids?.size) for (const s of out) s.whose = new URL(s.url).pathname.split('/').reverse().map((x) => ids.get(x)).find(Boolean);
  const w = (s: Source) => (s.shown ? 4 : 0) + (s.own ? 2 : 0) + (s.rows ? 1 : 0);
  const best = new Map([...kinds].map(([k, xs]) => [k, [Math.max(...xs.map(w)), Math.max(...xs.map((x) => x.rows?.length ?? 0))]]));
  const of = (s: Source) => best.get(kind(s))!;
  return nameAll(out).sort((a, b) => of(b)[0] - of(a)[0] || of(b)[1] - of(a)[1] || (kind(a) < kind(b) ? -1 : kind(a) > kind(b) ? 1 : a.age! - b.age!));
}

// ───────────────────────────── data() ─────────────────────────────

/** its name, and whose it is when the page says so: "htpp/schedule (ITV1)" */
const titled = (s: Source): string => s.name + (s.whose && !s.name.toLowerCase().includes(s.whose.toLowerCase()) ? ` (${clip(s.whose, 40)})` : '');

function about(s: Source): string {
  const what = s.rows ? `${s.rows.length}${s.total ? ` of ${s.total}` : ''} row${s.rows.length === 1 ? '' : 's'}: ${clip(Object.keys(s.rows[0]).slice(0, 12).join(', '), 160)}` : `one object: ${clip(Object.keys(s.value as object).slice(0, 12).join(', '), 160)}`;
  return `${titled(s)}${shownQuery(s.url)} - ${what}`;
}

/** The page's own answers with what is in them; settings, trackers and widgets of other sites by name only. */
function listing(srcs: Source[]): string {
  const own = srcs.filter((s) => s.shown || s.own).slice(0, 8);
  const rest = srcs.filter((s) => !own.includes(s));
  return [...own.map((s) => about(s) + (s.shown ? '' : ' (not on the page)')), ...(rest.length ? [`${own.length ? 'also' : 'only from other sites, and not on the page'}: ${clip(rest.map((s) => s.name).join(', '), 200)}`] : [])].join('\n');
}

const textOf = (v: J): string => (v === null ? '' : typeof v !== 'object' ? String(v) : Object.values(v).map(textOf).join(' '));
export function rowsWith(rows: JObj[], q: string): JObj[] {
  const want = [...new Set(terms(q))];
  if (!want.length) return rows;
  return rows.filter((r) => {
    const have = terms(textOf(r));
    return want.every((w) => have.some((h) => sameWord(h, w)));
  });
}

/** The query parameters a step names, spelled as written (the parser lower-cases option names). */
function params(step: Step): [string, string][] {
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(step.opts)) {
    if (OWN.has(k)) continue;
    const written = new RegExp(`[(,{\\s]["']?(${k})["']?\\s*[=:]`, 'i').exec(step.src)?.[1] ?? k;
    out.push([written, str(v)]);
  }
  for (const [k, v] of new URLSearchParams(str(step.opts.set).replace(/^\?/, ''))) out.push([k, v]);
  return out;
}

/** Ask one of the page's own addresses again, with these parameters changed ('' takes one out). */
async function again(rc: RunCtx, src: Source, change: [string, string][]): Promise<Source> {
  const u = new URL(src.url);
  for (const [k, v] of change) {
    const name = [...u.searchParams.keys()].find((x) => x === k) ?? [...u.searchParams.keys()].find((x) => x.toLowerCase() === k.toLowerCase()) ?? k;
    if (v === '') u.searchParams.delete(name);
    else u.searchParams.set(name, v);
  }
  if (u.href === src.url) return src;
  const why = actsNotReads(u.href);
  if (why) throw new AwError('policy', `data() only reads, and ${why}`, 'use the control on the page for it');
  // the same questions open() asks: is this data allowed to go there, and is the address allowed
  await rc.outflow(u.pathname + u.search, u.origin);
  const step = await rc.guard.checkStep({ verb: 'open', origin: new URL(rc.page.url).origin, dest: u.href, method: 'GET' });
  if (!step.ok) throw new AwError('policy', step.reason);
  if (step.warn) rc.note(step.warn);
  const v = await rc.guard.checkUrl(u.href, 'sub');
  if (!v.ok) throw new AwError('policy', v.reason);
  const [got] = await rc.engine(rc.page.tier).pageData!(rc.ctx, { id: src.id, url: u.href });
  rc.fetches++;
  const names = change.map(([k]) => `${k}=`).join(', ');
  if (got.status >= 400) throw new AwError('net', `${src.name} answered HTTP ${got.status} with ${names}`, `the page itself asked ${src.name}${shownQuery(src.url)}`);
  const text = rc.guard.redact(got.text ?? '');
  const next = toSource({ ...got, text });
  if (!next) throw new AwError('net', `${src.name} did not answer with JSON this time`);
  if (text === src.raw) rc.note(`the same answer as without ${names}: this address may not know ${change.length === 1 ? 'it' : 'them'}`);
  next.name = src.name;
  next.whose = src.whose;
  return next;
}

async function data(rc: RunCtx, step: Step): Promise<void> {
  if (!rc.isLive()) {
    if (!rc.page.stats.scripts) throw new AwError('bad_request', 'this page loads no data: it has no scripts', 'its content is all in view(), find() and records()');
    await rc.escalate("data() is what the page's scripts load");
  } else await rc.ensureLive();
  const srcs = await sources(rc);
  if (!srcs.length) throw new AwError('bad_request', 'this page has loaded no JSON with GET that can be read here (POST answers and those over 2 MB are left out)', 'read it with find(), records() or view()');
  const arg = step.args.length ? str(step.args[0]).trim() : '';
  const find = str(step.opts.find);
  const change = params(step);
  if (!arg && !find && !change.length && (srcs.length > 1 || !srcs[0].rows)) {
    rc.emit(`JSON this page loaded; data('name') shows it, data('name', find='words', page=2) filters it or asks with another query:\n${listing(srcs)}`);
    return;
  }
  const lc = arg.toLowerCase();
  let hits = !arg ? srcs : srcs.filter((s) => s.name.toLowerCase() === lc);
  if (!hits.length) hits = srcs.filter((s) => s.whose?.toLowerCase() === lc);
  if (!hits.length) hits = srcs.filter((s) => s.url.toLowerCase().includes(lc));
  if (!hits.length && /^\d+$/.test(arg) && srcs[Number(arg) - 1]) hits = [srcs[Number(arg) - 1]];
  if (!hits.length) throw new AwError('bad_request', `the page loaded nothing called '${clip(arg, 40)}'`, `it has: ${srcs.map((s) => s.name).join(', ')}`);
  let src = hits[0];
  if (find && !change.length && hits.length > 1) src = hits.find((s) => s.rows && rowsWith(s.rows, find).length) ?? src;
  // page=2 is for the list that is asked by page
  else if (change.length && hits.length > 1) src = hits.find((s) => change.every(([k]) => new RegExp(`[?&]${k.replace(/[^\w-]/g, '.')}=`, 'i').test(s.url))) ?? src;
  // one of several of a kind: which one this is, and what the others are called
  const alike = srcs.filter((s) => s !== src && kind(s) === kind(src));
  if (alike.length && src.name.toLowerCase() !== lc) rc.note(`${titled(src)} is ${src.age! < Math.min(...alike.map((s) => s.age!)) ? 'the last' : 'one'} of ${alike.length + 1} the page loaded; the others: ${clip(alike.map(titled).join(', '), 240)}`);
  if (change.length) src = await again(rc, src, change);
  show(rc, src, find, str(step.opts.fields));
}

function show(rc: RunCtx, src: Source, find: string, fields: string): void {
  let head = `${titled(src)}${shownQuery(src.url)}`;
  let value: J = src.value;
  if (src.rows) {
    const rows = find ? rowsWith(src.rows, find) : src.rows;
    head += `: ${find ? `${rows.length} of ${src.rows.length} rows with '${clip(find, 60)}'` : `${src.rows.length} rows`}`;
    if (src.beside.length) head += ` (${src.beside.map(([k, v]) => `${k} ${v}`).join(', ')})`;
    value = rows;
    if (!rows.length) return rc.emit(head + (src.total ? `; the page loaded ${src.rows.length} of ${src.total}` : ''));
  }
  const want = fields.split(/[,\s]+/).filter(Boolean).map((f) => f.toLowerCase());
  if (want.length) {
    const pick = (o: JObj): JObj =>
      Object.fromEntries([
        ...Object.entries(o).filter(([k]) => want.includes(k.toLowerCase())),
        // (asked for by a name that stands deeper in the row)
        ...want.filter((f) => !Object.keys(o).some((k) => k.toLowerCase() === f)).flatMap((f): [string, J][] => {
          const v = fieldOf(o, f);
          return v === undefined ? [] : [[f, v]];
        }),
      ]);
    const cut = Array.isArray(value) ? (value as JObj[]).map(pick) : pick(value as JObj);
    const none = Array.isArray(cut) ? !cut.some((r) => Object.keys(r).length) : !Object.keys(cut).length;
    if (none) throw new AwError('bad_request', `no field called ${want.join(' or ')}`, `fields: ${Object.keys(src.rows?.[0] ?? (src.value as JObj)).join(', ').slice(0, 300)}`);
    value = cut;
  }
  const em = new Emitter(src.url);
  new JsonWriter(em, { mainRows: 2000 }).value(value, '', 0, true);
  // the same warning a page's lines get when they talk to the agent: nobody sees this text on the page
  const page: Page = { ...rc.page, url: src.url, blocks: em.blocks, forms: [], notes: [] };
  flagInjections(page, rc.rt.deps.scoreInjection);
  const out = [head];
  let left = rc.remaining - estimateTokens(head) - 30;
  let n = 0;
  for (const b of page.blocks) {
    const line = renderLine(b, rc.refs, { maxWords: 70 });
    const est = estimateTokens(line) + 1;
    if (est > left) break;
    left -= est;
    out.push(line);
    n++;
  }
  if (n < page.blocks.length) out.push(`… +${page.blocks.length - n} more lines (find='words' or fields='a,b' narrows, or raise budget)`);
  const text = out.join('\n');
  const origin = new URL(src.url).origin;
  if (origin !== new URL(rc.page.url).origin) rc.guard.observe(origin, text, rc.jar.has(src.url));
  rc.emit(text);
}

// ───────────────────────────── the hint ─────────────────────────────

const MISS = /^(?:no match for |no line on this page has all |(?:.*\. )?0 records)/;
const CUT = /\n… (?:\+\d+ more|page \d+ not read)[^\n]*$/;

/** The words asked for are not on the page, or the list was cut: say so when the page's own data has it. */
export function hintFor(srcs: Source[], q: string): string | undefined {
  if (q && terms(q).length) {
    for (const s of srcs) {
      const n = s.rows && (s.shown || s.own) ? rowsWith(s.rows, q).length : 0;
      if (n && s.rows!.length > 1) return `${n} row${n === 1 ? '' : 's'} of the data this page loaded ${n === 1 ? 'has' : 'have'} it: data(${quote(s.name)}, find=${quote(q)})`;
    }
  }
  const s = srcs.find((x) => partShown(x));
  return s && partShown(s);
}

/** The list on the page is this data and there is more of it: loaded and not shown, or still on the server. */
export function partShown(s: Source): string | undefined {
  if (!s.rows || s.rows.length < 3 || !s.shown) return undefined;
  const name = quote(s.name);
  const pager = [...new URL(s.url).searchParams.keys()].find((k) => PAGING.test(k));
  if (s.total) return `this list is data(${name}): ${s.rows.length} of ${s.total} rows; data(${name}, ${pager ?? 'page'}=…) reads on`;
  const on = s.onPage ?? 0;
  if (s.rows.length <= 500 && s.rows.length - on >= 3 && on < s.rows.length * 0.9) return `this page shows ${on} of the ${s.rows.length} rows it loaded: data(${name}) has them all`;
  // its own answer says that this was all
  if (s.beside.some(([k, v]) => /more|next/i.test(k) && /^(?:false|0|)$/.test(v))) return undefined;
  return pager ? `this list is data(${name}), asked with ${shownQuery(s.url)}; data(${name}, ${pager}=…) reads on` : undefined;
}

const lastVerb = new WeakMap<RunCtx, string>();
/** after these the agent has what it asked for, or has its own hint */
const NOT_A_LOOK = new Set(['find', 'records', 'expect', 'data', 'back', 'shot', 'download', 'perf', 'console', 'network', 'help', 'bug', 'url', 'html']);

/** A run that ends on a page (its view, read(), collect(), …) which shows a part of its list: said once for each list. */
async function sayPart(rc: RunCtx, ok: boolean): Promise<void> {
  const p = rc.rec.page;
  if (!ok || !rc.interactive || NOT_A_LOOK.has(lastVerb.get(rc) ?? '') || rc.rec.lazy || !p || !rc.isLive() || p.status >= 400) return;
  // reading a megabyte of JSON takes 30 ms: once per state of the page, not on every call
  const state = `${p.url} ${p.blocks.length}`;
  const mem = (rc.rec.data ??= {});
  if (mem.looked === state) return;
  mem.looked = state;
  const s = (await sources(rc)).find((x) => x.rows && ((x.rows.length >= 8 && partShown(x)) || x.extra));
  if (!s || mem.said === s.url) return;
  mem.said = s.url;
  const part = s.rows!.length >= 8 ? partShown(s) : undefined;
  const extra = sayExtra(s);
  rc.note(part && extra ? `${part}; ${extra}` : part ?? (s.extra ? `this list is data(${quote(s.name)}); ${extra}` : ''));
}

function withHint(own: VerbHandler): VerbHandler {
  return async (rc, step) => {
    const at = rc.out.length;
    await own(rc, step);
    const said = rc.out[at];
    if (said === undefined || !rc.interactive || !rc.lastStep || !rc.isLive() || !(MISS.test(said) || CUT.test(said))) return;
    try {
      const srcs = await sources(rc);
      const hint = srcs.length ? hintFor(srcs, MISS.test(said) ? str(step.args[0]) : '') : undefined;
      if (hint) rc.emit(hint);
    } catch {
      // the answer stands without it
    }
  };
}
