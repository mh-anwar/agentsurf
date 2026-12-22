// `agentsurf run`: the program from an argument, a file (-f) or stdin.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
