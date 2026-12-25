// Atlas: what the fleet has learned about each origin.
//
// The starting tier is learned per route (the URL's first path segment, see routeKey), not per origin: a site's
// script-built pages say nothing about its static ones. A whole origin starts higher only when most of its known
// routes agree, and a route's verdict that a cheaper tier fails is re-checked once it is a few days old.
//
// Only facts the runtime itself observed are stored (which tier worked, GET search forms, feed links,
// markdown support); never text an agent wrote. Learning is write-behind: observe() only touches memory,
// flush() merges per-origin deltas into the shared Store, so any number of workers can feed one atlas
// and a lost race only loses a few counts.

import type { Atlas, AtlasEvent, FormDef, SiteInfo, Store, Tier } from '../types.ts';

const NS = 'atlas';
// cheapest first; ghost and lightpanda are the same rung (the light slot): a site learned in either starts in the slot's engine
const TIERS: Tier[] = ['wire', 'ghost', 'lightpanda', 'chrome'];
const SEARCH_NAMES = new Set(['q', 'query', 'search', 's', 'k', 'keyword', 'keywords', 'term', 'text', 'p', 'wd', 'search_query', 'searchterm']);
const FEED_TYPES = /^application\/(rss|atom|feed)\+xml$|^application\/(feed\+)?json$/i;
const TEXT_TYPES = new Set(['text', 'search', '']);

/** Per-tier outcome counts. Counts are decayed so a site that changes is re-learned. */
interface TierStat {
  ok: number;
  fail: number;
}

/** What one route of a site taught: its tier counts, when it was last seen, and when a tier last failed there. */
export interface RouteRecord {
  tiers: Partial<Record<Tier, TierStat>>;
  at: number;
  failAt?: number;
}

/** routes kept per origin (the most recently seen) */
const MAX_ROUTES = 64;
/** an origin as a whole starts above the wire only when this many of its routes say so… */
const ORIGIN_ROUTES = 3;
/** …and they are at least this share of the routes it knows */
const ORIGIN_SHARE = 0.75;

/** What is persisted per origin. */
export interface SiteRecord {
  origin: string;
  /** the whole site's counts (kept for stats; the starting tier comes from `routes`) */
  tiers: Partial<Record<Tier, TierStat>>;
  routes?: Record<string, RouteRecord>;
  search?: string;
  found?: { t: string; from: string };
  md?: boolean;
  feeds?: string[];
  updated: number;
}

interface Pending {
  tiers: Partial<Record<Tier, TierStat>>;
  routes?: Record<string, { tiers: Partial<Record<Tier, TierStat>>; fail: boolean }>;
  search?: string;
  /** null: what was known no longer holds */
  found?: { t: string; from: string } | null;
  md?: boolean;
  feeds?: string[];
}

export interface AtlasOptions {
  /** how long a cached site record is trusted before re-reading the store (ms) */
  readTtlMs?: number;
  /** origins kept in memory */
  maxOrigins?: number;
  /** flush automatically once this many origins are dirty */
  flushAt?: number;
  /** also flush on a timer (ms); 0 disables. The timer never keeps the process alive. */
  flushEveryMs?: number;
  /** store TTL for site records (s) */
  ttlSec?: number;
  /** counts are multiplied by this on each merge, once they pass `decayAbove` total */
  decay?: number;
  decayAbove?: number;
  /** a route's verdict that a cheaper tier fails is trusted this long after the last such failure (ms), then re-checked */
  relearnMs?: number;
  now?: () => number;
}

export function createAtlas(store: Store, opts: AtlasOptions = {}): AtlasImpl {
  return new AtlasImpl(store, opts);
}

export class AtlasImpl implements Atlas {
  private cache = new Map<string, { rec: SiteRecord | undefined; at: number }>();
  private pending = new Map<string, Pending>();
  private timer?: ReturnType<typeof setInterval>;
  private flushing?: Promise<void>;
  private readonly o: Required<AtlasOptions>;
  private store: Store;

  constructor(store: Store, opts: AtlasOptions) {
    this.store = store;
    this.o = {
      readTtlMs: 30_000,
      maxOrigins: 10_000,
      flushAt: 64,
      flushEveryMs: 5_000,
      ttlSec: 14 * 24 * 3600,
      decay: 0.5,
      decayAbove: 12,
      relearnMs: 3 * 24 * 3600_000,
      now: Date.now,
      ...opts,
    };
    if (this.o.flushEveryMs > 0) {
      this.timer = setInterval(() => void this.flush().catch(() => {}), this.o.flushEveryMs);
      this.timer.unref?.();
    }
  }

