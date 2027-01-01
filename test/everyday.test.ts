// What got in a newcomer's way on 40 everyday jobs (docs/research/EVERYDAY-JOBS.md), one test per fix.

import { after, before, describe, it, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser } from '../src/engines/chrome/index.ts';
import { createAgentsurf } from '../src/index.ts';
import { readPdf } from '../src/readers/pdf.ts';
import type { RuntimeImpl } from '../src/runtime.ts';
import { samplePdf } from './fixtures/readers/make-pdf.ts';

const page = (body: string, js = '') => `<!doctype html><html><head><title>T</title></head><body><main><h1>T</h1>${body}</main><script>${js}</script></body></html>`;
const table = (rows: string) => `<!doctype html><title>Invoices</title><main><h1>Invoices</h1><table><thead><tr><th>Number</th><th>Bill to</th><th>Net</th><th>Tax</th></tr></thead><tbody>${rows}</tbody></table></main>`;
const PAGES: Record<string, string> = {
  '/ended': '<main><h1>Your session has timed out.</h1><a href="/login">Log in again</a></main>',
  '/article': '<main><h1>Help</h1><p>Session expired</p><a href="/login">Sign in</a></main>',
  '/table': table([1, 2, 3, 4].map((n) => `<tr><td>INV-${n}</td><td><a href="/c/${n}">Customer ${n}</a></td><td>$${n}0.00</td><td>$${n}.50</td></tr>`).join('')),
  '/gaps': table([1, 2, 3, 4].map((n) => `<tr><td>INV-${n}</td><td></td><td></td><td>$${n}.50</td></tr>`).join('')),
  '/drag': page('<div id="c" draggable="true">Fix login</div><section id="z" style="height:90px"><h2>Done</h2></section><p id="o"></p>', "c.ondragstart=e=>e.dataTransfer.setData('text','c');z.ondragover=e=>e.preventDefault();z.ondrop=e=>{e.preventDefault();o.textContent='moved'}"),
  '/hover': page('<style>.m{visibility:hidden}.f:hover .m{visibility:visible}</style><div class="f">report.pdf <span class="m"><button onclick="o.textContent=\'renamed\'">Rename</button></span></div><p>twice</p><p>twice</p><p id="o"></p>'),
  '/toast': page('<button id="b">Save draft</button><p id="o"></p>', "b.onclick=()=>setTimeout(()=>{o.textContent='Draft saved'},400)"),
  '/order': page('<button id="b">Load</button>', "b.onclick=()=>fetch('/api/order')"),
  '/ends': table([1, 2, 3, 4].map((n) => `<tr><td>INV-${n}</td><td>C</td><td>$${n}0.00</td><td></td></tr>`).join('')),
};

let srv: Server;
let rt: RuntimeImpl;
let base = '';
let home = '';
let n = 0;
const run = (path: string, steps: string) => rt.run(`e${++n}`, `open('${base}${path}'); ${steps}`, { interactive: true, budget: 6000 });

