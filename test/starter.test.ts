import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'agentsurf starter '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function run(cwd: string, ...args: string[]) {
  const env = { ...process.env, AGENTSURF_HOME: join(cwd, '.agentsurf'), AGENTSURF_USAGE_TEST: '1', AGENTSURF_TEST_MEMORY: '0', DO_NOT_TRACK: '1' };
  const r = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('init creates two offline tests that still work after moving the folder', (t) => {
  const root = workspace(t);
  const init = run(root, 'init');
  assert.equal(init.code, 0, init.err);
  assert.match(init.out, /cd ["']?agentsurf-example["']?\s+.*agentsurf test library\.aw --verbose/);
  const dir = join(root, 'agentsurf-example');
  assert.deepEqual(readdirSync(dir).sort(), ['library.aw', 'library.html']);
  const first = run(dir, 'test', 'library.aw', '--verbose');
  assert.equal(first.code, 0, first.err + first.out);
  assert.match(first.out, /Check Sunday hours .*\[wire\]/);
  assert.match(first.out, /Show Saturday hours .*\[ghost\]/);
  assert.match(first.out, /2 passed/);

  const moved = 'reading room #2';
  renameSync(dir, join(root, moved));
  const again = run(root, 'test', moved, '--no-browser', '--no-exec');
  assert.equal(again.code, 0, again.err + again.out);
  assert.match(again.out, /2 passed/);

  const page = join(root, moved, 'library.html');
  writeFileSync(page, readFileSync(page, 'utf8').replace('Sunday closed', 'Sunday noon to 4 pm'));
  const changed = run(root, 'test', moved, '--grep-test', 'Sunday');
  assert.equal(changed.code, 1, changed.err + changed.out);
  assert.match(changed.out, /library\.aw:\d+.*\n.*expect\('Sunday closed'\)/);
  assert.match(changed.out, /Sunday noon to 4 pm/);

  const file = join(root, moved, 'library.aw');
  writeFileSync(file, readFileSync(file, 'utf8').replace('Sunday closed', 'Sunday noon to 4 pm'));
  const fixed = run(root, 'test', moved, '--grep-test', 'Sunday');
  assert.equal(fixed.code, 0, fixed.err + fixed.out);
  assert.match(fixed.out, /1 passed/);
});

test('init quotes a custom directory and leaves existing files alone', (t) => {
  const root = workspace(t);
  const dir = join(root, 'my tests');
  const init = run(root, 'init', 'my tests');
  assert.equal(init.code, 0, init.err);
  assert.match(init.out, /cd ['"]my tests['"]/);
  const file = join(dir, 'library.aw');
  writeFileSync(file, 'my own edits');
  renameSync(join(dir, 'library.html'), join(dir, 'other.html'));
  const retry = run(root, 'init', 'my tests');
  assert.equal(retry.code, 1);
  assert.match(retry.err, /library\.aw already exists/);
  assert.equal(readFileSync(file, 'utf8'), 'my own edits');
  assert.deepEqual(readdirSync(dir).sort(), ['library.aw', 'other.html']);
});

test('init help and bad usage create nothing', (t) => {
  const root = workspace(t);
  const help = run(root, 'init', '--help');
  assert.equal(help.code, 0);
  assert.match(help.out, /agentsurf init \[directory\]/);
  for (const args of [['--force'], ['two', 'dirs']]) {
    const bad = run(root, 'init', ...args);
    assert.equal(bad.code, 2);
    assert.match(bad.err, /agentsurf init \[directory\]/);
  }
  assert.deepEqual(readdirSync(root), []);
});

test('the opt-in workshop creates a portable debugging exercise and protects user edits', t => {
  const root = workspace(t);
  const result = run(root, 'init', '--workshop');
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /One test fails on purpose/);
  const dir = join(root, 'agentsurf-workshop');
  assert.deepEqual(readdirSync(dir).sort(), ['README.md', 'field-guide.aw', 'quiz.html']);
  const guide = readFileSync(join(dir, 'README.md'), 'utf8');
  assert.match(guide, /--report-file report.html/);
  assert.match(guide, /--report-file after.html/);
  const page = join(dir, 'quiz.html');
  assert.match(readFileSync(page, 'utf8'), /'jellyfish':/);
  writeFileSync(page, 'my edited quiz');
  assert.equal(run(root, 'init', '--workshop').code, 1);
  assert.equal(readFileSync(page, 'utf8'), 'my edited quiz');
  assert.equal(run(root, 'init', '--workshop', '--workshop').code, 2);
});
