// What a request that is about to leave amounts to: does it count as a write, which fields does it carry, is it the same
// one as before, and how may it be shown. Pure functions; docs/research/SAFE-WRITES.md has the reasons.

import { createHmac } from 'node:crypto';
import { hostMatcher, TRACKER_HOSTS } from '../engines/chrome/blocklist.ts';

/** A request at the point where an engine would send it. */
export interface Leaving {
  method: string;
  url: string;
  body?: string | Uint8Array;
  contentType?: string;
  /** The engine is sending this on behalf of the step itself, outside page script. */
  direct?: boolean;
  /** a page load (a form submission), not something a script fetches */
  nav?: boolean;
  /** a page load inside a frame */
  frame?: boolean;
  /** false: asked for by another document than the one the agent's step acted on (a page that has just opened) */
  own?: boolean;
  /** navigator.sendBeacon and the like */
  beacon?: boolean;
  /** the control a script of the agent pressed just before */
  label?: string;
  /** it has a body that could not be read whole (a file) */
  opaque?: boolean;
}

export const isWrite = (method: string): boolean => !/^(?:GET|HEAD|OPTIONS|TRACE|CONNECT)$/i.test(method);

// ───────────────────────────── noise ─────────────────────────────

const tracker = hostMatcher(TRACKER_HOSTS);
const NOISE_HOST = /(?:^|\.)(?:sentry\.io|bugsnag\.com|rollbar\.com|datadoghq\.(?:com|eu)|newrelic\.com|logrocket\.(?:io|com)|posthog\.com|intake\.[\w.-]+|(?:analytics|telemetry|metrics|stats|beacon|collector|rum|tracking)\.[\w-]+\.[\w.-]+)$/i;
/** a path part that is telemetry, or keeps a draft or a presence: nothing a person would call sending */
const NOISE_PART = /^(?:collect|analytics|telemetry|tracking|track|beacons?|metrics?|rum|pixel|impressions?|pageviews?|client[-_]?(?:logs?|errors?|events?)|log[-_]?events?|error[-_]?reports?|envelope|csp[-_]?reports?|web[-_]?vitals|auto[-_]?saves?|drafts?|heart[-_]?beats?|keep[-_]?alive|ping|presence|typing|mark[-_]?(?:as[-_]?)?(?:read|seen)|seen|activity[-_]?log)$/i;
/** …but not when the last part sends the draft */
const SENDS_PART = /^(?:send|publish|submit|post)$/i;
/** the last path part names a question, not an act: getOrders, search, rates:calculate (but not "checkout") */
const READ_PART = /^(?:get|list|search|query|find|fetch|read|load|lookup|count|filter|suggest(?:ions?)?|auto[-_]?complete|typeahead|validate|validation|verify[-_]?address|check(?![-_]?[oO]ut)|preview|estimates?|calculate|quotes?|status|facets|options)(?=$|[A-Z_\-.:])/;
const reads = (name: string): boolean => READ_PART.test(name.slice(0, 1).toLowerCase() + name.slice(1));

/** A GET worth a look: an address that unsubscribes or deletes (the guard's own rules for links decide). */
export const riskyGet = (url: string): boolean => /unsubscribe|delete|destroy/i.test(url);

/** GraphQL: the operation and whether it changes anything; undefined when the body is not GraphQL. `all`: every one that does, of a batch too. */
export function graphql(fields: Map<string, string>, url: string): { name: string; mutation: boolean; all: string[] } | undefined {
  const one = operation(fields, url, '');
  if (one) return { ...one, all: one.mutation ? [one.name] : [] };
  const ops: { name: string; mutation: boolean }[] = [];
  for (let i = 0; fields.has(`${i}.query`) || fields.has(`${i}.operationName`); i++) {
    const op = operation(fields, url, `${i}.`);
    if (op) ops.push(op);
  }
  if (!ops.length) return undefined;
  const all = ops.filter((o) => o.mutation).map((o) => o.name);
  return { name: all.length ? all.filter(Boolean).join(' + ') : ops[0].name, mutation: all.length > 0, all };
}

