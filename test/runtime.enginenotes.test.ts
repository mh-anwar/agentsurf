// The agent is told when its session's page changed engine or lost its state behind its back: a browser crash (the
// page is opened again, in-page state reset) and a session pinned to ghost or lightpanda that a step had to move to
// chrome (an in-page #link, which only chrome's element search finds). Real engines; skipped without Chromium.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';
import type { RuntimeImpl } from '../src/runtime.ts';
import { findBrowser } from '../src/engines/chrome/index.ts';
import { findLightpanda } from '../src/engines/lightpanda/binary.ts';

const LP_FALLBACK = join(homedir(), '.cache', 'agentsurf-lightpanda', '1.0.7', 'lightpanda-x86_64-linux');
const LP = findLightpanda(process.env)?.path ?? (existsSync(LP_FALLBACK) ? LP_FALLBACK : undefined);

const PAGE = `<!doctype html><html><head><title>Doc</title><script>window.n = 0</script></head><body><main><h1>Doc</h1>
<nav><a href="#part2">Part two</a></nav><p>${'Some words about the document. '.repeat(20)}</p>
<h2 id="part2">The second part</h2><p>${'More words. '.repeat(20)}</p>
<button onclick="document.getElementById('out').textContent = 'clicked ' + (++window.n)">Count</button><div id="out"></div></main></body></html>`;

describe('engine notes', { skip: findBrowser() ? false : 'no Chromium' }, () => {
  let srv: Server;
  let base = '';
  let home = '';
  let rt: RuntimeImpl;

  before(async () => {
    srv = createServer((_, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(PAGE)).listen(0, '127.0.0.1');
    await new Promise((r) => srv.once('listening', r));
    base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    home = mkdtempSync(join(tmpdir(), 'aw-engine-notes-'));
    rt = await createAgentsurf({
      requireSandbox: true,
      store: 'memory:',
      atlas: false,
      env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0', AGENTSURF_SETTLE: 'test', AGENTSURF_HOME: home, ...(LP ? { AGENTSURF_LIGHTPANDA: LP } : {}) },
    });
  });
  after(async () => {
    await rt?.close();
    srv?.close();
    if (home) rmSync(home, { recursive: true, force: true });
  });

  it('a browser crash: the next step says in-page state was reset', async () => {
    const s = 'crash';
    let r = await rt.run(s, `engine('chrome'); open('${base}/doc'); click('Count')`);
    assert.match(r.text, /clicked 1/);
    // kill this process's browser
    const kids = execFileSync('ps', ['-o', 'pid=,comm=', '--ppid', String(process.pid)]).toString().trim().split('\n').map((l) => l.trim().split(/\s+/));
    const chrome = kids.filter(([, comm]) => /chrom/i.test(comm ?? ''));
    assert.ok(chrome.length, `a browser child process: ${JSON.stringify(kids)}`);
    for (const [pid] of chrome) process.kill(Number(pid), 'SIGKILL');
    const eng = rt.deps.engines.chrome!;
    for (let i = 0; i < 250 && eng.live?.(s); i++) await new Promise((res) => setTimeout(res, 20));
    assert.equal(eng.live?.(s), false, 'the engine noticed');
    r = await rt.run(s, `click('Count')`);
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /in-page state was reset/);
  });

  for (const pin of ['ghost', 'lightpanda'] as const) {
    it(`engine('${pin}'): an in-page #link click that moves the page to chrome says so`, { skip: pin === 'lightpanda' && !LP ? 'lightpanda is not installed' : false }, async () => {
      const s = `pin-${pin}`;
      let r = await rt.run(s, `engine('${pin}'); open('${base}/doc')`);
      assert.equal(r.stats.tier, pin, r.text);
      r = await rt.run(s, `click('Part two')`);
      assert.equal(r.ok, true, r.text);
      if (r.stats.tier !== pin) assert.match(r.text, new RegExp(`re-opened in ${r.stats.tier}.*engine\\('${pin}'\\)`), r.text);
      // the pin holds for the next open
      r = await rt.run(s, `open('${base}/doc')`);
      assert.equal(r.stats.tier, pin, r.text);
    });
  }
});
