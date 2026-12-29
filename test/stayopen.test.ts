// `agentsurf run` keeps its page open between calls in a helper process (src/helper): what is kept, and that a helper
// that is dead, stuck, old, idle or full never breaks a call. The rules each call runs under: stayopen.rules.test.ts.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, readdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { repeatable } from '../src/run.ts';
import { alive, base, dir, finish, go, home, kids, only, root, run, setUp, skip, start, status, until } from './stayopen.helpers.ts';

setUp();

test('a program of looks alone may run twice; anything else, or anything unclear, may not', () => {
  for (const p of ["open('x.example'); find('a; click(b)')", "view()", "open('x.example/a=b')\n# look\nread()", "wait('Done')"]) assert.ok(repeatable(p), p);
  for (const p of ["click('Pay')", "open('x'); submit()", "open('x', method='post')", 'open x.example', "js('buy()')", '', "find('a'", "program('buy')", "open('it\\'s'); click('a')"]) assert.ok(!repeatable(p), p);
});

describe('the helper', { skip }, () => {
  test('a counter clicked in one call is read in the next; output, exit code, --json and --stats are those of a plain run', async () => {
    const h = home();
    const off = { env: { AGENTSURF_STAY_OPEN: '0' } };
    const plain = home();
    const first = `open('${base}/'); click('Add'); click('Add')`;
    const [a, b] = await Promise.all([go(h, first), go(plain, first, off)]);
    assert.equal(a.out, b.out);
    assert.match(a.out, /count 2/);
    const second = await go(h, "click('Add')");
    assert.match(second.out, /count 3/);
    assert.doesNotMatch(second.out, /reset/);
    const [bad, badPlain] = await Promise.all([go(h, "click('No such thing')"), go(plain, "click('No such thing')", off)]);
    assert.equal(bad.code, 1);
    assert.equal(badPlain.code, 1);
    assert.equal(bad.out.split('\n')[0], badPlain.out.split('\n')[0]);
    // the failure is repeated as the last line, and on stderr when stdout is a pipe (the tests' are sockets)
    assert.match(bad.out, /\nfailed: click\('No such thing'\) — [^\n]+\n$/);
    assert.equal(bad.out.split('\n').at(-2), badPlain.out.split('\n').at(-2));
    const json = await go(h, "find('count')", {}, '--json', '--stats');
    assert.match(JSON.parse(json.out).text, /count 3/);
    assert.deepEqual(Object.keys(JSON.parse(json.out)), ['ok', 'text', 'stats', 'evidence']);
    assert.deepEqual(JSON.parse(json.out).evidence, [{ step: 1, kind: 'find', source: 'page', match: 'all' }]);
    assert.match((await go(h, "find('count')", {}, '--stats')).err, /^\[1 steps, \d+ fetches, \d+ ms, ~\d+ tokens, chrome\]\n$/);
    const st = await only(h);
    assert.deepEqual(st.pages, ['s']);
    assert.match((await run(h, ['status'])).out, /^helper \d+ .*1 session with an open page: s; \d+ MB/);
    assert.equal((await run(h, ['stop'])).out, 'stopped 1 helper\n');
    assert.ok(!alive(st.pid) || (await until('gone', () => !alive(st.pid)), true));
    assert.match((await run(h, ['status'])).out, /no helper is running/);
    assert.ok(!existsSync(join(plain, 'run')), 'a plain run leaves no trace of helpers');
  });

  test('the usage log has the same fields as without a helper, and one id for the session', async () => {
    const h = home();
    const log = join(h, 'usage.jsonl');
    const env = { AGENTSURF_USAGE_LOG: log };
    await go(h, `open('${base}/')`, { env });
    await go(h, "click('Add')", { env });
    await go(h, "click('Add')", { env: { ...env, AGENTSURF_STAY_OPEN: '0' } });
    const lines = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 3);
    assert.deepEqual(lines.map((l) => [l.via, l.test, l.v]), Array(3).fill(['shell', true, lines[2].v]));
    assert.match(lines[0].sid, /\w{6,}/);
    assert.equal(new Set(lines.map((l) => l.sid)).size, 1);
  });

  test('a screenshot: its file and path, and the picture itself only with --json, as without a helper', async () => {
    const h = home();
    const plain = home();
    const program = `open('${base}/'); shot()`;
    for (const more of [[], ['--json']]) {
      const [a, b] = await Promise.all([go(h, program, {}, ...more), go(plain, program, { env: { AGENTSURF_STAY_OPEN: '0' } }, ...more)]);
      assert.equal(a.code, 0, a.out);
      const path = new RegExp(`${h}/downloads/[^\\s"]+\\.(?:png|jpe?g|webp)`).exec(a.out)?.[0];
      assert.ok(path && existsSync(path), a.out);
      assert.equal(a.err, b.err);
      if (more.length) assert.equal(JSON.parse(a.out).images?.length, JSON.parse(b.out).images?.length);
    }
  });

  test('a helper killed between calls, and one killed during a call', async () => {
    const h = home();
    await go(h, `open('${base}/'); click('Add'); click('Add')`);
    const one = (await only(h)).pid;
    process.kill(one, 'SIGKILL');
    const r = await go(h, "click('Add')");
    assert.match(r.out, /reset[\s\S]*count 1/, 'as without a helper: the page is opened again');
    assert.equal(r.code, 0);
    const two = (await only(h)).pid;
    assert.notEqual(two, one);
    // only looks: the call is run again, here
    const look = start(h, ['run', '-s', 's', `open('${base}/slow'); find('count')`]);
    const looked = finish(look);
    await until('the call runs', async () => (await status(h))[0]?.calls >= 2);
    process.kill(two, 'SIGKILL');
    const l = await looked;
    assert.equal(l.code, 0, l.out + l.err);
    assert.match(l.out, /count 0/);
    assert.ok(l.ms < 14_000, `not held up by the dead run's lease (${l.ms} ms)`);
    // it may have changed something: said, and not repeated
    await go(h, 'view()');
    const three = (await only(h)).pid;
    const act = finish(start(h, ['run', '-s', 's', `click('Add'); open('${base}/slow')`]));
    await until('the call runs', async () => (await status(h))[0]?.calls >= 2);
    process.kill(three, 'SIGKILL');
    const x = await act;
    assert.equal(x.code, 1);
    assert.match(x.out, /helper stopped during this call[\s\S]*may or may not have run/);
    assert.equal((await go(h, 'view()')).code, 0);
  });

  test('a stuck helper is replaced', { skip: process.platform !== 'linux' && 'reads /proc' }, async () => {
    const h = home();
    await go(h, `open('${base}/')`);
    const { pid } = await only(h);
    process.kill(pid, 'SIGSTOP');
    const r = await go(h, "find('count')");
    assert.equal(r.code, 0);
    assert.match(r.out, /count 0/);
    assert.ok(!alive(pid));
    assert.notEqual((await only(h)).pid, pid);
  });

  test('another version starts its own helper and ends the old one', async () => {
    const h = home();
    await go(h, `open('${base}/'); click('Add'); click('Add')`);
    const { pid } = await only(h);
    const other = join(dir, 'other');
    cpSync(join(root, 'src'), join(other, 'src'), { recursive: true });
    cpSync(join(root, 'package.json'), join(other, 'package.json'));
    symlinkSync(join(root, 'node_modules'), join(other, 'node_modules'));
    const r = await go(h, "click('Add')", { script: join(other, 'src', 'cli.ts') });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /count 1/);
    await until('the old one ends', () => !alive(pid));
    assert.notEqual((await only(h)).pid, pid);
  });

  test("Ctrl-C stops the call's program, not the helper", async () => {
    const h = home();
    await go(h, `open('${base}/'); click('Add')`);
    const { pid } = await only(h);
    const c = start(h, ['run', '-s', 's', "js('new Promise((r) => setTimeout(r, 8000))'); click('Add')"]);
    const done = finish(c);
    await until('the call runs', async () => (await status(h))[0].calls >= 2);
    c.kill('SIGINT');
    const r = await done;
    assert.equal(r.signal, 'SIGINT');
    const next = await go(h, "find('count')");
    assert.match(next.out, /count 1/);
    assert.ok(next.ms < 15_000, String(next.ms));
    assert.equal((await only(h)).pid, pid);
  });

  test('it ends by itself when idle, with its browser, and leaves nothing behind', { skip: process.platform !== 'linux' && 'reads /proc' }, async () => {
    const h = home();
    const o = { env: { AGENTSURF_STAY_OPEN_IDLE: '3', TMPDIR: h } };
    await go(h, `open('${base}/'); click('Add'); click('Add')`, o);
    const { pid } = await only(h);
    const all = [pid, ...kids(pid)];
    assert.ok(all.length > 1, 'it has a browser');
    await until('everything has ended', () => !all.some(alive));
    assert.deepEqual(readdirSync(join(h, 'run')).sort(), ['lock', 'token']);
    assert.deepEqual(readdirSync(h).filter((x) => x.startsWith('agentsurf-chrome-')), []);
    assert.match((await go(h, "click('Add')", o)).out, /reset[\s\S]*count 1/);
  });

  test('beyond its limit of pages the oldest one is closed, and opens again as without a helper', async () => {
    const h = home();
    const o = { env: { AGENTSURF_STAY_OPEN_PAGES: '1' } };
    assert.match((await run(h, ['run', '-s', 'old', `open('${base}/'); click('Add'); click('Add')`], o)).out, /count 2/);
    assert.match((await run(h, ['run', '-s', 'new', `open('${base}/'); click('Add')`], o)).out, /count 1/);
    await until('the old page is closed', async () => (await status(h, o))[0].pages.join() === 'new');
    assert.match((await run(h, ['run', '-s', 'new', "click('Add')"], o)).out, /count 2/);
    assert.match((await run(h, ['run', '-s', 'old', "click('Add')"], o)).out, /reset[\s\S]*count 1/);
  });
});
