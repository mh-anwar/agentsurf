// What counts as "data the page itself fetched", and when one of its addresses may be asked again. Pure: the engines
// (src/engines/chrome, src/engines/ghost) decide with this what they hand out, the verb (index.ts) what it shows.
//
// The rule: a GET the page's own script made, answered 2xx with JSON. Asking again keeps origin and path, so an agent
// (or a page talking to one) can change only the query of an address the page already used. An address that reads like an
// action (/cart/add, ?action=delete, a GraphQL mutation) is never asked again.

/** One JSON answer a live page got. `id` names it within its engine. */
export interface PageData {
  id: string;
  url: string;
  status: number;
  /** the body; absent when the engine no longer has it or it is over MAX_BODY */
  text?: string;
}

/** largest body handed out, how many answers, and what they may weigh together */
export const MAX_BODY = 2_000_000;
export const MAX_ANSWERS = 12;
export const MAX_TOTAL = 6_000_000;
export const ASK_MS = 15_000;

const JSON_TYPE = /^(?:application|text)\/(?:[\w.+-]+\+)?json\b/i;

export function isPageData(r: { method: string; status: number; mime?: string; url: string; reqHeaders?: Record<string, string> }): boolean {
  if (r.method.toUpperCase() !== 'GET' || r.status < 200 || r.status > 299 || !/^https?:/i.test(r.url) || !JSON_TYPE.test(r.mime ?? '')) return false;
  return !Object.keys(r.reqHeaders ?? {}).some((k) => OVERRIDE.test(k));
}

/** "This GET is really a DELETE" */
const OVERRIDE = /^x-(?:http-)?method(?:-override)?$/i;
/** set by the browser or the engine, or tied to the one request they were on */
const NOT_AGAIN = /^(?:sec-|proxy-|if-|access-control-|content-|(?:accept-(?:encoding|charset)|connection|cookie2?|date|dnt|expect|host|keep-alive|origin|priority|purpose|range|referer|te|trailer|transfer-encoding|upgrade.*|user-agent|via)$)/i;

/** The headers a page put on a request (an API key, a language), to go along when the same address is asked again. Never shown. */
export function headersAgain(h: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h ?? {})) if (/^[\w-]+$/.test(k) && !NOT_AGAIN.test(k) && !OVERRIDE.test(k)) out[k] = String(v);
  return out;
}

/** `to` is the address `from` with another query. */
export function sameEndpoint(from: string, to: string): boolean {
  try {
    const a = new URL(from);
    const b = new URL(to);
    return a.origin === b.origin && a.pathname === b.pathname && !b.username && !b.password;
  } catch {
    return false;
  }
}

const ACTION = new Set(
  ('add create insert update edit set save put patch delete del remove destroy erase purge clear reset empty logout signout logoff login signin register signup vote upvote downvote like unlike follow unfollow ' +
    'subscribe unsubscribe buy purchase checkout pay payment charge refund transfer withdraw redeem claim confirm approve reject accept decline cancel book reserve send submit publish post reply ' +
    'toggle mark enable disable activate deactivate revoke grant invite join leave upload import run execute exec trigger start stop restart sync').split(' '),
);
/** parameters whose value says what to do */
const DOES = /^(?:_?method|action|act|do|op|operation|cmd|command|mode|task|event)$/i;

const wordsOf = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Why asking this address again might change something, or undefined when it reads like a plain read. */
export function actsNotReads(url: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'not an address';
  }
  const segs = u.pathname.split('/').filter(Boolean);
  for (const [i, s] of segs.entries()) {
    const w = wordsOf(safeDecode(s));
    // /cart/add, /addItem, /mark-read; the last segment may be a slug ("/articles/how-to-add-a-user"): only its first word counts, and only in a short one
    if (w.length && w.length <= 3 && ACTION.has(w[0])) return `/${segs.slice(0, i + 1).join('/')} reads like an action`;
    if (/^(?:sign|log)[-_]?(?:out|off|in|up)$/i.test(s)) return `/${s} reads like an action`;
  }
  for (const [k, v] of u.searchParams) {
    if (DOES.test(k) && wordsOf(v).some((w) => ACTION.has(w))) return `${k}= reads like an action`;
    if (/^(?:query|document)$/i.test(k) && /^\s*(?:#.*\n\s*)*(?:mutation|subscription)\b/i.test(v)) return 'a GraphQL mutation';
    // ?delete=7, ?logout=1
    if (ACTION.has(k.toLowerCase()) && !/^(?:start|stop|like|set|run|mark|post|book)$/i.test(k)) return `${k}= reads like an action`;
  }
  return undefined;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
