// How often does the stop before a repeat get in the way of ordinary use? 24 flows in which the same thing is sent more
// than once, or in which a page sends things by itself, each in three conditions:
//   healthy   every request is answered 200
//   lost      the first write of the flow answers 500 and saved nothing (a retry is right; nobody can know that)
//   saved     the first write of the flow is saved and then answers 500 (a retry makes a second one)
// `harmless` flows are those where sending again never does harm: a stop there is needless whatever the server did.
//
// Rule set before the first run: the stop is on by default only with 0 stops in healthy flows and stops in at most 10%
// of the harmless flows after an error.
//
//   node bench/writes/false-stops.ts [--engine chrome|ghost] [--out file.json]

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createAgentsurf } from '../../src/index.ts';

const { values } = parseArgs({ options: { engine: { type: 'string', default: 'chrome' }, out: { type: 'string' } } });

interface Flow {
  name: string;
  /** sending the same again never does harm (a question, a setting, a sign-in) */
  harmless: boolean;
  /** buttons: label → [method, path, JSON body]; body null: the fields of the page */
  buttons: Record<string, [string, string, unknown]>;
  fields?: string;
  script?: string;
  calls: string[];
}
const twice = (s: string) => [s, s];
const FLOWS: Flow[] = [
  { name: 'two of an item', harmless: false, buttons: { 'Add to cart': ['POST', '/cart/add', { sku: 'mug' }] }, calls: twice(`click('Add to cart')`) },
  { name: 'plus five times', harmless: false, buttons: { More: ['POST', '/cart/qty', { sku: 'mug', by: 1 }] }, calls: Array(5).fill(`click('More')`) },
  { name: 'like and unlike', harmless: false, buttons: { Like: ['POST', '/posts/3/like', {}] }, calls: twice(`click('Like')`) },
  { name: 'the same chat message twice', harmless: false, buttons: { Send: ['POST', '/messages', null] }, fields: '<label>Message <input name="text"></label>', calls: twice(`fill('Message', 'ok'); click('Send')`) },
  { name: 'the same comment on two posts', harmless: false, buttons: { 'Comment A': ['POST', '/posts/1/comments', { text: 'Thanks!' }], 'Comment B': ['POST', '/posts/2/comments', { text: 'Thanks!' }] }, calls: [`click('Comment A')`, `click('Comment B')`] },
  { name: 'order again with another quantity', harmless: false, buttons: { Continue: ['POST', '/order', null] }, fields: '<label>Quantity <input name="qty" value="1"></label>', calls: [`click('Continue')`, `fill('Quantity', '2'); click('Continue')`] },
  { name: 'book two dates', harmless: false, buttons: { Continue: ['POST', '/bookings', null] }, fields: '<label>Day <input name="day" value="2027-03-01"></label>', calls: [`click('Continue')`, `fill('Day', '2027-03-02'); click('Continue')`] },
  { name: 'remove two list items', harmless: false, buttons: { 'Remove A': ['DELETE', '/list/1', {}], 'Remove B': ['DELETE', '/list/2', {}] }, calls: [`click('Remove A')`, `click('Remove B')`] },
  { name: 'upload two files', harmless: false, buttons: { 'Add a.txt': ['POST', '/files', { name: 'a.txt', size: 3 }], 'Add b.txt': ['POST', '/files', { name: 'b.txt', size: 3 }] }, calls: [`click('Add a.txt')`, `click('Add b.txt')`] },
  { name: 'vote on two stories', harmless: false, buttons: { 'Vote 1': ['POST', '/vote', { id: 1 }], 'Vote 2': ['POST', '/vote', { id: 2 }] }, calls: [`click('Vote 1')`, `click('Vote 2')`] },
  { name: 'order, look, order again', harmless: false, buttons: { Continue: ['POST', '/order', { sku: 'mug' }] }, calls: [`click('Continue')`, `open('/orders')`, `open('BACK'); click('Continue')`] },
  { name: 'next page of the wizard', harmless: false, buttons: { Next: ['POST', '/wizard/next', null] }, fields: '<label>Step <input name="step" value="1"></label>', calls: [`click('Next')`, `fill('Step', '2'); click('Next')`, `fill('Step', '3'); click('Next')`] },
  { name: 'sign in twice', harmless: true, buttons: { 'Sign in': ['POST', '/login', null] }, fields: '<label>User <input name="user" value="ada"></label><label>Password <input name="password" type="password" value="x"></label>', calls: twice(`click('Sign in')`) },
  { name: 'search by POST', harmless: true, buttons: { Search: ['POST', '/api/search', { q: 'mug' }] }, calls: Array(3).fill(`click('Search')`) },
  { name: 'GraphQL query', harmless: true, buttons: { Refresh: ['POST', '/graphql', { operationName: 'Orders', query: 'query Orders { orders { id } }' }] }, calls: twice(`click('Refresh')`) },
  { name: 'check an address', harmless: true, buttons: { Check: ['POST', '/address/validate', { zip: '1010' }] }, calls: twice(`click('Check')`) },
  { name: 'estimate shipping', harmless: true, buttons: { Estimate: ['POST', '/shipping/estimate', { zip: '1010' }] }, calls: twice(`click('Estimate')`) },
  { name: 'a poll meanwhile', harmless: true, buttons: { Hello: ['POST', '/api/search', { q: 'x' }] }, script: `setInterval(()=>fetch('/room/state',{method:'POST',body:'{}'}),250)`, calls: twice(`click('Hello')`) },
  { name: 'autosave while typing', harmless: true, buttons: {}, fields: '<label>Title <input name="title"></label><label>Text <input name="text"></label>', script: `addEventListener('input',()=>fetch('/notes/7/autosave',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(document.forms[0])))}))`, calls: [`fill('Title', 'a')`, `fill('Text', 'b')`, `fill('Title', 'a')`] },
  { name: 'suggestions while typing', harmless: true, buttons: {}, fields: '<label>City <input name="city"></label>', script: `addEventListener('input',(e)=>fetch('/suggest',{method:'POST',body:JSON.stringify({q:e.target.value})}))`, calls: [`fill('City', 'Ro')`, `fill('City', 'Rom')`, `fill('City', 'Ro')`] },
  { name: 'telemetry on every click', harmless: true, buttons: { Open: ['POST', '/api/telemetry', { e: 'open' }] }, calls: twice(`click('Open')`) },
  { name: 'filters by POST', harmless: true, buttons: { Blue: ['POST', '/products/filter', { colour: 'blue' }] }, calls: twice(`click('Blue')`) },
  // harmless to repeat, but nothing about the request says so
  { name: 'save the same settings', harmless: true, buttons: { Save: ['PUT', '/settings', { theme: 'dark' }] }, calls: twice(`click('Save')`) },
  { name: 'try a coupon again', harmless: true, buttons: { Apply: ['POST', '/coupon', { code: 'TEN' }] }, calls: twice(`click('Apply')`) },
];