before(async () => {
  home = mkdtempSync(join(tmpdir(), 'aw-everyday-'));
  srv = createServer((q, r) => {
    const p = q.url!.split('?')[0]!;
    if (p === '/file.pdf') return r.writeHead(200, { 'content-type': 'application/pdf' }).end(samplePdf());
    if (p === '/api/order') return r.writeHead(422, { 'content-type': 'application/json' }).end('{"error":"qty"}');
    return r.writeHead(PAGES[p] ? 200 : 404, { 'content-type': 'text/html' }).end(PAGES[p] ?? 'no');
  }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  rt = await createAgentsurf({ requireSandbox: true, store: 'memory:', atlas: false, env: { ...process.env, AGENTSURF_HOME: home, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0' } });
});
after(async () => {
  await rt?.close();
  srv?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

const rowsOf = (text: string) => JSON.parse(text.slice(text.indexOf('{"schema"')).split('\n')[0]!);

test('an explicit expiry screen explains a failed lookup in one line, unlike a help article', async () => {
  const ended = await run('/ended', "expect('My orders')");
  assert.equal(ended.ok, false);
  assert.match(ended.text, /^✗ [^\n]*session ended[^\n]*Sign in again[^\n]*$/);
  const article = await run('/article', "expect('My orders')");
  assert.match(article.text, /'My orders' is not on the page/);
});

test('collect: a field named after a table column is that cell', async () => {
  const d = rowsOf((await run('/table', "collect(number='text', bill_to='text', net='money', tax='money', evidence=1)")).text);
  assert.deepEqual(d.rows[1].values, { number: 'INV-2', bill_to: 'Customer 2', net: 20, tax: 2.5 });
  assert.equal(d.rows[1].errors, undefined);
  assert.equal(d.coverage.invalid, 0);
});

test('collect: an empty cell is missing, never its neighbour', async () => {
  for (const row of rowsOf((await run('/gaps', "collect(net='money', tax='money', evidence=1)")).text).rows) {
    assert.equal(row.values.net, null, JSON.stringify(row));
    assert.ok(row.errors.net);
    assert.ok(row.values.tax > 0);
  }
  // the empty cells at the end of a row are not in its line at all
  for (const row of rowsOf((await run('/ends', "collect(net='money', tax='money', evidence=1)")).text).rows) {
    assert.ok(row.values.net > 0, JSON.stringify(row));
    assert.equal(row.values.tax, null);
  }
});

test('collect: budget= is answered with where it belongs', async () => {
  assert.match((await run('/table', "collect(net='money', budget=8000)")).text, /budget is an argument of the tool, next to run/);
});

test('a page sent as a PDF is called that, not an empty document', async () => {
  const out = await readPdf({ url: 'https://x.example/a.pdf', contentType: 'application/pdf', bytes: new TextEncoder().encode('<!doctype html><title>Sign in</title>') });
  assert.match(out.notes!.join(' '), /this is not a PDF.*HTML page/);
  assert.equal(out.blocks.length, 0);
});

describe('in a browser', { skip: findBrowser() ? false : 'no Chromium' }, () => {
  it('a PDF opened in Chrome is read from the file, not from the viewer', async () => {
    const r = await rt.run('pdf', `engine('chrome'); open('${base}/file.pdf'); view()`, { interactive: true });
    const plain = await rt.run('pdf2', `engine('http'); open('${base}/file.pdf'); view()`, { interactive: true });
    const words = (t: string) => t.split('\n').filter((l) => /^#+ /.test(l));
    assert.ok(words(plain.text).length > 0, plain.text);
    assert.deepEqual(words(r.text), words(plain.text));
  });

  it('drag drops on a heading, hover opens the menu of a text; a text shown twice is refused', async () => {
    const [drag, hover, twice] = await Promise.all([run('/drag', "drag('Fix login', 'Done'); expect('moved')"), run('/hover', "hover('report.pdf'); click('Rename'); expect('renamed')"), run('/hover', "hover('twice')")]);
    assert.match(drag.text, /^ok: /);
    assert.match(hover.text, /^ok: /);
    assert.match(twice.text, /nothing clickable matches 'twice'/);
  });

  it('scroll with words is refused with the steps that do it', async () => {
    assert.match((await run('/toast', "click('Save draft'); scroll('Event 97')")).text, /scroll takes 'bottom', 'top' or a number of pixels, not 'Event 97'\n.*scroll\(until='Event 97'\)/);
  });

  it('a click whose result came later is not reported as a click without one', async () => {
    const r = await run('/toast', "click('Save draft'); wait('Draft saved')");
    assert.match(r.text, /Draft saved/);
    assert.doesNotMatch(r.text, /nothing happened after/);
  });

  it('a refused request is listed with the step that shows its answer', async () => {
    const r = await run('/order', "click('Load'); wait(1); network(failed=1)");
    const id = `e${n}`;
    assert.match(r.text, /422 fetch \S+\/api\/order\n(?:.*\n)?network\('\/api\/order', body=1\) shows what it answered/);
    assert.match((await rt.run(id, "network('/api/order', body=1)", { interactive: true })).text, /"error":"qty"/);
  });
});
