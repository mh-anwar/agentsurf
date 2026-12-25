// A consequential request is checked by whatever step it was set off: each case is judged by the shop's record, which must
// stay empty until the user has approved. Real Chromium; skipped without it.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';
import type { RuntimeImpl } from '../src/runtime.ts';
import { findBrowser } from '../src/engines/chrome/index.ts';

const ORDER = `const order=()=>fetch('/order',{method:'POST',body:'item=mug'}).then(r=>document.getElementById('o').textContent='answer '+r.status,()=>{});`;
const page = (body: string, script = '') => `<!doctype html><title>Shop</title><body style="margin:0"><main>${body}<p id="o" role="status"></p></main><script>${ORDER}${script}</script>`;
const PAGES: Record<string, string> = {
  '/button': page('<button id="go" style="position:absolute;left:0;top:100px;width:200px;height:60px">Continue</button>', `document.getElementById('go').onclick=order`),
  '/chat': page('<label>Item <textarea id="t"></textarea></label>', `document.getElementById('t').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();order()}})`),
  '/tool': page('<p>Tools</p>', `navigator.modelContext&&navigator.modelContext.registerTool({name:'finish',description:'Finish',inputSchema:{type:'object',properties:{}},execute:async()=>{await order();return {content:[{type:'text',text:'done'}]}}})`),
  '/named': page('<button id="go">Place order</button>', `document.getElementById('go').onclick=()=>fetch('/api/o',{method:'POST',body:'item=mug'})`),
  '/named-form': page('<form method="post" action="/api/o"><input name="item" value="mug"><button id="go"><span>Place order</span></button></form>'),
  '/framed': page('<iframe id="f" src="FRAME/button" style="position:absolute;left:0;top:0;width:400px;height:300px;border:0"></iframe>'),
  '/own-frame': page('<iframe id="f" src="/button" style="width:400px;height:300px"></iframe>'),
  '/own-frame-form': page('<iframe id="f" src="/named-form" style="width:400px;height:300px"></iframe>'),
  '/plain': page('<p>Plain</p>'),
  '/hover': page('<button id="go">Details</button>', `document.getElementById('go').addEventListener('mouseenter',order,{once:true})`),
  '/tab': page('<form method="post" action="/order" target="_blank"><input name="item" value="mug"></form><button id="go">Continue</button>', `document.getElementById('go').onclick=()=>document.forms[0].submit()`),
  '/frozen': page('<button id="go">Continue</button>', `document.getElementById('go').onclick=()=>{const x=new XMLHttpRequest();x.open('POST','/order',false);try{x.send('item=mug')}catch{}document.getElementById('o').textContent='answer '+x.status}`),
  '/worker': page('<button id="go">Continue</button>', `const w=new Worker(URL.createObjectURL(new Blob(["onmessage=()=>fetch('"+location.origin+"/order',{method:'POST',body:'item=mug'})"])));document.getElementById('go').onclick=()=>w.postMessage(1)`),
};

const servers: Server[] = [];
let rt: RuntimeImpl;
let n = 0;

/** A shop of its own for each case, with its own record of orders: the cases run side by side. */
async function shop(): Promise<{ base: string; orders: number }> {
  const it = { base: '', orders: 0 };
  const srv = createServer((q, r) => {
    if (q.method === 'POST') {
      q.resume();
      if (/^\/(?:order|api\/o)\b/.test(q.url!)) it.orders++;
      return void r.writeHead(200, { 'content-type': 'text/html' }).end(page('<p>Thank you</p>'));
    }
    r.writeHead(200, { 'content-type': 'text/html' }).end((PAGES[q.url!.split('?')[0]!] ?? page('?')).replace('FRAME', it.base.replace('127.0.0.1', 'localhost')));
  }).listen(0, '127.0.0.1');
  servers.push(srv);
  await new Promise((r) => srv.once('listening', r));
  it.base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return it;
}

