// Calls that share a helper (src/helper), and calls that must not: settings never leak from one call into another, and
// nothing of a caller's is held open.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isVolatile, whyNot } from '../src/helper/place.ts';
import { alive, base, cli, count, dir, finish, go, home, only, root, run, setUp, skip, status, until, type Opts } from './stayopen.helpers.ts';

setUp();

test('every environment variable the source reads is part of what a helper is chosen by', () => {
  const read = new Set<string>();
  for (const f of readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' })) {
    if (!f.endsWith('.ts') || /^(?:setup\.ts|helper[/\\])/.test(f)) continue;
    for (const m of readFileSync(join(root, 'src', f), 'utf8').matchAll(/\benv(?:\.|\[')([A-Z][A-Z0-9_]+)/g)) read.add(m[1]);
  }
  assert.ok(read.size > 40, String(read.size));
  read.delete('AGENTSURF_STAY_OPEN'); // whether there is a helper, not what it does
  assert.deepEqual([...read].filter(isVolatile), []);
  for (const key of ['SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY', 'XDG_SESSION_ID']) assert.ok(!isVolatile(key), key);
  for (const k of ['HTTPS_PROXY', 'NODE_OPTIONS', 'LD_PRELOAD', 'TZ', 'LANG', 'AGENTSURF_STAY_OPEN_IDLE', 'PATH', 'HOME']) assert.ok(!isVolatile(k), k);
});

test('when there is no helper: switched off, CI, test runs, a remote browser, a store in memory', () => {
  if (process.platform === 'win32') return assert.match(whyNot({}, {})!, /Windows/);
  assert.equal(whyNot({}, {}), undefined);
  assert.equal(whyNot({}, { CI: 'false' }), undefined);
  assert.equal(whyNot({}, { CI: '1', AGENTSURF_STAY_OPEN: '1' }), undefined);
  for (const env of [{ CI: 'true' }, { AGENTSURF_STAY_OPEN: '0' }, { NODE_TEST_CONTEXT: 'child' }, { AGENTSURF_CDP: 'ws://x' }, { AGENTSURF_STORE: 'memory:' }, { AGENTSURF_STORE: 'sqlite::memory:' }]) assert.ok(whyNot({}, env), JSON.stringify(env));
  assert.ok(whyNot({ cdp: 'ws://x' }, {}));
});

describe('who shares a helper', { skip }, () => {
  test('calls at the same moment share one helper, and none is lost', async () => {
    const h = home();
    const rs = await Promise.all([1, 2, 3, 4, 5].map((i) => run(h, ['run', '-s', `p${i}`, `open('${base}/'); click('Add')`])));
    for (const r of rs) assert.match(r.out, /count 1/, r.out + r.err);
    const st = await only(h);
    assert.equal(st.calls, 5);
    // the same session: they take turns
    const same = await Promise.all([1, 2, 3, 4].map(() => run(h, ['run', '-s', 'p1', "click('Add')"])));
    assert.deepEqual(same.map((r) => /^count (\d)/m.exec(r.out)?.[1]).sort(), ['2', '3', '4', '5']);
    assert.equal((await only(h)).pid, st.pid);
  });

  test("each call gets its own process's rules: policy from the environment and from a file, the folder, in turn", async () => {
    const h = home();
    const before = count.posts;
    const file = join(dir, 'policy.json');
    const own = join(dir, 'here');
    mkdirSync(own);
    writeFileSync(join(own, 'note.txt'), 'x');
    const open = { env: { AGENTSURF_CONFIRM: 'never' } };
    const buy = "submit('Pay now')";
    writeFileSync(file, '{"readOnly": false, "confirm": "never"}');
    const byFile = { env: { AGENTSURF_POLICY: file } };
    // the same program under one setting after another, forth and back, against a run without a helper
    const kinds: [Opts, RegExp][] = [
      [open, /Counter/],
      [{ env: { AGENTSURF_READ_ONLY: '1' } }, /read.?only/i],
      [{}, /confirm/],
      [{ env: { AGENTSURF_DENY: '127.0.0.1' } }, /deny list/],
      [open, /Counter/],
      [byFile, /Counter/],
    ];
    for (const [o, says] of kinds) {
      const r = await go(h, `open('${base}/'); ${buy}`, o);
      assert.match(r.out, says, JSON.stringify(o));
      assert.equal(r.code, says.source === 'Counter' ? 0 : 1, r.out);
    }
    assert.equal(count.posts - before, 3);
    // the same file with other words in it is another policy
    writeFileSync(file, '{"readOnly": true, "confirm": "never"}');
    assert.match((await go(h, `open('${base}/'); ${buy}`, byFile)).out, /read.?only/i);
    assert.equal(count.posts - before, 3);
    // files are found from the folder the call was made in
    const drop = "drop('Add', 'note.txt')";
    const there = await go(h, `open('${base}/'); ${drop}`, { cwd: own });
    assert.equal(there.code, 0, there.out);
    const elsewhere = await go(h, `open('${base}/'); ${drop}`);
    assert.equal(elsewhere.code, 1);
    assert.match(elsewhere.out, /no such file/);
    assert.ok((await status(h)).length <= 5, 'the number of helpers is limited');
  });

  test('a page another process has moved on from is not shown again', async () => {
    const h = home();
    await go(h, `open('${base}/'); click('Add')`);
    const r = await go(h, `open('${base}/two')`, { env: { AGENTSURF_STAY_OPEN: '0' } });
    assert.equal(r.code, 0);
    const back = await go(h, "click('Add'); js('location.pathname + document.querySelector(\"#n\").textContent')");
    assert.match(back.out, /\/twocount 1/);
  });

  test("nothing of the caller's is held open: a pipe, a high-numbered file, a reader that leaves early", async () => {
    const h = home();
    const sh = (line: string) => finish(spawn('bash', ['-c', line], { cwd: dir, env: { ...process.env, AGENTSURF_HOME: h, AGENTSURF_STAY_OPEN: '1', N: process.execPath, C: cli }, stdio: ['ignore', 'pipe', 'pipe'] }));
    // `close` comes only when nobody holds the pipe any more, under any number
    const a = await sh(`exec 9>&1 200>&1; "$N" "$C" run -s s "open('${base}/'); click('Add')"`);
    assert.match(a.out, /count 1/);
    assert.ok(alive((await only(h)).pid));
    const b = await sh(`"$N" "$C" run -s s "view()" | head -c 3`);
    assert.equal(b.out.length, 3);
    const c = await sh(`"$N" "$C" run -s s "click('Add')" >&-; true`);
    assert.equal(c.code, 0);
    assert.match((await go(h, "find('count')")).out, /count 2/);
  });

  test('a folder others can open is not used, and a deleted store is not kept alive', async () => {
    const h = home();
    mkdirSync(join(h, 'run'));
    chmodSync(join(h, 'run'), 0o755);
    assert.match((await go(h, `open('${base}/'); click('Add')`)).out, /count 1/);
    assert.deepEqual(readdirSync(join(h, 'run')), []);
    chmodSync(join(h, 'run'), 0o700);
    await go(h, `open('${base}/'); click('Add')`);
    const { pid } = await only(h);
    for (const f of readdirSync(h)) if (f.startsWith('state.db')) rmSync(join(h, f));
    const r = await go(h, 'view()');
    assert.doesNotMatch(r.out, /count/);
    await until('the old one ends', () => !alive(pid));
  });
});
