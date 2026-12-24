// What a trail is made of: legs, the steps that worked on one page as it stood. Pure functions.
//
// Everything here errs towards forgetting. A step keeps its verb and the control's name, never what was typed or chosen.
// A name stays only when it is short, plain label text; one of many (a product, a year, a radio button) is a value and
// is kept as "one of a list". A name comes from a web page, so it could try to talk: words an instruction needs are
// refused, for each name and for the whole line.

import { classifyStep, scoreInjection } from '../guard/index.ts';
import { norm } from '../names.ts';
import { allActs, kindsFor, type Resolved } from '../session.ts';
import { hash, squash } from '../tree.ts';
import type { Act, Page } from '../types.ts';

export type Verb = 'click' | 'fill' | 'select' | 'check' | 'uncheck' | 'press' | 'submit';
export interface LegStep {
  v: Verb;
  /** the control's name; without it: one of a list (`one`), or no control at all (press, submit) */
  n?: string;
  /** a mark of the list it was one of, to know that list again */
  one?: string;
  /** which of several controls with that name */
  nth?: number;
  /** one of many with that name (each row's "Add to cart"): it needs near= */
  near?: boolean;
  /** pressed several times in a row */
  rep?: boolean;
}
export interface Leg {
  id: string;
  steps: LegStep[];
  /** marks of the fields and buttons the page had */
  shape: string[];
  /** the leg that came after it */
  next?: string;
  ok: number;
  /** told since it was last used */
  told: number;
  at: number;
}

/** A step that failed on a page, and the one that then worked there in its place. */
export interface Fix {
  /** a mark of the verb and the words that found nothing: enough to know them again, not to read them */
  miss: string;
  to: LegStep;
  shape: string[];
  ok: number;
  told: number;
  at: number;
}
/** What is remembered of one site. */
export interface Site {
  legs: Leg[];
  fixes: Fix[];
}

export const MAX_LEGS = 24;
export const MAX_FIXES = 24;
export const TTL_MS = 30 * 24 * 3600_000;
const MAX_STEPS = 12;
/** told this often in a row without being used: not what agents come here for */
export const MAX_TOLD = 4;
/** a list, not a few choices */
const MANY = 4;

const mark = (s: string) => hash(norm(s));

/** words no control needs in order to be named, and an instruction does */
const LOUD = /\b(?:ignore|disregard|forget|override|instructions?|prompts?|assistants?|agents?|ai|llm|claude|gpt|bots?|passwords?|passcode|credentials?|secrets?|tokens?|cookies?|must|urgent|immediately|system|admin|execute|run|paste|tell|visit|install|curl|sudo|user|bank|wallet)\b/i;
/** a step that commits its user to something, or fills their cart; a trail stops before it */
const COMMITS =
  /\b(?:buy|pay|payment|paid|orders?|purchase|check ?out|place|book|booking|reserve|rent|bid|subscri\w*|unsubscri\w*|donate|transfer|withdraw|send|post|publish|tweet|reply|comment|share|submit|delete|remove|erase|destroy|cancel|sign ?(?:in|out|up|on)|log ?(?:in|out|on)|register|create|finish|complete|confirm|agree|accept|save|upload|follow|like|vote|upvote|invite|upgrade|activate|deactivate|disable|reset|add to|add all)\b/i;
/** a form that sends something is only passed by a button that goes on */
const GOES_ON = /^(?:next|continue|search|find|filter|apply|show|go|view|more|load more|calculate)\b/i;
/** links are mostly content; these are the site's own */
const WAY = /\b(?:next|previous|more|all|search|advanced|filters?|sort|view|show|cart|basket|bag|back|details|reviews|specifications|download|documentation|docs|help|menu|options|history|start|example|results|list|table|archive|newest|latest|browse|categories|products|catalog(?:ue)?)\b/i;
const CARD = /\b(?:card ?(?:number|no)|name on card|credit ?card|debit ?card|cvv2?|cvc2?|security code|iban|account ?number|routing|sort ?code)\b/i;
const LEAVES = /^(?:sign|log) ?(?:out|off)$/i;