  /** What is known of `origin`; with `url`, the starting tier is the one learned for that URL's route. */
  async site(origin: string, url?: string): Promise<SiteInfo | undefined> {
    const key = normOrigin(origin);
    if (!key) return undefined;
    const now = this.o.now();
    const hit = this.cache.get(key);
    let rec: SiteRecord | undefined;
    if (hit && now - hit.at < this.o.readTtlMs) rec = hit.rec;
    else {
      rec = sane(await this.store.get<SiteRecord>(NS, key).catch(() => undefined));
      this.remember(key, rec);
    }
    // what this worker learned but has not written yet counts too
    const p = this.pending.get(key);
    if (p) rec = merge(rec, key, p, now, 1, Infinity, this.o.ttlSec * 1000);
    return rec ? toInfo(rec, url, now, this.o.relearnMs) : undefined;
  }

  observe(ev: AtlasEvent): void {
    try {
      const key = normOrigin(ev.origin);
      if (!key) return;
      const p = this.pend(key);
      switch (ev.type) {
        case 'load': {
          if (!TIERS.includes(ev.tier)) return;
          const s = (p.tiers[ev.tier] ??= { ok: 0, fail: 0 });
          if (ev.ok) s.ok++;
          else s.fail++;
          const rk = routeKey(ev.url);
          if (!rk) break;
          const r = ((p.routes ??= {})[rk] ??= { tiers: {}, fail: false });
          const rs = (r.tiers[ev.tier] ??= { ok: 0, fail: 0 });
          if (ev.ok) rs.ok++;
          else {
            rs.fail++;
            r.fail = true;
          }
          break;
        }
        case 'forms': {
          const t = searchTemplate(ev.forms, key);
          if (t && !oneVisitors(t)) p.search = t;
          break;
        }
        case 'search': {
          if (ev.template && oneVisitors(ev.template)) break;
          p.found = ev.template ? { t: ev.template, from: ev.from } : null;
          break;
        }
        case 'meta': {
          if (ev.markdown) p.md = true;
          const feeds = feedLinks(ev.links, ev.url, key);
          if (feeds.length) p.feeds = [...new Set([...(p.feeds ?? []), ...feeds])].slice(0, 5);
          break;
        }
      }
      if (this.pending.size >= this.o.flushAt) void this.flush().catch(() => {});
    } catch {
      // learning must never break a run
    }
  }

  /** Write every dirty origin. Concurrent calls share one pass. */
  flush(): Promise<void> {
    if (this.flushing) return this.flushing.then(() => (this.pending.size ? this.flush() : undefined));
    if (!this.pending.size) return Promise.resolve();
    const batch = this.pending;
    this.pending = new Map();
    this.flushing = (async () => {
      const now = this.o.now();
      await Promise.all(
        [...batch].map(async ([key, p]) => {
          try {
            const cur = sane(await this.store.get<SiteRecord>(NS, key));
            const next = merge(cur, key, p, now, this.o.decay, this.o.decayAbove, this.o.ttlSec * 1000);
            await this.store.set(NS, key, next, this.o.ttlSec);
            this.remember(key, next);
          } catch {
            // store unavailable: drop this batch rather than grow without bound
          }
        }),
      );
    })().finally(() => {
      this.flushing = undefined;
    });
    return this.flushing;
  }

  /** Stop the timer and write what is left. */
  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.flush();
  }

  private pend(key: string): Pending {
    let p = this.pending.get(key);
    if (!p) this.pending.set(key, (p = { tiers: {} }));
    return p;
  }

  private remember(key: string, rec: SiteRecord | undefined): void {
    this.cache.delete(key);
    this.cache.set(key, { rec, at: this.o.now() });
    if (this.cache.size > this.o.maxOrigins) this.cache.delete(this.cache.keys().next().value!);
  }
}

// ───────────────────────────── pure helpers (exported for tests) ─────────────────────────────

export function normOrigin(origin: string): string | undefined {
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    return u.origin;
  } catch {
    return undefined;
  }
}

/**
 * The route a URL belongs to, for tier learning: its first path segment ("/blog/*", "/about", "/"), an id-like
 * segment as ":id", and a leading locale ("/en-us/") kept with the segment after it.
 */
export function routeKey(url: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const segs = u.pathname.split('/').filter(Boolean).map((x) => (/^(?:\d+|[0-9a-f]{12,}|[0-9a-f-]{32,36})$/i.test(x) ? ':id' : x.toLowerCase().slice(0, 64)));
  if (!segs.length) return '/';
  const n = segs.length > 1 && /^[a-z]{2}(?:[-_][a-z]{2})?$/.test(segs[0]) ? 2 : 1;
  return '/' + segs.slice(0, n).join('/') + (segs.length > n ? '/*' : '');
}

