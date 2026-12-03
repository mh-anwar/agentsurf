// The console errors and failed requests a page collected, kept for expect(console=0) and expect(requests=0).
// Pure data handling (no browser), so it is unit-tested alone.

/** An error or warning the page produced. */
export interface Problem {
  /** which document of this page it belongs to (PageDriver.docSeq when it happened) */
  doc: number;
  /** the address of that document */
  page: string;
  kind: 'console' | 'request';
  level: 'error' | 'warning';
  text: string;
  /** how many times it happened (absent = once): repeats are merged where they are recorded */
  n?: number;
  /** the test step that was running when it was logged: "line 12: click('Pay')" */
  step?: string;
  /** when it was last seen (Date.now()): a failed test step shows what went wrong since the action before it */
  at?: number;
}

export const PROBLEM_CAP = 300;

/**
 * Record a problem. A repeat (same kind, level, text and document) only counts up. When the buffer is full the
 * oldest entry of the same page goes first, so one noisy page cannot push out another page's first error;
 * only when that page has no entry of its own does the oldest of all go.
 */
export function addProblem(list: Problem[], p: Problem, cap = PROBLEM_CAP): void {
  for (let i = list.length - 1; i >= 0; i--) {
    const q = list[i];
    if (q.doc === p.doc && q.kind === p.kind && q.level === p.level && q.text === p.text && q.page === p.page) {
      q.n = (q.n ?? 1) + (p.n ?? 1);
      if (p.at !== undefined) q.at = Math.max(q.at ?? 0, p.at);
      return;
    }
  }
  if (list.length >= cap) {
    const same = list.findIndex((q) => q.page === p.page);
    list.splice(same >= 0 ? same : 0, 1);
  }
  list.push(p);
}

/** The problems of pages that went away added to those kept from earlier ones (repeats merged, within the cap). */
export function mergeProblems(into: Problem[], more: Problem[], cap = PROBLEM_CAP): Problem[] {
  const out = into.map((p) => ({ ...p }));
  for (const p of more) addProblem(out, { ...p, doc: -1 }, cap);
  return out;
}
