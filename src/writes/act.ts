// Is a request something the agent would call sending? Real pages post all day long: counters, risk scores, heartbeats,
// lists asked for by POST. A receipt for each of those is noise, and it teaches the agent to skip the one that matters. So
// a receipt (and the stop before a repeat) needs a sign that the request is an act; a longer list of hosts would never end.
// Approval does not ask this: every request goes to the guard as before (ledger.ts).

import { classifyRequest } from '../guard/actions.ts';
import { registrable } from '../net/psl.ts';
import type { StepInfo } from '../types.ts';
import { doesWhat, isRandom, type Leaving } from './request.ts';

const kebab = (s: string): string => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const last = (name: string): string => name.split(/[.[\]]+/).filter(Boolean).pop() ?? name;

/** What a person does on a site, as the first word of a name: addToCart, vote, submit-review, "Save changes". */
const DOES = /^(?:add|create|edit|save|submit|upload|remove|delete|like|unlike|vote|upvote|downvote|follow|unfollow|register|sign-?up|join|apply|contact|rate|review|invite|enrol+|rsvp|reserve|book|order|buy|purchase|pay|checkout|place|send|post|reply|comment|publish|subscribe|unsubscribe|donate|transfer|cancel|confirm|redeem|share)(?=$|-)/;
const CART = /^(?:shopping-)?(?:cart|basket|bag|wish-?list|favou?rites)$/;
/** words for looking something up: a field of this name holds what is looked for, not what is sent */
const LOOKS_FOR = /search|query|querie|^q$|keyword|filter|^terms?$|^phrase$|^prefix$|suggest|autocomplete|find|suche|recherch|buscar|cerca|zoek/i;

/** Does a field of this name or label take search words? */
export const looksFor = (name: string): boolean => LOOKS_FOR.test(name);

/** The same site: one registrable domain; an address without a name only itself. */
export function sameSite(a: string | undefined, b: string): boolean {
  try {
    const x = new URL(a ?? '');
    const y = new URL(b);
    return x.origin === y.origin || (x.hostname.includes('.') && !/^[\d.]+$/.test(x.hostname) && registrable(x.hostname) === registrable(y.hostname));
  } catch {
    return false;
  }
}

/** A button or step whose words name an act ("Save changes", "Add to cart"). */
export const namesAct = (words: string): boolean => DOES.test(kebab(words));

/** The address is called by an act: /buy, /api/place-order (not /orders or /cart, which a page also only reads). */
export function addressActs(url: string): boolean {
  try {
    return new URL(url).pathname.split('/').filter(Boolean).slice(-2).some((x) => DOES.test(kebab(x)));
  } catch {
    return false;
  }
}

/** The address, or what the body says it does, names an act. */
function actByName(w: Leaving, fields: Map<string, string>): boolean {
  if (/^DELETE$/i.test(w.method)) return true;
  if (namesAct(doesWhat(w, fields) ?? '')) return true;
  let parts: string[] = [];
  try {
    parts = new URL(w.url).pathname.split('/').filter((x) => x && !isRandom(x) && !/^v?\d+$/.test(x)).map(kebab);
  } catch {}
  return parts.slice(-2).some((x) => DOES.test(x) || CART.test(x));
}

export interface Signs {
  /** the page the step ran on */
  page?: string;
  /** the code of the agent's own script, when the step is one */
  code?: string;
  /** a value the agent typed in this session (looked up by keyed hash) */
  typed: (value: string) => boolean;
  /** the step is a search: what it sends asks for something */
  searching: boolean;
  /** the step itself is an act: its button says so, or it submits a form by POST */
  step: boolean;
}

/** 'act': the request itself shows it. 'step': only the step does, so it counts when nothing else the step sent does. */
export function actOf(w: Leaving, fields: Map<string, string>, info: StepInfo, s: Signs): 'act' | 'step' | undefined {
  if (classifyRequest({ ...info, label: undefined })) return 'act';
  if (s.searching) return undefined;
  // a page load that carries a body is a form being sent; unless all it carries are search words
  if (w.nav && !w.frame) return fields.size && [...fields.keys()].every((k) => looksFor(last(k))) ? undefined : 'act';
  for (const [k, v] of fields) if (!looksFor(last(k)) && s.typed(v)) return 'act';
  // an address the agent's own script names is what it meant to send
  if (s.code && inCode(w.url, s.code)) return 'act';
  if (!sameSite(s.page, w.url)) return undefined;
  if ([...fields.keys()].some((k) => /^(?:pass(?:word|wd)?|passcode)$/i.test(last(k)))) return 'act'; // a sign-in
  if (actByName(w, fields)) return 'act';
  return s.step || (w.label && namesAct(w.label)) ? 'step' : undefined;
}

function inCode(url: string, code: string): boolean {
  try {
    const u = new URL(url);
    return u.pathname.length > 1 ? code.includes(u.pathname) : code.includes(u.host);
  } catch {
    return false;
  }
}
