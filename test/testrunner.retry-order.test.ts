import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { testCommand } from '../src/test/cli.ts';
import { summarize } from '../src/test/report.ts';
import { githubAnnotations, junitXml } from '../src/test/reporters.ts';
import { mergeRepeats, withRetries } from '../src/test/retry.ts';
import type { TestResult } from '../src/test/runner.ts';

process.env.AGENTSURF_TEST_MEMORY = '0';

test('a retry that passed before a failed repeat supplies the first failure', async (t) => {
  let visits = 0;
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><main><h1>Visit ${++visits}</h1></main>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const dir = mkdtempSync(join(tmpdir(), 'retry-order-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'visits.aw');
  writeFileSync(file, `## visits
open('http://127.0.0.1:${(server.address() as AddressInfo).port}/')
expect('Visit 2')
## later
# skip: later
open('/never')
`);
  const out: string[] = [], err: string[] = [];
  const code = await testCommand([file, '--engine', 'wire', '--workers', '1', '--repeat', '2', '--retries', '1', '--json'], {
    out: (s) => out.push(s), err: (s) => err.push(s),
  });
  assert.equal(code, 0, out.join('\n') + err.join('\n'));
  const summary = JSON.parse(out.join('\n'));
  const [flaky, skipped] = summary.tests;
  assert.equal(visits, 4);
  assert.equal(summary.executions, 4);
  assert.equal(flaky.flaky, true);
  assert.equal(flaky.runs, 2);
  assert.equal(flaky.failedRuns, 1);
  assert.equal(flaky.attempts, 4);
  assert.match(flaky.firstFailure.excerpt, /Visit 1/);
  assert.equal(summary.skipped, 1);
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.runs, undefined);
  assert.equal(skipped.failedRuns, undefined);
  assert.equal(skipped.attempts, undefined);
});

const pass: TestResult = { file: 'demo.aw', name: 'visits', line: 1, ok: true, ms: 10, steps: 2 };
const fail = (n: number): TestResult => ({
  ...pass, ok: false, failure: { line: 3, step: "expect('Ready')", message: `failure ${n}`, excerpt: `Visit ${n}` },
});

test('exhausted retries report the last error but keep the first for flaky repeats', async () => {
  let n = 0;
  const exhausted = await withRetries(async () => fail(++n), 1);
  assert.equal(exhausted.failure?.message, 'failure 2');
  assert.equal(exhausted.flaky, undefined);
  const failed = summarize(mergeRepeats([exhausted, fail(3)]), 30);
  assert.match(junitXml(failed), /<failure message="failure 2"/);
  assert.match(githubAnnotations(failed)[0], /failure 2/);

  const flaky = summarize(mergeRepeats([exhausted, pass]), 30);
  assert.equal(flaky.tests[0].firstFailure?.message, 'failure 1');
  assert.equal(flaky.tests[0].failure, undefined);
  assert.match(junitXml(flaky), /<flakyFailure message="failure 1"/);
  assert.match(githubAnnotations(flaky)[0], /failure 1/);
});

test('the first available detail survives missing diagnostics in earlier attempts and repeats', async () => {
  const missing = { ...pass, ok: false };
  const attempts = [missing, fail(2), pass];
  const rescued = await withRetries(async () => attempts.shift()!, 2);
  const [result] = mergeRepeats([missing, rescued, fail(4)]);
  assert.equal(result.firstFailure?.message, 'failure 2');
});

test('repeated skips count as one skipped case without executions', () => {
  const skipped = { ...pass, skipped: true, steps: 0, ms: 0 };
  assert.deepEqual(mergeRepeats([skipped, skipped]), [skipped]);
});
