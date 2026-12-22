// Site memory: the short way there, from runs that worked.
//
//   an agent opens a shop, clicks to a list, sorts it, narrows it, and find() has what it wanted
//   →  kept for the shop: /c/{c}?sort=price_asc&min_rating={min_rating}
//   →  the next session that opens the shop is told so, in one line, once
//
// "Worked" is judged here, never taken from the agent: the call ended without an error, a step in it proved something
// (an expect() that held; a find(), records() or data() that had rows; or it ended on the rows of a list whose settings the
// site itself put into the address), the page was a plain GET, and its address says where it is (nothing was clicked since
// that the address does not show). A way that is offered and then leads nowhere is
// dropped (routes.ts: failed). What may be kept of an address, and why a page cannot talk through it, is in routes.ts.
//
// Kept in the store per tenant and site, at most 8 ways a site and 300 sites a tenant, 30 days after the last use. Never
// from a session that signed in. memory() shows it, memory(clear=1) forgets a site. Off by default: AGENTSURF_MEMORY=1 turns it on.

import { normOrigin } from '../atlas/index.ts';
import { allActs } from '../session.ts';
import { normalizeUrl, type RunCtx, type RuntimeImpl } from '../runtime.ts';
import type { Step } from '../dsl.ts';
import { recordBlocks } from '../extract/index.ts';
import { casUpdate } from '../store/index.ts';
import { AwError } from '../types.ts';
import { addHelpTopic } from '../help.ts';
import { best, DATA_NAME, failed, MAX_ROUTES, offered, onRoute, routeOf, sane, typedMark, type Route } from './routes.ts';

export { best, failed, offered, onRoute, routeOf, sane } from './routes.ts';

export const NS = 'sitemem';
const TTL_SEC = 30 * 24 * 3600;
const MAX_SITES = 300;
const MAX_TYPED = 200;

/** What a session keeps for this (SessionRecord.mem). */
export interface MemState {
  /** ways offered to this session, per origin (a list, maybe empty: it is asked once) */
  told?: Record<string, string[]>;
  /** marks of the words typed, so they are recognised in an address */
  typed?: string[];
  /** origins where a password field was filled in */
  secret?: string[];
  /** something was done on the live page that its address does not show */
  acted?: boolean;
  /** the offered way the session is on now */
  on?: { origin: string; to: string };
  /** ways this session has already counted for: one session, one vote */
  kept?: string[];
}

/** What one run showed so far. */
interface Seen {
  url: string;
  out: number;
  proof?: { url: string; data?: string };
  miss?: boolean;
}
const runs = new WeakMap<RunCtx, Seen>();

const str = (a: unknown) => (a === undefined || a === null ? '' : String(a));
const keyOf = (tenant: string | undefined, origin: string) => `${tenant ?? ''}|${origin}`;
const pageUrl = (rc: RunCtx) => (rc.rec.page && /^https?:/.test(rc.rec.page.url) ? rc.rec.page.url : '');

export function register(rt: RuntimeImpl, env: Record<string, string | undefined> = process.env): void {
  rt.register('memory', memory);
  addHelpTopic(
    'memory',
    'what is remembered of a site: the addresses that led somewhere, to see or forget',
    `memory() shows the ways remembered for this site (without a page: every site), memory('shop.example') for that one · memory(clear=1) forgets this site, memory(clear='all') every site.
"worked here before: open('/search?q={q}&sort=price_asc')" is such a way: fill in the {…} and leave out what you don't need. They come from runs that found something, hold no typed values or page text, and go away when they stop working. Nothing is kept or said unless agentsurf runs with AGENTSURF_MEMORY=1.`,
    ['remember', 'forget', 'routes_learned'],
  );
  // off unless asked for: on our benchmark it neither saved calls nor cost any (docs/research/SITE-DATA-AND-MEMORY.md)
  if (!/^(?:1|on|true|yes)$/i.test(env.AGENTSURF_MEMORY ?? '')) return;
  rt.hooks.push({ step: afterStep, end: afterRun });
}

/** Never learn from, or for, a session that is somebody's. */
function isPrivate(rc: RunCtx, origin: string): boolean {
  return !!(rc.rec.signedIn || rc.rec.own || rc.rec.mem?.secret?.includes(origin) || rc.rec.net?.auth || rc.rec.net?.har);
}

const TYPES = new Set(['fill', 'search', 'find', 'records', 'collect', 'login', 'data']);
/** steps that change a live page, maybe without its address saying so */
const ACTS = new Set(['click', 'fill', 'select', 'check', 'uncheck', 'press', 'submit', 'drag', 'drop', 'upload', 'js', 'dialog', 'call']);

