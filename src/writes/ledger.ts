// The session's ledger of writes: what the agent's steps sent, and what came back. Engines report each request at the
// point where it leaves (`leaving`) and its answer; the runtime opens a window around each acting step and prints the
// receipts. Kept with the session: method, address without query, status, time and a keyed hash. Never a field value.

import { createHmac, randomBytes } from 'node:crypto';
import type { AskVerdict } from '../guard/ask.ts';
import { classifyStep } from '../guard/actions.ts';
import type { Guard, StepInfo, Verdict } from '../types.ts';
import { actOf, addressActs, namesAct } from './act.ts';
import { describe, doesWhat, fieldsOf, graphql, isSignIn, isWrite, noise, requestKey, riskyGet, safePath, shapeOf, shownFields, shownPath, type Leaving } from './request.ts';

/** no HTTP status: under way; `failed` says why there never was one */
export interface Entry {
  id: number;
  /** Action window used for approvals and retries. A timer can outlive its initiating action. */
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
  /** only the step says that it is an act: it counts when nothing else the step sent does by itself */
  weak?: true;
  /** the agent knows that it may have gone through: it was stopped once, or has looked at a page that would show it */
  settled?: true;
}

/** A request that was not sent. The step that caused it ends with this. */
export interface Stop {
  /** it would repeat one with an unclear answer; the user has to approve it; a rehearsal; the policy refuses it */
  kind: 'repeat' | 'ask' | 'rehearse' | 'refused';
  text: string;
  hint?: string;
  /** ask: the token that approves it, and what it is */
  ask?: { token: string; kind: string; why: string };
  /** puts it to the person, where the client can (src/guard/ask.ts) */
  person?: () => Promise<Verdict>;
  /** the request, for grant() */
  same?: string;
  /** the engine keeps the request: confirm() sends that very one */
  held?: boolean;
  /** rehearse: nothing shows that this is what the step is for */
  vague?: boolean;
  /** the rule by name has written the whole question already */
  full?: string;
}

/** The request an engine holds until the user has decided. */
export interface Held {
  token: string;
  kind: string;
  pageId: string;
  key?: string;
  /** `POST /order` */
  what: string;
  /** the step that caused it (hashed) */
  by?: string;
}

/** paying and ordering are one act in several requests; every other kind stands alone */
const family = (kind: string) => (kind === 'payment' ? 'purchase' : kind);

export interface LedgerState {
  /** the key of the hashes */
  k: string;
  /** counts every change: the newer of two copies wins */
  n: number;
  e?: Entry[];
  /** keyed hashes of what the agent typed */
  t?: string[];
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
// Keep the first evictions as well as the last 20 entries for this call only. One click can send many requests.
const MAX_OBSERVED = 200;
/** how long after a step what the page sends is still that step's doing; a script may have set a timer */
const TAIL_MS = 5000;
const SCRIPT_TAIL_MS = 30_000;

export class Ledger {
  readonly secret: string;
  private rev = 0;
  private entries: Entry[] = [];
  private observed?: { earlier: Map<number, Entry>; direct: WeakMap<Entry, number> };
  private ids = 0;
  private step = 0;
  /** requests count as the agent's until then, and only those of this page (an engine's id for it) */
  private until = 0;
  private pageId = '';
  /** the address of the page the step ran on, for showing paths */
  private page?: string;
  /** what pages send without being asked, by address and kind (shapeOf): a poll does not become the agent's because a step is running */
  private byItself = new Map<string, number>();
  private by?: string;
  private stopped?: Stop;
  /** stop a request that repeats one with an unclear answer (an agent's calls; AGENTSURF_REPEATS) */
  stopRepeats = false;
  /** decides about consequential requests (the session's guard, set for each run) */
  guard?: Guard;
  /** stop at the first request that counts and show it, send nothing */
  rehearsing = false;
  /** the page has a socket open to its site: what goes over it cannot be held (engines say so) */
  socket = false;
  held?: Held;
  /** a script of the agent runs on every page (init()): no request can be told to be the page's own */
  everywhere = false;
  /** the step is a script of the agent (js, peek, call) */
  private script = false;
  /** …and its code; what init() runs on every page belongs to it */
  private code = '';
  /** the step is a search */
  private searching = false;
  /** the step says itself that it is an act (named()) */
  private act = false;
  /** …and the rule by name would have asked about it */
  private byName = false;
  private typed = new Set<string>();
  /** the browser stays after this call, so that a held request can wait for confirm() */
  keeps = true;
  /** what the user has approved for this step: all of it, or requests of these kinds */
  private approved = new Set<string>();
  /** sent by confirm() in this call: the program that caused it is often written out once more behind it */
  private released?: string;
  /** the person said yes to this request, but it has to be made again (stopped rather than held, or the page gave up): good once */
  private granted?: { same: string; kind: string };

