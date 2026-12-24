// The session's ledger of writes: what the agent's steps sent, and what came back. Engines report each request at the
// point where it leaves (`leaving`) and its answer; the runtime opens a window around each acting step and prints the
// receipts. Kept with the session: method, address without query, status, time and a keyed hash. Never a field value.

import { randomBytes } from 'node:crypto';
import { fieldsOf, isNoise, isWrite, requestKey, shownPath, type Leaving } from './request.ts';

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

  begin(pageId: string, page: string | undefined): void {
    this.step++;
    this.until = Infinity;
    this.pageId = pageId;
    this.page = page;
  }

  end(script = false): void {
    this.until = Date.now() + (script ? SCRIPT_TAIL_MS : TAIL_MS);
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

  /** A request is about to leave the page `pageId`. The number to report its answer under, or undefined when it does not count. */
  leaving(w: Leaving, pageId: string): number | undefined {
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
    const e: Entry = { id: ++this.ids, step: this.step, method: w.method.toUpperCase(), path: shownPath(w.url, this.page), key: requestKey(w, this.secret, now), at: now };
    this.entries.push(e);
    if (this.entries.length > MAX_ENTRIES) this.entries.shift();
    this.rev++;
    return e.id;
  }

  /** The status line came. A redirect that repeats the request (307) reports again. */
  answered(id: number | undefined, status: number): void {
    const e = this.entry(id);
    if (!e || !status) return;
    e.status = status;
    e.failed = undefined;
    this.rev++;
  }

  /** It ended without an answer. */
  failed(id: number | undefined, why: string): void {
    const e = this.entry(id);
    if (!e || e.status !== undefined) return;
    e.failed = why.replace(/^net::/, '').slice(0, 40);
    this.rev++;
  }

  private entry(id: number | undefined): Entry | undefined {
    return id === undefined ? undefined : this.entries.find((e) => e.id === id);
  }
}

/** an answer in a word or two */
function said(e: Entry): string {
  if (e.status !== undefined) return String(e.status);
  return e.failed ? `no answer (${/TIME/i.test(e.failed) ? 'timed out' : /ABORT/i.test(e.failed) ? 'the page gave up' : 'connection lost'})` : 'no answer yet';
}
