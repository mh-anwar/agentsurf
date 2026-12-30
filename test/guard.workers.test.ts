// Shared and service workers under the session guard (Chrome). The page's request interception does not reach them,
// so the pool attaches them paused at the browser and the page of the context they run in puts its checks on them
// (src/engines/chrome/pool.ts onWorkerAttached, page.ts adoptWorker). They work as on any site; what they fetch, import
// or open a WebSocket to is put to the guard, and a refused server never hears from them.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createChromeEngine, type ChromeEngine } from '../src/engines/chrome/index.ts';
import { makeCtx } from './chrome.helpers.ts';

interface Site {
  base: string;
  host: string;
  /** paths of plain HTTP requests */
  hits: string[];
  /** paths of WebSocket upgrade requests */
  upgrades: string[];
  close(): Promise<void>;
}

/** Serves `files` (by path, `.js` as JavaScript) to anyone (CORS open), and accepts every WebSocket with one "hello". */
async function site(files: Record<string, string> = {}): Promise<Site> {
  const hits: string[] = [];
  const upgrades: string[] = [];
  const sockets = new Set<import('node:stream').Duplex>();
  const server: Server = createServer((req, res) => {
    hits.push(req.url ?? '');
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('cache-control', 'no-store');
    res.setHeader('content-type', path.endsWith('.js') ? 'text/javascript' : 'text/html');
    res.end(files[path] ?? (path.endsWith('.js') ? 'self.lib = "loaded";' : 'page'));
  });
  server.on('upgrade', (req, sock) => {
    upgrades.push(req.url ?? '');
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    sock.on('error', () => {});
    const accept = createHash('sha1').update(String(req.headers['sec-websocket-key']) + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sock.write(Buffer.from([0x81, 5, ...Buffer.from('hello')]));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base: `http://${host}`,
    host,
    hits,
    upgrades,
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

/** what a worker does when asked: fetch a URL, or open a WebSocket, and say what happened */
const RUN = `async function run(d) {
  if (d.kind === 'fetch') {
    try { const r = await fetch(d.url); return 'status ' + r.status + ' ' + (await r.text()); } catch (x) { return 'failed'; }
  }
  if (d.kind === 'ws') {
    return new Promise((r) => {
      try {
        const w = new WebSocket(d.url);
        w.onmessage = (e) => { r(String(e.data)); w.close(); };
        w.onerror = () => r('error');
        setTimeout(() => r('timeout ' + w.readyState), 3000);
      } catch (x) { r('threw ' + x.name); }
    });
  }
  return 'unknown';
}`;

const SW = `${RUN}
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('message', (e) => e.waitUntil(run(e.data).then((r) => e.source.postMessage(r))));`;

const SHARED = `${RUN}
onconnect = (e) => { const port = e.ports[0]; port.onmessage = async (m) => port.postMessage(await run(m.data)); };`;

/** a service worker that imports a script at the start (the URL is in its own query) */
const IMPORTING = `importScripts(new URL(location.href).searchParams.get('u'));`;

const PAGE = `<p id=p>workers</p><script>
self.inSW = async (d) => {
  const reg = await navigator.serviceWorker.register('/sw.js');
  const w = reg.active || (await navigator.serviceWorker.ready).active;
  return new Promise((r) => {
    navigator.serviceWorker.addEventListener('message', (e) => r(e.data), { once: true });
    w.postMessage(d);
    setTimeout(() => r('timeout'), 6000);
  });
};
self.inShared = (d) => new Promise((r) => {
  const s = new SharedWorker('/shared.js');
  s.port.onmessage = (e) => r(e.data);
  s.port.postMessage(d);
  setTimeout(() => r('timeout'), 6000);
});
self.swImport = (u, scope) => navigator.serviceWorker.register('/importing.js?u=' + encodeURIComponent(u), { scope }).then(
  (reg) => new Promise((r) => {
    const w = reg.installing || reg.waiting || reg.active;
    if (!w) return r('none');
    if (w.state === 'activated') return r('activated');
    w.addEventListener('statechange', () => { if (w.state === 'activated' || w.state === 'redundant') r(w.state); });
    setTimeout(() => r('timeout ' + w.state), 6000);
  }),
  (e) => 'rejected ' + e.name,
);
self.tryWs = (url) => new Promise((r) => {
  const w = new WebSocket(url);
  w.onmessage = (e) => { r(String(e.data)); w.close(); };
  w.onerror = () => r('error');
  setTimeout(() => r('timeout'), 3000);
});
</script>`;

const settle = () => new Promise((r) => setTimeout(r, 200));

describe('shared and service workers under the guard: chrome', { concurrency: false }, () => {
  let home: Site;
  let other: Site;
  let refused: Site;
  let e: ChromeEngine;
  const js = async (ctx: ReturnType<typeof makeCtx>, code: string): Promise<string> => JSON.parse(String((await e.act(ctx, { do: 'js', code })).value));
  const guarded = (id: string) => {
    const ctx = makeCtx(id);
    ctx.guard.deny = (url) => (url.includes(refused.host) ? 'refused for the test' : undefined);
    return ctx;
  };

  before(async () => {
    home = await site({ '/': PAGE, '/sw.js': SW, '/shared.js': SHARED, '/importing.js': IMPORTING });
    other = await site();
    refused = await site();
    e = createChromeEngine({ noSandbox: false });
  });
  after(async () => {
    await e?.close();
    await home?.close();
    await other?.close();
    await refused?.close();
  });

  it('a service worker registers and runs; what it fetches is put to the guard', async () => {
    const ctx = guarded('sw1');
    await e.open(ctx, { url: home.base + '/' });
    assert.equal(await js(ctx, `inSW({ kind: 'fetch', url: '${other.base}/from-sw' })`), 'status 200 page');
    assert.ok(other.hits.includes('/from-sw'), other.hits.join(' '));
    assert.equal(await js(ctx, `inSW({ kind: 'fetch', url: '${refused.base}/from-sw' })`), 'failed');
    assert.ok(ctx.guard.seen.some((s) => s.url === `${refused.base}/from-sw`), 'the request was put to the guard');
    // WebSockets: cut off at the network unless their origin was approved (a service worker has no gate to ask)
    assert.equal(await js(ctx, `inSW({ kind: 'ws', url: 'ws://${refused.host}/from-sw' })`), 'error');
    assert.equal(await js(ctx, `tryWs('ws://${other.host}/from-page')`), 'hello');
    assert.equal(await js(ctx, `inSW({ kind: 'ws', url: 'ws://${other.host}/from-sw' })`), 'hello');
    await settle();
    assert.deepEqual(refused.hits, [], 'the refused server saw no request');
    assert.deepEqual(refused.upgrades, [], 'the refused server saw no upgrade');
  });

  it("a service worker's importScripts() to a refused host fails its install; an allowed one works", async () => {
    const ctx = guarded('sw2');
    await e.open(ctx, { url: home.base + '/' });
    assert.equal(await js(ctx, `swImport('${other.base}/lib.js', '/ok/')`), 'activated');
    assert.ok(other.hits.includes('/lib.js'), other.hits.join(' '));
    assert.equal(await js(ctx, `swImport('${refused.base}/lib.js', '/no/')`), 'rejected TypeError');
    await settle();
    assert.deepEqual(refused.hits, [], 'the refused server saw no request');
  });

  it('a shared worker starts and runs; its fetches and WebSockets are put to the guard', async () => {
    const ctx = guarded('sh1');
    await e.open(ctx, { url: home.base + '/' });
    assert.equal(await js(ctx, `inShared({ kind: 'fetch', url: '${other.base}/from-shared' })`), 'status 200 page');
    assert.equal(await js(ctx, `inShared({ kind: 'fetch', url: '${refused.base}/from-shared' })`), 'failed');
    // a shared worker has the gate: an allowed socket is approved when it is opened
    assert.equal(await js(ctx, `inShared({ kind: 'ws', url: 'ws://${other.host}/from-shared' })`), 'hello');
    assert.equal(await js(ctx, `inShared({ kind: 'ws', url: 'ws://${refused.host}/from-shared' })`), 'error');
    await settle();
    assert.deepEqual(refused.hits, [], 'the refused server saw no request');
    assert.deepEqual(refused.upgrades, [], 'the refused server saw no upgrade');
    assert.ok(!home.hits.some((h) => h.includes('__agentsurf_gate')), home.hits.join(' '));
  });
});
