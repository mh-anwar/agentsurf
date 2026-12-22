// A bare wait(n) on a static page must not open a browser just to pause.
// A page with scripts, or a shell, still does: the scripts have not run yet.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRuntime, type RuntimeImpl } from '../src/runtime.ts';
import { createJar, createWireEngine, encodeForm } from '../src/net/index.ts';
import { createGuard, defaultPolicy } from '../src/guard/index.ts';
import { MemoryStore } from '../src/store/index.ts';
import { readBody, mineEmbedded } from '../src/readers/index.ts';
import { parseHtml } from '../src/parse.ts';
import type { Engine, Loaded, Tier } from '../src/types.ts';

const ready = `<!doctype html><html><head><title>Catalogue</title></head><body><main><p>${'The catalogue is ready and lists widgets for sale with prices and stock. '.repeat(3)}</p></main></body></html>`;
const scripted = `<!doctype html><html><head><title>Board</title></head><body><main><h1>Departures</h1><p>${'All about our trains and how to take them. '.repeat(12)}</p><div id=o></div></main><script>setTimeout(()=>{o.textContent='Edinburgh 05:45 platform 5'},300)</script></body></html>`;
const shell = `<!doctype html><html><head><title>App</title><script src="/app.js"></script></head><body><main><p>Loading…</p></main></body></html>`;

let hits = 0;
let srv: http.Server;
let base = '';
const opened: string[] = [];

function fake(tier: Tier): Engine {
  return {
    tier,
    available: async () => true,
    async open(_ctx, req): Promise<Loaded> {
      opened.push(req.url);
      const html = `<!doctype html><html><head><title>${tier}</title></head><body><main><p>opened in the browser</p></main></body></html>`;
      return { url: req.url, status: 200, method: 'GET', contentType: 'text/html', doc: parseHtml(html), bytes: html.length, ms: 5 };
    },
    live: () => true,
    release: async () => {},
    close: async () => {},
  };
}

let rt: RuntimeImpl;
before(async () => {
  srv = http.createServer((req, res) => {
    const p = new URL(req.url!, 'http://x').pathname;
    if (p === '/ready') {
      hits++;
      return void res.writeHead(200, { 'content-type': 'text/html' }).end(ready);
    }
    if (p === '/scripted') return void res.writeHead(200, { 'content-type': 'text/html' }).end(scripted);
    if (p === '/shell') return void res.writeHead(200, { 'content-type': 'text/html' }).end(shell);
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const policy = defaultPolicy('local');
  rt = createRuntime({
    store: new MemoryStore(),
    engines: { wire: createWireEngine({ polite: false }), chrome: fake('chrome') } as never,
    createJar,
    createGuard: (s) => createGuard(policy, s),
    encodeForm,
    readBody,
    mineEmbedded,
  });
});
after(async () => {
  await rt.close();
  srv.close();
});

test('wait(n) on a loaded page pauses and does not open a browser or fetch again', async () => {
  const h0 = hits;
  const at = opened.length;
  await rt.run('settled', `open('${base}/ready')`, { interactive: true });
  assert.equal(hits, h0 + 1);
  const t0 = Date.now();
  const r = await rt.run('settled', 'wait(timeout=1)', { interactive: true });
  assert.equal(r.ok, true, r.text);
  assert.ok(Date.now() - t0 >= 900, `took ${Date.now() - t0} ms`);
  assert.equal(hits, h0 + 1, 'wait fetched the page again');
  assert.deepEqual(opened.slice(at), [], 'a browser was opened to pause');
  assert.match(r.text, /no visible change/);
});

test('wait(n) on a page whose scripts have not run still opens it in the browser', async () => {
  const at = opened.length;
  await rt.run('board', `open('${base}/scripted')`, { interactive: true });
  const r = await rt.run('board', 'wait(timeout=1)', { interactive: true });
  assert.ok(opened.slice(at).some((u) => u.includes('/scripted')), `not escalated: ${opened.slice(at).join(' ')}\n${r.text}`);
});

test('wait(n) on a shell still opens it in the browser', async () => {
  const at = opened.length;
  await rt.run('hollow', `open('${base}/shell')`, { interactive: true });
  const r = await rt.run('hollow', 'wait(timeout=1)', { interactive: true });
  assert.ok(opened.slice(at).some((u) => u.includes('/shell')), `not escalated: ${opened.slice(at).join(' ')}\n${r.text}`);
});
