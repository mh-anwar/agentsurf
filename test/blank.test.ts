// open('about:blank'): an empty page for js() to draw on. Nothing is fetched for it, and what a script on it asks for
// goes past the guard like any page's requests.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf, type Runtime } from '../src/index.ts';
import { createGuard, defaultPolicy } from '../src/guard/index.ts';
import { findBrowser } from '../src/engines/chrome/launch.ts';

const DRAW = `js('document.body.innerHTML = "<h1>Drawn</h1>"; location.href')`;

describe("open('about:blank')", () => {
  let rt: Runtime;
  let refused: Server;
  let host: string;
  const heard: string[] = [];
  before(async () => {
    refused = createServer((q, s) => (heard.push(q.url!), s.end('secret')));
    refused.on('upgrade', (q, s) => (heard.push(q.url!), s.destroy()));
    await new Promise<void>((r) => refused.listen(0, '127.0.0.1', r));
    host = `127.0.0.1:${(refused.address() as AddressInfo).port}`;
    rt = await createAgentsurf({ store: 'memory:', env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '0', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0' } });
  });
  after(async () => {
    await rt?.close();
    refused?.close();
  });

  it('is an empty page, in any spelling, and in the script engine too', async () => {
    for (const p of ["open('about:blank')", "open(' About:Blank ')", "engine('ghost'); open('about:blank'); reload()"]) {
      const r = await rt.run('b' + p.length, `${p}; url()`);
      assert.equal(r.ok, true, r.text);
      assert.match(r.text, /^about:blank$/m);
    }
  });

  it('other addresses that are no web page are refused in words that help', async () => {
    for (const a of ['about:config', 'data:text/html,x']) {
      const r = await rt.run('o', `open('${a}')`);
      assert.equal(r.ok, false);
      assert.match(r.text, /not an address that can be opened[^]*about:blank/);
    }
  });

  it('only opening it is allowed: a page cannot send the agent there', async () => {
    const g = createGuard(defaultPolicy('local'));
    assert.equal((await g.checkUrl('about:blank', 'open')).ok, true);
    for (const [url, why] of [['about:blank', 'redirect'], ['about:blank', 'sub'], ['about:config', 'open']] as const) assert.equal((await g.checkUrl(url, why)).ok, false, `${url} ${why}`);
  });

  describe('in Chrome', { skip: findBrowser() ? false : 'no Chrome on this machine' }, () => {
    it('a script draws on it; opening it again gives an empty one', async () => {
      const r = await rt.run('c', `open('about:blank'); ${DRAW}; read()`);
      assert.equal(r.ok, true, r.text);
      assert.match(r.text, /# Drawn/);
      const again = await rt.run('c', "open('about:blank'); read()");
      assert.equal(again.ok, true, again.text);
      assert.doesNotMatch(again.text, /# Drawn/);
    });

    it('a script on it reaches no address the guard refuses', async () => {
      const code = `new Promise((done) => { const ws = new WebSocket("ws://${host}/socket"); ws.onerror = ws.onclose = () => fetch("http://${host}/fetch", { mode: "no-cors" }).then(() => done("reached"), () => done("refused")); })`;
      const r = await rt.run('g', `open('about:blank'); js('${code}')`);
      assert.match(r.text, /refused/, r.text);
      assert.deepEqual(heard, []);
    });
  });
});
