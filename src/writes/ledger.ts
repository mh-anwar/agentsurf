// The session's ledger of writes: what the agent's steps sent, and what came back. Engines report each request at the
// point where it leaves (`leaving`) and its answer; the runtime opens a window around each acting step and prints the
// receipts. Kept with the session: method, address without query, status, time and a keyed hash. Never a field value.

import { randomBytes } from 'node:crypto';
import { fieldsOf, isNoise, isSignIn, isWrite, requestKey, safePath, shownPath, type Leaving } from './request.ts';

/** no HTTP status: under way; `failed` says why there never was one */
export interface Entry {
  id: number;
  /** the step that caused it */
  step: number;
  method: string;
  /** as shown: masked, without query */
  path: string;
  /** the same request has the same key; absent when its body could not be read */
  key?: string;
  at: number;
  status?: number;
  failed?: string;
  /** what the agent was last told of it */
  told?: string;
  /** the page it was sent from (path), and the step that did it (hashed) */
  from?: string;
  by?: string;
  /** the agent knows that it may have gone through: it was stopped once, or has looked at a page that would show it */
  settled?: true;
}

/** A request that was not sent. The step that caused it ends with this. */
export interface Stop {
  kind: 'repeat';
  text: string;
  hint?: string;
}

export interface LedgerState {
  /** the key of the hashes */
  k: string;
  /** counts every change: the newer of two copies wins */
  n: number;
  e?: Entry[];
}

export type Outcome = 'ok' | 'refused' | 'unclear' | 'unsent';

/** errors that say the request never got as far as the site */
const UNSENT = /REFUSED|NOT_RESOLVED|ENOTFOUND|EAI_AGAIN|INTERNET_DISCONNECTED|UNREACH|CONNECT_TIMEOUT|CONNECTION_TIMED_OUT|_CERT|CERT_|SSL|TLS|PROXY|BLOCKED/i;

export function outcomeOf(e: Pick<Entry, 'status' | 'failed'>): Outcome {
  if (e.status !== undefined) return e.status >= 500 || e.status === 408 || e.status < 200 ? 'unclear' : e.status >= 400 ? 'refused' : 'ok';
  return e.failed && UNSENT.test(e.failed) ? 'unsent' : 'unclear';
}

/** pages that would show whether something went through… */
const SHOWS = /\b(?:orders?|bookings?|reservations?|purchases?|history|account|activity|transactions?|payments?|transfers?|messages?|sent|outbox|subscriptions?|basket|cart|posts?|comments?|dashboard|requests?|tickets?|appointments?)\b/i;
/** …and pages that make another one */
const MAKES = /\b(?:checkout|new|create|add|edit|compose|pay|place|submit|confirm|book now|continue)\b/i;
/** Would this page or link show what the session has sent? */
export const showsWrites = (words: string): boolean => SHOWS.test(words.replace(/[/_\-.]+/g, ' ')) && !MAKES.test(words.replace(/[/_\-.]+/g, ' '));

const MAX_ENTRIES = 20;
/** how long after a step what the page sends is still that step's doing; a script may have set a timer */
const TAIL_MS = 5000;
const SCRIPT_TAIL_MS = 30_000;

export class Ledger {
  readonly secret: string;
  private rev = 0;
  private entries: Entry[] = [];
  private ids = 0;
  private step = 0;
  /** requests count as the agent's until then, and only those of this page (an engine's id for it) */
  private until = 0;
  private pageId = '';
  /** the address of the page the step ran on, for showing paths */
  private page?: string;
  /** what pages send without being asked, by address: a poll does not become the agent's because a step is running */
  private byItself = new Map<string, number>();
  private by?: string;
  private stopped?: Stop;
  /** stop a request that repeats one with an unclear answer (an agent's calls; AGENTSURF_REPEATS) */
  stopRepeats = false;

  constructor(st?: LedgerState) {
    this.secret = st?.k ?? randomBytes(12).toString('base64url');
    this.rev = st?.n ?? 0;
    this.entries = structuredClone(st?.e ?? []);
    for (const e of this.entries) {
      this.ids = Math.max(this.ids, e.id);
      this.step = Math.max(this.step, e.step);
    }
  }

  state(): LedgerState {
    return { k: this.secret, n: this.rev, ...(this.entries.length ? { e: this.entries.map((e) => ({ ...e })) } : {}) };
  }

  /** Is `st` a copy of this ledger that is no newer? (Requests are answered between calls, after the session was saved.) */
  covers(st: LedgerState | undefined): boolean {
    return !!st && st.k === this.secret && st.n <= this.rev;
  }

  // ── the runtime's side ──

  begin(pageId: string, page: string | undefined, by?: string): void {
    this.step++;
    this.by = by;
    this.stopped = undefined;
    this.until = Infinity;
    this.pageId = pageId;
    this.page = page;
  }

  end(script = false): void {
    this.until = Date.now() + (script ? SCRIPT_TAIL_MS : TAIL_MS);
  }

  /** What was not sent during the step, handed over once. */
  takeStop(): Stop | undefined {
    const s = this.stopped;
    this.stopped = undefined;
    return s;
  }