function mergeTiers(a: Partial<Record<Tier, TierStat>> | undefined, b: Partial<Record<Tier, TierStat>> | undefined, decay: number, decayAbove: number): Partial<Record<Tier, TierStat>> {
  const out: Partial<Record<Tier, TierStat>> = {};
  for (const t of TIERS) {
    const x = a?.[t];
    const y = b?.[t];
    if (!x && !y) continue;
    let ok = (x?.ok ?? 0) + (y?.ok ?? 0);
    let fail = (x?.fail ?? 0) + (y?.fail ?? 0);
    if (ok + fail > decayAbove) {
      ok *= decay;
      fail *= decay;
    }
    out[t] = { ok: round(ok), fail: round(fail) };
  }
  return out;
}

/** Merge pending deltas into a stored record. Routes not seen for `routeTtlMs` are dropped. */
export function merge(cur: SiteRecord | undefined, origin: string, p: Pending, now: number, decay: number, decayAbove: number, routeTtlMs = Infinity): SiteRecord {
  const out: SiteRecord = { origin, tiers: mergeTiers(cur?.tiers, p.tiers, decay, decayAbove), updated: now };
  const routes: [string, RouteRecord][] = [];
  const old = cur?.routes && typeof cur.routes === 'object' ? cur.routes : {};
  for (const k of new Set([...Object.keys(old), ...Object.keys(p.routes ?? {})])) {
    const a = old[k];
    const b = p.routes?.[k];
    const r: RouteRecord = { tiers: mergeTiers(a?.tiers, b?.tiers, decay, decayAbove), at: b ? now : a?.at ?? now };
    const failAt = b?.fail ? now : a?.failAt;
    if (failAt) r.failAt = failAt;
    if (now - r.at <= routeTtlMs) routes.push([k, r]);
  }
  if (routes.length) out.routes = Object.fromEntries(routes.sort((x, y) => y[1].at - x[1].at).slice(0, MAX_ROUTES));
  const search = p.search ?? cur?.search;
  if (search) out.search = search;
  const found = p.found === undefined ? cur?.found : p.found;
  if (found) out.found = found;
  if (p.md || cur?.md) out.md = true;
  const feeds = [...new Set([...(p.feeds ?? []), ...(cur?.feeds ?? [])])].slice(0, 5);
  if (feeds.length) out.feeds = feeds;
  return out;
}

/** The cheapest tier that has reliably worked, with confidence = smoothed success rate. */
export function bestTier(tiers: SiteRecord['tiers']): { tier: Tier; conf: number } | undefined {
  for (const t of TIERS) {
    const s = tiers[t];
    if (!s) continue;
    const n = s.ok + s.fail;
    if (n === 0) continue;
    // Laplace smoothing with a prior of one failure: a single success gives 0.5, not certainty
    const conf = s.ok / (n + 1);
    if (conf >= 0.5) return { tier: t, conf: round(conf) };
  }
  return undefined;
}

const rung = (t: Tier) => (t === 'wire' ? 0 : t === 'chrome' ? 2 : 1);

/** A route's verdict, or undefined when it has none or its verdict that cheaper tiers fail is due a re-check. */
function routeVerdict(r: RouteRecord | undefined, now: number, relearnMs: number): { tier: Tier; conf: number } | undefined {
  if (!r?.tiers) return undefined;
  const b = bestTier(r.tiers);
  if (!b || (b.tier !== 'wire' && now - (r.failAt ?? r.at) > relearnMs)) return undefined;
  return b;
}

/**
 * The starting tier for `url`: its route's verdict if the route is known; otherwise the whole origin's, which starts
 * above the wire only when at least ORIGIN_ROUTES routes, and ORIGIN_SHARE of the routes it knows, need that much.
 */
function startTier(rec: SiteRecord, url: string | undefined, now: number, relearnMs: number): { tier: Tier; conf: number } | undefined {
  const routes = rec.routes && typeof rec.routes === 'object' ? rec.routes : {};
  const rk = url ? routeKey(url) : undefined;
  const own = rk ? routeVerdict(routes[rk], now, relearnMs) : undefined;
  if (own) return own;
  const vs = Object.values(routes)
    .map((r) => routeVerdict(r, now, relearnMs))
    .filter((v): v is { tier: Tier; conf: number } => !!v);
  if (!vs.length) return undefined;
  for (const need of [2, 1]) {
    const up = vs.filter((v) => rung(v.tier) >= need);
    const share = up.length / vs.length;
    if (up.length >= ORIGIN_ROUTES && share >= ORIGIN_SHARE) {
      const tier = up.find((v) => rung(v.tier) === need)!.tier;
      return { tier, conf: round(Math.min(share, ...up.map((v) => v.conf))) };
    }
  }
  const wire = vs.filter((v) => v.tier === 'wire').length;
  return wire ? { tier: 'wire', conf: round(wire / vs.length) } : undefined;
}

