// Safe writes: the runtime's and the engines' way in. See docs/research/SAFE-WRITES.md.

import type { Step } from '../dsl.ts';
import type { RunCtx } from '../runtime.ts';
import type { SessionRecord } from '../session.ts';
import { allActs } from '../session.ts';
import { hash } from '../tree.ts';
import { AwError, type SessionCtx } from '../types.ts';
import { Ledger, showsWrites, type Stop } from './ledger.ts';
import { isWrite, type Leaving } from './request.ts';

export { Ledger, outcomeOf, showsWrites, type Entry, type LedgerState, type Outcome } from './ledger.ts';
export { fieldsOf, isNoise, isWrite, requestKey, safePath, type Leaving } from './request.ts';

/** steps that can make a page send something; the others look, load or wait (handoff: what the person does is theirs) */
const ACTING = new Set(['click', 'fill', 'select', 'check', 'uncheck', 'submit', 'press', 'drag', 'drop', 'upload', 'js', 'peek', 'call', 'login', 'search']);
const SCRIPT = new Set(['js', 'peek', 'call']);

const ledgers = new WeakMap<object, Map<string, Ledger>>();

/** The session's ledger: the one in this process when it is as new as the record's (answers arrive between calls). */
export function ledgerFor(rt: object, rec: SessionRecord): Ledger {
  let all = ledgers.get(rt);
  if (!all) ledgers.set(rt, (all = new Map()));
  let l = all.get(rec.id);
  if (!l?.covers(rec.writes)) l = new Ledger(rec.writes);
  all.delete(rec.id);
  all.set(rec.id, l);
  if (all.size > 500) all.delete(all.keys().next().value!);
  return l;
}

/** Run one step; what the page sends meanwhile, and shortly after, is that step's doing. */
export async function aroundStep(rc: RunCtx, step: Step, run: () => Promise<void>): Promise<void> {
  const l = rc.ctx.writes;
  if (!l) return run();
  const acting = ACTING.has(step.verb);
  const from = rc.rec.page?.url;
  if (!acting) {
    await run();
    const p = rc.rec.page;
    if (p && p.url !== from) l.saw(p.url, p.title);
    return;
  }
  const by = hash(`${step.verb} ${step.args[0] ?? step.opts.name ?? ''}`);
  l.stopRepeats = rc.interactive && rc.rt.opts.stopRepeats;
  l.begin(rc.ctx.id, from, by);
  try {
    await run();
  } catch (e) {
    const stop = l.takeStop();
    if (stop) throw stopError(rc, stop);
    // the rule by name comes before anything is sent: what is known of the last time belongs in the question
    const last = e instanceof AwError && e.code === 'policy' && /confirm\('/.test(e.message) ? l.unclearBy(by) : undefined;
    if (last) (e as AwError).message += `. Tell the user: the last time, ${last}, so it may have gone through already`;
    throw e;
  } finally {
    l.end(SCRIPT.has(step.verb));
  }
  const stop = l.takeStop();
  if (stop) throw stopError(rc, stop);
  const p = rc.rec.page;
  // a link followed to the orders page is a look too; the answer to the request itself is not
  if (p && p.url !== from && p.method === 'GET' && p.status < 400) l.saw(p.url, p.title);
}

function stopError(rc: RunCtx, s: Stop): AwError {
  return new AwError('policy', s.text, s.hint ?? `${whereToLook(rc)}; to send it anyway, repeat the step`);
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
  if (!l || !isWrite(w.method)) return send();
  const id = l.leaving(w, ctx.id);
  if (id === 'stop') throw new AwError('policy', 'not sent');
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
