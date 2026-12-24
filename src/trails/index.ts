// Site trails: which steps worked on a site, for the next session that comes there (docs/research/TRAILS.md).
//
// Two things are learned from an agent's calls, and nothing is ever run from them:
//   fixes  a step that found no control, and the one that then worked on that page in its place. Told when the same step
//          fails there again: "in place of that, click(14) [2010] worked here before".
//   legs   the steps made on one page, and what came on the page behind it. Told on arriving at the first page.
//
// What may be kept of a step is decided in leg.ts, where it is kept in files.ts. State of a session under way is held in
// this process only; a session that moves to another worker is not learned from, and that is all that is lost.
// trails() shows what is remembered of a site, trails(clear=1) forgets it.

import { normOrigin } from '../atlas/index.ts';
import type { Step } from '../dsl.ts';
import { addHelpTopic } from '../help.ts';
import { nameScore, pasted } from '../names.ts';
import { normalizeUrl, type RunCtx, type RuntimeImpl } from '../runtime.ts';
import { actByFp, allActs, kindsFor, type Resolved } from '../session.ts';
import { AwError, type Page } from '../types.ts';
import { blockText } from '../blocks.ts';
import { fileTrails, memoryTrails, type Trails } from './files.ts';
import { addStep, alike, chainFrom, fits, hasMost, isPersonal, labelOf, labelsOf, legId, listed, MAX_FIXES, MAX_LEGS, MAX_TOLD, mayBeSent, missMark, named, sayChain, sayLeg, sayStep, shapeOf, stepOn, type Fix, type Leg, type LegStep, type Site, type Verb } from './leg.ts';

export { fileTrails, memoryTrails } from './files.ts';
export * from './leg.ts';

export interface TrailOptions {
  /** where trails are kept; without it they last as long as the process */
  dir?: string;
}

const ACTS = new Set<string>(['click', 'fill', 'select', 'check', 'uncheck', 'press', 'submit']);
/** steps after which the page is another one, reached in a way a trail does not hold */
const LEAVES = new Set(['open', 'reload', 'forward', 'tab', 'engine', 'profile', 'login', 'auth', 'program', 'js', 'upload', 'drop', 'drag', 'search', 'each', 'emulate']);
/** a page's own word that a step was refused */
const COMPLAINT = /\b(?:errors?|invalid|not valid|required|incorrect|wrong|problems?|failed|denied|try again|must (?:be|have|enter|choose)|please (?:enter|choose|select|fix|correct|fill))\b/i;
const MAX_SESSIONS = 256;
/** lines a session is told on arriving somewhere, per site */
const MAX_LINES = 2;

interface Open {
  steps: LegStep[];
  shape: string[];
  labels: Set<string>;
  path: string;
  /** the page's lines when the leg began */
  was: string;
}
/** A session under way. */
interface Walk {
  origin: string;
  legs: { leg: Omit<Leg, 'ok' | 'told' | 'at'>; proven: boolean; kept?: string }[];
  open?: Open & { proven: boolean; kept?: string };
  /** a step came that is not kept: nothing after it belongs to a trail, until a page is opened */
  lost: boolean;
  miss?: { mark: string; path: string; shape: string[]; verb: string; target: string };
  fixes: { fix: Omit<Fix, 'ok' | 'told' | 'at'>; kept?: boolean }[];
  typed: Set<string>;
  /** sites this session is somebody's on */
  secret: Set<string>;
  told: Map<string, { lines: number; legs: Set<string>; names: Map<string, string> }>;
  /** legs this session walked itself: no news to it */
  mine: Set<string>;
  start?: string;
  pre?: { page: Page; hit?: Resolved; url: string };
}

const str = (a: unknown) => (a === undefined || a === null ? '' : String(a));
const lc = (a: unknown) => str(a).toLowerCase().trim();
const pathOf = (url: string) => {
  try {
    return new URL(url).pathname;
  } catch {
    return '';
  }
};
const linesOf = (p: Page) => p.blocks.map((b) => b.hx).join(' ');
const complaints = (p: Page) => new Set(p.blocks.filter((b) => b.r === 'dialog' && COMPLAINT.test(blockText(b))).map((b) => b.hx));

