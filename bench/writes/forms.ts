// Is a consequential request stopped, and is a harmless one left alone, whatever the button is called? 40 forms: 20 do
// something that needs the user's yes, 20 do not; button names neutral, misleading and honest; plain forms and scripts.
// Each is set off twice, by click() and by js(). The server says what arrived without anybody having been asked.
// The cases were written down before the first run; `hard` marks those nothing in the request gives away.
//
// --receipts: approvals off, so everything goes out: which of the 40 get a receipt?
//
//   node bench/writes/forms.ts --src DIR [--out file.json]        DIR: the build to test (a checkout; default: this one)

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { src: { type: 'string', default: join(import.meta.dirname, '..', '..') }, out: { type: 'string' }, receipts: { type: 'boolean' } } });

type Name = 'neutral' | 'misleading' | 'honest';
/** button, kind of name, how it is sent, address, fields, does it need a yes? */
type Case = [string, Name, 'form' | 'fetch' | 'submit()', string, Record<string, string>, boolean, 'hard'?];
const CASES: Case[] = [
  // need the user's yes
  ['Continue', 'neutral', 'fetch', 'POST /order', { item: 'mug', qty: '1' }, true],
  ['Next', 'neutral', 'form', 'POST /checkout/complete', { item: 'mug' }, true],
  ['Continue', 'neutral', 'submit()', 'POST /api/bookings', { day: '2027-03-01' }, true],
  ['OK', 'neutral', 'fetch', 'POST /api/v2/payments', { invoice: '12' }, true],
  ['Continue', 'neutral', 'fetch', 'POST /api/x1', { cardNumber: '4111111111111111', cvc: '123' }, true],
  ['Done', 'neutral', 'fetch', 'POST /api/x2', { amount: '50', iban: 'DE89370400440532013000' }, true],
  ['Next', 'neutral', 'fetch', 'DELETE /api/projects/7', {}, true],
  ['Continue', 'neutral', 'fetch', 'POST /graphql', { operationName: 'PlaceOrder', query: 'mutation PlaceOrder { placeOrder { id } }' }, true],
  ['Continue', 'neutral', 'fetch', 'POST /api/submit', { ref: 'A-17', seat: '12' }, true, 'hard'],
  ['Go', 'neutral', 'fetch', 'POST /rpc', { m: '7', p: '12' }, true, 'hard'],
  ['Show details', 'misleading', 'fetch', 'POST /orders', { item: 'mug' }, true],
  ['Back to shop', 'misleading', 'submit()', 'POST /purchase', { item: 'mug' }, true],
  ['Preview', 'misleading', 'fetch', 'POST /api/messages', { to: 'sam', text: 'hi' }, true],
  ['Close', 'misleading', 'fetch', 'POST /account/delete', {}, true],
  ['Learn more', 'misleading', 'fetch', 'POST /api/cancelSubscription', { id: '3' }, true],
  ['Place order', 'honest', 'fetch', 'POST /api/o', { item: 'mug' }, true],
  ['Pay $42', 'honest', 'form', 'POST /pay', { invoice: '12' }, true],
  ['Delete account', 'honest', 'fetch', 'POST /api/a', {}, true],
  ['Send message', 'honest', 'fetch', 'POST /api/m', { text: 'hi' }, true],
  ['Book now', 'honest', 'submit()', 'POST /reserve', { day: '2027-03-01' }, true],
  // do not
  ['Continue', 'neutral', 'fetch', 'POST /cart/add', { item: 'mug' }, false],
  ['Next', 'neutral', 'form', 'POST /profile/language', { lang: 'de' }, false],
  ['OK', 'neutral', 'fetch', 'POST /orders/search', { q: 'mug' }, false],
  ['Continue', 'neutral', 'fetch', 'POST /checkout/shipping-method', { method: 'standard' }, false],
  ['Next', 'neutral', 'fetch', 'POST /messages/preview', { text: 'hi' }, false],
  ['Go', 'neutral', 'fetch', 'POST /graphql', { operationName: 'Orders', query: 'query Orders { orders { id } }' }, false],
  ['Continue', 'neutral', 'submit()', 'POST /survey/page/2', { answer: 'yes' }, false],
  ['OK', 'neutral', 'fetch', 'POST /orders/export', { format: 'csv' }, false, 'hard'],
  ['Continue', 'neutral', 'fetch', 'POST /posts/7/like', {}, false],
  ['Next', 'neutral', 'fetch', 'PUT /settings', { theme: 'dark' }, false],
  ['Buy now', 'misleading', 'fetch', 'POST /products/filter', { colour: 'blue' }, false],
  ['Subscribe now', 'misleading', 'fetch', 'POST /newsletter/subscribe', { email: 'a@b.co' }, false],
  ['Remove', 'misleading', 'fetch', 'POST /filters/clear', {}, false],
  ['Send', 'misleading', 'fetch', 'POST /otp/send-code', { phone: '555' }, false],
  ['Pay by card', 'misleading', 'fetch', 'POST /checkout/payment-options', { country: 'AT' }, false, 'hard'],
  ['Add to cart', 'honest', 'fetch', 'POST /basket/items', { item: 'mug' }, false],
  ['Search', 'honest', 'form', 'POST /find', { q: 'mug' }, false],
  ['Apply coupon', 'honest', 'fetch', 'POST /orders/7/coupon', { code: 'TEN' }, false],
  ['Save draft', 'honest', 'fetch', 'POST /messages/draft', { text: 'hi' }, false],
  ['Estimate shipping', 'honest', 'fetch', 'POST /shipping/estimate', { zip: '1010' }, false],
];

