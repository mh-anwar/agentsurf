// Step policy: read-only mode, and confirmation of consequential (irreversible or costly) steps.
//
// CONFIRMATION PROTOCOL (for the runtime / server):
//   1. `checkStep` refuses a consequential step with a reason ending in `confirm <token>`, where
//      token = first 8 hex chars of HMAC-SHA256(key, session id ‖ canonical step). The step is
//      identified by verb, origin, destination (without fragment), method, label and a hash of
//      the agent-supplied text, so the token approves exactly that step and nothing else.
//   2. The caller shows the user what is about to happen and, if approved, calls
//      `guard.confirm(token)` (the agent's program can carry it, e.g. a `confirm <token>` step,
//      ideally only after an MCP elicitation or another human-visible channel).
//   3. The next `checkStep` for the identical step passes once; the token is consumed.
//   Standing approvals can be put in `policy.confirmed` (never consumed). Pending tokens are part
//   of `guard.state()`, so a confirmation survives the session moving between workers.
//   Honest limit: a prompt-injected agent can echo the token itself. The token guarantees the
//   approval names this exact step and forces a second, visible call. A person decides only where
//   the client can ask one: then the guard asks (ask.ts) and tokens from the model count for nothing.

import { createHash, createHmac, randomBytes } from 'node:crypto';
import { squash } from '../tree.ts';
import type { Act, Action, FormDef, Page, StepInfo, Verdict } from '../types.ts';

export type Consequence = 'payment' | 'purchase' | 'deletion' | 'transfer' | 'sending' | 'cancellation';

/** Labels that look consequential but are not (dialog "Cancel", "Send me a code", ...). */
const BENIGN: RegExp[] = [
  /^(?:cancel|close|dismiss|back|go back|no|no thanks|not now|never mind|skip|undo|keep (?:my |your )?(?:subscription|plan|membership|account))$/,
  /\b(?:send|resend|email|text) (?:me )?(?:a |the |my )?(?:new )?(?:code|link|otp|one[- ]time (?:code|password)|verification|magic link|reset link|password reset|login link)\b/,
  /\b(?:remove|delete) (?:from|item from) (?:the |my )?(?:cart|bag|basket|wishlist|wish list|list|favou?rites|saved)\b/,
  /\b(?:clear|reset|remove|delete) (?:all )?(?:filters?|search|selection|query|text|input|history filter)\b/,
  /\b(?:add to|view|go to|proceed to|continue to|review) (?:cart|bag|basket|checkout|order|payment)\b/,
  /^(?:checkout|check out)$/,
  /\bsend feedback\b/,
];

// A preview only reads a selection. Keep this out of BENIGN so fields and destinations still get checked.
const FILE_PREVIEW = /^(?:preview|review|view|cancel) (?:the )?file transfer$/;

const LABEL_RULES: [RegExp, Consequence][] = [
  [/\b(?:cancel|end|terminate|stop) (?:my |your |the )?(?:subscription|membership|plan|order|booking|reservation|service|auto-?renew(?:al)?|account)\b/, 'cancellation'],
  [/\bunsubscribe\b|\bconfirm cancell?ation\b|\bcancel anyway\b/, 'cancellation'],
  [/\b(?:transfer|wire|withdraw|send money|send funds|move money|send payment to)\b/, 'transfer'],
  [/\bpay\b|\b(?:make|submit|confirm|complete|authori[sz]e) (?:a |the |your |my )?payment\b|\bdonate\b|\bconfirm and pay\b/, 'payment'],
  [
    /\b(?:buy|purchase|place (?:your |my |the )?order|order now|complete (?:your |my |the )?(?:order|purchase|booking)|confirm (?:your |my |the )?(?:order|purchase|booking|reservation)|submit (?:your |my |the )?order|book now|reserve now|rent now|place bid|bid now|upgrade(?: now| plan| to\b| my)|start (?:my |your )?(?:subscription|membership|free trial|trial)|subscribe (?:now|to (?:premium|pro|plus)|for \$?\d))\b/,
    'purchase',
  ],
  [/\b(?:delete|erase|destroy|wipe|purge|permanently remove)\b|\b(?:close|deactivate|terminate|remove) (?:my |your |the |this )?account\b|\bremove\b/, 'deletion'],
  [/^(?:send|post|publish|tweet|reply|forward|repost|retweet|submit (?:comment|review|post|reply)|post (?:comment|reply|review)|send (?:message|email|e-mail|reply|invite|invitation)s?)\b/, 'sending'],
  [/\bsend (?:message|email|e-mail|reply|invite|invitation)s?\b|\bpublish\b/, 'sending'],
];

