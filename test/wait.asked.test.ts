// wait('text', timeout=N) waits as long as it was asked to, past the time one engine call gets by default, up to what a
// call can take before an MCP client gives up on it (CALL_MS); and what it advises when it runs out is something that works.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf, type Runtime } from '../src/index.ts';
import { CALL_MS } from '../src/runtime.ts';
import { AwError } from '../src/types.ts';
import { findBrowser } from '../src/engines/chrome/index.ts';

const html = (body: string) => `<!doctype html><title>t</title><main><h1>Report</h1><p>${'A line about the report of this shop. '.repeat(10)}</p><p id=o>Being built</p>${body}</main>`;

describe('wait() as long as asked', { concurrency: 8, skip: !findBrowser() && 'no Chromium' }, () => {
  let srv: Server;
  let url = '';
  let rt: Runtime;
  let short: Runtime; // a run limit of 9 s: a call of 6
  let built = 0;
  before(async () => {
    srv = createServer((q, s) => {
      const u = new URL(q.url!, 'http://x');
      s.setHeader('content-type', 'text/html');
      if (u.pathname === '/plain') return void s.end(html(Date.now() - (built ||= Date.now()) > 8000 ? '<p>Report ready</p>' : ''));
      if (u.pathname === '/loading') return void s.end(html(`<p>Loading results...</p><script>setInterval(()=>{o.textContent='row '+Math.random().toString(36)},400)</script>`));
      s.end(html(`<script>setTimeout(()=>{o.textContent='Report ready'},${Number(u.searchParams.get('ms') ?? 0)})</script>`));
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const o = { store: 'memory:', cache: false, atlas: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1' } };
    [rt, short] = await Promise.all([createAgentsurf(o), createAgentsurf({ ...o, runTimeoutMs: 9000 })]);
    await Promise.all([rt, short].map((r) => r.run('warm', `engine('chrome'); open('${url}/')`)));
  });
  after(async () => {
    await Promise.all([rt.close(), short.close()]);
    srv.closeAllConnections();
    srv.close();
  });
  const go = async (s: string, program: string, on = rt) => {
    const t0 = Date.now();
    const r = await on.run(s, program, { interactive: true });
    return { ok: r.ok, text: r.text, ms: Date.now() - t0 };
  };
  /** the step a reply advises, as it stands there */
  const advised = (text: string) => /wait\('[^']*'(?:, timeout=\d+)?\)(?= (?:again|waits))/.exec(text.split('\n').slice(1).join('\n'))?.[0];

  it('timeout=40: text that comes after 25 s is waited for', async () => {
    await go('a', `engine('chrome'); open('${url}/?ms=25000')`);
    const r = await go('a', "wait('Report ready', timeout=40); find('Report ready')");
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /1 match/);
    assert.ok(r.ms > 15_000 && r.ms < CALL_MS + 5000, `took ${r.ms} ms`);
  });

  it('timeout=10: gives up after 10 s, and the wait it advises then finds the text', async () => {
    await go('b', `engine('chrome'); open('${url}/?ms=25000')`);
    const r = await go('b', "wait('Report ready', timeout=10)");
    assert.equal(r.ok, false);
    assert.ok(r.ms >= 9900 && r.ms < 20_000, `took ${r.ms} ms`);
    const next = advised(r.text);
    assert.equal(next, "wait('Report ready', timeout=45)", r.text);
    const then = await go('b', next!);
    assert.equal(then.ok, true, then.text);
  });

  it('asked for more than a call can take: answers in time and says to run it again, which goes on on the same page', async () => {
    await go('c', `engine('chrome'); open('${url}/?ms=9000')`, short);
    const r = await go('c', "wait('Report ready', timeout=40); find('Report')", short);
    assert.equal(r.ok, false);
    assert.ok(r.ms < 9000, `took ${r.ms} ms`);
    assert.match(r.text, /stopped after \d+ s \(limit 6 s a call\): run wait\('Report ready', timeout=40\) again/);
    const then = await go('c', "wait('Report ready', timeout=40)", short);
    assert.equal(then.ok, true, then.text);
  });

  it('a wait without timeout= that runs out on a page still loading says so, and how to go on', async () => {
    await go('d', `engine('chrome'); open('${url}/loading')`);
    const r = await go('d', "wait('Total')");
    // (a machine that is slow enough may see the page at rest first: that has its own answer)
    if (!/nothing more is on its way/.test(r.text)) assert.match(r.text, /still loading after \d+ s \(limit 20 s\): run wait\('Total'\) again, or wait\('Total', timeout=45\)/);
    assert.doesNotMatch(r.text.split('\n')[0], /^ok/);
  });

  it('a page opened without its scripts: they are run for the wait; one that has none is fetched until the time is up', async () => {
    const s = await go('e', `open('${url}/?ms=6000'); wait('Report ready', timeout=25)`);
    assert.equal(s.ok, true, s.text);
    const p = await go('f', `open('${url}/plain'); wait('Report ready', timeout=25)`);
    assert.equal(p.ok, true, p.text);
  });

  it('a plain pause cut by the limit of a call says what is left of it', async () => {
    const r = await go('g', `engine('chrome'); open('${url}/'); wait(timeout=60)`, short);
    assert.match(r.text, /paused \d+ s of 60 \(limit 6 s a call\): run wait\(timeout=\d+\) for the rest/);
    assert.ok(r.ms < 12_000, `took ${r.ms} ms`);
  });
});

it('the limit of a call is below the 60 s after which common MCP clients drop it', () => assert.ok(CALL_MS + 5000 < 60_000));

it('open gives loopback the remaining call time and respects explicit navigation limits', async t => {
  const rt = await createAgentsurf({ store: 'memory:', env: { AGENTSURF_ALLOW_PRIVATE: '1' } });
  t.after(() => rt.close());
  const budgets: number[] = [];
  rt.deps.engines.wire!.open = async ctx => {
    budgets.push(ctx.timeoutMs);
    throw new AwError('timeout', 'fixture timed out');
  };
  const go = (host: string, navigationTimeoutMs?: number) =>
    rt.run('local', `open('http://${host}/')`, { interactive: true, navigationTimeoutMs });
  assert.match((await go('127.0.0.1')).text, /local server/);
  assert.ok(budgets[0] > 25000 && budgets[0] <= CALL_MS);
  await go('localhost', 1234);
  await go('localhost.example.org');
  assert.deepEqual(budgets.slice(1), [1234, 20000]);
});