  /** The agent is on this page now, after a step that was not itself the sending: does it show what was sent? */
  saw(url: string, title: string): void {
    const path = safePath(url);
    if (!this.entries.some((e) => !e.settled && outcomeOf(e) === 'unclear') || !showsWrites(`${path} ${title}`)) return;
    for (const e of this.entries) {
      // (the page the request was made on, and the site's answer to it, show nothing new)
      if (e.settled || outcomeOf(e) !== 'unclear' || e.from === path || e.path.endsWith(path)) continue;
      e.settled = true;
      this.rev++;
    }
  }

  /** The last request of this very step, when its answer was unclear and the agent has not looked since. */
  unclearBy(by: string): string | undefined {
    const e = this.entries.findLast((x) => x.by === by);
    if (!e || e.settled || outcomeOf(e) !== 'unclear') return undefined;
    e.settled = true;
    this.rev++;
    return `${e.method} ${e.path} got ${said(e)}`;
  }

  /** What there is to say since the last time: one line, or ''. */
  receipt(): string {
    const groups = new Map<string, Entry[]>();
    for (const e of this.entries) {
      const now = said(e);
      if (e.told === now) continue;
      const g = `${e.told === undefined ? '' : 'earlier '}${e.method} ${e.path}`;
      groups.set(g, [...(groups.get(g) ?? []), e]);
      e.told = now;
      this.rev++;
    }
    if (!groups.size) return '';
    const rows = [...groups].map(([what, list]) => {
      const seen = list.map(said);
      const same = seen.every((s) => s === seen[0]);
      const end = list[list.length - 1];
      if (outcomeOf(end) === 'unsent') return `${what} did not get through (${end.failed})`;
      return `${what} → ${same ? seen[0] + (seen.length > 1 ? ` (${seen.length} times)` : '') : seen.join(', then ')}${outcomeOf(end) === 'unclear' ? ': it may have gone through' : ''}`;
    });
    return 'sent: ' + rows.slice(0, 4).join('; ') + (rows.length > 4 ? `; and ${rows.length - 4} more` : '');
  }

  // ── the engines' side ──

  /**
   * A request is about to leave the page `pageId`. The number to report its answer under, undefined when it does not
   * count, or 'stop': do not send it (takeStop() says why).
   */
  leaving(w: Leaving, pageId: string): number | undefined | 'stop' {
    if (!isWrite(w.method)) return undefined;
    const { fields } = fieldsOf(w);
    if (isNoise(w, fields)) return undefined;
    const now = Date.now();
    const address = `${w.method} ${w.url.split(/[?#]/)[0]}`;
    if (now >= this.until || pageId !== this.pageId || w.own === false) {
      if (this.byItself.size > 50) this.byItself.clear();
      this.byItself.set(address, (this.byItself.get(address) ?? 0) + 1);
      return undefined;
    }
    if (!w.nav && (this.byItself.get(address) ?? 0) >= 2) return undefined;
    const key = requestKey(w, this.secret, now);
    // (a page that tries again by itself within the step has its own reasons; PUT and DELETE say what should be, so the
    // same one twice does what one does: RFC 9110, 9.2.2)
    const before = key === undefined ? undefined : this.entries.findLast((e) => e.key === key);
    if (this.stopRepeats && !/^(?:PUT|DELETE)$/i.test(w.method) && before && before.step !== this.step && !before.settled && outcomeOf(before) === 'unclear' && !isSignIn(w, fields)) {
      before.settled = true;
      this.rev++;
      const got = before.status !== undefined ? `got ${before.status}` : `got ${said(before)}`;
      this.stopped = { kind: 'repeat', text: `not sent again: the same ${before.method} ${before.path} went out ${ago(now - before.at)} ago and ${got}, so it may have gone through already` };
      return 'stop';
    }
    const e: Entry = { id: ++this.ids, step: this.step, method: w.method.toUpperCase(), path: shownPath(w.url, this.page), key, at: now, ...(this.page ? { from: safePath(this.page) } : {}), ...(this.by ? { by: this.by } : {}) };
    this.entries.push(e);
    if (this.entries.length > MAX_ENTRIES) this.entries.shift();
    this.rev++;
    return e.id;
  }

  /** The status line came. A redirect that repeats the request (307) reports again. */
  answered(id: number | undefined | 'stop', status: number): void {
    const e = this.entry(id);
    if (!e || !status) return;
    e.status = status;
    e.failed = undefined;
    this.rev++;
  }

  /** It ended without an answer. */
  failed(id: number | undefined | 'stop', why: string): void {
    const e = this.entry(id);
    if (!e || e.status !== undefined) return;
    e.failed = why.replace(/^net::/, '').slice(0, 40);
    this.rev++;
  }

  private entry(id: number | undefined | 'stop'): Entry | undefined {
    return id === undefined ? undefined : this.entries.find((e) => e.id === id);
  }
}

const ago = (ms: number): string => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);

/** an answer in a word or two */
function said(e: Entry): string {
  if (e.status !== undefined) return String(e.status);
  return e.failed ? `no answer (${/TIME/i.test(e.failed) ? 'timed out' : /ABORT/i.test(e.failed) ? 'the page gave up' : 'connection lost'})` : 'no answer yet';
}