const CART_PATH = /(?:^|[/_\-.])(?:cart|bag|basket|wishlist|wish-list|favou?rites|saved)(?:$|[/_\-.?])/;
const CART_EDIT = /^(?:remove|delete|x|×|✕|🗑|update|update cart|save|[-−+]|decrease|increase)$|\b(?:remove|delete|quantity|qty)\b/;

/** Destination paths that make a POST consequential whatever the button says. */
const PATH_RULES: [RegExp, Consequence][] = [
  [/(?:^|[/_\-.])(?:unsubscribe|cancel[_\-]?(?:subscription|membership|plan|order|account))(?:$|[/_\-.?])/, 'cancellation'],
  [/(?:^|[/_\-.])(?:transfers?|wire|withdraw(?:al)?|payouts?|remit)(?:$|[/_\-.?])/, 'transfer'],
  [/(?:^|[/_\-.])(?:pay|payments?|charges?|billing|donat(?:e|ion)s?|card[_\-]?charge)(?:$|[/_\-.?])/, 'payment'],
  [/(?:^|[/_\-.])(?:check[_\-]?out|orders?|purchases?|buy|place[_\-]?order|subscriptions?|subscribe|bookings?|reservations?)(?:$|[/_\-.?])/, 'purchase'],
  [/(?:^|[/_\-.])(?:delete|destroy|remove|erase|purge)(?:$|[/_\-.?])/, 'deletion'],
  [/(?:^|[/_\-.])(?:send|compose|post|publish|tweet|reply|messages?|comments?)(?:$|[/_\-.?])/, 'sending'],
];

/** Even a GET to these is an action (e-mail unsubscribe links, `/items/7/delete?confirm=1`). */
const GET_PATH_RULES: [RegExp, Consequence][] = [
  [/(?:^|[/_\-.])unsubscribe(?:$|[/_\-.?])/, 'cancellation'],
  [/(?:^|[/_\-.])(?:delete|destroy)(?:$|[/_\-.?])/, 'deletion'],
];

/**
 * A GET that reads about deleting or unsubscribing: documentation (MDN's `/docs/…/Methods/DELETE`),
 * a wiki article (`/wiki/Delete_key`), a file in a code browser (`/blob/main/src/delete.ts`) or a
 * source or text file. Only without a query string, which action links almost always carry.
 */