/** What a reading step showed: true it had something, false it did not, undefined it proves nothing. */
function proves(step: Step, said: string | undefined): boolean | undefined {
  switch (step.verb) {
    case 'expect':
      return step.args.length > 0 || step.opts.url !== undefined || step.opts.title !== undefined ? true : undefined;
    case 'find':
      return said === undefined ? undefined : /^\d+ match/.test(said);
    case 'records':
      return said === undefined ? undefined : /^(?:no record [^\n]*?\. )?[1-9]\d* records?\b/.test(said);
    case 'data':
      return said === undefined || said.startsWith('JSON this page loaded') ? undefined : /: (?:[1-9]\d* rows|[1-9]\d* of \d+ rows)/.test(said.split('\n')[0]);
    default:
      return undefined;
  }
}

async function afterStep(rc: RunCtx, step: Step): Promise<void> {
  if (!rc.interactive) return;
  const mem = (rc.rec.mem ??= {});
  const url = pageUrl(rc);
  const seen = runs.get(rc) ?? { url: '', out: 0 };
  runs.set(rc, seen);
  if (TYPES.has(step.verb)) {
    const said = [...step.args.slice(step.verb === 'fill' || step.verb === 'data' ? 1 : 0), ...Object.values(step.opts)].map(str).join(' ');
    const marks = said.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1).slice(0, 40).map((w) => typedMark(w, rc.rec.id));
    mem.typed = [...new Set([...(mem.typed ?? []), ...marks])].slice(-MAX_TYPED);
  }
  const origin = url ? normOrigin(url) : undefined;
  if (step.verb === 'fill' && origin && allActs(rc.page).some((r) => r.act.type === 'password') && !mem.secret?.includes(origin)) mem.secret = [...(mem.secret ?? []), origin].slice(-20);
  if (url !== seen.url && seen.url) mem.acted = false;
  if (step.verb === 'open' || step.verb === 'reload' || step.verb === 'back') mem.acted = false;
  else if (ACTS.has(step.verb) && url === seen.url && rc.isLive()) mem.acted = true;
  seen.url = url;
  const said = rc.out.slice(seen.out)[0];
  seen.out = rc.out.length;
  if (origin) {
    const p = proves(step, said);
    if (p !== undefined) seen.miss = !p;
    if (p) seen.proof = { url, ...(step.verb === 'data' && step.args.length ? { data: str(step.args[0]) } : {}) };
    if (step.verb === 'open') await opened(rc, mem, origin);
  }
}

/** A page was opened: was it on a way we offered, and did it hold? Else, the first time here: offer what is known. */
async function opened(rc: RunCtx, mem: MemState, origin: string): Promise<void> {
  const asked = rc.rec.opened?.url ?? rc.page.url;
  const from = normOrigin(asked) ?? origin;
  const to = mem.told?.[from]?.find((t) => onRoute(asked, t));
  mem.on = undefined;
  if (to) {
    // gone, or sent somewhere else; an overloaded or walled site says nothing about the way
    const st = rc.page.status;
    if (st === 400 || st === 404 || st === 410 || (st < 400 && !onRoute(rc.page.url, to))) return forget(rc, from, to);
    mem.on = { origin: from, to };
    return;
  }
  if (mem.told?.[origin] || rc.page.status >= 400) return;
  const list = best(await load(rc, origin)).filter((r) => offered(r) && !onRoute(rc.page.url, r.to) && samePart(rc.page.url, r.to)).slice(0, 2);
  mem.told = Object.fromEntries([...Object.entries(mem.told ?? {}).slice(-19), [origin, list.map((r) => r.to)]]);
  if (list.length) rc.note(`worked here before: ${list.map(say).join(' · ')}`);
}

/** From the front page any way is of use; from /docs/… one that also starts with /docs. */
function samePart(url: string, to: string): boolean {
  const [a] = new URL(url).pathname.split('/').filter(Boolean);
  return !a || a === to.split(/[/?]/).filter(Boolean)[0];
}

const say = (r: Route) => `open('${r.to}')${r.data ? `; data('${r.data}')` : ''}`;

