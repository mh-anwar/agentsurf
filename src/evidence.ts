// Optional per-run observations. No evidence is reconstructed from the displayed text.
import { TRUNCATED } from './compile.ts';
import type { ErrCode, Page, StepEvidence } from './types.ts';
import type { renderFind } from './render.ts';
import type { Ledger } from './writes/ledger.ts';

export class Evidence {
  private items: StepEvidence[] = [];
  private starts: number[] = [];
  private finished = false;

  /** Include follow-up reads after a failed wait. Nested programs keep their caller's step number. */
  begin(ledger?: Ledger): void {
    if (!this.starts.length) ledger?.observe();
    this.starts.push(ledger?.lastAction ?? 0);
  }

  find(result: ReturnType<typeof renderFind>, page: Page, source: 'page' | 'site-search' = 'page'): void {
    this.items.push({ step: this.starts.length, kind: 'find', source, match: result.match, ...(page.notes.includes(TRUNCATED) ? { truncated: true } : {}) });
  }

  expect(code?: ErrCode): void {
    this.items.push({ step: this.starts.length, kind: 'expect', passed: !code, ...(code ? { code } : {}) });
  }

  /** Snapshot before receipt() marks replies as seen. A previous call's late reply has no step here. */
  finish(ledger?: Ledger): StepEvidence[] {
    if (this.finished) return this.items;
    this.finished = true;
    for (const { action, outcome, status } of ledger?.changes() ?? []) {
      const step = action === undefined ? undefined : this.starts.findLastIndex((start) => start < action) + 1;
      this.items.push({ kind: 'write', ...(step ? { step } : {}), outcome, ...(status !== undefined ? { status } : {}) });
    }
    return this.items;
  }
}