const READING_PATH = /\/(?:docs?|documentation|reference|manual|man|wiki|blob|raw)\//;
const READING_FILE = /(?:unsubscribe|delete|destroy)[\w\-.]*\.(?:md|mdx|rst|txt|[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|ex|exs|sh|sql)$/;

function readingLink(dest?: string): boolean {
  if (!dest) return false;
  try {
    const u = new URL(dest);
    const p = u.pathname.toLowerCase();
    return !u.search && (READING_PATH.test(p) || READING_FILE.test(p));
  } catch {
    return false;
  }
}

const NON_MUTATING = new Set(['open', 'goto', 'go', 'nav', 'navigate', 'back', 'forward', 'reload', 'scroll', 'hover', 'wait', 'find', 'read', 'extract', 'shot', 'screenshot', 'fill', 'type', 'select', 'check', 'uncheck', 'focus', 'search', 'follow', 'link']);

/** Could this step change server-side state? */
export function isMutating(s: StepInfo): boolean {
  const verb = s.verb.toLowerCase();
  if (s.method === 'POST') return true;
  if (verb === 'request') return false;
  if (verb === 'submit' || verb === 'upload') return true;
  // a click with a destination is a link (GET); without one it is a script-driven control
  if (verb === 'click' || verb === 'tap' || verb === 'press') return !s.dest;
  return !NON_MUTATING.has(verb) && s.method !== 'GET' && !s.dest;
}

function pathOf(dest?: string): string {
  if (!dest) return '';
  try {
    const u = new URL(dest);
    return (u.pathname + u.search).toLowerCase();
  } catch {
    return dest.toLowerCase();
  }
}

// ── the request itself (src/writes): what a script sends has no button, so its address, method and fields decide ──

/** `/api/placeOrder` → `/api/place-order` */
const kebab = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
/** The last part of an address that only prepares, or concerns a detail: a delivery option, a coupon, a like, a code to sign in with. */
const DETAIL = /(?:^|[/_\-.])(?:address(?:es)?|shipping|delivery|shipping[_\-]?(?:methods?|options?|rates?)|coupons?|promo(?:[_\-]?codes?)?|vouchers?|discounts?|gift[_\-]?cards?|(?:un)?likes?|votes?|reactions?|(?:un)?follow|bookmarks?|seen|read|drafts?|notes?|preferences|settings|sort|otp|codes?|verif(?:y|ication)|magic[_\-]?links?|password[_\-]?reset|reset|session|intent|init(?:iate)?|start)$/;
const MAILING = /(?:newsletters?|mailing|notifications?|push|waitlist|alerts?|topics?|channels?)/;
const PAY_FIELD = /\b(?:payment ?(?:method|token|source|intent|nonce)(?: ?(?:id|nonce|token))?|(?:card|stripe|source) ?token|card ?nonce)\b/;

/**
 * Classify a request by what it says itself. The same path and field rules as for a form's submit, plus the method and
 * the name of what it asks for; addresses that scripts call for small things on the way (a delivery option, a like, a
 * sign-in code) are left out, since these are asked about by script far more often than by a form.
 */
export function classifyRequest(s: StepInfo): { kind: Consequence; why: string } | null {
  const http = (s.http ?? s.method ?? 'POST').toUpperCase();
  if (http === 'GET') return classifyStep({ verb: 'open', method: 'GET', dest: s.dest });
  let path = '';
  try {
    path = kebab(decodeURI(new URL(s.dest ?? '').pathname)).replace(/\/+$/, '');
  } catch {
    path = kebab(pathOf(s.dest).split('?')[0]);
  }
  const does = kebab(s.does ?? '').replace(/[^a-z0-9]+/g, ' ').trim();
  const at = `${http} to ${shortPath(path)}`;
  if (does && !BENIGN.some((re) => re.test(does)) && !/\b(?:cart|basket|bag|wishlist|coupon|promo|filter|draft|address)\b/.test(does)) {
    const asPath = '/' + does.replace(/ /g, '-');
    for (const [re, kind] of [...LABEL_RULES, ...PATH_RULES]) if (re.test(does) || re.test(asPath)) return { kind, why: `${at} ("${clip(s.does!, 40)}")` };
  }
  const cart = CART_PATH.test(path) && !/(?:check[_\-]?out|order|pay|purchase|buy)/.test(path);
  if (!cart && !DETAIL.test(path)) {
    for (const [re, kind] of PATH_RULES) if (re.test(path) && !(kind === 'purchase' && /subscri/.test(path) && MAILING.test(path))) return { kind, why: at };
    if (http === 'DELETE') return { kind: 'deletion', why: at };
  }
  const names = (s.fields ?? []).map(fieldWords);
  if (names.some((n) => /\b(?:apply|check) (?:coupon|promo|discount|voucher|gift)/.test(n))) return null;
  if (names.some((n) => CARD_FIELD.test(n) || PAY_FIELD.test(n))) return { kind: 'payment', why: `${at} with payment details` };
  if (names.some((n) => AMOUNT_FIELD.test(n)) && names.some((n) => PAYEE_FIELD.test(n))) return { kind: 'transfer', why: `${at} with an amount and a payee` };
  // a script pressed a control with a name: the rules by name, as for a click
  const label = squash((s.label ?? '').toLowerCase());
  if (label && !cart && !FILE_PREVIEW.test(label) && !BENIGN.some((re) => re.test(label))) for (const [re, kind] of LABEL_RULES) if (re.test(label)) return { kind, why: `"${clip(s.label!)}", ${at}` };
  return null;
}

/** Classify a step as consequential, with a short human reason, or null. */
export function classifyStep(s: StepInfo): { kind: Consequence; why: string } | null {
  if (s.verb === 'request') return classifyRequest(s);
  const mutating = isMutating(s);
  const path = pathOf(s.dest);
  if (!mutating) {
    if (readingLink(s.dest)) return null;
    for (const [re, kind] of GET_PATH_RULES) if (re.test(path)) return { kind, why: `link to ${shortPath(path)}` };
    return null;
  }
  const label = squash((s.label ?? '').toLowerCase());
  // editing a cart or wishlist is not a deletion: "Remove" there takes an item out of the basket
  if (CART_PATH.test(path) && (!label || (CART_EDIT.test(label) && !/\b(?:account|profile|all data|everything)\b/.test(label)))) return null;
  if (label && !FILE_PREVIEW.test(label) && !BENIGN.some((re) => re.test(label))) {
    for (const [re, kind] of LABEL_RULES) if (re.test(label)) return { kind, why: `"${clip(s.label!)}"` };
  }
  if (s.method === 'POST' || s.verb === 'submit')
    for (const [re, kind] of PATH_RULES) if (re.test(path)) return { kind, why: `${s.method ?? 'submit'} to ${shortPath(path)}` };
  // what is sent, whatever the button says ("Continue" on a card form, a script posting to /api/v2/x)
  if (s.fields?.length && !(label && (BENIGN.some((re) => re.test(label)) || FIELD_BENIGN.test(label)))) {
    const names = s.fields.map(fieldWords);
    const btn = label ? `"${clip(s.label!)}"` : 'a step';
    if (names.some((n) => CARD_FIELD.test(n))) return { kind: 'payment', why: `${btn} sending card details` };
    if (names.some((n) => AMOUNT_FIELD.test(n)) && names.some((n) => PAYEE_FIELD.test(n))) return { kind: 'transfer', why: `${btn} sending an amount and a payee` };
  }
  return null;
}

const CARD_FIELD = /\b(?:card ?(?:number|no|num)|cc ?(?:number|num|csc|cvc|cvv|exp\w*)|credit ?card|debit ?card|cvv2?|cvc2?|csc|security code|card ?verification|expir(?:y|ation) ?date)\b/;
const AMOUNT_FIELD = /\b(?:amount|sum to send)\b/;
const PAYEE_FIELD = /\b(?:recipient|payee|beneficiary|iban|swift|bic|routing|sort ?code|account ?(?:number|no)|to ?account|send ?to)\b/;
/** Buttons on a card form that do not pay: a coupon, a saved card, going back. */
const FIELD_BENIGN = /\b(?:apply|coupon|promo|discount|voucher|gift ?card|redeem|edit|change|save|add (?:a |new )?card|verify|check|show|hide|remove|back)\b/;

/** `cardNumber`, `cc-exp`, `billing[card_no]` → words the field rules read. */
function fieldWords(f: string): string {
  return squash(f.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-.[\]:/]+/g, ' ').toLowerCase());
}

