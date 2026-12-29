// agentsurf test: --retries, --repeat, --fail-on-flaky. No browser: pure functions, and runAll on exec()-only tests
// against a stub runtime.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseTestFile } from '../src/test/parse.ts';
import { runAll, type RunOptions, type TestResult } from '../src/test/runner.ts';
import { expandRepeats, flakyNote, mergeRepeats, withRetries } from '../src/test/retry.ts';
import { inFileOrder } from '../src/test/order.ts';
import { formatReport, summarize, testLine } from '../src/test/report.ts';
import { testCommand } from '../src/test/cli.ts';
import type { RuntimeImpl } from '../src/runtime.ts';

const pass = (o: Partial<TestResult> = {}): TestResult => ({ file: 't.aw', name: 'add student', line: 1, ok: true, ms: 10, steps: 3, ...o });
const fail = (message = "'Ada' is not on the page", o: Partial<TestResult> = {}): TestResult =>
  pass({ ok: false, failure: { line: 4, step: "expect('Ada')", message, excerpt: '' }, ...o });

describe('withRetries', () => {
  it('a pass runs once and says nothing', async () => {
    let n = 0;
    const r = await withRetries(async () => (n++, pass()), 3);
    assert.equal(n, 1);
    assert.equal(r.attempts, undefined);
    assert.equal(r.flaky, undefined);
  });

  it('fail then pass: flaky, the first failure kept, attempts counted, time added up', async () => {
    const seq = [fail('first'), pass()];
    const r = await withRetries(async () => seq.shift()!, 3);
    assert.equal(r.ok, true);
    assert.equal(r.flaky, true);
    assert.equal(r.attempts, 2);
    assert.equal(r.ms, 20);
    assert.equal(r.firstFailure?.message, 'first');
  });

  it('fails every time: the last failure, attempts = 1 + retries, not flaky', async () => {
    let n = 0;
    const r = await withRetries(async () => fail(`try ${++n}`), 2);
    assert.equal(n, 3);
    assert.equal(r.ok, false);
    assert.equal(r.attempts, 3);
    assert.equal(r.flaky, undefined);
    assert.equal(r.failure?.message, 'try 3');
  });

  it('no retries, a skipped test, or a stopped run: once', async () => {
    let n = 0;
    assert.equal((await withRetries(async () => (n++, fail()), 0)).attempts, undefined);
    assert.equal((await withRetries(async () => (n++, pass({ skipped: true, ok: true })), 2)).attempts, undefined);
    const r = await withRetries(async () => (n++, fail()), 5, () => true);
    assert.equal(n, 3);
    assert.equal(r.attempts, 1);
  });
});

describe('mergeRepeats', () => {
  it('all pass: one passing result with the runs counted', () => {
    const [r] = mergeRepeats([pass(), pass(), pass()]);
    assert.equal(r.ok, true);
    assert.equal(r.runs, 3);
    assert.equal(r.failedRuns, 0);
    assert.equal(r.attempts, 3);
    assert.equal(r.flaky, undefined);
    assert.equal(r.ms, 30);
  });

  it('some fail: flaky, passing, with the first failure', () => {
    const [r] = mergeRepeats([pass(), fail('boom'), pass(), fail('again')]);
    assert.equal(r.ok, true);
    assert.equal(r.flaky, true);
    assert.equal(r.failure, undefined);
    assert.equal(r.firstFailure?.message, 'boom');
    assert.equal(r.failedRuns, 2);
    assert.equal(flakyNote(r), "flaky (failed 2 of 4 runs): expect('Ada') — boom");
  });

  it('all fail: failed, with the first failure; other tests keep their order', () => {
    const other = pass({ name: 'other', line: 9 });
    const out = mergeRepeats([fail('one'), fail('two'), other, other]);
    assert.deepEqual(out.map((r) => r.name), ['add student', 'other']);
    assert.equal(out[0].ok, false);
    assert.equal(out[0].failure?.message, 'one');
    assert.equal(out[0].flaky, undefined);
  });

  it('every run passed but one only on a retry: flaky', () => {
    const [r] = mergeRepeats([pass(), pass({ flaky: true, attempts: 2, firstFailure: { line: 4, step: 's', message: 'slow', excerpt: '' } })]);
    assert.equal(r.flaky, true);
    assert.equal(r.attempts, 3);
    assert.equal(flakyNote(r), 'flaky (2 runs, one passed only on a retry): s — slow');
  });

  it('# each: instances (different names) count apart', () => {
    assert.equal(mergeRepeats([pass({ name: 'page [/a]' }), pass({ name: 'page [/b]' }), pass({ name: 'page [/a]' }), pass({ name: 'page [/b]' })]).length, 2);
  });
});

