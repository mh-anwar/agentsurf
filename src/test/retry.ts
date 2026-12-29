// --retries N: a failed test runs again in a fresh session (its own `# setup:` again), up to N more times.
// --repeat N: every test runs N times, for hunting flaky tests. A test that failed and then passed is flaky:
// it passes, says so in one line, and counts as a failure only with --fail-on-flaky.

import type { Failure, TestResult } from './runner.ts';

/** Run a test, and again while it fails, at most `retries` more times. Each call of `run` is a fresh session. */
export async function withRetries(run: () => Promise<TestResult>, retries: number, stop?: () => boolean): Promise<TestResult> {
  let r = await run();
  if (r.ok || r.skipped || retries <= 0) return r;
  let firstFailure: Failure | undefined;
  let ms = r.ms;
  let attempt = 1;
  while (!r.ok && attempt <= retries && !stop?.()) {
    // A later repeat can pass even if these retries all fail. Keep the final error in r.failure.
    firstFailure ??= r.failure;
    attempt++;
    r = await run();
    ms += r.ms;
  }
  const out: TestResult = { ...r, ms, attempts: attempt };
  if (firstFailure) out.firstFailure = firstFailure;
  if (r.ok) out.flaky = true;
  return out;
}

/**
 * --repeat N: each test N times, next to each other. Every repeat is its own (shallow) copy, so the run's results can
 * be told apart by object (the same object N times would map every repeat to the last run's result).
 */
export function expandRepeats<T extends object>(cases: T[], n: number): T[] {
  return n > 1 ? cases.flatMap((c) => Array.from({ length: n }, () => ({ ...c }))) : cases;
}

const key = (t: TestResult) => `${t.file}\0${t.line}\0${t.name}`;

/**
 * --repeat: the N results of each test (in the order the tests came) become one. All passed: it passed. All failed:
 * it failed, with its first failure. Some of each (or a retry rescued one): flaky.
 */
export function mergeRepeats(results: TestResult[]): TestResult[] {
  const groups = new Map<string, TestResult[]>();
  for (const r of results) {
    const g = groups.get(key(r));
    if (g) g.push(r);
    else groups.set(key(r), [r]);
  }
  return [...groups.values()].map((group) => {
    const g = group.filter((r) => !r.skipped);
    if (g.length <= 1) return g[0] ?? group[0];
    const failed = g.filter((r) => !r.ok);
    const rescued = g.find((r) => r.flaky);
    // the report shows the first failing run when all failed, else a passing one (a rescued run if that is all there is)
    const shown = failed.length === g.length ? failed[0] : (g.find((r) => r.ok && !r.flaky) ?? rescued ?? g[0]);
    const out: TestResult = { ...shown, ms: g.reduce((n, r) => n + r.ms, 0), attempts: g.reduce((n, r) => n + (r.attempts ?? 1), 0), runs: g.length, failedRuns: failed.length };
    if (failed.length < g.length && (failed.length || rescued)) {
      out.flaky = true;
      const first = g.find((r) => r.firstFailure ?? r.failure);
      out.firstFailure = first?.firstFailure ?? first?.failure;
    }
    return out;
  });
}

/** `flaky (passed on attempt 2): expect('Ada') — 'Ada' is not on the page` — the one line a flaky test gets. */
export function flakyNote(t: TestResult): string {
  const how = t.runs && t.runs > 1 ? (t.failedRuns ? `failed ${t.failedRuns} of ${t.runs} runs` : `${t.runs} runs, one passed only on a retry`) : `passed on attempt ${t.attempts ?? 2}`;
  const f: Failure | undefined = t.firstFailure;
  const err = f ? `${f.step ? f.step.replace(/\s+/g, ' ').slice(0, 80) + ' — ' : ''}${f.message.split('\n')[0]}` : '';
  return `flaky (${how})${err ? ': ' + (err.length > 220 ? err.slice(0, 219) + '…' : err) : ''}`;
}