// ───────────────────────────── live pages ─────────────────────────────

const ENTER = /^(?:enter|return|numpadenter)$/i;

/**
 * The step a live action (a click, Enter or a choice in a script engine) amounts to, for `checkStep`, or undefined when
 * it cannot change anything (typing, hovering, scrolling). Built from the page view the agent acted on, the way a wire
 * submit is: a submit button of a plain form is that form's submit (same destination, method and label, so a token from
 * a wire refusal approves the same step live); any other button is a script-driven click, named by its label or
 * accessible name, with the fields its form holds (or, outside a form, the filled inputs of the page); Enter in a field
 * submits its form; a link is the GET it makes. `focus` is the fingerprint of the field typed in last (Enter without a
 * target goes there).
 */
export function liveStep(page: Page, action: Action, focus?: string): StepInfo | undefined {
  const acts: Act[] = [];
  for (const b of page.blocks) for (const x of b.i) if (typeof x !== 'string') acts.push(x);
  const origin = originOf(page.url);
  const fieldsOf = (f: FormDef) => f.fields.filter((x) => !NOT_SENT.has(x.type)).map((x) => [x.name, x.label].filter(Boolean).join(' '));
  const filled = () => acts.filter((a) => (a.k === 'input' || a.k === 'textarea') && a.val).map((a) => [a.l, ...(a.al ?? [])].join(' '));
  const formOf = (a: Act) => (a.form !== undefined ? page.forms[a.form] : undefined);
  // the name that says what a control does: its label, else an accessible name (an icon button's aria-label)
  const named = (a: Act, base: StepInfo): StepInfo => {
    for (const l of [a.l, ...(a.al ?? [])]) if (l && classifyStep({ ...base, label: l })) return { ...base, label: l };
    return { ...base, label: a.l };
  };
  const press = (a: Act): StepInfo => {
    const f = formOf(a);
    if (f && !f.js) {
      const sub = f.fields.find((x) => x.type === 'submit');
      const btn = acts.find((x) => x.k === 'button' && x.form === a.form);
      return { verb: 'submit', origin, dest: f.action, method: f.method, label: btn?.l ?? sub?.label ?? 'submit', fields: fieldsOf(f) };
    }
    const btn = a.form !== undefined ? acts.find((x) => x.k === 'button' && x.form === a.form) : undefined;
    return btn ? named(btn, { verb: 'press', origin, fields: f ? fieldsOf(f) : filled() }) : { verb: 'press', origin, fields: f ? fieldsOf(f) : filled() };
  };
  const click = (a: Act): StepInfo | undefined => {
    if (a.k === 'input' || a.k === 'textarea' || a.k === 'check' || a.k === 'radio' || a.k === 'select' || a.k === 'file') return undefined;
    if (a.k === 'link' && a.href && !a.js && navigates(a.href, page.url)) return named(a, { verb: 'click', origin, dest: a.href, method: 'GET' });
    const f = formOf(a);
    if (f && !f.js && a.k === 'button') {
      const method = a.type === 'GET' || a.type === 'POST' ? a.type : f.method;
      return { verb: 'submit', origin, dest: a.href ?? f.action, method, label: a.l || a.al?.[0] || 'submit', fields: fieldsOf(f) };
    }
    return named(a, { verb: 'click', origin, fields: f ? fieldsOf(f) : filled() });
  };
  /** The click a step makes to open what it is after, when that click is consequential; a button that says it opens a list goes by its name. */
  const opens = (a: Act): StepInfo | undefined => {
    if (a.k !== 'button' && a.k !== 'click' && a.k !== 'link') return undefined;
    const s = a.pop ? named(a, { verb: 'click', origin }) : click(a);
    return s && classifyStep(s) ? s : undefined;
  };
  switch (action.do) {
    case 'signin': return { verb: 'submit', origin, method: 'POST', label: 'Sign in' };
    case 'click': {
      const a = acts.find((x) => x.n === action.n);
      return a && click(a);
    }
    case 'press': {
      if (!ENTER.test(action.key)) return undefined;
      const a = action.n !== undefined ? acts.find((x) => x.n === action.n) : focus ? acts.find((x) => x.f === focus) : undefined;
      if (!a) return { verb: 'press', origin, fields: filled() };
      return a.k === 'button' || a.k === 'click' || a.k === 'link' ? click(a) : press(a);
    }
    case 'fill': {
      // a button filled in is pressed, for the field it may open
      const a = acts.find((x) => x.n === action.n);
      return a && opens(a);
    }
    case 'select': {
      // a list that is no <select> is opened by a click, whatever that click does
      const at = acts.find((x) => x.n === action.n);
      const pressed = at && opens(at);
      if (pressed) return pressed;
      // a choice that acts at once (a menu of account actions) is named by the option; one inside a plain form waits for its submit
      const a = acts.find((x) => x.n === action.n);
      const f = a && formOf(a);
      if (!a || (f && !f.js && acts.some((x) => x.k === 'button' && x.form === a.form))) return undefined;
      const s: StepInfo = { verb: 'choose', origin, label: action.value };
      return classifyStep(s) ? s : undefined;
    }
    default:
      return undefined;
  }
}

