// The option keys expect(...) understands: one list, read by the code that consumes them (expectloc.ts, the
// expect verb in runtime.ts, expectChecks in index.ts, the test runner for same=/of=/download=/soft=) and by
// the static check of test files (src/test/lint.ts). A key added to expect() goes here, or `agentsurf test`
// refuses the file; test/lint.test.ts compares this list with the keys those files read.

/** expect(checked='Kiosk'), expect(role='button', name='Save', disabled=1): the state of the control */
export const STATE_KEYS = ['checked', 'unchecked', 'disabled', 'enabled', 'focused', 'selected', 'expanded', 'collapsed', 'pressed', 'hidden', 'visible', 'empty'] as const;

/** how a control or a scope is found */
const LOCATOR_KEYS = ['role', 'label', 'testid', 'test_id', 'css', 'in', 'name'] as const;

/** performance budgets, "at most" (src/perf.ts): expect(lcp=2500, cls=0.1, requests_max=50, kb=500) */
export const BUDGET_KEYS = ['ttfb', 'fcp', 'lcp', 'cls', 'tbt', 'inp', 'requests_max', 'kb'] as const;

/** the page checks of src/checks/index.ts: expect(overflow=0, audit=0, console=0, requests=0, allow='favicon', axe=0, tags=…) */
export const CHECK_KEYS = ['overflow', 'no_overflow', 'audit', 'axe', 'console', 'requests', 'allow', 'allow_status', 'all', 'impact', 'tags', 'disable', 'exclude', ...BUDGET_KEYS] as const;

/** every other key of expect(): text and address checks, counts, what a matched control must say, timing, test-run features */
const TEXT_KEYS = ['overflow_px', 'not', 'url', 'url_regex', 'title', 'n', 'count', 'level', 'nth', 'last', 'value', 'attr', 'text', 'exact', 'timeout', 'soft', 'same', 'of', 'download'] as const;

export const EXPECT_KEYS: ReadonlySet<string> = new Set<string>([...STATE_KEYS, ...LOCATOR_KEYS, ...CHECK_KEYS, ...TEXT_KEYS]);

/** Does this expect() need the locator (rather than the page-text check)? */
export function wantsLocator(o: Record<string, unknown>, rec: { within?: string }): boolean {
  if (o.overflow_px !== undefined) return true;
  if (o.role !== undefined && String(o.role).toLowerCase() !== 'heading') return true;
  // expect(not='QR codes', role='heading'): no heading with that name (not: the text nowhere on the page)
  if (o.role !== undefined && o.not !== undefined) return true;
  if (o.label !== undefined || o.testid !== undefined || o.test_id !== undefined || o.css !== undefined || o.in !== undefined || o.name !== undefined) return true;
  if (STATE_KEYS.some((k) => o[k] !== undefined) || o.value !== undefined || o.attr !== undefined || o.text !== undefined || o.exact !== undefined) return true;
  // inside within(...), text and headings are looked for in the scope
  return !!rec.within;
}
