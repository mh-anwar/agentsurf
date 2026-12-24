// scroll(until='text'): four endings, each named.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { findBrowser } from '../src/engines/chrome/index.ts';
import { createAgentsurf } from '../src/index.ts';
import type { RuntimeImpl } from '../src/runtime.ts';

const feed = (last: number, delay: number) => `<!doctype html><title>Feed</title><main><h1>Feed</h1><ul id="l"></ul><p id="s">more below</p></main><script>
let n=0,busy=false;function more(){if(busy||n>=${last})return;busy=true;setTimeout(()=>{for(let i=0;i<20&&n<${last};i++){const li=document.createElement('li');li.textContent='Event '+(++n)+(n===97?' deploy failed':'');li.style.height='40px';l.append(li)}busy=false},n?${delay}:0)}
more();addEventListener('scroll',()=>{if(innerHeight+scrollY>=document.body.scrollHeight-60)more()})</script>`;

let srv: Server;
let rt: RuntimeImpl;
let base = '';
let n = 0;
before(async () => {
  const pages: Record<string, string> = { '/endless': feed(1e6, 10), '/short': feed(60, 10), '/slow': feed(1e6, 900) };
  srv = createServer((q, r) => void r.writeHead(pages[q.url!] ? 200 : 404, { 'content-type': 'text/html' }).end(pages[q.url!] ?? 'no')).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  rt = await createAgentsurf({ store: 'memory:', atlas: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_NO_SANDBOX: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0' } });
});
after(async () => {
  await rt?.close();
  srv?.close();
});
const run = (path: string, steps: string) => rt.run(`s${++n}`, `open('${base}${path}'); ${steps}`, { interactive: true, budget: 3000 });

describe('scroll(until=)', { skip: findBrowser() ? false : 'no Chromium' }, () => {
  it('scrolls until the text shows, says after how many, and prints that line, not the list', async () => {
    const r = await run('/endless', "scroll(until='deploy failed')");
    assert.ok(r.ok, r.text);
    assert.match(r.text, /'deploy failed' shows after [1-9] scrolls?/);
    assert.match(r.text, /Event 97 deploy failed/);
    assert.doesNotMatch(r.text, /Event 40\b/);
  });

  it('a slow list is waited for; steps after it run on the loaded page', async () => {
    const r = await run('/slow', "scroll(until='Event 55'); find('Event 41')");
    assert.ok(r.ok, r.text);
    assert.match(r.text, /shows after \d+ scrolls?[\s\S]*Event 41/);
  });

  it('says when the list ended, when the limit was reached and when the time was up, and stops there', async () => {
    const [ended, limit, time] = await Promise.all([run('/short', "scroll(until='Event 97'); find('x')"), run('/endless', "scroll(until='no such line', max=3)"), run('/endless', "scroll(until='no such line', max=200, timeout=2)")]);
    assert.match(ended.text, /'Event 97' did not show: the list ended after \d+ scrolls?, nothing more loads/);
    assert.match(ended.text, /not run: find\('x'\)/);
    assert.match(limit.text, /did not show in 3 scrolls \(the limit; max= up to 200\); the list was still growing\nscroll\(until='no such line'\) goes on from here/);
    assert.match(time.text, /did not show in the time for this call, after \d+ scrolls?; the list was still growing/);
    for (const r of [ended, limit, time]) assert.equal(r.ok, false);
  });

  it('text that is there already needs no scrolling; bad limits are refused', async () => {
    assert.match((await run('/short', "scroll(until='event 3')")).text, /was on the page already/);
    assert.match((await run('/short', "scroll(until='x', max=0)")).text, /max= must be a whole number from 1 to 200/);
  });
});