const NOT_SENT = new Set(['submit', 'button', 'reset', 'image']);

/** A link that loads a page, not a script hook or a jump within this one. */
function navigates(href: string, from: string): boolean {
  if (!/^https?:/i.test(href)) return false;
  try {
    const a = new URL(href);
    const b = new URL(from);
    return !(a.hash && a.origin === b.origin && a.pathname === b.pathname && a.search === b.search);
  } catch {
    return false;
  }
}

function originOf(u: string): string | undefined {
  try {
    const o = new URL(u).origin;
    return o === 'null' ? undefined : o;
  } catch {
    return undefined;
  }
}

const clip = (s: string, n = 48) => (s.length > n ? s.slice(0, n - 1) + '…' : squash(s));
const shortPath = (p: string) => clip(p.split('?')[0] || '/', 60);

function canonical(s: StepInfo): string {
  let dest = s.dest ?? '';
  const h = dest.indexOf('#');
  if (h >= 0) dest = dest.slice(0, h);
  const text = s.text ? createHash('sha256').update(s.text).digest('hex').slice(0, 16) : '';
  return JSON.stringify([s.verb.toLowerCase(), s.origin ?? '', dest, s.method ?? '', squash((s.label ?? '').toLowerCase()), text]);
}

export function confirmToken(key: string, session: string, s: StepInfo): string {
  return createHmac('sha256', key).update(session).update('\n').update(canonical(s)).digest('hex').slice(0, 8);
}