function operation(fields: Map<string, string>, url: string, at: string): { name: string; mutation: boolean } | undefined {
  const q = fields.get(`${at}query`);
  const op = fields.get(`${at}operationName`) ?? '';
  const looks = q !== undefined && /^\s*(?:#[^\n]*\n\s*)*(?:query|mutation|subscription|fragment|\{)/.test(q);
  if (!looks && !(op && /graphql|gql/i.test(url))) return undefined;
  const bare = q?.replace(/"(?:\\.|[^"\\])*"/g, '""');
  const m = bare === undefined ? null : /\bmutation\b\s*(\w+)?/.exec(bare);
  // without a name of its own it is called by what it asks for: mutation { placeOrder(…) }
  const root = m && !m[1] ? /\bmutation\b[^{]*\{\s*(?:\w+\s*:\s*)?(\w+)/.exec(bare!)?.[1] : undefined;
  // a stored query is sent by name only: the name has to tell
  const mutation = q !== undefined ? !!m : !reads(op) && !/(?:Query|List|Page)$/.test(op);
  return { name: op || m?.[1] || root || '', mutation };
}

/** A sign-in may be tried again freely: it buys and sends nothing. */
export function isSignIn(w: Leaving, fields: Map<string, string>): boolean {
  // (a transfer that has to be confirmed with the password is no sign-in)
  if ([...fields.keys()].some((n) => /amount|iban|payee|recipient|beneficiary/i.test(n))) return false;
  if (parts(w.url).some((x) => /^(?:log[-_]?in|sign[-_]?in|sessions?|oauth2?|auth(?:enticate)?|token|sso|saml2?|logout|sign[-_]?out)$/i.test(x))) return true;
  const names = [...fields.keys()];
  return names.length <= 6 && names.some((n) => /passw(?:or)?d|passcode/i.test(n)) && !names.some((n) => /confirm|repeat|new|card/i.test(n));
}

const parts = (url: string): string[] => {
  try {
    return new URL(url).pathname.split('/').filter(Boolean).map(decode);
  } catch {
    return [];
  }
};

/** the last path part looks something up, whatever comes before it */
const LOOKUP = /^(?:search|query|find|lookup|list|count|filter|suggest(?:ions?)?|auto[-_]?complete|typeahead|facets)$/i;

/**
 * Telemetry, autosave and questions asked by POST: they neither get a receipt nor a question. 'read': it says itself that
 * it only reads (a GraphQL query, …/search). 'likely': its address reads that way, which is enough for what a page's own
 * buttons send; what a script of the agent sends is put to the guard all the same (Ledger.leaving).
 */
export function noise(w: Leaving, fields: Map<string, string>): 'read' | 'likely' | undefined {
  const p = parts(w.url);
  const end = p[p.length - 1] ?? '';
  const g = graphql(fields, w.url);
  if ((g && !g.mutation) || (LOOKUP.test(end) && !/^DELETE$/i.test(w.method))) return 'read';
  if (w.beacon) return 'likely';
  let host = '';
  try {
    host = new URL(w.url).hostname;
  } catch {
    return 'likely';
  }
  if (!w.nav && (tracker(host) || NOISE_HOST.test(host))) return 'likely';
  if (!w.nav && p.some((x) => NOISE_PART.test(x) && !(/^drafts?$/i.test(x) && SENDS_PART.test(end)))) return 'likely';
  return !/^DELETE$/i.test(w.method) && reads(end) ? 'likely' : undefined;
}

// ───────────────────────────── fields ─────────────────────────────

const MAX_FIELDS = 200;
const MAX_BODY = 256 * 1024;

const decode = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

function flatten(v: unknown, at: string, out: Map<string, string>, depth = 0): void {
  if (out.size >= MAX_FIELDS) return;
  if (v && typeof v === 'object' && depth < 8) {
    for (const [k, x] of Object.entries(v)) flatten(x, at ? `${at}.${k}` : k, out, depth + 1);
    return;
  }
  put(out, at || 'value', v === null || v === undefined ? '' : typeof v === 'object' ? '…' : String(v));
}

/** a name sent twice (two ticked boxes) keeps both values */
function put(out: Map<string, string>, name: string, value: string): void {
  const had = out.get(name);
  out.set(name, had === undefined ? value : `${had}, ${value}`);
}

function multipart(text: string, boundary: string, out: Map<string, string>): void {
  for (const part of text.split(`--${boundary}`).slice(1)) {
    const at = part.indexOf('\r\n\r\n');
    if (at < 0 || out.size >= MAX_FIELDS) continue;
    const head = part.slice(0, at);
    const name = /\bname="([^"]*)"/i.exec(head)?.[1];
    if (name === undefined) continue;
    const file = /\bfilename="([^"]*)"/i.exec(head)?.[1];
    const value = part.slice(at + 4).replace(/\r\n$/, '');
    put(out, name, file === undefined ? value : file ? `${file} (${value.length} bytes)` : '');
  }
}