describe('report: flaky', () => {
  const flaky = pass({ flaky: true, attempts: 2, firstFailure: { line: 4, step: "expect('Ada')", message: "'Ada' is not on the page\nmore", excerpt: 'page text' } });

  it('one ~ line, counted apart in the summary, the run still passes', () => {
    const s = summarize([pass({ name: 'ok one' }), flaky], 100);
    assert.equal(s.ok, true);
    assert.equal(s.passed, 1);
    assert.equal(s.flaky, 1);
    const text = formatReport(s);
    assert.equal(text, "~ add student  t.aw:4 flaky (passed on attempt 2): expect('Ada') — 'Ada' is not on the page\n✓ 1 passed, 1 flaky (100ms)");
  });

  it('--fail-on-flaky: the run fails', () => {
    const s = summarize([flaky], 100, { failOnFlaky: true });
    assert.equal(s.ok, false);
    assert.equal(s.failed, 0);
    assert.match(formatReport(s), /^✗ 0 passed, 1 flaky \(--fail-on-flaky\) \(100ms\)$/m);
  });

  it('no flaky field when there are none (--json stays as it was)', () => {
    assert.equal('flaky' in summarize([pass()], 1), false);
  });

  it('--verbose line', () => {
    assert.equal(testLine(flaky), '~ add student  t.aw (10ms) flaky (passed on attempt 2)');
  });
});

describe('runAll --retries (exec-only tests, stub runtime)', () => {
  let dir = '';
  const rt = {
    hinted: new Set<string>(),
    forgetPages: (_id: string, ids: string[]) => ids,
    deps: { store: { get: async () => undefined, del: async () => {} }, engines: {} },
    verbHandler: () => undefined,
    run: async () => {
      throw new Error('a step reached the runtime');
    },
  } as unknown as RuntimeImpl;
  const opts = (o: Partial<RunOptions> = {}): RunOptions => ({ workers: 1, timeoutMs: 60_000, excerptTokens: 200, prewarm: false, ...o });

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'aw-retry-'));
    // count.mjs NAME: adds one to NAME's counter and prints n=<count>
    writeFileSync(
      join(dir, 'count.mjs'),
      `import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const f = process.argv[2];
const n = (existsSync(f) ? Number(readFileSync(f, 'utf8')) : 0) + 1;
writeFileSync(f, String(n));
console.log('n=' + n);
`,
    );
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  const file = (name: string, body: string) => {
    const p = join(dir, name);
    writeFileSync(p, body);
    return parseTestFile(body, p);
  };

  it('a test failing once passes on attempt 2, its own setup run again', async () => {
    const c = join(dir, 'setup.count');
    const cases = file('flaky.aw', `## sometimes\n# setup: node ${join(dir, 'count.mjs')} ${c}\nexec('node -e "process.exit(\${n} < 2 ? 1 : 0)"')\n`);
    const [r] = (await runAll(rt, cases, opts({ retries: 2 }))) as TestResult[];
    assert.equal(r.ok, true, JSON.stringify(r.failure));
    assert.equal(r.flaky, true);
    assert.equal(r.attempts, 2);
    assert.match(r.firstFailure?.message ?? '', /the command failed/);
    assert.equal(readFileSync(c, 'utf8'), '2');
  });

  it('without --retries the same test fails once', async () => {
    const c = join(dir, 'once.count');
    const cases = file('once.aw', `## sometimes\n# setup: node ${join(dir, 'count.mjs')} ${c}\nexec('node -e "process.exit(\${n} < 2 ? 1 : 0)"')\n`);
    const [r] = (await runAll(rt, cases, opts())) as TestResult[];
    assert.equal(r.ok, false);
    assert.equal(r.attempts, undefined);
    assert.equal(readFileSync(c, 'utf8'), '1');
  });

  it('--repeat 3 with runs fail, fail, pass: every run reported, flaky with failedRuns 2', async () => {
    const c = join(dir, 'repeat.count');
    const cases = file('repeat.aw', `## third time lucky\n# setup: node ${join(dir, 'count.mjs')} ${c}\nexec('node -e "process.exit(\${n} < 3 ? 1 : 0)"')\n`);
    const ran = expandRepeats(cases, 3);
    assert.equal(new Set(ran).size, 3);
    const rs = await runAll(rt, ran, opts());
    const [r] = mergeRepeats(inFileOrder(ran, ran, rs));
    assert.equal(r.ok, true);
    assert.equal(r.flaky, true);
    assert.equal(r.runs, 3);
    assert.equal(r.failedRuns, 2);
    assert.equal(readFileSync(c, 'utf8'), '3');
  });

  it('a test that always fails stops after 1 + N attempts', async () => {
    const c = join(dir, 'always.count');
    const cases = file('always.aw', `## never\n# setup: node ${join(dir, 'count.mjs')} ${c}\nexec('node -e "process.exit(1)"')\n`);
    const [r] = (await runAll(rt, cases, opts({ retries: 2 }))) as TestResult[];
    assert.equal(r.ok, false);
    assert.equal(r.attempts, 3);
    assert.equal(readFileSync(c, 'utf8'), '3');
  });
});