async function afterRun(rc: RunCtx, ok: boolean): Promise<void> {
  const mem = rc.rec.mem;
  const seen = runs.get(rc);
  if (!mem || !seen || !rc.interactive) return;
  const on = mem.on;
  if (on && seen.miss && !seen.proof) {
    mem.on = undefined;
    return forget(rc, on.origin, on.to);
  }
  const p = rc.rec.page;
  // a filter form, a sort control, a "newest" link led to a list with parameters, and its rows were shown. Not for an
  // address the agent wrote itself: a site answers ?anything=1 with its usual list too
  if (ok && !seen.proof && !seen.miss && p && /\?./.test(p.url) && rc.rec.opened?.url !== p.url && rc.rec.opened?.final !== p.url && recordBlocks(p).length >= 3) seen.proof = { url: p.url };
  if (!ok || !seen.proof || !p || seen.proof.url !== p.url || p.method !== 'GET' || p.status >= 400 || p.kind !== 'html' || mem.acted) return;
  const origin = normOrigin(p.url);
  if (!origin || isPrivate(rc, origin)) return;
  const typed = new Set(mem.typed ?? []);
  const links = [...allActs(p).map((r) => r.act.href ?? ''), ...p.forms.map((f) => f.action)].filter(Boolean);
  const to = on && on.origin === origin && onRoute(p.url, on.to) ? on.to : routeOf(p.url, { links, typed: (w) => typed.has(typedMark(w, rc.rec.id)) });
  if (!to || (await searchDoes(rc, origin, to))) return;
  if (mem.kept?.includes(origin + to)) return;
  mem.kept = [...(mem.kept ?? []), origin + to].slice(-40);
  const data = seen.proof.data && DATA_NAME.test(seen.proof.data) && !typed.has(typedMark(seen.proof.data, rc.rec.id)) ? seen.proof.data : undefined;
  const told = mem.told?.[origin] ?? [];
  // offered once a session: a way not taken when the run found its own counts against it once
  if (mem.told) mem.told[origin] = to === on?.to ? told : [to];
  await change(rc, origin, (list) => {
    const now = Date.now();
    const old = list.find((r) => r.to === to);
    const next: Route = { to, ok: (old?.ok ?? 0) + 1, bad: 0, passed: 0, at: now, ...(data ?? old?.data ? { data: data ?? old!.data } : {}) };
    const rest = list.filter((r) => r !== old).map((r) => (told.includes(r.to) && !on ? { ...r, passed: r.passed + 1 } : r));
    return best([next, ...rest]).slice(0, MAX_ROUTES);
  });
}

/** search('words') goes there by itself (the atlas knows the site's search form): nothing to add. */
async function searchDoes(rc: RunCtx, origin: string, to: string): Promise<boolean> {
  const tpl = (await rc.rt.deps.atlas?.site(origin).catch(() => undefined))?.search;
  if (!tpl || !onRoute(tpl, to)) return false;
  // a setting of its own (sort=price_asc) that the form does not send is worth keeping
  const form = new URL(tpl).searchParams;
  return [...new URL(to, origin).searchParams].every(([k, v]) => v.startsWith('{') || form.get(k) === v);
}

function forget(rc: RunCtx, origin: string, to: string): Promise<void> {
  return change(rc, origin, (list) => list.flatMap((r) => (r.to === to ? failed(r, Date.now()) ?? [] : r)));
}

async function load(rc: RunCtx, origin: string): Promise<Route[]> {
  return sane(await rc.rt.deps.store.get(NS, keyOf(rc.tenant, origin)).catch(() => undefined));
}

async function change(rc: RunCtx, origin: string, fn: (list: Route[]) => Route[]): Promise<void> {
  const store = rc.rt.deps.store;
  let fresh = false;
  await casUpdate<Route[]>(
    store,
    NS,
    keyOf(rc.tenant, origin),
    (cur) => {
      fresh = cur === undefined;
      const next = fn(sane(cur));
      return next.length ? next : undefined;
    },
    TTL_SEC,
  );
  if (!fresh) return;
  const keys = await store.keys(NS, keyOf(rc.tenant, ''), MAX_SITES + 50);
  if (keys.length <= MAX_SITES) return;
  const aged = await Promise.all(keys.map(async (k) => ({ k, at: Math.max(0, ...sane(await store.get(NS, k)).map((r) => r.at)) })));
  for (const { k } of aged.sort((a, b) => a.at - b.at).slice(0, keys.length - MAX_SITES)) await store.del(NS, k);
}

// ───────────────────────────── memory() ─────────────────────────────

async function memory(rc: RunCtx, step: Step): Promise<void> {
  const store = rc.rt.deps.store;
  const arg = str(step.args[0]).trim();
  const clear = step.opts.clear;
  const all = lc(clear) === 'all' || lc(arg) === 'all';
  const prefix = keyOf(rc.tenant, '');
  let origins: string[];
  if (!all && (arg || pageUrl(rc))) {
    const o = normOrigin(arg ? normalizeUrl(arg) : pageUrl(rc));
    if (!o) throw new AwError('bad_request', "memory needs a site: memory('shop.example')");
    origins = [o];
  } else origins = (await store.keys(NS, prefix, MAX_SITES + 50)).map((k) => k.slice(prefix.length));
  if (clear !== undefined && clear !== false && clear !== 0) {
    for (const o of origins) await store.del(NS, prefix + o);
    if (rc.rec.mem) rc.rec.mem.told = undefined;
    return rc.emit(all || !origins.length ? `forgot ${origins.length} site${origins.length === 1 ? '' : 's'}` : `forgot ${origins[0]}`);
  }
  const lines: string[] = [];
  for (const o of origins.slice(0, 60)) for (const r of best(await load(rc, o))) lines.push(`${origins.length > 1 ? o + ' ' : ''}${say(r)} - worked ${r.ok}×${r.bad ? ', failed since' : ''}, last ${new Date(r.at).toISOString().slice(0, 10)}`);
  rc.emit(lines.length ? lines.join('\n') : `nothing remembered${origins.length === 1 ? ` for ${origins[0]}` : ''}`);
}

const lc = (v: unknown) => str(v).toLowerCase();
