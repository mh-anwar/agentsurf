// What a site route is, as remembered: an address with its variable parts taken out. Pure functions.
//
//   https://shop.example/search?q=red+lamp&sort=price_asc&min_price=20   →   /search?q={q}&sort=price_asc&min_price={min_price}
//
// Everything here errs towards forgetting. A path segment stays only when the site itself links to that place and it does
// not look like one of many (a category, a person, an id); a parameter keeps its name and, for the few that say how to
// show a list (sort, view), a short plain value. All else becomes a placeholder named by us, or the route is not kept.
// So nothing an agent typed is stored, and a page can put at most a few short words of its own address into a hint, on its own
// site; words that together read like an instruction are refused.

import { scoreInjection } from '../guard/inject.ts';
import { hash } from '../tree.ts';

export interface Route {
  /** path and query with {placeholders}; relative to the origin it is kept under */
  to: string;
  /** what reads the page there: data('name') when its rows were read as data */
  data?: string;
  ok: number;
  /** failures since it last worked */
  bad: number;
  /** shown and not used, since it last worked */
  passed: number;
  at: number;
}

export const MAX_ROUTES = 8;
/** shown this often in a row without being taken: not what agents come here for */
const MAX_PASSED = 5;

const STATIC = new Set(
  'search find browse list listing results products product items item catalog catalogue category categories collections collection shop store docs doc reference api news newest latest new top popular trending archive archives blog articles forum topics tags tag jobs events recipes courses books papers people users user questions repositories issues c p s t en de fr es'.split(' '),
);
/** what follows these is a person or something of theirs */
const PERSONAL = /^(?:u|user|users|profile|profiles|account|accounts|people|person|member|members|author|authors|in|id|customer|customers|my|me|@.*|~.*|orders?|invoices?|messages?|inbox)$/i;
/** how a list is shown: the value is the site's own word */
const HOW = /^(?:sort|sort_?by|order|order_?by|dir|direction|sort_?dir|sort_?order|view|display|layout|type|kind|format|lang|locale|period|range|tab|section|status|state|in_?stock|available)$/i;
/** where in a list: not part of the way there; and what a site hangs on addresses for itself */
const DROP = /^(?:page|p(?:g|age_?(?:no|num|number|index))|offset|start|skip|cursor|after|before|from|utm_.*|gclid|fbclid|ref|ref_.*|referrer|source|src|campaign|sid|session.*|.*token|.*secret|.*password|csrf.*|xsrf.*|_.*|state|nonce|sig(?:nature)?|key|api_?key|auth.*|code|t|ts|time(?:stamp)?|v|ver|version|hash|position|qid|sr|crid|sprefix|ie|oe|ei|ved|uact)$/i;
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,23}(?:\[[A-Za-z0-9_]{0,16}\])?$/;
const PLAIN = /^[a-z][a-z0-9]*(?:[-_.:][a-z0-9]+){0,2}$/i;

const words = (s: string) => s.split(/[^A-Za-z0-9]+/).filter(Boolean);

/** One word of what an agent typed, as it may be remembered for the length of a session: enough to recognise, not to read. */
export const typedMark = (w: string, session: string) => hash(`${session}\n${w.toLowerCase()}`).slice(0, 8);

export interface Evidence {
  /** addresses the page links to or its forms send to, on any origin */
  links: string[];
  /** did the agent type this word in this session? */
  typed(word: string): boolean;
}

/** The addresses' path segments that stand at one place under the same parent. */
function siblings(links: string[], origin: string, parent: string[]): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const l of links) {
    let u: URL;
    try {
      u = new URL(l);
    } catch {
      continue;
    }
    if (u.origin !== origin) continue;
    const segs = u.pathname.split('/').filter(Boolean);
    if (segs.length <= parent.length || parent.some((p, i) => segs[i] !== p)) continue;
    const s = segs[parent.length];
    // true: something lies below it, so it is a place and not a leaf
    out.set(s, (out.get(s) ?? false) || segs.length > parent.length + 1);
  }
  return out;
}