describe('runAll --bail: results stay index-aligned', () => {
  const rt = {
    hinted: new Set<string>(),
    forgetPages: (_id: string, ids: string[]) => ids,
    deps: { store: { get: async () => undefined, del: async () => {} }, engines: {} },
    verbHandler: () => undefined,
    run: async () => {
      throw new Error('a step reached the runtime');
    },
  } as unknown as RuntimeImpl;

  it('tests never started are holes at their own index, and inFileOrder drops them', async () => {
    const text = `## first\nexec('node -e "process.exit(0)"')\n## second\nexec('node -e "process.exit(1)"')\n## third\nexec('node -e "process.exit(0)"')\n`;
    const cases = parseTestFile(text, join(tmpdir(), 'bail.aw'));
    // ran in another order than the file's (as --order longest does): second, first, third
    const ran = [cases[1], cases[0], cases[2]];
    const rs = await runAll(rt, ran, { workers: 1, timeoutMs: 60_000, excerptTokens: 200, prewarm: false, bail: true });
    assert.equal(rs.length, 3);
    assert.equal(rs[0]?.name, 'second');
    assert.equal(rs[0]?.ok, false);
    assert.equal(rs[1], undefined);
    assert.equal(rs[2], undefined);
    const report = inFileOrder(cases, ran, rs);
    assert.deepEqual(report.map((r) => r.name), ['second']);
  });

  it('inFileOrder maps by position in the run, not by compacted position', () => {
    const a = { n: 'a' }, b = { n: 'b' }, c = { n: 'c' };
    // ran c, a, b; a never ran
    assert.deepEqual(inFileOrder([a, b, c], [c, a, b], ['C', undefined, 'B']), ['B', 'C']);
  });
});

describe('cli flags', () => {
  it('--retries and --repeat take whole numbers', async () => {
    const err: string[] = [];
    const io = { out: () => {}, err: (s: string) => void err.push(s) };
    assert.equal(await testCommand(['--retries', 'x'], io), 2);
    assert.equal(await testCommand(['--repeat', '0'], io), 2);
    assert.match(err.join('\n'), /--retries takes a whole number, not 'x'/);
    assert.match(err.join('\n'), /--repeat takes a whole number of at least 1, not '0'/);
  });
});
