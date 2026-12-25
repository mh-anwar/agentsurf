// npm test: every test file, several at a time.   npm test -- test/setup.test.ts --test-name-pattern=dry   for some of them
//
// Most of a test's time is waiting for a page, so half the cores are enough to keep busy; more than 12 files at once
// only saves seconds, since the slowest file takes most of a minute by itself. Cores that something else is using now
// (another agent's build) are not counted, down to a quarter of them all: waiting costs a busy machine little.
//
// Some tests are about time limits, and a machine with more work than cores misses those. When it was that busy during
// the run, the files that failed run once more, and are named. Otherwise, and in CI (which does not use this script), a
// failure is a failure.

import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, loadavg, tmpdir } from 'node:os';
import { join, relative } from 'node:path';

const cores = availableParallelism();
const args = process.argv.slice(2);
const flags = args.filter((a) => a.startsWith('-'));
const named = args.filter((a) => !a.startsWith('-'));
const files = named.length ? named : readdirSync('test').filter((f) => f.endsWith('.test.ts')).map((f) => `test/${f}`);
const own = (name) => flags.some((a) => a.startsWith(name));

let busiest = 0;
const run = (list, atOnce, more = []) =>
  new Promise((done) => {
    const look = setInterval(() => (busiest = Math.max(busiest, loadavg()[0])), 2000);
    const all = [...flags, ...(own('--test-concurrency') ? [] : [`--test-concurrency=${atOnce}`]), ...more];
    spawn(process.execPath, ['--test', ...all, ...list], { stdio: 'inherit' }).on('close', (code) => {
      clearInterval(look);
      done(code ?? 1);
    });
  });

const dir = mkdtempSync(join(tmpdir(), 'agentsurf-tests-'));
const list = join(dir, 'failed');
const reporters = own('--test-reporter') ? [] : ['--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=./scripts/failed-files.mjs', `--test-reporter-destination=${list}`];
let code = await run(files, Math.min(12, Math.max(2, cores >> 2, (cores - loadavg()[0]) >> 1)), reporters);
if (code && reporters.length && busiest > cores) {
  const failed = [...new Set(readFileSync(list, 'utf8').split('\n').filter(Boolean))].map((f) => relative('.', f));
  // many failures are no accident
  if (failed.length && failed.length <= 6) {
    const why = `this machine was overloaded (load ${Math.round(busiest)} on ${cores} cores)`;
    console.log(`\n${why}: running again what failed: ${failed.join(', ')}\n`);
    code = await run(failed, 1);
    console.log(code ? '\nfailed again: not the load' : `\npassed the second time, the first time ${why}: ${failed.join(', ')}`);
  }
}
rmSync(dir, { recursive: true, force: true });
process.exit(code);
