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
  let loads = 0;
  let rt: Awaited<ReturnType<typeof createAgentsurf>>;
  before(async () => {
    srv = createServer((q, s) => {
      s.setHeader('content-type', 'text/html');
      if (q.url === '/slow-answer') return void setTimeout(() => s.end('Total 42 EUR'), 3500);
      if (q.url === '/never') return; // a tracker that never answers
      if (q.url === '/tracked') return void s.end(html(`<script>setTimeout(()=>fetch('http://localhost:'+location.port+'/never').catch(()=>{}),300)</script>`));
      if (q.url?.startsWith('/map')) {
        loads++;
        return void s.end(html(`<script>setTimeout(()=>history.replaceState(0,'','/map/@43.6,-79.3'),900)</script>`));
      }
      // a route change with no new document, a worker from a blob, and an attribute that never stops changing
      if (q.url === '/app') return void s.end(html(`<script>new Worker(URL.createObjectURL(new Blob(['setInterval(()=>{},1000)'])));setInterval(()=>{document.body.dataset.n=Date.now()},50);setTimeout(()=>navigation.navigate('#x'),200)</script>`));
      if (q.url === '/filter') return void s.end(html(`<input aria-label=Filter><p id=o>all rows</p><script>let t;document.querySelector('input').oninput=(e)=>{clearTimeout(t);t=setTimeout(()=>{o.textContent='rows with '+e.target.value},700)}</script>`));
      if (q.url === '/timers') return void s.end(html(`<p id=o></p><p id=n></p><script>setTimeout(()=>{o.textContent='after three seconds'},3000);setTimeout(()=>fetch('/soon').then(r=>r.text()).then(t=>{n.textContent=t}),1000)</script>`));
      if (q.url === '/soon') return void setTimeout(() => s.end('Total 7 EUR'), 600);
      if (q.url === '/computes') return void s.end(html(`<p id=o></p><script>let i=0;const step=()=>{const t=performance.now();while(performance.now()-t<400);if(++i<6)setTimeout(step,5);else o.textContent='computed 42'};setTimeout(step,700)</script>`));
      // the answer comes when the text has stood still for long, and is drawn a moment after it
      if (q.url === '/drawn') return void s.end(html(`<p id=o></p><script>setInterval(()=>{document.body.dataset.n=Date.now()},50);fetch('/slow-answer').then(r=>r.text()).then(t=>setTimeout(()=>{o.textContent=t},150))</script>`));
      if (q.url === '/ticks') return void s.end(html(`<p id=o>none yet</p><script>setTimeout(()=>{o.textContent='late line'},700)</script>`));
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
    assert.ok(short.ms >= 300 && short.ms < 3500, `took ${short.ms} ms`); // a second of quiet, part of it had while it opened
    assert.ok((await timed('q', 'wait(timeout=3)')).ms >= 2900);
  });

  it('goes on while a request is unanswered, also one older than 2 s', async () => {
    const { r } = await timed('s', `engine('chrome'); open('${url}/slow'); wait(8); find('Total')`);
    assert.match(r.text, /Total 42 EUR/);
  });

  it('counts the quiet the page has had already', async () => {
    await timed('c', `engine('chrome'); open('${url}/quiet')`);
    await new Promise((r) => setTimeout(r, 1200));
    const again = await timed('c', 'wait(5)');
    assert.ok(again.ms < 900, `took ${again.ms} ms`);
  });

  it('but not the quiet from before the last action', async () => {
    await timed('f', `engine('chrome'); open('${url}/filter')`);
    await new Promise((r) => setTimeout(r, 1200));
    const { r } = await timed('f', `fill('Filter', 'whisper'); wait(3); find('rows with')`);
    assert.match(r.text, /rows with whisper/);
  });

  it('a request to another host that never answers does not hold it to the end', async () => {
    await timed('t', `engine('chrome'); open('${url}/tracked')`);
    const { ms } = await timed('t', 'wait(6)');
    assert.ok(ms < 3500, `took ${ms} ms`);
  });

  it('an app with workers and a restless attribute is at rest when its text is', async () => {
    const { ms } = await timed('w', `engine('chrome'); open('${url}/app'); wait(8)`);
    assert.ok(ms < 5000, `took ${ms} ms`);
  });

  it('a page that is still computing is not at rest', async () => {
    const { r } = await timed('b', `engine('chrome'); open('${url}/computes'); wait(8); find('computed 42')`);
    assert.match(r.text, /1 match/);
  });

  it('shows what came during it, and what a look-up script sees is on the page find() reads', async () => {
    const { r } = await timed('l', `engine('chrome'); open('${url}/ticks'); wait(3); js('document.querySelector("#o").textContent'); find('late line')`);
    assert.match(r.text, /1 match/);
  });

  it('a page that rewrote its own address meanwhile is still the page that was opened', async () => {
    const first = await timed('m', `engine('chrome'); open('${url}/map/search'); wait(3); js('location.href')`);
    assert.match(first.r.text, /@43\.6/);
    const again = await timed('m', `open('${url}/map/search'); js('location.href')`);
    assert.match(again.r.text, /already on/);
    assert.equal(loads, 1);
  });

  it('in the script engine the page lives through it at once, its requests in real time', async () => {
    await timed('g', `engine('ghost'); open('${url}/quiet')`);
    const { r, ms } = await timed('g', `open('${url}/timers'); wait(6); find('three seconds'); find('Total')`);
    assert.match(r.text, /after three seconds/);
    assert.match(r.text, /Total 7 EUR/);
    assert.ok(ms < 4500, `took ${ms} ms`);
  });

  it('an answer that has just come is given the time to be drawn', async () => {
    const { r } = await timed('d', `engine('chrome'); open('${url}/drawn'); wait(8); find('Total')`);
    assert.match(r.text, /1 match[\s\S]*Total 42 EUR/);
  });

  it('a page without scripts is fetched again', async () => {
    const { r } = await timed('p', `open('${url}/status'); wait(1); find('Finished')`);
    assert.match(r.text, /Finished/);
    assert.equal(polls, 2);
  });
});