/** The body's fields by name (`items.0.sku`); `whole`: false when it is of a kind that has none we can read. */
export function fieldsOf(w: Leaving): { fields: Map<string, string>; whole: boolean } {
  const fields = new Map<string, string>();
  if (w.body === undefined || w.body.length === 0) return { fields, whole: !w.opaque };
  if (w.body.length > MAX_BODY) return { fields, whole: false };
  const text = typeof w.body === 'string' ? w.body : Buffer.from(w.body.buffer, w.body.byteOffset, w.body.byteLength).toString('utf8');
  const type = (w.contentType ?? '').toLowerCase();
  const boundary = /boundary="?([^";]+)"?/i.exec(w.contentType ?? '')?.[1];
  if (type.startsWith('multipart/') && boundary) {
    multipart(text, boundary, fields);
    return { fields, whole: !w.opaque && fields.size < MAX_FIELDS };
  }
  // scripts often send JSON as text/plain
  if (/^\s*[[{]/.test(text)) {
    try {
      flatten(JSON.parse(text), '', fields);
      return { fields, whole: !w.opaque && fields.size < MAX_FIELDS };
    } catch {}
  }
  if (type.startsWith('application/x-www-form-urlencoded') || (/^[\w%.\-[\]+*]+=[^\s]*$/.test(text) && !type.startsWith('application/octet'))) {
    for (const [k, v] of new URLSearchParams(text)) if (fields.size < MAX_FIELDS) put(fields, k, v);
    return { fields, whole: !w.opaque && fields.size < MAX_FIELDS };
  }
  if (/[\u0000-\u0008\u000e-\u001f\ufffd]/.test(text)) return { fields, whole: false };
  fields.set('body', text);
  return { fields, whole: !w.opaque };
}

// ───────────────────────────── the same request ─────────────────────────────

const last = (name: string) => name.split(/[.[\]]+/).filter(Boolean).pop() ?? name;
/** fields a page makes up anew for each request */
const FRESH_NAME = /^(?:_?csrf\w*|xsrf\w*|_token|csrf[-_]?token|authenticity_token|__requestverificationtoken|__viewstate\w*|__eventvalidation|nonce|_?ts|_t|_|timestamp|time|now|sent_?at|created_?at|client_?time|cb|cachebuster|rand(?:om)?|(?:x[-_])?(?:request|trace|correlation|idempotency|attempt|client_?mutation|event|span|transaction)[-_]?(?:id|key|token)?|idempotencykey|clientmutationid|(?:g-)?recaptcha\w*|g-recaptcha-response|cf-turnstile-response|h-captcha-response|captcha\w*)$/i;
/** a random-looking value under such a name says which thing is meant: another one is another request */
const THING = /(?:item|product|sku|variant|seat|room|offer|listing|plan|price|account|user|customer|member|cart|basket|address|card|payee|recipient|method|file|photo|post|thread|to)[-_.]?(?:id|key|uuid|ref|token)?s?$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** made of random characters: a UUID, a long hex number, a token (words and sentences are not) */
export function isRandom(v: string): boolean {
  if (UUID.test(v)) return true;
  if (v.length < 20 || !/^[\w\-+/=.~:]+$/.test(v)) return false;
  if (/^[0-9a-f]+$/i.test(v)) return /\d/.test(v);
  return /\d/.test(v) && /[a-z]/i.test(v) && !/[a-z]{12}/.test(v);
}

/** a clock reading: seconds, milliseconds or an ISO time, within an hour of now (a booked date is not) */
function isClock(v: string, now: number): boolean {
  let t = NaN;
  if (/^\d{10}(?:\.\d+)?$/.test(v)) t = Number(v) * 1000;
  else if (/^\d{13}(?:\.\d+)?$/.test(v)) t = Number(v);
  else if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(v)) t = Date.parse(v);
  return Math.abs(t - now) < 3_600_000;
}

const isFresh = (name: string, v: string, now: number): boolean => FRESH_NAME.test(last(name)) || isClock(v, now) || (isRandom(v) && !THING.test(last(name)));

/** The fields that say what the request is about: those a page makes up anew each time left out. */
export function lasting(fields: Map<string, string>, now = Date.now()): [string, string][] {
  return [...fields].filter(([k, v]) => !isFresh(k, v, now));
}

/** Names the request: equal for two requests that would do the same. Undefined when its body cannot be read. Keyed, so the values cannot be read back. */
export function requestKey(w: Leaving, secret: string, now = Date.now()): string | undefined {
  const { fields, whole } = fieldsOf(w);
  if (!whole) return undefined;
  let u: URL;
  try {
    u = new URL(w.url);
  } catch {
    return undefined;
  }
  const rows = [...lasting(new Map(u.searchParams), now).map(([k, v]) => ['?' + k, v]), ...lasting(fields, now)].map(([k, v]) => JSON.stringify([k, v.trim()])).sort();
  return createHmac('sha256', secret).update(JSON.stringify([w.method.toUpperCase(), u.origin, u.pathname, rows])).digest('base64url').slice(0, 16);
}

