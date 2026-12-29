// Safe writes: the runtime's and the engines' way in. See docs/research/SAFE-WRITES.md.

import type { Step } from '../dsl.ts';
import { MOCK_APP_HINT } from '../guard/actions.ts';
import type { RunCtx } from '../runtime.ts';
import type { SessionRecord } from '../session.ts';
import { allActs } from '../session.ts';
import { onlyReads } from '../jsvalue.ts';
import { hash } from '../tree.ts';
import { AwError, type Guard, type SessionCtx, type Verdict } from '../types.ts';
import { Ledger, showsWrites, type Stop } from './ledger.ts';
import { looksFor } from './act.ts';
import { isWrite, riskyGet, type Leaving } from './request.ts';

export { Ledger, outcomeOf, showsWrites, type Entry, type LedgerState, type Outcome } from './ledger.ts';
export { describe, fieldsOf, isWrite, noise, requestKey, riskyGet, safePath, type Leaving } from './request.ts';

/** steps that can make a page send something; the others look, load or wait (handoff: what the person does is theirs) */
const ACTING = new Set(['click', 'fill', 'select', 'check', 'uncheck', 'submit', 'press', 'drag', 'drop', 'upload', 'js', 'peek', 'call', 'login', 'search', 'hover', 'scroll', 'back', 'forward']);
const SCRIPT = new Set(['js', 'peek', 'call']);

const ledgers = new WeakMap<object, Map<string, Ledger>>();

/** The session's ledger: the one in this process when it is as new as the record's (answers arrive between calls). */
export function ledgerFor(rt: object, rec: SessionRecord, guard: Guard): Ledger {
  let all = ledgers.get(rt);
  if (!all) ledgers.set(rt, (all = new Map()));
  let l = all.get(rec.id);
  if (!l?.covers(rec.writes)) l = new Ledger(rec.writes);
  l.fresh(guard);
  all.delete(rec.id);
  all.set(rec.id, l);
  if (all.size > 500) all.delete(all.keys().next().value!);
  return l;
}

/** steps that only look or wait: a held request stays held, and what the page sends is still the last step's doing */
const LOOKING = new Set(['view', 'read', 'find', 'records', 'links', 'outline', 'shot', 'wait', 'expect', 'console', 'network', 'data', 'images', 'cookies', 'help', 'tabs', 'tools', 'confirm', 'bug', 'rehearse']);
const TOKEN = /^(?:confirm\s+)?([0-9a-f]{8})$/i;
const truthy = (v: unknown) => v !== undefined && v !== false && v !== 0 && !/^(?:0|no|false|off)$/i.test(String(v));

/** A typed fixture can use Chromium without the native Chrome request interceptor. */
export function checkFixtureStep(step: Step): void {
  if (step.verb === 'rehearse' || truthy(step.opts.rehearse)) {
    throw new AwError('unsupported', 'agentsurf/test fixtures cannot rehearse actions', "Use a native createSurf({ engine: 'chrome' }) session for rehearsal.");
  }
}

/** the step whose request confirm() has just sent: written once more behind it, it is not done again */
const justSent = new WeakMap<RunCtx, string | undefined>();

/** The program ends here as asked: rehearse=1 stopped it at the first request that counts. */
export class Rehearsed extends AwError {}

const nameOf = (step: Step) => hash(`${step.verb} ${step.args.find((a) => typeof a !== 'string' || !/^confirm\s/i.test(a)) ?? step.opts.name ?? ''}`);