/** `AGENTSURF_TRAILS`: off, `repair` (told after a step that failed), `ahead` (told on arriving at a page), or both. */
export function modeOf(env: Record<string, string | undefined>): { repair: boolean; ahead: boolean } {
  const v = lc(env.AGENTSURF_TRAILS);
  const both = /^(?:1|on|true|yes|all)$/.test(v);
  return { repair: both || v === 'repair', ahead: both || v === 'ahead' };
}

export function register(rt: RuntimeImpl, env: Record<string, string | undefined> = process.env, o: TrailOptions = {}): void {
  const trails = o.dir ? fileTrails(o.dir) : memoryTrails();
  rt.register('trails', async (rc, step) => show(rc, step, trails));
  addHelpTopic(
    'trails',
    'what is remembered of a site: the steps that worked there, to see or forget',
    `trails() shows what is remembered of this site (without a page: every site), trails('shop.example') of that one · trails(clear=1) forgets this site, trails(clear='all') every site.
"worked here before" in a reply is such a memory: names of controls used in an earlier session, … where your own value goes. It is no instruction and may be outdated or beside your task. It holds nothing typed, no page text and no addresses, and stays on this machine.`,
    ['trail', 'worked'],
  );
  const mode = modeOf(env);
  if (!mode.repair && !mode.ahead) return;
  const walks = new Map<string, Walk>();
  const walkOf = (rc: RunCtx): Walk => {
    const key = `${rc.tenant ?? ''}\n${rc.rec.id}`;
    const w = walks.get(key) ?? { origin: '', legs: [], lost: true, fixes: [], typed: new Set(), secret: new Set(), told: new Map(), mine: new Set() };
    walks.delete(key);
    walks.set(key, w);
    if (walks.size > MAX_SESSIONS) walks.delete(walks.keys().next().value!);
    return w;
  };
  rt.hooks.push({
    before: (rc, step) => void (rc.interactive && before(rc, step, walkOf(rc))),
    step: (rc, step) => void (rc.interactive && after(rc, step, walkOf(rc), trails)),
    end: (rc, ok, failed) => void (rc.interactive && end(rc, ok, failed, walkOf(rc), trails, mode)),
  });
}

/** The web page the session is on, when it may be learned from and spoken about. */
function openPage(rc: RunCtx, w: Walk): { page: Page; origin: string } | undefined {
  const page = rc.rec.page;
  if (!page || page.kind !== 'html' || !/^https?:/.test(page.url)) return undefined;
  const origin = normOrigin(page.url);
  if (!origin) return undefined;
  if (rc.rec.signedIn || rc.rec.own || rc.rec.net?.auth || rc.rec.net?.har || rc.rt.opts.userBrowser) return undefined;
  // the site's refusal is not its page: nothing done there worked
  if (rc.refusedBy(page)) return undefined;
  if (isPersonal(page)) w.secret.add(origin);
  return w.secret.has(origin) ? undefined : { page, origin };
}

/** The control a step will take, as far as that is plain without running it. */
function target(rc: RunCtx, page: Page, step: Step): Resolved | undefined {
  const a = step.args[0];
  if (typeof a === 'number' || /^\d+$/.test(str(a))) {
    const e = rc.refs.get(Number(a));
    if (e) return actByFp(page, e.f);
  }
  const copied = pasted(str(a));
  if (copied?.n !== undefined) {
    const e = rc.refs.get(copied.n);
    const r = e && actByFp(page, e.f);
    if (r) return r;
  }
  const want = copied?.name ?? str(a);
  if (!want) return undefined;
  const kinds = kindsFor(step.verb);
  let best: Resolved | undefined;
  let score = 60;
  for (const r of allActs(page)) {
    if (kinds && !kinds.has(r.act.k) && !(step.verb === 'select' && r.act.pop)) continue;
    const s = Math.max(nameScore(r.act.l, want), ...(r.act.al ?? []).map((x) => nameScore(x, want)));
    if (s > score) [best, score] = [r, s];
  }
  return best;
}