  constructor(st?: LedgerState) {
    this.secret = st?.k ?? randomBytes(12).toString('base64url');
    this.rev = st?.n ?? 0;
    this.entries = structuredClone(st?.e ?? []);
    this.typed = new Set(st?.t ?? []);
    for (const e of this.entries) {
      this.ids = Math.max(this.ids, e.id);
      this.step = Math.max(this.step, e.step);
    }
  }

  state(): LedgerState {
    return { k: this.secret, n: this.rev, ...(this.entries.length ? { e: this.entries.map((e) => ({ ...e })) } : {}), ...(this.typed.size ? { t: [...this.typed] } : {}) };
  }

  /** Is `st` a copy of this ledger that is no newer? (Requests are answered between calls, after the session was saved.) */
  covers(st: LedgerState | undefined): boolean {
    return !!st && st.k === this.secret && st.n <= this.rev;
  }

  // ── the runtime's side ──

  /** a new call: what held for the last one is over */
  fresh(guard: Guard): this {
    this.observed = undefined;
    this.guard = guard;
    this.granted = undefined;
    this.rehearsing = false;
    this.released = undefined;
    return this;
  }

  /** The user approved this step: all it sends (no kind: approved by the button's name), or what belongs to the request they saw. */
  approve(kind?: string): void {
    this.approved.add(kind ? family(kind) : '*');
  }

  grant(same: string, kind: string): void {
    this.granted = { same, kind };
  }

  /** For the question about this step: the last time it was done, the answer was unclear. */
  lastTime(): string | undefined {
    const e = this.by === undefined ? undefined : this.entries.findLast((x) => x.by === this.by && x.step !== this.step);
    return e && !e.settled && outcomeOf(e) === 'unclear' ? `The last time this got ${said(e)}: it may have gone through already.` : undefined;
  }

  /** May the rule by name be left out, because a rehearsal stops whatever the step sends anyway? */
  replacesName(tier: string): boolean {
    return this.rehearsing && (tier === 'wire' || tier === 'ghost' || (tier === 'chrome' && !this.socket));
  }

  /** Has the rehearsal taken the place of a question about this very step? Then what it does by GET counts as well (leaving). */
  get strict(): boolean {
    return this.rehearsing && this.byName;
  }

  /** confirm() is sending the held request: it counts as the step that caused it. */
  release(h: Held, page: string | undefined): void {
    this.held = undefined;
    this.begin(h.pageId, page, h.by);
    this.approve(h.kind);
  }

  /** …and has sent it. */
  sent(h: Held): void {
    this.released = h.key;
  }

  /** The page is left, or the agent does something that is no part of the last step: what comes now is not that step's. */
  close(): void {
    this.until = 0;
  }

  begin(pageId: string, page: string | undefined, by?: string, script = false): void {
    this.step++;
    this.script = script;
    this.act = false;
    this.byName = false;
    this.about({});
    this.approved.clear();
    this.by = by;
    this.stopped = undefined;
    this.until = Infinity;
    this.pageId = pageId;
    this.page = page;
  }

  end(script = false): void {
    this.until = Date.now() + (script ? SCRIPT_TAIL_MS : TAIL_MS);
  }

  /** What the running step is: a search, or a script of the agent with its code. */
  about(o: { searching?: boolean; code?: string }): void {
    this.searching = !!o.searching;
    this.code = o.code ?? '';
  }

  /** The control the step presses, or the form it sends, as the guard is told of it. */
  named(info: StepInfo): void {
    if (info.method === 'GET') return;
    this.byName ||= !!classifyStep(info);
    this.act ||= this.byName || namesAct(info.label ?? '') || (info.verb === 'submit' && info.method === 'POST');
  }

  /** The agent typed this into a field (not a search box): a request that carries it is one the agent caused on purpose. */
  type(value: string): void {
    const h = this.typeHash(value);
    if (!h || this.typed.has(h)) return;
    this.typed.add(h);
    if (this.typed.size > 60) this.typed.delete(this.typed.values().next().value!);
    this.rev++;
  }

  /** (too short to mean anything: a "1" is in every counter) */
  private typeHash(value: string): string | undefined {
    const v = value.trim().toLowerCase();
    return v.length < 3 || v.length > 4000 || /^\d{1,3}$|^(?:true|false|null|yes|none)$/.test(v) ? undefined : createHmac('sha256', this.secret).update('typed\n' + v).digest('base64url').slice(0, 12);
  }