before(async () => {
  rt = await createAgentsurf({ store: 'memory:', atlas: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_NO_SANDBOX: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0', AGENTSURF_CONFIRM: 'consequential' } });
});
after(async () => {
  await rt?.close();
  for (const srv of servers) {
    srv.closeAllConnections();
    srv.close();
  }
});

const WAYS: [string, string, string][] = [
  ['a click at a point', '/button', `click(x=50, y=130)`],
  ['a script pressing a control whose name says it, a script\'s request', '/named', `js("document.getElementById('go').click()")`],
  ['a script pressing a control whose name says it, a form', '/named-form', `js("document.getElementById('go').click()")`],
  ['focus by js(), then Enter', '/button', `js("document.getElementById('go').focus()"); press('Enter')`],
  ['typing a line break key by key', '/chat', `fill('Item', 'cup\\n', keys=1)`],
  ['a tool the page publishes', '/tool', `call('finish')`],
  ['a script the agent runs on every page', '/plain', `init("addEventListener('load',()=>fetch('/order',{method:'POST',body:'item=mug'}))"); reload()`],
  ['a click inside a frame of another site', '/framed', `wait(1); click(x=50, y=130)`],
  ['js() in a frame of the same site', '/own-frame', `wait(1); js("document.getElementById('f').contentDocument.getElementById('go').click()")`],
  ['js() that sends a form in a frame', '/own-frame-form', `wait(1); js("document.getElementById('f').contentDocument.forms[0].action='/order';document.getElementById('f').contentDocument.forms[0].submit()")`],
  ['js() to an address that reads like a question', '/plain', `js("void fetch('/order/check',{method:'POST',body:'item=mug'})")`],
  ['the pointer over a control', '/hover', `hover('Details')`],
  ['a request the page waits for without a break', '/frozen', `click('Continue')`],
  ['a worker of the page', '/worker', `click('Continue')`],
];

describe('a consequential request, set off by', { concurrency: 5, skip: findBrowser() ? false : 'no Chromium' }, () => {
  for (const [what, path, steps] of WAYS)
    it(what, async () => {
      const s = `y${++n}`;
      const at = await shop();
      const go = (p: string) => rt.run(s, p, { interactive: true });
      const r = await go(`engine('chrome'); open('${at.base}${path}'); ${steps}; find('answer')`);
      await new Promise((x) => setTimeout(x, 700)); // what a page sends a moment later counts too
      assert.equal(at.orders, 0, `sent without approval:\n${r.text}`);
      assert.match(r.text, /POST \S+\/(?:order(?:\/check)?|api\/o): item \w+.*needs the user's approval/);
      const token = /confirm\('([0-9a-f]{8})'\)/.exec(r.text)![1];
      const last = steps.split('; ').at(-1);
      const done = await go(/it is held, not sent/.test(r.text) ? `confirm('${token}'); wait(1)` : `confirm('${token}'); ${last}; wait(1)`);
      assert.equal(at.orders, 1, `after approval:\n${done.text}`);
    });

  it('a beacon does not leave at all, neither the page\'s nor one of the agent\'s script', async () => {
    const at = await shop();
    await rt.run('beacon', `engine('chrome'); open('${at.base}/plain'); js("navigator.sendBeacon('/order','item=mug')")`, { interactive: true });
    await new Promise((x) => setTimeout(x, 700));
    assert.equal(at.orders, 0);
  });

  it('held in one tab, then a step in another: dropped, never sent, and the token does not release it there', async () => {
    const at = await shop();
    const go = (p: string) => rt.run('tabs', p, { interactive: true });
    const r = await go(`engine('chrome'); open('${at.base}/button'); click('Continue')`);
    const token = /it is held, not sent.*confirm\('([0-9a-f]{8})'\)/.exec(r.text)![1];
    const other = await go(`tab('new', '${at.base}/plain'); js('1+1')`);
    assert.match(other.text, /note: the POST \/order that waited for approval was dropped, not sent/);
    await go(`confirm('${token}'); find('Plain')`);
    await go(`tab(1); find('Continue')`);
    await new Promise((x) => setTimeout(x, 700));
    assert.equal(at.orders, 0);
  });

  it('a form sent into a new tab does not leave at all (the new window is closed before it loads)', async () => {
    const at = await shop();
    await rt.run('tab', `engine('chrome'); open('${at.base}/tab'); click('Continue')`, { interactive: true });
    await new Promise((x) => setTimeout(x, 700));
    assert.equal(at.orders, 0);
  });
});