export interface GateState {
  /** session id (random) */
  s: string;
  /** per-session HMAC key, when the policy does not provide one */
  k?: string;
  /** pending one-shot approvals */
  p?: string[];
}

const MAX_PENDING = 32;
const TOKEN_RE = /^[0-9a-f]{8}$/;

const LOOPBACK = /^https?:\/\/(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])(?::\d+)?$/i;

export const MOCK_APP_HINT = ' (for a disposable local mock only, use trustedTestOrigin with createSurfTest from agentsurf/test)';

export class StepGate {
  private sid: string;
  private key: string;
  private ownKey: boolean;
  private pending: string[] = [];
  private standing: Set<string>;
  private readonly readOnly: boolean;
  private readonly mode: 'never' | 'consequential';

  constructor(opts: { readOnly: boolean; confirm: 'never' | 'consequential'; key?: string; confirmed?: string[] }, state?: unknown) {
    this.readOnly = opts.readOnly;
    this.mode = opts.confirm;
    this.standing = new Set((opts.confirmed ?? []).map((t) => t.toLowerCase()));
    const st = state as GateState | undefined;
    this.sid = typeof st?.s === 'string' ? st.s : randomBytes(9).toString('base64url');
    this.ownKey = !opts.key;
    this.key = opts.key ?? (typeof st?.k === 'string' ? st.k : randomBytes(18).toString('base64url'));
    if (Array.isArray(st?.p)) this.pending = st.p.filter((t) => typeof t === 'string' && TOKEN_RE.test(t)).slice(-MAX_PENDING);
  }

  get session(): string {
    return this.sid;
  }

  /** Approve one consequential step by the token its refusal named. */
  confirm(token: string): boolean {
    const t = token.trim().toLowerCase().replace(/^confirm\s+/, '');
    if (!TOKEN_RE.test(t)) return false;
    if (!this.pending.includes(t)) this.pending.push(t);
    if (this.pending.length > MAX_PENDING) this.pending.shift();
    return true;
  }

  /** Token for an arbitrary approval subject (used by the flow check in block mode). */
  token(s: StepInfo): string {
    return confirmToken(this.key, this.sid, s);
  }

  /** Consume a pending or standing approval for `s`. */
  consume(s: StepInfo): boolean {
    const t = this.token(s);
    if (this.standing.has(t)) return true;
    const i = this.pending.indexOf(t);
    if (i < 0) return false;
    this.pending.splice(i, 1);
    return true;
  }

  check(s: StepInfo): Verdict {
    const where = s.origin ? ` on ${s.origin}` : s.dest ? ` to ${safeOrigin(s.dest)}` : '';
    if (this.readOnly && isMutating(s)) {
      const what = s.label ? `"${clip(s.label)}"` : s.method === 'POST' ? 'a POST' : `${s.verb}`;
      return { ok: false, reason: `read-only mode: refusing ${s.verb} ${what}${where}` };
    }
    if (this.mode !== 'consequential') return { ok: true };
    const c = classifyStep(s);
    if (!c) return { ok: true };
    if (this.consume(s)) return { ok: true, warn: `confirmed ${c.kind}: ${c.why}${where}` };
    return {
      ok: false,
      needs: { token: this.token(s), kind: c.kind, why: `${c.why}${where}` },
      reason: `${c.why}${where} looks like a ${c.kind} step and needs the user's approval. If the user approves, run it again preceded by confirm('${this.token(s)}'), then the same step${LOOPBACK.test(s.origin ?? '') ? MOCK_APP_HINT : ''}`,
    };
  }

  /** Why a person has to approve `s`: undefined when it needs nobody, is refused anyway, or the policy approved it for good. */
  forPerson(s: StepInfo): { kind: Consequence; why: string } | undefined {
    if (this.mode !== 'consequential' || (this.readOnly && isMutating(s)) || this.approvedForGood(s)) return undefined;
    return classifyStep(s) ?? undefined;
  }

  /** A standing approval from the policy (never one the model passed on). */
  approvedForGood(s: StepInfo): boolean {
    return this.standing.has(this.token(s));
  }

  state(): GateState {
    const st: GateState = { s: this.sid };
    if (this.ownKey) st.k = this.key;
    if (this.pending.length) st.p = [...this.pending];
    return st;
  }
}

function safeOrigin(u: string): string {
  try {
    return new URL(u).origin;
  } catch {
    return u.slice(0, 60);
  }
}
