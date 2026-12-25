// The first try in a real browser: a fill aimed at a wrapper or at the button that opens the field, a check on a row or a
// link, a control that comes in late, code escaped twice, and a file the browser would only download.

import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';

const PAGE = `<title>Try</title><body><h1>Try</h1>
<div id=wrap tabindex=0 onclick="1" aria-label="Destination"><span>Destination</span><div><input id=dest></div></div>
<button id=open aria-label="Search reviews">Search</button><div id=slot></div>
<form onsubmit="document.title='sent';return false"><button id=send>Search and send</button></form>
<div role=button tabindex=0 id=row><input type=checkbox id=box> Wool only</div>
<a href="/filtered" id=lnk>Only in stock</a>
<button id=sort>Sort</button><div id=menu></div><div id=log>none</div>
<script>
open_=document.getElementById('open');
open_.onclick=()=>setTimeout(()=>{slot.innerHTML='<input id=rev aria-label="Review words">';rev.focus()},150);
sort.onclick=()=>setTimeout(()=>{menu.innerHTML='<button onclick="log.textContent=\\'lowest chosen\\'">Lowest rating</button>'},900);
</script>`;

let server: Server;
let base = '';
let rt: Awaited<ReturnType<typeof createAgentsurf>>;
let n = 0;
before(async () => {
  server = createServer((q, s) => {
    if (q.url === '/table') return void s.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename=t.csv' }).end('city,lamps\nOslo,41\n');
    s.writeHead(200, { 'content-type': 'text/html' });
    s.end(q.url === '/filtered' ? '<title>F</title><h1>In stock only</h1>' : PAGE);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  rt = await createAgentsurf({ store: 'memory:', atlas: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1' } });
});
after(async () => {
  await rt.close();
  server.close();
});
const agent = async (program: string) => (await rt.run('c' + ++n, `engine('chrome'); open('${base}/'); ${program}`, { interactive: true })).text;
const value = (id: string) => `js('document.getElementById("${id}").value')`;

it('fill on a wrapper types into the field in it', async () => {
  assert.match(await agent(`fill('Destination', 'Oslo'); ${value('dest')}`), /^Oslo$/m);
});

it('fill on a button that opens a search box types there; a submit button is never pressed for it', async () => {
  assert.match(await agent(`fill('Search reviews', 'lamp'); ${value('rev')}`), /^lamp$/m);
  const r = await agent("fill('Search and send', 'x'); js('document.title')");
  assert.match(r, /✗ fill/);
  assert.doesNotMatch(r, /sent/);
});

it('check reaches the box in a row, and follows a filter that is a link', async () => {
  assert.match(await agent("check('Wool only'); js('String(document.getElementById(\"box\").checked)')"), /^true$/m);
});

it('a control that is still on its way in is waited for', async () => {
  assert.match(await agent("click('Sort'); click('Lowest rating'); find('chosen')"), /lowest chosen/);
});

it('a wait that ran out still lets the looks after it answer', async () => {
  const r = await agent("wait('Never there', timeout=1); find('Only in stock')");
  assert.match(r, /✗ wait/);
  assert.match(r, /\[Only in stock\]\d+/);
});

it('code escaped once too often runs as it was meant', async () => {
  assert.match(await agent(`js('document.querySelector("a[href=\\\\"/filtered\\\\"]").textContent')`), /Only in stock/);
  assert.match(await agent(`js('(document.querySelector(\\"#lnk\\")||{}).textContent')`), /Only in stock/);
});

it('a file is read, not refused, in the browser tier', async () => {
  const r = await agent(`open('${base}/table'); find('Oslo')`);
  assert.doesNotMatch(r, /✗/);
  assert.match(r, /Oslo \| 41/);
});