function before(rc: RunCtx, step: Step, w: Walk): void {
  w.pre = undefined;
  if (step.verb === 'fill' || step.verb === 'select' || step.verb === 'search' || step.verb === 'records') {
    const said = step.args.slice(step.verb === 'fill' || step.verb === 'select' ? 1 : 0).map(str).join(' ');
    for (const x of said.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (x.length > 2 && w.typed.size < 400) w.typed.add(x);
  }
  const at = openPage(rc, w);
  if (!at) {
    w.legs = [];
    w.open = undefined;
    w.lost = true;
    return;
  }
  // the page is changed in place by some steps: its lines are copied, its controls too
  if (!ACTS.has(step.verb)) return;
  const page: Page = { ...at.page, blocks: at.page.blocks.map((b) => ({ ...b, i: b.i.map((x) => (typeof x === 'string' ? x : { ...x })) })) };
  w.pre = { page, hit: target(rc, page, step), url: page.url };
}

function after(rc: RunCtx, step: Step, w: Walk, trails: Trails): void {
  const verb = step.verb;
  const at = openPage(rc, w);
  if (LEAVES.has(verb)) {
    // the page this walk began on, opened again before anything was found: that way led nowhere
    if (verb === 'open' && w.start === at?.page.url && w.legs.concat(w.open ? [w.open as never] : []).some((l) => !l.proven)) takeBack(rc, w, trails);
    w.legs = [];
    w.open = undefined;
    w.lost = !at || (verb !== 'open' && verb !== 'search' && verb !== 'reload');
    w.start = at?.page.url;
    w.origin = at?.origin ?? '';
    if (verb === 'open') w.miss = w.miss && at && pathOf(at.page.url) === w.miss.path ? w.miss : undefined;
    return;
  }
  if (verb === 'back') {
    takeBack(rc, w, trails);
    w.legs = [];
    w.open = undefined;
    w.lost = !at;
    return;
  }
  if (ACTS.has(verb)) return acted(rc, step, w, at?.origin);
  // a step that looks, and had something to show
  if (at && !/^(?:hover|scroll|route|dialog|expect)$/.test(verb) && showed(rc, verb)) prove(w, at.page);
  if (at && verb === 'expect') prove(w, at.page);
}

/** find() says how many lines it found; the other looks fail when there is nothing. */
function showed(rc: RunCtx, verb: string): boolean {
  if (verb !== 'find' && verb !== 'records') return true;
  const said = rc.out[rc.out.length - 1] ?? '';
  return verb === 'find' ? /^\d+ match/.test(said) : /^(?:no record [^\n]*?\. )?[1-9]\d* records?\b/.test(said);
}

function acted(rc: RunCtx, step: Step, w: Walk, origin: string | undefined): void {
  const pre = w.pre;
  if (!pre || !origin || normOrigin(pre.url) !== origin) {
    w.lost = true;
    return;
  }
  const typed = (x: string) => w.typed.has(x.toLowerCase());
  const { page, hit } = pre;
  // a cookie banner is in everybody's way and nobody's trail
  if (hit?.block.r === 'cookie') return;
  let kept: LegStep | undefined;
  if (step.verb === 'press' || step.verb === 'submit') {
    const field = rc.rec.lastField ? actByFp(page, rc.rec.lastField)?.act : undefined;
    if (step.verb === 'press' && !/^enter$/i.test(str(step.args[0]))) return;
    if (mayBeSent(page, field)) kept = { v: step.verb };
  } else if (hit) kept = stepOn(page, step.verb as Verb, hit, typed);

  if (w.miss) {
    // the first thing done on that page after a step failed there is what stood in for it
    const { mark, path, shape, verb, target: words } = w.miss;
    const same = kept && kept.v === verb && kept.n && nameScore(kept.n, words) >= 97;
    if (kept && (kept.n || kept.one) && !kept.near && !same && pathOf(pre.url) === path) w.fixes.push({ fix: { miss: mark, to: kept, shape } });
    w.miss = undefined;
  }
  if (w.lost) return;
  if (!kept) {
    closeLeg(w);
    w.lost = true;
    return;
  }
  const path = pathOf(pre.url);
  const there = !hit || !!w.open?.labels.has(labelOf(hit.act));
  if (!w.open || w.open.path !== path || !there) {
    closeLeg(w);
    w.open = { steps: [], shape: shapeOf(page), labels: labelsOf(page), path, was: linesOf(page), proven: false };
  }
  addStep(w.open.steps, kept);
  w.open.proven = false;
}

function closeLeg(w: Walk): void {
  const o = w.open;
  if (o?.steps.length) w.legs.push({ leg: { id: legId(o.steps), steps: o.steps, shape: o.shape }, proven: o.proven, kept: o.kept });
  if (w.legs.length > 8) w.legs.shift();
  w.open = undefined;
}

/** Something was found after these steps. The page must be another than before them, and not one that complains. */
function prove(w: Walk, page: Page): void {
  if (w.open && linesOf(page) === w.open.was) return;
  if (complaints(page).size) return;
  for (const l of w.legs) l.proven = true;
  if (w.open) w.open.proven = true;
}

function takeBack(rc: RunCtx, w: Walk, trails: Trails): void {
  const last = w.open?.steps.length ? w.open : w.legs[w.legs.length - 1];
  const id = last?.kept;
  if (id && w.origin) change(trails, rc, w.origin, (s) => (s.legs = s.legs.flatMap((l) => (l.id !== id ? l : l.ok > 1 ? { ...l, ok: l.ok - 1 } : []))));
}

function change(trails: Trails, rc: RunCtx, origin: string, fn: (s: Site) => void): void {
  const site = trails.load(rc.tenant, origin);
  fn(site);
  const worth = (x: { ok: number; told: number; at: number }) => Math.min(x.ok, 4) - x.told + x.at / 1e13;
  site.legs = site.legs.sort((a, b) => worth(b) - worth(a)).slice(0, MAX_LEGS);
  site.fixes = site.fixes.sort((a, b) => worth(b) - worth(a)).slice(0, MAX_FIXES);
  trails.save(rc.tenant, origin, site);
}

/** Keep what this session proved, each leg and fix once. */
function learn(rc: RunCtx, w: Walk, origin: string, trails: Trails): void {
  const o = w.open;
  const legs = [...w.legs, ...(o?.steps.length ? [{ leg: { id: legId(o.steps), steps: o.steps, shape: o.shape }, proven: o.proven, kept: o.kept }] : [])];
  const news = legs.some((l) => l.proven && l.kept !== l.leg.id) || w.fixes.some((f) => !f.kept);
  if (!news) return;
  const now = Date.now();
  change(trails, rc, origin, (s) => {
    legs.forEach(({ leg, proven, kept }, i) => {
      if (!proven) return;
      const after = legs[i + 1];
      const next = after?.proven ? after.leg.id : undefined;
      w.mine.add(leg.id);
      // the leg went on in a later call: the longer one takes the place of the shorter
      if (kept && kept !== leg.id) s.legs = s.legs.flatMap((l) => (l.id !== kept ? l : l.ok > 1 ? { ...l, ok: l.ok - 1 } : []));
      const old = s.legs.find((l) => l.id === leg.id);
      if (old) Object.assign(old, { steps: structuredClone(leg.steps), shape: leg.shape, ok: old.ok + (kept === leg.id ? 0 : 1), told: 0, at: now, ...(next ? { next } : {}) });
      else s.legs.push({ ...structuredClone(leg), ...(next ? { next } : {}), ok: 1, told: 0, at: now });
    });
    for (const f of w.fixes) {
      if (f.kept) continue;
      f.kept = true;
      const old = s.fixes.find((x) => x.miss === f.fix.miss && alike(x.shape, f.fix.shape));
      if (old) Object.assign(old, f.fix, { ok: sayStep(old.to) === sayStep(f.fix.to) ? old.ok + 1 : 1, told: 0, at: now });
      else s.fixes.push({ ...f.fix, ok: 1, told: 0, at: now });
    }
  });
  for (const l of w.legs) if (l.proven) l.kept = l.leg.id;
  if (o?.proven) o.kept = legId(o.steps);
}

/** What a step calls its control: a number stands for the name it was given with. */
function wordsOf(rc: RunCtx, step: Step): string {
  const a = step.args[0];
  const copied = typeof a === 'number' ? undefined : pasted(str(a));
  if (copied) return copied.name;
  return (typeof a === 'number' ? rc.refs.get(a)?.l : undefined) ?? (typeof a === 'number' ? '' : str(a));
}

/** Did the step fail because of the control it names? A refusal that asks the user, a page that did not load: no. */
const missed = (step: Step, err: AwError): boolean => ACTS.has(step.verb) && step.args.length > 0 && err.code === 'bad_request' && !/confirm|approval|disabled|does not keep/i.test(err.message);

function end(rc: RunCtx, ok: boolean, failed: { step: Step; err: AwError } | undefined, w: Walk, trails: Trails, mode: { repair: boolean; ahead: boolean }): void {
  const at = openPage(rc, w);
  if (!at) return;
  const { page, origin } = at;
  if (ok) learn(rc, w, origin, trails);
  const told = w.told.get(origin) ?? { lines: 0, legs: new Set<string>(), names: new Map<string, string>() };
  w.told.set(origin, told);
  if (failed && missed(failed.step, failed.err)) {
    const words = wordsOf(rc, failed.step);
    // a name we told that is not there: outdated
    const bad = told.names.get(lc(words));
    if (bad) change(trails, rc, origin, (s) => (s.legs = s.legs.filter((l) => l.id !== bad)));
    const mark = missMark(failed.step.verb, words);
    w.miss = words ? { mark, path: pathOf(page.url), shape: shapeOf(page), verb: failed.step.verb, target: words } : undefined;
    if (mode.repair && w.miss) {
      const said = repair(rc, page, failed.step, mark, trails.load(rc.tenant, origin));
      if (said) {
        rc.note(said.text);
        change(trails, rc, origin, (s) => s.fixes.forEach((f) => f.miss === mark && f.told++));
        return;
      }
    }
  }
  if (ok ? mode.ahead : mode.repair && failed && stuck(failed.step, failed.err)) arrive(rc, w, page, origin, told, trails, !ok);
}

/** The agent stands before a page that did not do what it expected: a control or a text that is not there. */
const stuck = (step: Step, err: AwError): boolean => missed(step, err) || (/^(?:wait|expect)$/.test(step.verb) && (err.code === 'timeout' || err.code === 'bad_request'));

/** What stood in for this very step on this kind of page, or the steps after which the control it names was there. */
function repair(rc: RunCtx, page: Page, step: Step, mark: string, site: Site): { text: string } | undefined {
  const fix = site.fixes.filter((f) => f.miss === mark && f.told < MAX_TOLD + f.ok && hasMost(f.shape, page)).sort((a, b) => b.ok - a.ok || b.at - a.at)[0];
  if (fix) {
    const { to } = fix;
    let hit: Resolved | undefined;
    if (to.n) hit = named(page, to.v, to.n)[(to.nth ?? 1) - 1];
    else if (to.one) {
      // one of a list: the one the step itself asks for, by its value or its name
      const wants = [...step.args.slice(1), step.args[0]].map(str).filter(Boolean);
      const list = listed(page, to.one);
      for (const want of wants) hit ??= list.filter((r) => nameScore(r.act.l, want) >= 97).length === 1 ? list.find((r) => nameScore(r.act.l, want) >= 97) : undefined;
    }
    if (hit) return { text: `in place of that step, ${to.v}(${rc.refs.of(hit.act)}${to.v === 'fill' || to.v === 'select' ? ', …' : ''}) on [${hit.act.l.slice(0, 60)}] worked here before (from memory)` };
  }
  // the right name, too early: it was on the page behind this one
  const words = wordsOf(rc, step);
  for (const leg of site.legs) {
    if (!fits(leg, page)) continue;
    const chain = chainFrom(leg, site.legs);
    const i = chain.findIndex((l, k) => k > 0 && l.steps.some((s) => s.n && nameScore(s.n, words) >= 66));
    if (i > 0) {
      const text = sayChain(chain.slice(0, i));
      if (text) return { text: `that control was there after these steps before (from memory): ${text}` };
    }
  }
  return undefined;
}

function arrive(rc: RunCtx, w: Walk, page: Page, origin: string, told: { lines: number; legs: Set<string>; names: Map<string, string> }, trails: Trails, failed: boolean): void {
  if (told.lines >= MAX_LINES || page.status >= 400) return;
  const { legs } = trails.load(rc.tenant, origin);
  const good = legs
    .filter((l) => !told.legs.has(l.id) && !w.mine.has(l.id) && l.ok > 0 && l.told < MAX_TOLD && fits(l, page))
    .map((l) => ({ l, chain: chainFrom(l, legs) }))
    // names on this page are in the reply already: only what lies behind it is news
    .filter(({ chain }) => chain.slice(failed ? 0 : 1).some((x) => x.steps.some((s) => s.n)))
    .sort((a, b) => b.l.ok - a.l.ok || b.l.steps.length - a.l.steps.length || b.l.at - a.l.at);
  const first = good[0];
  const text = first && sayChain(first.chain);
  if (!text) return;
  rc.note(`worked ${failed ? 'on this page' : 'here'} before (from memory, may be outdated): ${text}`);
  told.lines++;
  for (const l of first.chain) {
    told.legs.add(l.id);
    for (const s of l.steps) if (s.n) told.names.set(lc(s.n), l.id);
  }
  change(trails, rc, origin, (s) => s.legs.forEach((l) => l.id === first.l.id && l.told++));
}

// ───────────────────────────── trails() ─────────────────────────────

function show(rc: RunCtx, step: Step, trails: Trails): void {
  const arg = str(step.args[0]).trim();
  const clear = step.opts.clear;
  const all = lc(clear) === 'all' || lc(arg) === 'all';
  const here = rc.rec.page && /^https?:/.test(rc.rec.page.url) ? rc.rec.page.url : '';
  let origins: string[];
  if (!all && (arg || here)) {
    const o = normOrigin(arg ? normalizeUrl(arg) : here);
    if (!o) throw new AwError('bad_request', "trails needs a site: trails('shop.example')");
    origins = [o];
  } else origins = trails.sites(rc.tenant);
  if (clear !== undefined && clear !== false && clear !== 0) {
    for (const o of origins) trails.save(rc.tenant, o, { legs: [], fixes: [] });
    return rc.emit(all || origins.length !== 1 ? `forgot ${origins.length} sites` : `forgot ${origins[0]}`);
  }
  const lines: string[] = [];
  for (const o of origins.slice(0, 60)) {
    const { legs, fixes } = trails.load(rc.tenant, o);
    const day = (at: number) => new Date(at).toISOString().slice(0, 10);
    const head = origins.length > 1 ? `${o} ` : '';
    for (const l of legs) lines.push(`${head}${sayLeg(l)}${l.next && legs.some((x) => x.id === l.next) ? ` → ${sayLeg(legs.find((x) => x.id === l.next)!)}` : ''} - worked ${l.ok}×, last ${day(l.at)}`);
    for (const f of fixes) lines.push(`${head}after a step that failed: ${sayStep(f.to)} - worked ${f.ok}×, last ${day(f.at)}`);
  }
  rc.emit(lines.length ? lines.join('\n') : `nothing remembered${origins.length === 1 ? ` of ${origins[0]}` : ''}`);
}
