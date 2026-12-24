// Safe writes: the runtime's and the engines' way in. See docs/research/SAFE-WRITES.md.

import type { Step } from '../dsl.ts';
import type { RunCtx } from '../runtime.ts';
import type { SessionRecord } from '../session.ts';
import type { SessionCtx } from '../types.ts';
import { Ledger } from './ledger.ts';
import { isWrite, type Leaving } from './request.ts';

export { Ledger, outcomeOf, type Entry, type LedgerState, type Outcome } from './ledger.ts';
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
  if (!l || !ACTING.has(step.verb)) return run();
  l.begin(rc.ctx.id, rc.rec.page?.url);
  try {
    await run();
  } finally {
    l.end(SCRIPT.has(step.verb));
  }
}

/** Engines that send requests themselves: tell the ledger, send, tell it the answer. */
export async function sending<T extends { status: number }>(ctx: Pick<SessionCtx, 'id' | 'writes'>, w: Leaving, send: () => Promise<T>): Promise<T> {
  const l = ctx.writes;
  if (!l || !isWrite(w.method)) return send();
  const id = l.leaving(w, ctx.id);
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