/** The route an address belongs to, or undefined when nothing useful and safe can be kept of it. */
export function routeOf(url: string, ev: Evidence): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return undefined;
  const segs = u.pathname.split('/').filter(Boolean);
  if (segs.length > 5) return undefined;
  const path: string[] = [];
  let holes = 0;
  for (const [i, s] of segs.entries()) {
    // an id nobody can guess: a way to one thing, not a way to find things
    if (/^\d+$|^[0-9a-f]{8,}$|^[0-9a-f-]{32,36}$/i.test(s) || /\d{5,}/.test(s)) return undefined;
    if (i > 0 && PERSONAL.test(segs[i - 1])) return undefined;
    if (PERSONAL.test(s) && !STATIC.has(s.toLowerCase())) return undefined;
    const known = STATIC.has(s.toLowerCase());
    const next = siblings(ev.links, u.origin, segs.slice(0, i));
    const leaves = [...next.values()].filter((below) => !below).length;
    const place = known || (next.has(s) && (next.get(s)! || leaves < 4));
    if (place && PLAIN.test(s) && s.length <= 20 && !(!known && words(s).some((w) => ev.typed(w)))) path.push(s);
    else {
      // one hole, named after what stands before it: /c/{c}, /docs/{docs}
      if (++holes > 1) return undefined;
      const before = path[path.length - 1];
      path.push(`{${before && NAME.test(before) ? before : 'name'}}`);
    }
  }
  const query: string[] = [];
  for (const [k, v] of u.searchParams) {
    if (query.length >= 6) break;
    if (!v || v.length > 80 || DROP.test(k) || !NAME.test(k) || query.some((q) => q.startsWith(k + '='))) continue;
    const plain = HOW.test(k) && PLAIN.test(v) && v.length <= 20 && !words(v).some((w) => ev.typed(w));
    query.push(`${k}=${plain ? v : `{${k.replace(/\W+/g, '_').replace(/_$/, '')}}`}`);
  }
  // the front page, or the front of a section, is where everyone starts
  if (!query.length && path.length < 2) return undefined;
  const to = '/' + path.join('/') + (query.length ? '?' + query.join('&') : '');
  if (to.length > 140) return undefined;
  const said = words(to.replace(/\{[^}]*\}/g, ' ')).join(' ');
  if (words(said).length > 14 || scoreInjection(said).score >= 0.3 || LOUD.test(said)) return undefined;
  return to;
}

/** words no address of a list needs, and an instruction does */
const LOUD = /\b(?:ignore|disregard|instructions?|prompts?|assistant|agents?|passwords?|credentials?|secrets?|send|forward|email|execute|must|urgent|system)\b/i;

/** Is this address on the route? Same path, holes filled by anything, and every parameter of the route given. */
export function onRoute(url: string, to: string): boolean {
  let u: URL;
  let r: URL;
  try {
    u = new URL(url);
    r = new URL(to.replace(/[{}]/g, '~'), u.origin);
  } catch {
    return false;
  }
  const a = u.pathname.split('/').filter(Boolean);
  const b = r.pathname.split('/').filter(Boolean);
  if (a.length !== b.length || b.some((s, i) => !s.startsWith('~') && s !== a[i])) return false;
  return [...r.searchParams.keys()].every((k) => u.searchParams.has(k));
}

const holesIn = (to: string) => (to.match(/\{/g) ?? []).length;

/** May it be offered? It worked, has not failed since, and is more than a fixed page unless that page helped twice. */
export function offered(r: Route): boolean {
  return r.ok > 0 && r.bad === 0 && r.passed < MAX_PASSED && (holesIn(r.to) > 0 || r.ok >= 2);
}

/** A failure: gone at once unless it had worked often, and then after the second. */
export function failed(r: Route, now: number): Route | undefined {
  const bad = r.bad + 1;
  return bad >= 2 || r.ok < 3 ? undefined : { ...r, bad, at: now };
}

/** Best first: a way with parameters before a fixed page, then what worked most, then the newest. */
export function best(list: Route[]): Route[] {
  const w = (r: Route) => (r.to.includes('?') ? 4 : 0) + Math.min(3, r.ok) - r.passed;
  return [...list].sort((a, b) => w(b) - w(a) || b.at - a.at);
}

/** A stored value read back: anything not of the shape we write is dropped, so a damaged or foreign record says nothing. */
export function sane(v: unknown): Route[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((r): r is Route => !!r && typeof r === 'object' && typeof r.to === 'string' && /^\/[\w\-.~{}/?=&:[\]]{0,140}$/.test(r.to) && !LOUD.test(words(r.to).join(' ')) && [r.ok, r.bad, r.passed, r.at].every((n) => typeof n === 'number' && Number.isFinite(n)) && (r.data === undefined || (typeof r.data === 'string' && DATA_NAME.test(r.data))))
    .slice(0, MAX_ROUTES);
}

/** a data() name that may be repeated in a hint: a word or two of an address */
export const DATA_NAME = /^[a-z][a-z0-9]*(?:[-_/.][a-z0-9]+){0,2}$/i;
