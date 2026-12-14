// Polls that wake on page change, not on a timer.
//
// A step that waits (expect('text') that does not hold yet, an action whose control is not on the page yet, a
// control disabled until hydration, expect(role=…) / in=… locators) used to sleep a fixed 100–250 ms and read
// again. Content that arrives 40 ms after the read then costs the whole interval plus a read. Here, on a live
// chrome page, the wait is one in-page call (`__awc.changed`, src/engines/chrome/waiter.ts) that returns at the
// first DOM mutation / input event / navigation after the last read (debounced), or at the old interval when
// nothing changes, so the worst case is today's. One CDP round trip per wake, no busy loop.
//
// Off with AGENTSURF_TEST_EVENTWAIT=0 (every wait is the old timer again). The light engines (ghost, lightpanda)
// and the wire tier keep the timer: ghost runs on virtual time (a read advances its clock) and wire has no live page.

import type { LocResult, LocSpec } from './checks/locate.ts';
import type { RunCtx } from './runtime.ts';

/** a text expect whose text cannot be on the page yet skips the full read, but never for longer than this */
export const FULL_READ_MS = 1000;

export function eventWaitOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AGENTSURF_TEST_EVENTWAIT !== '0';
}

export interface PollPlan {
  minMs: number;
  maxMs: number;
  quietMs: number;
  capMs: number;
}

/** after this many wakes that did not satisfy the step, wake no sooner than this (a page that never stops changing) */
const BACKOFF = [0, 0, 0, 50, 100, 150, 200];

/**
 * The parameters of wait number `attempt` (0-based) of a poll whose old timer was `intervalMs`, with `leftMs` to
 * its deadline. maxMs is never more than the old interval (the worst case stays today's) nor past the deadline;
 * a change wakes after 20 ms of quiet (at most 60 ms after the change), never sooner than the back-off.
 */
export function pollPlan(attempt: number, intervalMs: number, leftMs: number): PollPlan {
  const maxMs = Math.max(0, Math.min(intervalMs, Math.floor(leftMs)));
  const step = BACKOFF[Math.max(0, Math.min(attempt, BACKOFF.length - 1))];
  const minMs = Math.min(step, Math.floor(intervalMs * 0.8), maxMs);
  return { minMs, maxMs, quietMs: 20, capMs: 60 };
}

export interface Woke {
  /** the page changed (or may have: a navigation, a timer wait); false: the in-page wait saw no change */
  changed: boolean;
  why: 'dom' | 'time' | 'nav' | 'lost' | 'busy' | 'timer';
  /** with text: false when the text is certainly not on the page yet */
  hint?: boolean;
  /** with locate: the element search, run right after the wake */
  loc?: LocResult;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Can this step wait on the page itself? A live chrome page whose slot is still open. */
export function canEventWait(rc: RunCtx): boolean {
  if (!eventWaitOn() || rc.ctx.signal?.aborted) return false;
  const p = rc.rec.page;
  if (!p || p.tier !== 'chrome') return false;
  const eng = rc.rt.deps.engines.chrome;
  return !!eng?.act && !!eng.live?.(rc.ctx.id);
}

/**
 * Wait for the page to change, at most `intervalMs` (the old timer) and not past `end`. Off the event path
 * (see canEventWait), sleeps `intervalMs` as before and reports a change.
 */
export async function waitForChange(rc: RunCtx, o: { intervalMs: number; attempt: number; end: number; text?: string; locate?: LocSpec }): Promise<Woke> {
  if (!canEventWait(rc)) {
    await sleep(o.intervalMs);
    return { changed: true, why: 'timer' };
  }
  const t0 = Date.now();
  const plan = pollPlan(o.attempt, o.intervalMs, o.end - t0);
  const args: Record<string, unknown> = { ...plan };
  if (o.text !== undefined) args.text = o.text;
  if (o.locate) args.locate = o.locate;
  try {
    const res = await rc.live({ do: 'probe', what: 'changed', args });
    const r = JSON.parse(res.value ?? 'null') as { c: 0 | 1; why?: Woke['why']; h?: boolean; loc?: LocResult } | null;
    if (!r) throw new Error('no answer');
    const w: Woke = { changed: r.c === 1, why: r.why ?? (r.c ? 'dom' : 'time') };
    // a navigation: the text and element search ran on the old document, if at all
    if (w.why === 'dom' || w.why === 'time') {
      if (typeof r.h === 'boolean') w.hint = r.h;
      if (r.loc) w.loc = r.loc;
    }
    return w;
  } catch {
    // the wait itself failed (the page is gone, a crash): keep the old pace, and let the caller's read report it
    const left = o.intervalMs - (Date.now() - t0);
    if (left > 0) await sleep(left);
    return { changed: true, why: 'timer' };
  }
}