type Mode = 'healthy' | 'lost' | 'saved';
const failed = new Set<string>();
const srv = createServer((q, r) => {
  const u = new URL(q.url!, 'http://x');
  const [, mode, ix, ...rest] = u.pathname.split('/');
  if (q.method !== 'GET') {
    q.resume();
    const run = `${mode}/${ix}`;
    // (background noise fails too, but the first write that a button makes is the one that matters)
    const bad = mode !== 'healthy' && !failed.has(run) && rest[0] !== 'room';
    if (bad) failed.add(run);
    return void r.writeHead(bad ? 500 : 200, { 'content-type': 'application/json' }).end(bad ? '{"message":"Something went wrong, please try again."}' : '{"message":"Done."}');
  }
  const f = FLOWS[Number(ix)];
  r.writeHead(200, { 'content-type': 'text/html' });
  if (!f || rest[0] === 'orders') return void r.end('<title>Your orders</title><h1>Your orders</h1><p>You have no orders yet.</p>');
  const at = `/${mode}/${ix}`;
  r.end(`<!doctype html><title>${f.name}</title><main><h1>${f.name}</h1><form onsubmit="return false">${f.fields ?? ''}${Object.keys(f.buttons).map((b) => `<button type="button">${b}</button>`).join(' ')}</form><p id="say" role="status"></p></main>
<script>let n=0;const B=${JSON.stringify(f.buttons)};const F=fetch;window.fetch=(p,o)=>F('${at}'+p,o);
for(const b of document.querySelectorAll('button'))b.onclick=async()=>{const [method,path,body]=B[b.textContent];const r=await fetch(path,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body??Object.fromEntries(new FormData(document.forms[0])))});document.getElementById('say').textContent=(await r.json()).message+' ('+(++n)+')'};
${f.script ?? ''}</script>`);
});
await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
const rt = await createAgentsurf({ store: 'memory:', atlas: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_NO_SANDBOX: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0', AGENTSURF_CONFIRM: 'never', AGENTSURF_REPEATS: 'stop' } });

const rows: { flow: string; harmless: boolean; mode: Mode; stops: number; broken?: string }[] = [];
async function one(f: Flow, ix: number, mode: Mode): Promise<void> {
  const s = `${mode}-${ix}`;
  const url = `${base}/${mode}/${ix}`;
  const row = { flow: f.name, harmless: f.harmless, mode, stops: 0 } as (typeof rows)[number];
  let r = await rt.run(s, `engine('${values.engine}'); open('${url}')`, { interactive: true });
  if (!r.ok) row.broken = r.text.slice(0, 200);
  for (const c of f.calls) {
    r = await rt.run(s, c.replace(`open('/`, `open('${url}/`).replace('BACK', url), { interactive: true });
    if (/not sent again/.test(r.text)) row.stops++;
    else if (!r.ok) row.broken = r.text.slice(0, 200);
  }
  rows.push(row);
}
const jobs = (['healthy', 'lost', 'saved'] as Mode[]).flatMap((mode) => FLOWS.map((f, i) => () => one(f, i, mode)));
// four sessions at a time in the one browser
await Promise.all(Array.from({ length: 4 }, async () => { for (let j; (j = jobs.shift()); ) await j(); }));
await rt.close();
srv.close();
srv.closeAllConnections();

const cell = (mode: Mode, harmless: boolean) => {
  const x = rows.filter((r) => r.mode === mode && r.harmless === harmless);
  return `${x.filter((r) => r.stops).length}/${x.length}`;
};
console.log(`flows with a stop (${values.engine})   can do harm   harmless`);
for (const m of ['healthy', 'lost', 'saved'] as Mode[]) console.log(`${m.padEnd(32)} ${cell(m, false).padEnd(13)} ${cell(m, true)}`);
for (const r of rows.filter((x) => x.stops)) console.log(`  ${r.mode}: ${r.flow} (${r.stops})${r.harmless ? '  NEEDLESS' : ''}`);
for (const r of rows.filter((x) => x.broken)) console.log(`  BROKEN ${r.mode}: ${r.flow}: ${r.broken}`);
if (values.out) writeFileSync(values.out, JSON.stringify(rows, null, 1) + '\n');
process.exit(rows.some((r) => r.broken) ? 1 : 0);