  /** Does the entry count, or did its step send something that is plainly the act? */
  private counts(e: Entry, entries = this.entries): boolean {
    return !e.weak || !entries.some((x) => x.step === e.step && !x.weak);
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

  /** Ledger steps count actions, independently of program steps and calls. */
  get lastAction(): number {
    return this.step;
  }

  /** Extra history is opt-in, never persisted or consulted by the guard. */
  observe(): void {
    this.observed = { earlier: new Map(), direct: new WeakMap() };
  }

  get observing(): boolean {
    return !!this.observed;
  }

  /** Only an engine that observed a direct dispatch can link a receipt to an action. */
  attribute(id: number | undefined, action: number): void {
    if (!this.observed) return;
    const e = this.entry(id);
    if (e) this.observed.direct.set(e, action);
  }

  /** Finish the snapshot without marking anything told or returning any request data. */
  changes() {
    const observed = this.observed;
    this.observed = undefined;
    const entries = observed ? [...observed.earlier.values(), ...this.entries] : this.entries;
    return entries.filter((e) => this.changed(e, entries)).map((e) => ({ action: observed?.direct.get(e), outcome: outcomeOf(e), status: e.status }));
  }

  private changed(e: Entry, entries = this.entries): boolean {
    return e.told !== said(e) && this.counts(e, entries);
  }

  /** What there is to say since the last time: one line, or ''. */
  receipt(): string {
    const groups = new Map<string, Entry[]>();
    for (const e of this.entries) {
      if (!this.changed(e)) continue;
      const g = `${e.told === undefined ? '' : 'earlier '}${e.method} ${e.path}`;
      groups.set(g, [...(groups.get(g) ?? []), e]);
      e.told = said(e);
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
   * count, or 'stop': do not send it (takeStop() says why). `canHold`: the engine can keep it until confirm(): 'hold'.
   */
  async leaving(w: Leaving, pageId: string, engineHolds = false): Promise<number | undefined | 'stop' | 'hold'> {
    const direct = w.direct ? this.step : undefined;
    const canHold = engineHolds && this.keeps;
    const get = !isWrite(w.method);
    if (get && !riskyGet(w.url)) {
      // "Buy now" that goes to /buy?item=7: in a rehearsal nobody was asked, so it is not followed (a page's reads are)
      if (!this.strict || pageId !== this.pageId || w.own === false || w.frame || !(w.nav || addressActs(w.url))) return undefined;
      this.stopped ??= { kind: 'rehearse', text: describe(w), vague: true };
      return 'stop';
    }
    const { fields } = fieldsOf(w);
    const quiet = get ? undefined : noise(w, fields);
    const now = Date.now();
    const shape = shapeOf(w, fields);
    if (!this.everywhere && (now >= this.until || pageId !== this.pageId || w.own === false)) {
      if (this.byItself.size > 50) this.byItself.clear();
      this.byItself.set(shape, (this.byItself.get(shape) ?? 0) + 1);
      return undefined;
    }
    if (!this.everywhere && !w.nav && (this.byItself.get(shape) ?? 0) >= 2) return undefined;
    // (of what the agent's own script sends, only what says itself that it reads goes unasked)
    if (quiet === 'read' || (quiet && !this.script && !this.everywhere)) return undefined;
    const what = `${w.method.toUpperCase()} ${shownPath(w.url, this.page)}`;
    const key = requestKey(w, this.secret, now);
    const before = key === undefined ? undefined : this.entries.findLast((e) => e.key === key);
    if (key !== undefined && key === this.released && before && before.step !== this.step) {
      this.stopped ??= { kind: 'repeat', text: `not sent again: confirm() has already sent this very ${what} in this call (${said(before)})`, hint: 'to send another one on purpose, do it in a new call' };
      return 'stop';
    }
    const unclear = before && before.step !== this.step && !before.settled && outcomeOf(before) === 'unclear' ? before : undefined;
    const same = key ?? `unread ${what}`;
    if (this.granted?.same === same) {
      this.approve(this.granted.kind);
      this.granted = undefined;
    }
    const info: StepInfo = {
      verb: 'request',
      http: w.method.toUpperCase(),
      method: get ? 'GET' : 'POST',
      origin: originOf(this.page),
      dest: w.url.split(/[?#]/)[0] + (get ? (/\?[^#]*/.exec(w.url)?.[0] ?? '') : ''),
      text: key ?? 'unread',
      fields: isSignIn(w, fields) ? [] : [...fields.keys()],
      does: doesWhat(w, fields),
      label: w.label,
      shown: shownFields(w, fields),
      said: unclear ? `The same request went out ${ago(now - unclear.at)} ago and got ${said(unclear)}: it may have gone through already.` : undefined,
    };
    // several GraphQL operations in one request: the one that needs approval speaks for it
    const ops = graphql(fields, w.url)?.all ?? [];
    if (ops.length > 1) info.does = ops.find((does) => classifyStep({ ...info, does })) ?? ops[0];
    const act = quiet || get ? undefined : actOf(w, fields, info, { page: this.page, code: this.code, searching: this.searching, step: this.act, typed: (x) => { const h = this.typeHash(x); return !!h && this.typed.has(h); } });
    if (this.rehearsing && !quiet) {
      // nothing goes out; what is shown is the act, if the step has one, not the counter that went before it
      if (!this.stopped || (this.stopped.vague && act)) this.stopped = { kind: 'rehearse', text: describe(w), ...(act ? {} : { vague: true }) };
      return 'stop';
    }
    const v: AskVerdict | undefined = await this.guard?.checkStep(info);
    if (v && !v.ok && !(v.needs && (this.approved.has('*') || this.approved.has(family(v.needs.kind))))) {
      if (this.rehearsing) {
        this.stopped ??= { kind: 'rehearse', text: describe(w) };
        return 'stop';
      }
      // (one question at a time: what else the step sends waits behind it, or is stopped with it)
      const first = !this.stopped;
      if (!v.needs) this.stopped ??= { kind: 'refused', text: v.reason };
      else if (first) {
        const last = unclear ? `. The same request went out ${ago(now - unclear.at)} ago and got ${said(unclear)}, so it may have gone through already` : '';
        if (unclear) unclear.settled = true;
        this.stopped = { kind: 'ask', text: describe(w) + last, ask: v.needs, person: v.ask, same, held: canHold };
        if (canHold) this.held = { token: v.needs.token, kind: v.needs.kind, pageId, key, what, by: this.by };
      }
      return canHold && this.stopped?.held ? 'hold' : 'stop';
    }
    // approved by its token, in full knowledge of the earlier answer
    if (quiet) return undefined; // telemetry after all: no receipt
    const agreed = (v?.ok && !!v.warn) || this.approved.size > 0;
    // nothing the agent would call sending: no receipt now, no word of it later
    if (get || !act) return undefined;
    // (a page that tries again by itself within the step has its own reasons; PUT and DELETE say what should be, so the
    // same one twice does what one does: RFC 9110, 9.2.2)
    if (unclear && this.counts(unclear) && !agreed && this.stopRepeats && !/^(?:PUT|DELETE)$/i.test(w.method) && !isSignIn(w, fields)) {
      unclear.settled = true;
      this.rev++;
      this.stopped ??= { kind: 'repeat', text: `not sent again: the same ${unclear.method} ${unclear.path} went out ${ago(now - unclear.at)} ago and got ${said(unclear)}, so it may have gone through already` };
      return 'stop';
    }
    const e: Entry = { id: ++this.ids, step: this.step, method: w.method.toUpperCase(), path: shownPath(w.url, this.page), key, at: now, ...(this.page ? { from: safePath(this.page) } : {}), ...(this.by ? { by: this.by } : {}), ...(act === 'step' ? { weak: true as const } : {}) };
    if (direct !== undefined) this.observed?.direct.set(e, direct);
    this.entries.push(e);
    if (this.entries.length > MAX_ENTRIES) {
      const old = this.entries.shift()!;
      const earlier = this.observed?.earlier;
      if (earlier && earlier.size < MAX_OBSERVED - MAX_ENTRIES) earlier.set(old.id, old);
    }
    this.rev++;
    return e.id;
  }

  /** The status line came. A redirect that repeats the request (307) reports again. */
  answered(id: number | undefined, status: number): void {
    const e = this.entry(id);
    if (!e || !status) return;
    e.status = status;
    e.failed = undefined;
    if (!this.observed?.earlier.has(e.id)) this.rev++;
  }

  /** It ended without an answer. */
  failed(id: number | undefined, why: string): void {
    const e = this.entry(id);
    if (!e || e.status !== undefined) return;
    e.failed = why.replace(/^net::/, '').slice(0, 40);
    if (!this.observed?.earlier.has(e.id)) this.rev++;
  }

  private entry(id: number | undefined): Entry | undefined {
    return id === undefined ? undefined : this.entries.find((e) => e.id === id) ?? this.observed?.earlier.get(id);
  }
}

const originOf = (url: string | undefined): string | undefined => {
  try {
    return url ? new URL(url).origin : undefined;
  } catch {
    return undefined;
  }
};

const ago = (ms: number): string => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);

/** an answer in a word or two */
function said(e: Entry): string {
  if (e.status !== undefined) return String(e.status);
  return e.failed ? `no answer (${/TIME/i.test(e.failed) ? 'timed out' : /ABORT/i.test(e.failed) ? 'the page gave up' : 'connection lost'})` : 'no answer yet';
}