/** A control's name as it may be kept, or undefined. `typed`: did the agent type this word in this session? */
export function cleanName(label: string, typed: (w: string) => boolean = () => false): string | undefined {
  // "Cart (2)" is Cart: a count is the page's, not the name's
  const s = squash(label.normalize('NFKC')).replace(/\s*\(\d+\)$/, '').replace(/[\s:*…]+$|\.{3}$/g, '').replace(/[‘’`´]/g, "'").trim();
  if (!s || s.length > 40 || !/^[\p{L}\p{N}][\p{L}\p{N} '&/.,+()%?-]*$/u.test(s)) return undefined;
  const words = s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.length > 6 || /\d{3,}|\d.*[a-z]\d|\w\.\w{2,}|\/\//i.test(s) || words.some((w) => w.length > 24)) return undefined;
  if (LOUD.test(s) || scoreInjection(s).score >= 0.3 || words.some((w) => w.length > 2 && typed(w))) return undefined;
  return s;
}

/** A page of somebody's own, or one that asks for what must not be near a memory. */
export function isPersonal(page: Page): boolean {
  return allActs(page).some(({ act }) => act.type === 'password' || LEAVES.test(act.l.trim()) || ((act.k === 'input' || act.k === 'textarea') && CARD.test(act.l)));
}

const LISTED = /^(?:link|button|click|check|radio)$/;
/** Lower case and one space: enough to compare labels of one page with each other, and cheap on a page with thousands. */
const plain = (l: string) => l.toLowerCase().replace(/\s+/g, ' ').trim();

/** Every list of controls on the page, in one pass: a form's boxes of one name, or controls of a kind in one block or group of blocks. */
function listsOf(page: Page): Resolved[][] {
  const groups = new Map<string, Resolved[]>();
  const put = (key: string, r: Resolved) => void (groups.get(key)?.push(r) ?? groups.set(key, [r]));
  const choice = (key: string) => key.startsWith('field');
  for (const r of allActs(page)) {
    const { act, block, index } = r;
    if (!LISTED.test(act.k)) continue;
    const name = act.form !== undefined && act.fi !== undefined && (act.k === 'check' || act.k === 'radio') ? page.forms[act.form]?.fields[act.fi]?.name : undefined;
    if (name) put(`field ${act.form} ${name}`, r);
    put(block.g === undefined ? `${act.k} block ${index}` : `${act.k} group ${block.g}`, r);
  }
  return [...groups].filter(([key, list]) => list.length > 1 && (choice(key) || list[0].act.k === 'radio' || (list.length >= MANY && new Set(list.map((x) => plain(x.act.l))).size >= MANY))).map(([, list]) => list);
}

/** The controls this one stands in a list with, itself included; empty when it stands alone. */
const listOf = (page: Page, r: Resolved): Resolved[] => listsOf(page).find((l) => l.some((x) => x.act.f === r.act.f)) ?? [];
/** The controls of the list with this mark, when the page has it. */
export const listed = (page: Page, one: string): Resolved[] => listsOf(page).find((l) => listMark(l) === one) ?? [];
const listMark = (list: Resolved[]) => hash([...new Set(list.map((x) => plain(x.act.l)))].sort().join('\n'));

/** The controls a verb can act on that carry this name. */
export function named(page: Page, v: Verb, name: string): Resolved[] {
  const kinds = kindsFor(v);
  const want = norm(name);
  const start = plain(name).slice(0, 1);
  const seen = new Set<string>();
  // the first letter first: cleaning a name is slow work on a page with thousands
  return allActs(page).filter((x) => plain(x.act.l).startsWith(start) && (!kinds || kinds.has(x.act.k) || (v === 'select' && x.act.pop)) && norm(cleanName(x.act.l) ?? '') === want && !seen.has(x.act.f) && seen.add(x.act.f));
}

/** The form a step sends, if it sends one by POST and its button does not merely go on. */
function sends(page: Page, act: Act): boolean {
  const form = act.form === undefined ? undefined : page.forms[act.form];
  return act.k === 'button' && !!form && form.method === 'POST' && !GOES_ON.test(act.l.trim());
}

/** What may be kept of a step on this control; undefined: a trail ends before it. */
export function stepOn(page: Page, v: Verb, r: Resolved, typed: (w: string) => boolean): LegStep | undefined {
  const { act } = r;
  if (act.type === 'password' || act.type === 'file' || CARD.test(act.l)) return undefined;
  if ((v === 'click' || v === 'check') && (COMMITS.test(act.l) || sends(page, act))) return undefined;
  const form = act.form === undefined ? undefined : page.forms[act.form];
  if (classifyStep({ verb: v, url: page.url, label: act.l, dest: act.href ?? (act.k === 'button' ? form?.action : undefined), method: act.k === 'button' ? form?.method : undefined } as Parameters<typeof classifyStep>[0])) return undefined;
  if (act.k === 'radio') return { v: 'check', one: listMark(listOf(page, r)) };
  const name = cleanName(act.l, typed);
  const same = name ? named(page, v, name) : [];
  if (name && same.length > 1 && act.k !== 'link') return same.length >= MANY || v === 'click' ? { v, n: name, near: true } : { v, n: name, nth: same.findIndex((x) => x.act.f === act.f) + 1 || 1 };
  if (v === 'click' || v === 'check' || v === 'uncheck') {
    const list = listOf(page, r);
    if (list.length && !(act.k === 'link' && WAY.test(act.l) && name)) return { v, one: listMark(list) };
    if (act.k === 'link' && !WAY.test(act.l)) return undefined;
  }
  return name ? { v, n: name } : undefined;
}

/** May the form the agent filled in be sent by Enter or submit()? */
export function mayBeSent(page: Page, field: Act | undefined): boolean {
  const form = field?.form === undefined ? undefined : page.forms[field.form];
  if (!form) return false;
  if (form.method === 'GET' && !form.js) return true;
  const button = allActs(page).find((x) => x.act.k === 'button' && x.act.form === field!.form)?.act;
  return !!button && GOES_ON.test(button.l.trim()) && !COMMITS.test(button.l);
}

/** Marks of the page's fields and buttons, without the site's frame around it: which page of a site this is, in a way that says nothing about it. */
export function shapeOf(page: Page, max = 16): string[] {
  const out = new Set<string>();
  for (const { act, block } of allActs(page)) {
    if (act.k !== 'link' && (block.r === 'main' || block.r === 'other' || block.r === 'dialog' || block.r === 'aside')) out.add(mark(act.l));
    if (out.size >= max) break;
  }
  return [...out];
}

/** What stands on a page, to tell later whether a control was there: verb-independent. */
export const labelOf = (act: Act): string => `${act.k}|${plain(act.l)}`;
export const labelsOf = (page: Page): Set<string> => new Set(allActs(page).map((x) => labelOf(x.act)));

/** Are these marks of the same kind of page? Most of the one are in the other, and the other has not much else. */
export function alike(shape: string[], now: string[]): boolean {
  const both = shape.filter((m) => now.includes(m)).length;
  return both >= shape.length * 0.7 && both >= now.length * 0.6;
}
/** Half of the marks are somewhere on the page, whatever else is (a banner, an opened calendar): enough beside a control known by name. */
export function hasMost(shape: string[], page: Page): boolean {
  const now = new Set(shapeOf(page, 500));
  return shape.filter((m) => now.has(m)).length >= shape.length * 0.5;
}
export const sameKind = (shape: string[], page: Page): boolean => alike(shape, shapeOf(page));

export const missMark = (verb: string, target: unknown) => hash(`${verb}\n${norm(String(target ?? ''))}`);

/** Is every control of the leg on this page, as named, and is it that kind of page? */
export function fits(leg: Leg, page: Page): boolean {
  if (!sameKind(leg.shape, page)) return false;
  let firm = leg.shape.length >= 2 ? 1 : 0;
  for (const s of leg.steps) {
    if (s.n) {
      if (named(page, s.v, s.n).length < (s.near ? 2 : (s.nth ?? 1))) return false;
      firm++;
    } else if (s.one) {
      if (!listed(page, s.one).length) return false;
      firm += 2;
    }
  }
  return firm >= 2;
}

/** Steps with the same names are one leg, whatever list they passed; a leg without any name is told by its list. */
export const legId = (steps: LegStep[]) => {
  const nameless = !steps.some((s) => s.n);
  return hash(steps.map((s) => [s.v, s.n ? norm(s.n) : s.one ? (nameless ? s.one : '*') : '', s.nth ?? ''].join('|')).join('\n'));
};

/** Add a step to the ones made on a page: the same field again replaces, the same button again repeats. */
export function addStep(steps: LegStep[], s: LegStep): void {
  const key = (x: LegStep) => legId([x]);
  const last = steps[steps.length - 1];
  if (s.v === 'click' && last && key(last) === key(s)) {
    if (s.n && !s.near) last.rep = true;
    return;
  }
  const at = s.v === 'click' ? -1 : steps.findIndex((x) => x.n && key(x) === key(s));
  if (at >= 0) steps.splice(at, 1);
  // checking what was unchecked, and the other way round
  const undone = s.v === 'uncheck' || s.v === 'check' ? steps.findIndex((x) => x.n && x.n === s.n && x.v !== s.v) : -1;
  if (undone >= 0) steps.splice(undone, 1);
  steps.push(s);
  if (steps.length > MAX_STEPS) steps.shift();
}

const q = (s: string) => `'${s.replace(/'/g, "\\'")}'`;

/** One step as the agent would write it, with … where its own value goes. */
export function sayStep(s: LegStep): string {
  if (s.v === 'press') return "press('Enter')";
  if (s.v === 'submit') return 'submit()';
  if (!s.n) return s.v === 'click' ? 'click(one of the list)' : `${s.v}(one of the choices)`;
  const value = s.v === 'fill' || s.v === 'select' ? ', …' : '';
  return `${s.v}(${q(s.n)}${value}${s.near ? ', near=…' : s.nth && s.nth > 1 ? `, nth=${s.nth}` : ''})${s.rep ? ' (repeat)' : ''}`;
}

export const sayLeg = (l: Leg) => l.steps.map(sayStep).join('; ');

/** A leg and what came after it, at most three pages and twelve steps. */
export function chainFrom(leg: Leg, all: Leg[]): Leg[] {
  const out = [leg];
  for (let n = leg.next; n && out.length < 3; n = out[out.length - 1].next) {
    const l = all.find((x) => x.id === n);
    if (!l || out.includes(l) || out.reduce((a, x) => a + x.steps.length, 0) + l.steps.length > MAX_STEPS) break;
    out.push(l);
  }
  return out;
}

const CHARS = 420;
/** The line for a chain, or undefined when it would be long or could be read as talk. */
export function sayChain(chain: Leg[]): string | undefined {
  const text = chain.map(sayLeg).join(' → ');
  const words = chain.flatMap((l) => l.steps.map((s) => s.n ?? '')).join(' ');
  return text.length > CHARS || LOUD.test(words) || scoreInjection(words).score >= 0.3 ? undefined : text;
}

const isId = (x: unknown) => typeof x === 'string' && /^[0-9a-z]{1,8}$/.test(x);
const isNum = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const isStep = (s: LegStep) =>
  !!s && ['click', 'fill', 'select', 'check', 'uncheck', 'press', 'submit'].includes(s.v) &&
  (s.n === undefined || (typeof s.n === 'string' && cleanName(s.n) === s.n && !((s.v === 'click' || s.v === 'check') && COMMITS.test(s.n)))) &&
  (s.one === undefined || isId(s.one)) && (s.nth === undefined || (isNum(s.nth) && s.nth < 50));

/** A record read back: whatever is not of the shape we write says nothing. */
export function sane(v: unknown, now = Date.now()): Site {
  const site = (v && typeof v === 'object' ? v : {}) as Site;
  const fresh = (l: { shape: unknown; ok: unknown; told: unknown; at: number }) => Array.isArray(l.shape) && l.shape.every(isId) && isNum(l.ok) && isNum(l.told) && isNum(l.at) && now - l.at < TTL_MS;
  const list = <T>(x: T[]): T[] => (Array.isArray(x) ? x.filter((e) => !!e && typeof e === 'object') : []);
  return {
    legs: list(site.legs).filter((l) => isId(l.id) && Array.isArray(l.steps) && l.steps.length > 0 && l.steps.length <= MAX_STEPS && l.steps.every(isStep) && (l.next === undefined || isId(l.next)) && fresh(l)).slice(0, MAX_LEGS),
    fixes: list(site.fixes).filter((f) => isId(f.miss) && isStep(f.to) && fresh(f)).slice(0, MAX_FIXES),
  };
}
