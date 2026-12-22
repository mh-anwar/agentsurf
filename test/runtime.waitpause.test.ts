// An agent's plain pause, wait(3): in Chrome it ends once the page is quiet, never while an answer is still to come.
// A page without scripts is fetched again after it (a status page changes only that way).

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';

const html = (body: string) => `<!doctype html><title>t</title><main><h1>Orders</h1><p>${'A line about the orders of this shop. '.repeat(10)}</p>${body}</main>`;

describe("an agent's wait(n)", () => {
  let srv: Server;
  let url = '';
  let polls = 0;
  let rt: Awaited<ReturnType<typeof createAgentsurf>>;
  before(async () => {
    srv = createServer((q, s) => {
      s.setHeader('content-type', 'text/html');
      if (q.url === '/slow-answer') return void setTimeout(() => s.end('Total 42 EUR'), 3500);
      if (q.url === '/status') return void s.end(html(`<p>${++polls > 1 ? 'Finished' : 'Processing'}</p>`));
      if (q.url === '/slow') return void s.end(html(`<p id=o></p><script>fetch('/slow-answer').then(r=>r.text()).then(t=>{o.textContent=t})</script>`));
      s.end(html('<script>1</script>'));
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    rt = await createAgentsurf({ store: 'memory:', atlas: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1' } });
  });
  after(async () => {
    await rt.close();
    srv.close();
  });
  const timed = async (s: string, p: string) => {
    const t0 = Date.now();
    const r = await rt.run(s, p, { interactive: true });
    return { r, ms: Date.now() - t0 };
  };

  it('ends early on a quiet page; timeout= is waited out', async () => {
    await timed('q', `engine('chrome'); open('${url}/quiet')`);
    const short = await timed('q', 'wait(5)');
    assert.equal(short.r.ok, true, short.r.text);
    assert.ok(short.ms >= 900 && short.ms < 3500, `took ${short.ms} ms`);
    assert.ok((await timed('q', 'wait(timeout=3)')).ms >= 2900);
  });

  it('goes on while a request is unanswered, also one older than 2 s', async () => {
    const { r } = await timed('s', `engine('chrome'); open('${url}/slow'); wait(8); find('Total')`);
    assert.match(r.text, /Total 42 EUR/);
  });

  it('a page without scripts is fetched again', async () => {
    const { r } = await timed('p', `open('${url}/status'); wait(1); find('Finished')`);
    assert.match(r.text, /Finished/);
    assert.equal(polls, 2);
  });
});