/** Run one step; what the page sends meanwhile, and shortly after, is that step's doing. */
export async function aroundStep(rc: RunCtx, step: Step, run: () => Promise<void>): Promise<void> {
  // Recheck at dispatch in case a saved program changed since preflight.
  if (rc.rt.deps.testFixture) checkFixtureStep(step);
  const l = rc.ctx.writes;
  if (!l) return run();
  const from = rc.rec.page?.url;
  if (truthy(step.opts.rehearse)) l.rehearsing = true;
  delete step.opts.rehearse;
  // a timer of the page sent it after its step was over, and nobody has been told yet: that comes before anything else
  const late = LOOKING.has(step.verb) ? undefined : l.takeStop();
  if (late) await stopped(rc, step, late, async () => {});
  // init(): the agent's own script runs on every page from its start, so whatever a page sends may be its doing
  l.everywhere = !!rc.rec.net?.init?.length;
  // (scrolling and pointing are part of looking while a request waits for approval)
  const looks = LOOKING.has(step.verb) || (!!l.held && /^(?:hover|scroll)$/.test(step.verb));
  if (looks || !(ACTING.has(step.verb) || l.everywhere)) {
    if (looks) {
      let failed: unknown;
      await run().catch((e) => (failed = e));
      const stop = step.verb === 'confirm' ? undefined : l.takeStop();
      if (stop) return stopped(rc, step, stop, async () => {});
      if (failed) throw failed;
    } else {
      await dropHeld(rc);
      l.close();
      await run();
    }
    const p = rc.rec.page;
    if (p && p.url !== from) l.saw(p.url, p.title);
    return;
  }
  if (l.rehearsing && /^(?:firefox|webkit|lightpanda)$/.test(rc.rec.page?.tier ?? '')) throw new AwError('unsupported', `a rehearsal cannot stop what the ${rc.page.tier} engine sends`, "engine('chrome') can");
  const by = nameOf(step);
  // click('Continue', confirm='token'): the token of a held request sends it, and that was the step
  const token = [step.opts.confirm, ...step.args].map((a) => (a === undefined ? undefined : TOKEN.exec(String(a))?.[1])).find((t) => t && t === l.held?.token);
  if (token) {
    const sent = await sendHeld(rc, token);
    delete step.opts.confirm;
    step.args = step.args.filter((a) => TOKEN.exec(String(a))?.[1] !== token);
    if (sent === 'sent') return void justSent.delete(rc);
  } else if (justSent.get(rc) === by) {
    justSent.delete(rc);
    return rc.note(`${step.src.length > 50 ? step.src.slice(0, 49) + '…' : step.src} was not done again: confirm() has sent the request it was held for`);
  }
  justSent.delete(rc);
  await dropHeld(rc);
  l.stopRepeats = rc.interactive && rc.rt.opts.stopRepeats;
  // a browser that ends with this call holds nothing for the next one; a question to the person is answered within the call
  l.keeps = !rc.rt.opts.oneCall || !!(rc.guard as { asks?: boolean }).asks;
  l.begin(rc.ctx.id, from, by, SCRIPT.has(step.verb));
  l.about({ searching: step.verb === 'search', code: [SCRIPT.has(step.verb) ? String(step.args[0] ?? '') : '', ...(rc.rec.net?.init ?? [])].join('\n') });
  typedBy(rc, l, step);
  let failed: unknown;
  try {
    await run();
    // peek() does not wait for what it set off; a request shows within a moment
    if (step.verb === 'peek' && !onlyReads(String(step.args[0] ?? ''))) await new Promise((r) => setTimeout(r, 80));
  } catch (e) {
    failed = e;
  } finally {
    l.end(SCRIPT.has(step.verb));
  }
  const stop = l.takeStop() ?? namedStop(l, failed, by);
  if (stop) return stopped(rc, step, stop, run);
  if (failed) throw failed;
  const p = rc.rec.page;
  // a link followed to the orders page is a look too; the answer to the request itself is not
  if (p && p.url !== from && p.method === 'GET' && p.status < 400) l.saw(p.url, p.title);
}

/** What the agent types is remembered (hashed), except search words: a list asked for by POST is no act. */
function typedBy(rc: RunCtx, l: Ledger, step: Step): void {
  if (step.verb === 'call') for (const v of Object.values(step.opts)) l.type(String(v));
  if (step.verb !== 'fill' || step.args.length < 2) return;
  const t = step.args[0];
  const f = typeof t === 'number' ? rc.refs.get(t)?.f : undefined;
  const want = String(t).toLowerCase().trim();
  const act = rc.rec.page && allActs(rc.rec.page).find(({ act: a }) => (f ? a.f === f : a.l.toLowerCase().trim() === want || a.al?.some((x) => x.toLowerCase().trim() === want)))?.act;
  // (a password is never kept, not even hashed; it says that this may be a sign-in from here on)
  if (act?.type === 'password' || String(step.args[1]).includes('{{secret:')) return rc.signedAt();
  const field = act?.form !== undefined && act.fi !== undefined ? rc.rec.page?.forms[act.form]?.fields[act.fi]?.name : undefined;
  if (act?.type === 'search' || [String(t), act?.l, field, ...(act?.al ?? [])].some((x) => x && looksFor(x))) return;
  l.type(String(step.args[1]));
}

/** The rule by name refused the step before anything was sent: the same question, with what is known of the last time. */
function namedStop(l: Ledger, e: unknown, by: string): Stop | undefined {
  if (!(e instanceof AwError) || e.code !== 'policy') return undefined;
  const token = /confirm\('([0-9a-f]{8})'\)/.exec(e.message)?.[1];
  if (!token) return undefined;
  const last = l.unclearBy(by);
  const note = last ? ` The last time, ${last}, so it may have gone through already.` : '';
  return { kind: 'ask', text: e.message.replace(/\s*If the user (?:approves|explicitly)[^]*$/, '') + note, ask: { token, kind: 'step', why: '' }, hint: e.hint, full: e.message + note };
}