// ───────────────────────────── showing it ─────────────────────────────

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** The path as it may be shown and stored: no query, and no part that could be a person's address, number or token. */
export function safePath(url: string): string {
  const p = parts(url).map((x) => (/@/.test(x) || isRandom(x) || /\d{9,}/.test(x.replace(/[\s\-+().]/g, '')) ? '•' : clip(x.replace(/\s+/g, ' '), 32)));
  return clip('/' + p.join('/'), 60);
}

/** `/order`, or `pay.example/charge` when it does not go to the page's own site. */
export function shownPath(url: string, page?: string): string {
  try {
    const u = new URL(url);
    if (page && new URL(page).origin === u.origin) return safePath(url);
    return u.host + safePath(url);
  } catch {
    return safePath(url);
  }
}

const SECRET_NAME = /pass(?:w(?:or)?d|phrase|code)?$|^pwd|secret|token|api[-_]?key|\bpin\b|^pin|cvv|cvc|csc|security[-_ ]?code|^otp|one[-_]?time|^ssn|social[-_]?security|^(?:verification[-_]?)?code$/i;
const luhn = (d: string): boolean => [...d].reverse().reduce((n, c, i) => n + (i % 2 ? (Number(c) * 2 > 9 ? Number(c) * 2 - 9 : Number(c) * 2) : Number(c)), 0) % 10 === 0;

/** A field's value as a person may see it: enough to recognise it, never a secret. */
export function shownValue(name: string, value: string): string {
  if (!value) return '(empty)';
  if (SECRET_NAME.test(last(name))) return '••••';
  const digits = value.replace(/[\s-]/g, '');
  if (/^\d{13,19}$/.test(digits) && luhn(digits)) return `•••• ${digits.slice(-4)}`;
  return clip(value.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim(), 40);
}

/** What kind of request it is, without its values: what a page keeps sending by itself is known by this, not by its address alone. */
export function shapeOf(w: Leaving, fields: Map<string, string>): string {
  const g = graphql(fields, w.url);
  return JSON.stringify([w.method, w.url.split(/[?#]/)[0], g?.mutation, g?.name ?? doesWhat(w, fields), [...fields.keys()].sort()]);
}

/** What the body says it does: the GraphQL mutation, or the value of a field like action=place_order. */
export function doesWhat(w: Leaving, fields: Map<string, string>): string | undefined {
  const g = graphql(fields, w.url);
  if (g) return g.name || undefined;
  const all = new Map(fields);
  try {
    for (const [k, v] of new URL(w.url).searchParams) if (!all.has(k)) all.set(k, v);
  } catch {}
  for (const [k, v] of all) if (/^_?(?:action|op|operation|intent|cmd|command|do|method|event)$/i.test(k) && /^[\w :.\-]{2,48}$/.test(v)) return v;
  return undefined;
}

/** The fields as a person may see them: `item Blue mug`, secrets masked, those a page makes up for itself left out. */
export function shownFields(w: Leaving, fields: Map<string, string>): string[] {
  const g = graphql(fields, w.url);
  const rows = lasting(fields)
    .filter(([k]) => !g || !/^(?:\d+\.)?(?:query|operationName|extensions\b)/.test(k))
    .map(([k, v]) => `${clip(k.replace(/^(?:\d+\.)?variables\./, '').replace(/[\s:·]+/g, ' '), 40)} ${shownValue(k, v)}`);
  return g?.name ? [g.name, ...rows] : rows;
}

/** `POST shop.example/order: item Blue mug · qty 1 · name Ada`: at most 8 fields written out, the rest named. */
export function describe(w: Leaving): string {
  const { fields, whole } = fieldsOf(w);
  const g = graphql(fields, w.url);
  const kept = lasting(fields).filter(([k]) => !g || !/^(?:\d+\.)?(?:query|operationName|extensions\b)/.test(k));
  const name = (k: string) => clip(k.replace(/^(?:\d+\.)?variables\./, '').replace(/[\s:·]+/g, ' '), 40);
  const rows = kept.slice(0, 8).map(([k, v]) => `${name(k)} ${shownValue(k, v)}`);
  const more = kept.slice(8).map(([k]) => name(k));
  const technical = fields.size - kept.length;
  const tail = [more.length ? `and ${more.length} more: ${clip(more.join(', '), 120)}` : '', !g && technical > 0 ? `${technical} technical` : '', whole ? '' : 'part of it could not be read'].filter(Boolean);
  return `${w.method.toUpperCase()} ${shownPath(w.url)}${g?.name ? ` (${g.name})` : ''}${rows.length || tail.length ? ': ' + [...rows, ...tail].join(' · ') : ''}`;
}
