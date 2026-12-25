// npm test: every test file, several at a time.   npm test -- test/setup.test.ts --test-name-pattern=dry   for some of them
// Most of a test's time is waiting for a page, so half the cores are enough to keep busy; more than 12 files at once
// only saves seconds, since the slowest file takes most of a minute by itself.

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';

const args = process.argv.slice(2);
const flags = args.filter((a) => a.startsWith('-'));
const files = args.filter((a) => !a.startsWith('-'));
if (!files.length) files.push(...readdirSync('test').filter((f) => f.endsWith('.test.ts')).map((f) => `test/${f}`));
if (!flags.some((a) => a.startsWith('--test-concurrency'))) flags.push(`--test-concurrency=${Math.min(12, Math.max(2, availableParallelism() >> 1))}`);
const r = spawnSync(process.execPath, ['--test', ...flags, ...files], { stdio: 'inherit' });
process.exit(r.status ?? 1);