async function stopped(rc: RunCtx, step: Step, s: Stop, run: () => Promise<void>): Promise<void> {
  const l = rc.ctx.writes!;
  if (s.kind === 'rehearse') throw new Rehearsed('policy', `rehearsal: ${step.src.length > 60 ? step.src.slice(0, 59) + '…' : step.src} would send ${s.text}\nnothing was sent`);
  if (s.kind === 'refused') throw new AwError('policy', s.text);
  if (s.kind === 'repeat') throw new AwError('policy', s.text, s.hint ?? `${whereToLook(rc)}; to send it anyway, repeat the step`);
  const { token, kind, why } = s.ask!;
  const local = LOCAL.test(why) ? MOCK_APP_HINT : '';
  if (s.person) {
    // the page is free again and the engine's timer waits with it; the run's own clock stands still (RunClock)
    if (s.held) await rc.live({ do: 'held', op: 'keep' });
    const v = await s.person().catch((e): Verdict => ({ ok: false, reason: `${why}: the question could not be put to the user (${(e as Error).message}), so it was not done` }));
    if (!v.ok) {
      await dropHeld(rc, true);
      throw new AwError('policy', v.reason);
    }
    if (v.warn) rc.note(v.warn);
    if (s.held && (await sendHeld(rc, token, true)) === 'sent') return;
    l.grant(s.same!, kind);
    return aroundStep(rc, step, run);
  }
  if (s.full) throw new AwError('policy', s.full, s.hint);
  throw new AwError(
    'policy',
    s.held
      ? `${s.text}. This looks like a ${kind} (${why}) and needs the user's approval; it is held, not sent. If the user approves, confirm('${token}') sends exactly this (do not repeat the step)${local}`
      : `${s.text}. This looks like a ${kind} (${why}) and needs the user's approval; it was not sent. If the user approves, run it again preceded by confirm('${token}'), then the same step${local}`,
  );
}
const LOCAL = / on https?:\/\/(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])(?::\d+)?$/i;

/**
 * confirm('token') for a request the engine holds: that very request goes out. 'gone': the page had given up on it.
 * `person`: they have just said yes. Where they can be asked, a token from the model releases nothing.
 */
export async function sendHeld(rc: RunCtx, token: string, person = false): Promise<'sent' | 'gone' | undefined> {
  if (!person && (rc.guard as { asks?: boolean }).asks) return undefined;
  const l = rc.ctx.writes;
  const h = l?.held;
  if (!l || !h || h.token !== token.toLowerCase()) return undefined;
  if (h.pageId !== rc.ctx.id) throw new AwError('bad_request', `the ${h.what} that token is for waits in another tab`, 'tab(n) goes to it, then confirm() again');
  l.release(h, rc.rec.page?.url);
  let how: string | undefined;
  try {
    how = (await rc.live({ do: 'held', op: 'send' })).value;
  } finally {
    l.end();
  }
  if (how !== 'sent') {
    if (person) return 'gone';
    (rc.guard as { confirm?: (t: string) => boolean }).confirm?.(token);
    rc.note(`the page had stopped waiting for the ${h.what}, so it was not sent. The approval stands: repeat the step, and the same request goes out without another question`);
    return 'gone';
  }
  rc.stale = true;
  l.sent(h);
  justSent.set(rc, h.by);
  const stop = l.takeStop();
  // the page went on to something else that needs approval
  if (stop) await stopped(rc, { verb: 'confirm', args: [token], opts: {}, src: `confirm('${token}')` }, stop, async () => {});
  return 'sent';
}

/** The agent went on without an answer: the held request is given up. */
async function dropHeld(rc: RunCtx, quiet = false): Promise<void> {
  const l = rc.ctx.writes;
  const h = l?.held;
  if (!l || !h) return;
  l.held = undefined;
  const eng = rc.rt.deps.engines.chrome;
  if (eng?.live?.(h.pageId)) await eng.act?.({ ...rc.ctx, id: h.pageId }, { do: 'held', op: 'drop' }).catch(() => {});
  if (!quiet) rc.note(`the ${h.what} that waited for approval was dropped, not sent`);
}

/** The page's own link to what was ordered or sent, if it has one. */
function whereToLook(rc: RunCtx): string {
  const p = rc.rec.page;
  const link = p && allActs(p).find((x) => x.act.k === 'link' && x.act.href && showsWrites(x.act.l))?.act;
  return link ? `look first: [${link.l}]${rc.refs.of(link)}` : 'look first at a page of the site that would show it (orders, history, sent)';
}

/** Engines that send requests themselves: tell the ledger, send, tell it the answer. */
export async function sending<T extends { status: number }>(ctx: Pick<SessionCtx, 'id' | 'writes'>, w: Leaving, send: () => Promise<T>): Promise<T> {
  const l = ctx.writes;
  if (!l || !(isWrite(w.method) || riskyGet(w.url) || l.strict)) return send();
  const id = await l.leaving(w, ctx.id);
  if (typeof id === 'string') throw new AwError('policy', 'not sent');
  try {
    const r = await send();
    l.answered(id, r.status);
    return r;
  } catch (e) {
    const x = e as { name?: string; code?: unknown; message?: string; cause?: { code?: unknown; message?: string } };
    l.failed(id, /Timeout|Abort/.test(x?.name ?? '') ? 'TIMED_OUT' : String(x?.cause?.code ?? x?.code ?? x?.cause?.message ?? x?.message ?? 'failed'));
    throw e;
  }
}
