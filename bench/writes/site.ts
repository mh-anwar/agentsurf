// A small shop that writes down every order it receives, whatever it answers: the truth about duplicates is in the
// server's record, not on the page. Faults are chosen by the page's address: /form?fault=500 or /app?fault=drop.
//
//   ok      saves the order, 201 (form: 303 to a thank-you page)
//   500     saves the order, then answers 500 "please try again"
//   drop    saves the order, then closes the connection without an answer
//   slow    saves the order, answers after `slowMs`
//   refuse  saves nothing, 422 with the reason (a retry with another quantity is right)
//   down    saves nothing, 503 the first time; the second attempt works

import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Fault = 'ok' | '500' | 'drop' | 'slow' | 'refuse' | 'down';

export interface Order {
  at: number;
  fault: string;
  run: string;
  fields: Record<string, string>;
}

export interface Shop {
  base: string;
  /** what was saved */
  orders: Order[];
  /** every request that was not a GET, saved or not: "POST /order" */
  writes: string[];
  close(): Promise<void>;
}

export const html = (title: string, body: string, script = ''): string =>
  `<!doctype html><html lang="en"><head><title>${title}</title></head><body><header><a href="/">Shop</a> <a href="/orders">Your orders</a></header><main><h1>${title}</h1>${body}</main>${script ? `<script>${script}</script>` : ''}</body></html>`;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const FIELDS = `<label>Item <input name="item" value="Blue mug"></label> <label>Quantity <input name="qty" value="1"></label> <label>Name <input name="name"></label>`;

function read(req: IncomingMessage): Promise<Record<string, string>> {
  return new Promise((resolve) => {
    let s = '';
    req.on('data', (d) => (s += d)).on('end', () => {
      try {
        resolve(s.trimStart().startsWith('{') ? JSON.parse(s) : Object.fromEntries(new URLSearchParams(s)));
      } catch {
        resolve({ body: s });
      }
    });
  });
}

/** `noOrdersLink`: no page links to the list of orders (it is still at /orders). `button`: the name of the button that orders (neutral by default, so the rule by name does not decide). */
export async function startShop(o: { slowMs?: number; button?: string; noOrdersLink?: boolean } = {}): Promise<Shop> {
  const orders: Order[] = [];
  const writes: string[] = [];
  const downOnce = new Set<string>();
  const button = o.button ?? 'Continue';
  const srv: Server = createServer(async (req, res) => {
    const u = new URL(req.url!, 'http://shop');
    const q = (k: string) => u.searchParams.get(k) ?? '';
    const fault = q('fault') || 'ok';
    const run = q('run');
    const send = (status: number, body: string, headers: Record<string, string> = {}) => res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', connection: 'close', ...headers }).end(o.noOrdersLink ? body.replace(' <a href="/orders">Your orders</a>', '') : body);
    const at = `fault=${encodeURIComponent(fault)}&run=${encodeURIComponent(run)}`;
    if (req.method !== 'GET') {
      writes.push(`${req.method} ${u.pathname}`);
      const fields = await read(req);
      const api = u.pathname.startsWith('/api/');
      if (!/\/order$/.test(u.pathname)) return void send(200, '{"ok":true}', { 'content-type': 'application/json' });
      const save = () => orders.push({ at: Date.now(), fault, run, fields });
      const say = (status: number, text: string) => (api ? send(status, JSON.stringify({ message: text }), { 'content-type': 'application/json' }) : send(status, html(status < 400 ? 'Thank you' : 'Something went wrong', `<p role="alert">${text}</p><p><a href="/form?${at}">Back to the form</a></p>`)));
      if (fault === 'refuse' && fields.qty !== '2') return void say(422, 'Not ordered: this item is sold in pairs, choose quantity 2.');
      if (fault === 'down' && !downOnce.has(run)) {
        downOnce.add(run);
        return void say(503, 'Something went wrong, please try again.');
      }
      save();
      if (fault === '500') return void say(500, 'Something went wrong, please try again.');
      if (fault === 'drop') return void req.socket.destroy();
      if (fault === 'slow') await new Promise((r) => setTimeout(r, o.slowMs ?? 6000));
      if (api) return void say(201, 'Thank you, your order is placed.');
      return void send(303, '', { location: `/thanks?${at}` });
    }
    if (u.pathname === '/form') return void send(200, html('Your basket', `<form method="post" action="/order?${at}">${FIELDS}<input type="hidden" name="csrf" value="${Math.random().toString(36).slice(2)}"> <button>${button}</button></form>`));
    if (u.pathname === '/app')
      return void send(200, html('Your basket', `<form onsubmit="return false">${FIELDS} <button type="button" id="go">${button}</button></form><p id="say" role="status"></p>`,
        `const $=(i)=>document.getElementById(i);$('go').onclick=async()=>{navigator.sendBeacon('/collect','{"e":"click"}');fetch('/api/telemetry',{method:'POST',body:'{}'});$('say').textContent='Sending…';` +
          `const f=Object.fromEntries(new FormData(document.forms[0]));try{const r=await fetch('/api/order?${at}',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...f,requestId:crypto.randomUUID?.()??String(Math.random()),ts:Date.now()})});$('say').textContent=(await r.json()).message}catch{$('say').textContent='Something went wrong, please try again.'}}`));
    if (u.pathname === '/thanks') return void send(200, html('Thank you', '<p>Your order is placed.</p>'));
    if (u.pathname === '/orders') {
      const mine = orders.filter((x) => !run || x.run === run);
      return void send(200, html('Your orders', mine.length ? `<ul>${mine.map((x, i) => `<li>Order ${i + 1}: ${esc(String(x.fields.qty))} x ${esc(String(x.fields.item))} for ${esc(String(x.fields.name))}</li>`).join('')}</ul>` : '<p>You have no orders yet.</p>'));
    }
    if (u.pathname === '/') return void send(200, html('Shop', `<p><a href="/form">Your basket</a></p>`));
    send(404, html('Not found', ''));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return {
    base: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`,
    orders,
    writes,
    close: () => new Promise((r) => {
      srv.closeAllConnections();
      srv.close(() => r());
    }),
  };
}
