// `agentsurf run`: the program from an argument, a file (-f) or stdin.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser } from '../src/engines/chrome/launch.ts';

const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');
let dir = '';
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'aw-run-'));
});
after(() => rmSync(dir, { recursive: true, force: true }));
const run = (args: string[], input = '') => {
  const r = spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8', env: { ...process.env, AGENTSURF_HOME: dir, AGENTSURF_STORE: 'memory:', AGENTSURF_USAGE_LOG: '' } });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

test('run -f FILE: steps on their own lines, comments left out; - is stdin', () => {
  const f = join(dir, 'prog.aw');
  writeFileSync(f, "\ufeff# what waits\nhelp('wait')\n\nhelp('bug'); help('site')  # two on a line\n");
  const r = run(['run', '-f', f]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^ok: help → help → help\nwait\n[\s\S]*\nbug\n[\s\S]*\nsite\n/);
  assert.equal(run(['run', '--file', f]).out, r.out);
  for (const args of [['run', '-'], ['run', '-f', '-'], ['run', '--file=-'], ['run']]) assert.match(run(args, "help('bug')").out, /^bug\n/, args.join(' '));
});

test('run: what is wrong with the arguments is said, and --help names both ways', () => {
  assert.match(run(['run', '-f']).err, /-f needs a file/);
  assert.match(run(['run', '-f', join(dir, 'none.aw')]).err, /cannot read \S+none\.aw: ENOENT/);
  assert.equal(run(['run', '-f', 'x.aw', 'view()']).code, 2);
  assert.match(run(['--help']).out, /-f, --file FILE[\s\S]*read it from stdin/);
});

test('a failed run repeats its failure, short, as the last line, and a pipe does not hide it', () => {
  const page = join(dir, 'page.html');
  writeFileSync(page, `<title>Orders</title><main><h1>Orders</h1>${'<p>An order of usb hubs</p>'.repeat(300)}</main>`);
  const program = `open('file://${page}'); view(); click('Pay the bill')`;
  const env = { ...process.env, AGENTSURF_HOME: dir, AGENTSURF_STORE: 'memory:', AGENTSURF_USAGE_LOG: '', AGENTSURF_ALLOW_FILE: '1' };
  const sh = (tail: string, p = program) => spawnSync('sh', ['-c', `"${process.execPath}" "${cli}" run -f - ${tail}`], { input: p, encoding: 'utf8', env });
  const FAILED = /^failed: (?:open|click)\(.* — .{5,160}$/;
  const whole = run(['run', '-f', '-'], program);
  assert.equal(whole.code, 1);
  assert.match(whole.out.split('\n')[0], /^✗ /);
  assert.match(whole.out.trimEnd().split('\n').at(-1)!, FAILED);
  assert.match(sh('| tail -1').stdout.trim(), FAILED);
  for (const filter of ['| head -1', '| grep -c nothing', '| tail -1']) {
    const r = sh(filter);
    assert.match(r.stderr.trim(), FAILED, `${filter}: ${r.stderr}`);
  }
  // nothing is added to a run that worked, to one line that says it already, or to JSON
  assert.equal(sh('| cat', "help('bug')").stderr, '');
  assert.doesNotMatch(sh('| cat', "help('bug')").stdout, /failed:/);
  assert.doesNotThrow(() => JSON.parse(run(['run', '--json', program]).out));
});

test('demo runs a real four-step program in memory and supports machine-readable output', () => {
  const r = run(['demo', '--json']);
  assert.equal(r.code, 0, r.err);
  const result = JSON.parse(r.out);
  assert.match(result.text, /Saturday 10 am to 4 pm/);
  assert.equal(result.stats.steps, 4);
  assert.equal(result.stats.fetches, 2);
  assert.equal(result.stats.tier, 'wire');
});

test('shell help exposes the tool and its focused topics without a running session', () => {
  assert.match(run(['help', 'web']).out, /find\('documentation'\)/);
  assert.match(run(['help', 'topics']).out, /shots - /);
  assert.match(run(['help', 'shot']).out, /emulate\(1440, 900\)/);
  assert.match(run(['help', 'constructor']).out, /no help topic/);
});

test('generated JavaScript on stdin and --js FILE preserve regex escapes', () => {
  const source = String.raw`/\d+/.test("123");`.repeat(60000) + String.raw`String(/\d+/.test("123"))`;
  const file = join(dir, 'script.js');
  writeFileSync(file, source);
  assert.match(run(['run', '--js']).err, /needs a JavaScript file/);
  assert.match(run(['run', '--js', file + '.missing']).err, /cannot read/);
  if (!findBrowser()) return;
  const open = "engine('chrome'); open('about:blank')";
  for (const result of [run(['run', '-'], open + '; js(json=' + JSON.stringify(source) + ')'), run(['run', '--js', file, open])]) {
    assert.equal(result.code, 0, result.err + result.out);
    assert.match(result.out, /\btrue\b/);
  }
});
