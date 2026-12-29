// Real CLI calls from separate directories. None of these pages needs a browser or a network connection.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runDir } from '../src/helper/place.ts';

const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'aw-local-'));
  const project = join(dir, 'sample project');
  const outside = join(dir, 'other files');
  const home = join(dir, 'state');
  for (const path of [project, outside, home]) mkdirSync(path);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function run(cwd: string, ...args: string[]) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTSURF_')));
    Object.assign(env, {
      AGENTSURF_HOME: home, AGENTSURF_USAGE_TEST: '1', AGENTSURF_USAGE_LOG: '', DO_NOT_TRACK: '1',
      AGENTSURF_STAY_OPEN: args.includes('--open-file') ? '1' : '0',
    });
    const r = spawnSync(process.execPath, [cli, ...args], { cwd, env, input: '', encoding: 'utf8' });
    assert.ifError(r.error);
    return { code: r.status, out: r.stdout, err: r.stderr, log: r.stderr + r.stdout };
  }
  return { dir, project, outside, home, run };
}

test('--open-file opens only the selected path in a temporary session, even with the helper enabled', (t) => {
  const { project, outside, home, run } = workspace(t);
  const page = join(outside, "café's 50% #2 (copy).html");
  const sibling = join(outside, 'sibling.html');
  writeFileSync(page, '<h1>Selected item</h1><a href="sibling.html">Sibling</a>');
  writeFileSync(sibling, '<h1>Other item</h1>');

  const opened = run(project, 'run', '--open-file', page, '--json');
  assert.equal(opened.code, 0, opened.log);
  const result = JSON.parse(opened.out);
  assert.equal(result.stats.steps, 1);
  assert.match(result.text, /Selected item/);
  const checked = run(project, 'run', '--open-file', page, "expect('Selected item')");
  assert.equal(checked.code, 0, checked.log);
  const clicked = run(project, 'run', '--open-file', page, "click('Sibling')");
  assert.match(clicked.log, /404|no such file/);
  assert.doesNotMatch(clicked.log, /Other item/);

  // An explicit file: URL still goes through the ordinary page roots.
  const denied = run(project, 'run', '--open-file', page, `open(${JSON.stringify(pathToFileURL(sibling).href)})`);
  assert.equal(denied.code, 1, denied.log);
  assert.match(denied.log, /outside the folders/);
  assert.doesNotMatch(denied.log, /Other item/);
  assert.deepEqual(readdirSync(home, { recursive: true }), []);
  assert.equal(existsSync(runDir({ AGENTSURF_HOME: home })), false);
});

test('--open-file refuses hidden files and directories, links to hidden files, and missing paths', (t) => {
  const { project, outside, run } = workspace(t);
  const hidden = join(outside, '.hidden.html');
  const nested = join(outside, '.hidden', 'nested.html');
  mkdirSync(join(outside, '.hidden'));
  for (const file of [hidden, nested]) writeFileSync(file, '<h1>Hidden item</h1>');
  const blocked = [hidden, nested];
  if (process.platform !== 'win32') {
    const link = join(outside, 'alias.html');
    symlinkSync(nested, link);
    const visible = join(outside, 'public.html');
    writeFileSync(visible, '<h1>Public item</h1>');
    const hiddenAlias = join(outside, '.alias.html');
    symlinkSync(visible, hiddenAlias);
    blocked.push(link, hiddenAlias);
    const publicAlias = join(outside, 'public-alias.html');
    symlinkSync(visible, publicAlias);
    const allowed = run(project, 'run', '--open-file', publicAlias);
    assert.equal(allowed.code, 0, allowed.log);
    assert.match(allowed.out, /Public item/);
  }
  for (const file of blocked) {
    const r = run(project, 'run', '--open-file', file);
    assert.equal(r.code, 1, r.log);
    assert.match(r.err, /hidden/);
    assert.doesNotMatch(r.log, /Hidden item/);
  }
  const json = run(project, 'run', '--open-file', hidden, '--json');
  assert.equal(json.code, 1);
  assert.equal(JSON.parse(json.out).ok, false);
  for (const file of [outside, join(outside, 'missing.html')]) {
    const r = run(project, 'run', '--open-file', file);
    assert.equal(r.code, 1, r.log);
    assert.match(r.err, /existing regular file/);
  }
});

test('--open-file rejects a missing path or a request to reuse a session or store', (t) => {
  const { project, run } = workspace(t);
  for (const args of [[], ['-'], ['page.html', '-s', 'kept'], ['page.html', '--store', 'memory:'], ['page.html', '--cdp', 'http://example.test']]) {
    const r = run(project, 'run', '--open-file', ...args);
    assert.equal(r.code, 2, r.log);
    assert.match(r.err, args.length > 1 ? /temporary session/ : /needs a file path/);
  }
});

test('run resolves file:./ against the working directory and checks file:../ against allowed roots', (t) => {
  const { project, dir, run } = workspace(t);
  writeFileSync(join(project, 'note #1.html'), '<h1>Project note</h1>');
  writeFileSync(join(dir, 'other.html'), '<h1>Other note</h1>');
  const local = run(project, 'run', "open('file:./note%20%231.html?mode=compact#top'); expect('Project note')");
  assert.equal(local.code, 0, local.log);
  const parent = run(project, 'run', "open('file:../other.html')");
  assert.equal(parent.code, 1, parent.log);
  assert.match(parent.log, /outside the folders/);
  assert.doesNotMatch(parent.log, /Other note/);
});

test('--record resolves file:./ and file:../ from the output test and keeps them portable with --base', (t) => {
  const { dir, project, run } = workspace(t);
  const suite = join(project, 'checks #2');
  mkdirSync(suite);
  writeFileSync(join(suite, 'first.html'), '<h1>First page</h1>');
  writeFileSync(join(project, 'second.html'), '<h1>Second page</h1>');
  const file = join(suite, 'portable.aw');
  const program = "open('file:./first.html'); expect('First page'); open('file:../second.html'); expect('Second page')";
  const record = run(dir, 'test', '--record', join('sample project', 'checks #2', 'portable.aw'), program, '--base', 'https://example.test/path/');
  assert.equal(record.code, 0, record.log);
  const saved = readFileSync(file, 'utf8');
  assert.match(saved, /file:\.\/first\.html/);
  assert.match(saved, /file:\.\.\/second\.html/);
  assert.doesNotMatch(saved, /file:\/\/|127\.0\.0\.1/);
  const replay = run(project, 'test', join('checks #2', 'portable.aw'), '--base', 'https://other.test/');
  assert.equal(replay.code, 0, replay.log);
  assert.match(replay.out, /1 passed/);
});
