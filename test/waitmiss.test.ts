// wait('text') for words that never come: an agent's wait ends once nothing more is on its way, and goes on while
// something is (docs/research/TOOLTIME.md). A timeout= is waited out, and a test step's wait is as it was.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf, type Runtime } from '../src/index.ts';

const html = (body: string) => `<!doctype html><title>t</title><main><h1>Orders</h1><p>${'A line about the orders of this shop. '.repeat(10)}</p><p id=o></p>${body}</main>`;
const later = (ms: number, text: string) => `<script>setTimeout(()=>{o.textContent=${JSON.stringify(text)}},${ms})</script>`;

describe("an agent's wait('text')", { concurrency: 4 }, () => {
  let srv: Server;
  let url = '';
  let polls = 0;
  let rt: Runtime;
  const pages: Record<string, string> = {
    '/still': '<script>1</script>',
    // a beacon that hangs, a poll of the site's own, a clock: nothing of it is news
    '/chatter': `<p id=c></p><script>fetch('/hang').catch(()=>{});setInterval(()=>{fetch('/ping?'+Date.now());c.textContent='at '+Date.now()},300)</script>`,
    '/answer': `<button id=b>Go</button><script>b.onclick=()=>fetch('/slow').then(r=>r.text()).then(t=>{o.textContent=t})</script>`,
    '/says': `<p id=w>Loading results...</p>${later(6000, 'Total 42 EUR')}`,
    '/socket': `<script>const w=new WebSocket('ws://'+location.host+'/quotes');w.onopen=()=>w.send('ask');w.onmessage=(e)=>{o.textContent=e.data}</script>`,
    '/changed': `<button id=b>Go</button><script>b.onclick=()=>setTimeout(()=>{o.textContent='Out of stock'},900)</script>`,
  };
  before(async () => {
    const { createHash } = await import('node:crypto');
    srv = createServer((q, s) => {
      const p = q.url!.split('?')[0];
      if (p === '/hang') return;
      if (p === '/ping') return void s.end('ok');
      if (p === '/slow') return void setTimeout(() => s.end('Total 42 EUR'), 5000);
      s.setHeader('content-type', 'text/html');
      if (p === '/static') return void (polls++, s.end(html('')));
      if (p === '/build') return void s.end(html(`<p>${++polls > 4 ? 'Finished' : 'Build in progress'}</p>`));
      s.end(html(pages[p] ?? ''));
    });
    srv.on('upgrade', (q, sock) => {
      const key = createHash('sha1').update(q.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      sock.on('error', () => {});
      sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
      const text = Buffer.from('Total 42 EUR');
      sock.once('data', () => setTimeout(() => sock.write(Buffer.concat([Buffer.from([0x81, text.length]), text])), 5000));
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    rt = await createAgentsurf({ store: 'memory:', cache: false, atlas: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1' } });
    await rt.run('warm', `engine('chrome'); open('${url}/still')`);
  });
  after(async () => {
    await rt.close();
    srv.closeAllConnections();
    srv.close();
  });
  const go = async (path: string, steps: string, o = { interactive: true }) => {
    const s = path + steps;
    await rt.run(s, `engine('chrome'); open('${url}${path}')`, o);
    const t0 = Date.now();
    const r = await rt.run(s, steps, o);
    return { text: r.text, ms: Date.now() - t0 };
  };

  it('ends soon on a page at rest and says what is there', async () => {
    const r = await go('/still', "wait('Results')");
    assert.match(r.text, /"Results" did not appear, and nothing more is on its way\. The page shows .*Orders/);
    assert.ok(r.ms < 3200, `took ${r.ms} ms`);
  });
  it('several texts, a text to go away and an address are given up the same way', async () => {
    for (const w of ["wait('Results', or='Nothing found')", "wait(gone='Orders')", "wait(url='/done')"]) {
      const r = await go('/still', w);
      assert.match(r.text, /nothing more is on its way/);
      assert.ok(r.ms < 3200, `${w} took ${r.ms} ms`);
    }
  });
  it('a page that never rests, but writes no new word, does not hold it to the end', async () => {
    const r = await go('/chatter', "wait('Results')");
    assert.match(r.text, /did not appear/);
    assert.ok(r.ms < 14_000, `took ${r.ms} ms`); // (the beacon is given 12 s to be the answer)
  });
  it('a slow answer is waited for: a request, a socket, a page that says it is loading', async () => {
    assert.match((await go('/answer', "click('Go'); wait('Total'); find('Total')")).text, /Total 42 EUR/);
    assert.match((await go('/socket', "wait('Total'); find('Total')")).text, /Total 42 EUR/);
    assert.match((await go('/says', "wait('Total'); find('Total')")).text, /Total 42 EUR/);
  });
  it('timeout= is waited out, and so is the wait of a test step', async () => {
    assert.ok((await go('/still', "wait('Results', timeout=4)")).ms >= 3900);
    assert.ok((await go('/still', "wait('Results', timeout=4)", { interactive: false })).ms >= 3900);
  });
  it('the looks after a missed wait see what the page has become', async () => {
    assert.match((await go('/changed', "click('Go'); wait('In stock'); find('stock')")).text, /Out of stock/);
  });
  it('without scripts: a page that stays the same is not fetched six times, one that says it is at work is', async () => {
    polls = 0;
    const t0 = Date.now();
    assert.match((await rt.run('st', `open('${url}/static'); wait('Results')`, { interactive: true })).text, /did not appear after reloading the page 2 times/);
    assert.ok(Date.now() - t0 < 3000);
    polls = 0;
    assert.match((await rt.run('bu', `open('${url}/build'); wait('Finished'); find('Finished')`, { interactive: true })).text, /1 match/);
  });
});
