// An agent's page is read once its text stands still, though ads and trackers on other hosts never stop asking
// (SettleOptions.textMs). What the site itself still has under way is waited for.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';

const html = (body: string) => `<!doctype html><title>t</title><main><h1>Scores</h1><p>${'A line about the games of the day. '.repeat(12)}</p><p id=o></p></main>${body}`;

describe('settling on the text', () => {
  let srv: Server;
  let own = '';
  let other = '';
  let rt: Awaited<ReturnType<typeof createAgentsurf>>;
  before(async () => {
    srv = createServer((q, s) => {
      s.setHeader('access-control-allow-origin', '*');
      const p = q.url!.split('?')[0];
      if (p === '/ad') return void setTimeout(() => s.end('1'), 150);
      if (p === '/score') return void setTimeout(() => s.end('Final 126 to 105'), 1800);
      s.setHeader('content-type', 'text/html');
      // an ad exchange: always one request open, and an attribute that keeps changing
      const ads = `<script>let n=0;const ad=()=>{document.body.dataset.n=++n;fetch('${other}/ad?'+n).finally(()=>setTimeout(ad,20))};ad();ad()</script>`;
      const score = (host: string) => `<script>fetch('${host}/score').then(r=>r.text()).then(t=>{o.textContent=t})</script>`;
      s.end(html(ads + (p === '/own' ? score('') : p === '/api' ? score(other) : '')));
    });
    await new Promise<void>((r) => srv.listen(0, '0.0.0.0', r));
    const port = (srv.address() as AddressInfo).port;
    own = `http://127.0.0.1:${port}`;
    other = `http://localhost:${port}`;
    rt = await createAgentsurf({ store: 'memory:', atlas: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1' } });
    await rt.run('warm', `engine('chrome'); open('${own}/')`);
  });
  after(async () => {
    await rt.close();
    srv.close();
  });
  const open = async (s: string, path: string) => {
    const t0 = Date.now();
    const r = await rt.run(s, `engine('chrome'); open('${own}${path}')`, { interactive: true });
    return { text: r.text, ms: Date.now() - t0 };
  };

  it('ads that never stop do not hold the page', async () => {
    const r = await open('a', '/ads');
    assert.match(r.text, /games of the day/);
    assert.ok(r.ms < 2600, `took ${r.ms} ms`);
  });
  it("the site's own slow answer is waited for", async () => {
    assert.match((await open('b', '/own')).text, /Final 126 to 105/);
  });
  it('so is an answer from another host that was asked for with the page', async () => {
    assert.match((await open('c', '/api')).text, /Final 126 to 105/);
  });
});
