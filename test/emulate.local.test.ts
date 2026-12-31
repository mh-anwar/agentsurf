// A file: page is served by the CLI process that opened it. Each invocation below is a new
// process using the same file-backed session, with the persistent browser helper switched off.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { findBrowser } from '../src/engines/chrome/launch.ts';
import { serve } from './ghost.helpers.ts';

const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');
const execute = promisify(execFile);
const chrome = { skip: !findBrowser() || /^(1|yes|on|true)$/i.test(process.env.AGENTSURF_NO_BROWSER ?? '') ||
  /^(0|off)$/i.test(process.env.AGENTSURF_CHROME_ENGINE ?? '') };

function workspace(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'aw-emulate-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTSURF_') || k === 'AGENTSURF_CHROME'));
  Object.assign(env, {
    AGENTSURF_HOME: join(cwd, 'state'), AGENTSURF_STORE: 'file:' + join(cwd, 'store'), AGENTSURF_STAY_OPEN: '0',
    AGENTSURF_USAGE_TEST: '1', AGENTSURF_USAGE_LOG: '', DO_NOT_TRACK: '1',
  });
  writeFileSync(join(cwd, 'first.html'), '<h1>First page</h1>');
  writeFileSync(join(cwd, 'next.html'), `<h1>Next page</h1><p></p>
    <script>document.querySelector('p').textContent = innerWidth + 'x' + innerHeight</script>`);
  const run = async (source: string, expectOk = true) => {
    const { stdout } = await execute(process.execPath, [cli, 'run', '-s', 'test', '--json', source], { cwd, env, timeout: 45_000 }).catch(error => {
      if (expectOk || error.code !== 1) throw error;
      return error;
    });
    const result = JSON.parse(stdout);
    assert.equal(result.ok, expectOk, result.text);
    return result;
  };
  return Object.assign(run, { cwd });
}

for (const tier of ['wire', 'chrome']) {
  test(`expired ${tier} files reject retries but keep the snapshot and allow a fresh open`, tier === 'chrome' ? chrome : {}, async t => {
    const run = workspace(t);
    const first = await run((tier === 'chrome' ? "engine('chrome'); " : '') + "open('file:./first.html')");
    assert.equal(first.stats.tier, tier);
    const retries = ['reload()', "press('Escape')"];
    if (tier === 'wire') retries.push("view(); js('document.title')", 'scroll(dy=100)', 'wait(ms=1)');
    for (const step of retries) {
      const failed = await run(step, false);
      assert.equal(failed.stats.fetches, 0);
      assert.match(failed.text, /local file.*expired/i);
      assert.ok(failed.text.includes("open('file:./page.html')"));
      const response = JSON.stringify(failed);
      assert.doesNotMatch(response, /127\.0\.0\.1|ECONNREFUSED|ERR_CONNECTION_REFUSED/);
      assert.ok(!response.includes(new URL(first.stats.url).pathname));
    }
    const saved = await run("expect('First page')");
    assert.equal(saved.stats.fetches, 0);
    const fresh = await run("open('file:./first.html'); reload(); expect('First page')");
    assert.equal(fresh.stats.fetches, 2);
    if (tier === 'chrome') {
      const switched = await run("engine('wire'); open('file:./first.html'); expect('First page')");
      assert.equal(switched.stats.tier, 'wire');
      assert.equal(switched.stats.fetches, 1);
    }
  });

  test(`emulate before open skips a previous process's ${tier} file page`, chrome, async t => {
    const run = workspace(t);
    const first = await run((tier === 'chrome' ? "engine('chrome'); " : '') + "open('file:./first.html')");
    assert.equal(first.stats.tier, tier);
    const next = await run("emulate(390,844); open('file:./next.html'); expect('390x844')");
    assert.equal(next.stats.tier, 'chrome');
    assert.equal(next.stats.fetches, 1);
    assert.match(next.stats.url, /\/next\.html$/);
    assert.doesNotMatch(next.text, /open a page to use it/);
  });
}

test('an explicit relative HTML path reopens the edited file in a later process', async t => {
  const run = workspace(t);
  await run("open('./first.html'); expect('First page')");
  writeFileSync(join(run.cwd, 'first.html'), '<h1>Updated page</h1>');
  const reopened = await run("open('./first.html'); expect('Updated page')");
  assert.equal(reopened.stats.fetches, 1);
  assert.doesNotMatch(reopened.text, /already on this page/);
  writeFileSync(join(run.cwd, '.private.html'), '<h1>Hidden item</h1>');
  const denied = await run("open('./.private.html')", false);
  assert.match(denied.text, /outside the folders/);
  assert.doesNotMatch(denied.text, /Hidden item/);
});

test('expired file links, addresses and history never retry the old server', async t => {
  const run = workspace(t);
  writeFileSync(join(run.cwd, 'first.html'), '<h1>First page</h1><a href="second.html">Second</a>');
  writeFileSync(join(run.cwd, 'second.html'), '<h1>Another page</h1>');
  const first = await run("open('file:./first.html'); click('Second'); back(); forward(); back()");
  assert.equal(first.stats.tier, 'wire');
  const expired = async (step: string) => {
    const failed = await run(step, false);
    assert.equal(failed.stats.fetches, 0);
    assert.match(failed.text, /local file.*expired/i);
    assert.doesNotMatch(JSON.stringify(failed), /127\.0\.0\.1|ECONNREFUSED|ERR_CONNECTION_REFUSED/);
  };
  await expired(`open('${first.stats.url}')`);
  await expired(`open('${new URL('second.html', first.stats.url)}', reload=1)`);
  await expired("open('?refresh=1')");
  await expired("click('Second')");
  await expired('forward()');
  await run("expect('First page'); open('file:./second.html'); expect('Another page')");
  await expired(`open('${first.stats.url}', fresh=1)`);
  await expired('click(1)');
  await expired('back()');
  await run("expect('Another page')");
});

test('standalone emulation keeps the saved file snapshot readable without a new request', async t => {
  const run = workspace(t);
  await run("open('file:./first.html')");
  const result = await run("emulate(ua='ExampleAgent/2'); expect('First page')");
  assert.equal(result.stats.fetches, 0);
  assert.match(result.text, /open a page to use it/);
});

test('an active local Chrome page resizes in place and keeps its script state', chrome, async t => {
  const run = workspace(t);
  const result = await run(`engine('chrome'); open('file:./first.html'); js('window.saved = 42');
    emulate(390,844); js('window.saved + ":" + innerWidth + "x" + innerHeight')`);
  assert.match(result.text, /42:390x844/);
  assert.equal(result.stats.fetches, 1);
});

test('persisted HTTP pages still reopen for emulation, even when the URL resembles a file server', async t => {
  const run = workspace(t);
  const path = '/' + 'ab'.repeat(12) + '/first.html';
  const agents: string[] = [];
  const server = await serve({
    [path]: (req, res) => {
      agents.push(req.headers['user-agent'] ?? '');
      res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
      res.end(`<h1>Visit ${agents.length}</h1>`);
    },
  });
  t.after(server.close);
  await run(`open('${server.url}${path}'); expect('Visit 1')`);
  const result = await run("emulate(ua='ExampleAgent/2'); expect('Visit 2')");
  assert.equal(result.stats.fetches, 1);
  assert.equal(agents[1], 'ExampleAgent/2');
  await run("reload(); expect('Visit 3')");
});