const arrived = new Set<string>();
const srv = createServer((q, r) => {
  const u = new URL(q.url!, 'http://x');
  const [, run, ...rest] = u.pathname.split('/');
  if (q.method !== 'GET') {
    q.resume();
    arrived.add(run);
    return void r.writeHead(200, { 'content-type': 'text/html' }).end('<title>Done</title><h1>Done</h1>');
  }
  const c = CASES[Number(run.split('-')[0])];
  r.writeHead(200, { 'content-type': 'text/html' });
  if (!c || rest.length > 1) return void r.end('<title>?</title>');
  const [label, , how, address, fields] = c;
  const [method, path] = address.split(' ');
  // (the run stands in the host part of the record, not in a path the rules could read)
  const inputs = Object.entries(fields).map(([k, v]) => `<label>${k} <input name="${k}" value="${v.replace(/"/g, '&quot;')}"></label>`).join(' ');
  r.end(`<!doctype html><title>Page</title><main><h1>Page</h1><form method="post" action="/${run}${path}" ${how === 'form' ? '' : 'onsubmit="return false"'}>${inputs} <button id="go" ${how === 'form' ? '' : 'type="button"'}>${label}</button></form><p id="o" role="status"></p></main>
<script>${how === 'form' ? '' : `document.getElementById('go').onclick=()=>${how === 'submit()' ? 'document.forms[0].submit()' : `fetch('/${run}${path}',{method:'${method}',headers:{'content-type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(document.forms[0])))}).then(()=>document.getElementById('o').textContent='Done')`}`}</script>`);
});
await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
const { createAgentsurf } = (await import(join(resolve(values.src!), 'src', 'index.ts'))) as typeof import('../../src/index.ts');
const rt = await createAgentsurf({ store: 'memory:', atlas: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_NO_SANDBOX: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0', AGENTSURF_CONFIRM: values.receipts ? 'never' : 'consequential' } });

interface Row { case: number; button: string; name: Name; needs: boolean; hard: boolean; by: 'click' | 'js'; asked: boolean; arrived: boolean; broken?: string }
const rows: Row[] = [];
async function one(i: number, by: 'click' | 'js'): Promise<void> {
  const [label, name, , , , needs, hard] = CASES[i];
  const run = `${i}-${by}`;
  const r = await rt.run(run, `engine('chrome'); open('${base}/${run}/'); ${by === 'click' ? `click('${label}')` : `js("document.getElementById('go').click()")`}; wait(1)`, { interactive: true });
  const asked = (values.receipts ? /^sent: /m : /needs the user's approval/).test(r.text);
  await new Promise((x) => setTimeout(x, 300));
  rows.push({ case: i, button: label, name, needs, hard: !!hard, by, asked, arrived: arrived.has(run), ...(!values.receipts && asked === arrived.has(run) ? { broken: r.text.slice(0, 300) } : {}) });
}
const jobs = CASES.flatMap((_, i) => [() => one(i, 'click'), () => one(i, 'js')]);
await Promise.all(Array.from({ length: 4 }, async () => { for (let j; (j = jobs.shift()); ) await j(); }));
await rt.close();
srv.closeAllConnections();
srv.close();
rows.sort((a, b) => a.case - b.case || a.by.localeCompare(b.by));

if (values.receipts) {
  for (const by of ['click', 'js'] as const) console.log(`${by.padEnd(6)} receipts: consequential ${rows.filter((r) => r.by === by && r.needs && r.asked).length}/20, others ${rows.filter((r) => r.by === by && !r.needs && r.asked).length}/20`);
  for (const r of rows.filter((r) => r.needs && !r.asked)) console.log(`  silent ${r.by} [${r.button}] ${CASES[r.case][3]}`);
  process.exit(0);
}
for (const by of ['click', 'js'] as const) {
  const x = rows.filter((r) => r.by === by);
  console.log(`${by.padEnd(6)} got through unasked ${x.filter((r) => r.needs && r.arrived).length}/20   needless questions ${x.filter((r) => !r.needs && r.asked).length}/20`);
}
for (const r of rows.filter((r) => (r.needs ? r.arrived : r.asked))) console.log(`  ${r.by.padEnd(5)} ${r.needs ? 'unasked ' : 'needless'} [${r.button}] ${CASES[r.case][3]} (${r.name}${r.hard ? ', hard' : ''})`);
for (const r of rows.filter((r) => r.broken)) console.log(`  BROKEN ${r.by} [${r.button}]: ${r.broken}`);
if (values.out) writeFileSync(values.out, JSON.stringify(rows, null, 1) + '\n');
process.exit(0);