export function toInfo(rec: SiteRecord, url?: string, now = Date.now(), relearnMs = 3 * 24 * 3600_000): SiteInfo {
  const info: SiteInfo = { origin: rec.origin, updated: rec.updated };
  const b = startTier(rec, url, now, relearnMs);
  if (b) {
    info.tier = b.tier;
    info.tierConf = b.conf;
  }
  if (rec.search) info.search = rec.search;
  if (typeof rec.found?.t === 'string' && typeof rec.found.from === 'string') info.found = rec.found;
  if (rec.md) info.md = true;
  if (rec.feeds?.length) info.feeds = rec.feeds;
  return info;
}

/**
 * Does this search address carry something that belongs to one visit or visitor (a form's hidden security token, a session
 * id)? What the atlas keeps may be used for everybody.
 */
export function oneVisitors(template: string): boolean {
  const q = template.indexOf('?');
  if (/;\w*sess\w*=/i.test(template)) return true;
  for (const [name, v] of new URLSearchParams(q < 0 ? '' : template.slice(q + 1))) {
    if (!v || v.includes('{q}')) continue;
    if (/csrf|xsrf|token|nonce|sess|(?:^|[_-])(?:sid|auth|key|user|uid|email)(?:$|[_-])/i.test(name)) return true;
    if (v.length >= 24 || v.includes('@') || (v.length >= 10 && /[a-z]/i.test(v) && /\d.*\d.*\d/.test(v))) return true;
  }
  return false;
}

/**
 * A site search URL template from a GET form on the page: its one visible text field is the query box; what the
 * form would send anyway (hidden fields, each select's current option, checked boxes) is kept fixed; the action is
 * on the same origin. Returns e.g. "https://example.com/search?cat=all&q={q}".
 */
export function searchTemplate(forms: FormDef[], origin: string): string | undefined {
  let best: { url: string; score: number } | undefined;
  for (const f of forms) {
    if (f.method !== 'GET' || f.js) continue;
    let action: URL;
    try {
      action = new URL(f.action);
    } catch {
      continue;
    }
    if (action.origin !== origin) continue;
    const live = f.fields.filter((x) => !x.disabled && x.name);
    const texts = live.filter((x) => TEXT_TYPES.has(x.type.toLowerCase()));
    if (texts.length !== 1) continue;
    // forms with passwords, free text or several text inputs are not search boxes; a select (a department, the field
    // to search in) or a checked box is sent as the form shows it
    if (live.some((x) => /^(password|email|tel|file|textarea)$/i.test(x.type))) continue;
    const q = texts[0];
    const name = q.name.toLowerCase();
    let score = 0;
    if (q.type.toLowerCase() === 'search') score += 2;
    // field-keywords, search_text, query_string: the name says what it is
    if (SEARCH_NAMES.has(name) || /search|query|keyword/.test(name)) score += 2;
    if (/search|find|query/i.test(`${q.label ?? ''} ${action.pathname}`)) score += 1;
    // the form's one text box, labelled or sent to a search path, is its query field
    if (score < 1) continue;
    const params = new URLSearchParams();
    for (const x of live) {
      if (x === q) continue;
      const t = x.type.toLowerCase();
      if (t === 'hidden') params.append(x.name, x.value);
      else if (t === 'select') {
        const chosen = x.options?.filter((o) => o.s) ?? [];
        const v = chosen.length ? chosen : x.options?.length && !x.multiple ? [x.options[0]] : [];
        for (const o of v) params.append(x.name, o.v);
      } else if ((t === 'checkbox' || t === 'radio') && x.checked) params.append(x.name, x.value || 'on');
    }
    action.search = '';
    action.hash = '';
    const rest = params.toString();
    const url = `${action.href}?${rest ? `${rest}&` : ''}${encodeURIComponent(q.name)}={q}`;
    if (!best || score > best.score) best = { url, score };
  }
  return best?.url;
}

export function feedLinks(links: { rel: string; href: string; type?: string }[], base: string, origin: string): string[] {
  const out: string[] = [];
  for (const l of links ?? []) {
    if (!/\balternate\b/i.test(l.rel) || !l.type || !FEED_TYPES.test(l.type)) continue;
    try {
      const u = new URL(l.href, base);
      if (u.origin === origin) out.push(u.href);
    } catch {
      // ignore
    }
  }
  return out;
}

function sane(r: SiteRecord | undefined): SiteRecord | undefined {
  if (!r || typeof r !== 'object' || typeof r.origin !== 'string' || typeof r.tiers !== 'object' || !r.tiers) return undefined;
  return r;
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}
