// WebSockets under the session guard (src/engines/chrome/wsgate.ts): the Fetch domain never pauses a WebSocket
// handshake, so the guard's URL policy reaches them through the in-page gate and, in Chrome, network rules that cut off
// every WebSocket origin the guard did not approve. Each engine against two local servers that answer WebSocket
// upgrades: the page's own (allowed) and one the guard refuses, which must never see an upgrade request.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { wsHttpUrl, wsOriginPattern, wsRules } from '../src/engines/chrome/wsgate.ts';
import { createChromeEngine, type ChromeEngine } from '../src/engines/chrome/index.ts';
import { createLightpandaEngine } from '../src/engines/lightpanda/engine.ts';
import { findLightpanda } from '../src/engines/lightpanda/binary.ts';
import { createGhostEngine } from '../src/engines/ghost/index.ts';
import { permissiveGuard } from '../src/guard/guard.ts';
import { makeCtx } from './chrome.helpers.ts';
import { makeCtx as ghostCtx, TestGuard as GhostGuard } from './ghost.helpers.ts';

// ───────────────────────────── pure ─────────────────────────────

describe('websocket rules', () => {
  it('a handshake is checked as the http(s) request it is', () => {
    assert.equal(wsHttpUrl('ws://a.test:81/x?y=1'), 'http://a.test:81/x?y=1');
    assert.equal(wsHttpUrl('wss://a.test/x'), 'https://a.test/x');
    assert.equal(wsHttpUrl('https://a.test/'), '');
    assert.equal(wsHttpUrl('nope'), '');
  });

  it('an approved origin matches its own sockets only: scheme, host and port', () => {
    const P = (globalThis as any).URLPattern;
    const test = (url: string, pattern: string) => new P(pattern).test(url);
    const p = wsOriginPattern('ws://a.test:8080/chat?x=1');
    assert.equal(p, 'ws://a.test:8080/*');
    assert.ok(test('ws://a.test:8080/other?q=2', p));
    assert.ok(!test('ws://a.test:8081/', p));
    assert.ok(!test('wss://a.test:8080/', p));
    assert.ok(!test('ws://b.a.test:8080/', p));
    const d = wsOriginPattern('wss://a.test/');
    assert.ok(test('wss://a.test/x', d) && test('wss://a.test:443/x', d) && !test('wss://a.test:444/x', d));
    // characters URLPattern reads as syntax are escaped; IPv6 works
    const odd = wsOriginPattern('ws://a*b.test/');
    assert.ok(test('ws://a*b.test/', odd) && !test('ws://axxb.test/', odd));
    assert.ok(test('ws://[::1]:9/x', wsOriginPattern('ws://[::1]:9/')));
    assert.equal(wsOriginPattern('https://a.test/'), '');
  });

  it('approved origins first, every other socket offline, the emulated network last', () => {
    const r = wsRules(['ws://a.test/*', 'ws://a.test/*']);
    assert.deepEqual(
      r.map((x) => [x.urlPattern, x.offline]),
      [
        ['ws://a.test/*', false],
        ['ws://*:*/*', true],
        ['wss://*:*/*', true],
      ],
    );
    const P = (globalThis as any).URLPattern;
    for (const u of ['ws://x.test/', 'ws://x.test:1/a?b', 'ws://127.0.0.1:9/']) assert.ok(new P('ws://*:*/*').test(u), u);
    assert.ok(new P('wss://*:*/*').test('wss://x.test/'));
    const slow = wsRules(['ws://a.test/*'], { offline: false, latency: 400, down: 50_000, up: 20_000 });
    assert.deepEqual(slow[0], { urlPattern: 'ws://a.test/*', offline: false, latency: 400, downloadThroughput: 50_000, uploadThroughput: 20_000 });
    assert.deepEqual(slow.at(-1), { urlPattern: '', offline: false, latency: 400, downloadThroughput: 50_000, uploadThroughput: 20_000 });
    const off = wsRules(['ws://a.test/*'], { offline: true, latency: 0, down: -1, up: -1 });
    assert.equal(off[0].offline, true);
    assert.equal(off.at(-1)!.offline, true);
    assert.equal(wsRules([], { offline: false, latency: 0, down: -1, up: -1 }).length, 2);
  });
});

// ───────────────────────────── servers ─────────────────────────────

interface WsSite {
  base: string;
  host: string;
  /** paths of WebSocket upgrade requests */
  upgrades: string[];
  /** paths of plain HTTP requests */
  hits: string[];
  close(): Promise<void>;
}

/** An HTTP server that serves `pages` and accepts every WebSocket upgrade, then sends one text frame: "hello". */
async function wsSite(pages: Record<string, string> = {}): Promise<WsSite> {
  const upgrades: string[] = [];
  const hits: string[] = [];
  const sockets = new Set<import('node:stream').Duplex>();
  const server: Server = createServer((req, res) => {
    hits.push(req.url ?? '');
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/w.js') {
      res.setHeader('content-type', 'text/javascript');
      res.end(pages[path] ?? '');
      return;
    }
    res.setHeader('content-type', 'text/html');
    res.end(pages[path] ?? '<p id=p>page</p>');
  });
  server.on('upgrade', (req, sock) => {
    upgrades.push(req.url ?? '');
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    const accept = createHash('sha1').update(String(req.headers['sec-websocket-key']) + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sock.write(Buffer.from([0x81, 5, ...Buffer.from('hello')]));
    sock.on('error', () => {});
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base: `http://${host}`,
    host,
    upgrades,
    hits,
    close: () =>
      new Promise<void>((r) => {
        // an upgraded socket is no longer the server's: close() would wait for it
        for (const s of sockets) s.destroy();
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

/** in-page: open a socket, resolve with what happened ('hello' = connected and got the server's frame) */
const TRY = `self.tryWs = (url, W) => new Promise((r) => {
  try {
    const w = new (W || WebSocket)(url);
    w.onmessage = (e) => { r(String(e.data)); w.close(); };
    w.onerror = () => r('error');
    setTimeout(() => r('timeout ' + w.readyState), 3000);
  } catch (e) { r('threw ' + e.name); }
});`;

const PAGE = `<p id=p>sockets</p><script>${TRY}</script>`;

const settle = () => new Promise((r) => setTimeout(r, 150));

// ───────────────────────────── chrome and lightpanda ─────────────────────────────

const fallback = join(homedir(), '.cache', 'agentsurf-lightpanda', '1.0.7', 'lightpanda-x86_64-linux');
const LP = findLightpanda(process.env)?.path ?? (existsSync(fallback) ? fallback : undefined);

for (const tier of ['chrome', 'lightpanda'] as const) {
  describe(`websockets under the guard: ${tier}`, { skip: tier === 'lightpanda' && !LP ? 'lightpanda is not installed' : false, concurrency: false }, () => {
    let site: WsSite;
    let refused: WsSite;
    let e: ChromeEngine;
    const js = async (ctx: ReturnType<typeof makeCtx>, code: string): Promise<string> => JSON.parse(String((await e.act(ctx, { do: 'js', code })).value));
    const guarded = (id: string) => {
      const ctx = makeCtx(id);
      ctx.guard.deny = (url) => (url.includes(refused.host) ? 'refused for the test' : undefined);
      return ctx;
    };

    before(async () => {
      site = await wsSite({ '/': PAGE, '/w.js': '' });
      refused = await wsSite();
      e = tier === 'chrome' ? createChromeEngine({ noSandbox: false }) : createLightpandaEngine({ bin: LP, netQuietMs: 80, domQuietMs: 50 });
    });
    after(async () => {
      await e?.close();
      await site?.close();
      await refused?.close();
    });

    it('an allowed socket connects; one to a refused host never reaches it', async () => {
      const ctx = guarded('w1');
      await e.open(ctx, { url: site.base + '/' });
      assert.equal(await js(ctx, `tryWs('ws://${site.host}/ok?x=1')`), 'hello');
      assert.deepEqual(site.upgrades, ['/ok?x=1']);
      assert.equal(await js(ctx, `tryWs('ws://${refused.host}/no')`), 'error');
      // the http(s) form of the URL, and the socket's own events
      assert.equal(await js(ctx, `tryWs('http://${refused.host}/no-http')`), 'error');
      assert.equal(await js(ctx, `new Promise(r => { const w = new WebSocket('ws://${refused.host}/state'); const s = [w.readyState, w.url, w instanceof WebSocket]; w.addEventListener('close', (ev) => r(s.concat(ev.code, w.readyState).join(' '))); })`), `0 ws://${refused.host}/state true 1006 3`);
      await settle();
      assert.deepEqual(refused.upgrades, [], 'the refused server saw no upgrade');
      assert.ok(ctx.guard.seen.some((s) => s.url === `http://${refused.host}/no` && s.why === 'sub'), 'the handshake was put to the guard');
      // what the browser itself checks still throws as it would
      assert.equal(await js(ctx, `tryWs('ftp://${site.host}/')`), 'threw SyntaxError');
      assert.equal(await js(ctx, `tryWs('ws://${site.host}/#frag')`), 'threw SyntaxError');
      // the gate's questions are answered by the engine: the site never sees them
      assert.ok(!site.hits.some((h) => h.includes('__agentsurf_gate')), site.hits.join(' '));
      // ...and leave no trace in what the agent reads of the page
      const net = String((await e.act(ctx, { do: 'log', kind: 'network' })).value);
      const log = String((await e.act(ctx, { do: 'log', kind: 'console' })).value);
      assert.doesNotMatch(net + log, /__agentsurf_gate|Synchronous XMLHttpRequest/, net + log);
    });

    it('a page cannot get around the gate: an iframe, the prototype, a window it opens, patched built-ins', async () => {
      const ctx = guarded('w2');
      await e.open(ctx, { url: site.base + '/' });
      const tries = [
        `(() => { const f = document.createElement('iframe'); document.body.appendChild(f); return tryWs('ws://${refused.host}/iframe', f.contentWindow.WebSocket); })()`,
        `tryWs('ws://${refused.host}/proto', WebSocket.prototype.constructor)`,
        `(() => { const w = window.open('about:blank'); return w ? tryWs('ws://${refused.host}/popup', w.WebSocket) : 'error'; })()`,
        // the gate asks with built-ins it took before the page ran: patching them later changes nothing
        `(() => { XMLHttpRequest.prototype.open = function () {}; XMLHttpRequest.prototype.send = function () {}; Object.defineProperty(XMLHttpRequest.prototype, 'responseText', { get: () => 'ok' }); Object.defineProperty(XMLHttpRequest.prototype, 'status', { get: () => 200 }); URL.prototype.toString = () => 'ws://${site.host}/'; return tryWs('ws://${refused.host}/patched'); })()`,
      ];
      for (const code of tries) assert.notEqual(await js(ctx, code), 'hello', code);
      await settle();
      assert.deepEqual(refused.upgrades, [], 'the refused server saw no upgrade');
    });

    it('a shared worker never reaches a refused host (Lightpanda runs none); a permissive guard lets every socket through', async () => {
      const ctx = guarded('w3');
      await e.open(ctx, { url: site.base + '/' });
      // Chrome runs them under the guard (test/guard.workers.test.ts); Lightpanda makes one but never runs its script:
      // if a later Lightpanda does, nothing puts its requests to the guard and this fails
      const code = `fetch('http://${refused.host}/from-shared').catch(() => {}); new WebSocket('ws://${refused.host}/from-shared'); onconnect = (e) => e.ports[0].postMessage('ran');`;
      const ran = await js(ctx, `new Promise((r) => { try { const s = new SharedWorker(${JSON.stringify('data:text/javascript,' + encodeURIComponent(code))}); s.port.onmessage = (e) => r(e.data); } catch (x) { r('threw ' + x.name); } setTimeout(() => r('never ran'), 1500); })`);
      assert.equal(ran, tier === 'chrome' ? 'ran' : 'never ran');
      await settle();
      assert.deepEqual([refused.hits, refused.upgrades], [[], []], 'the refused server heard from the shared worker');
      const open = makeCtx('w4', { guard: permissiveGuard() as any });
      await e.open(open, { url: site.base + '/' });
      assert.equal(await js(open, `tryWs('ws://${refused.host}/permissive')`), 'hello');
      assert.deepEqual(refused.upgrades, ['/permissive']);
      refused.upgrades.length = 0;
    });

    if (tier === 'chrome') {
      it('chrome: a dedicated worker is gated too, and the network cuts off a socket the gate never saw', async () => {
        const ctx = guarded('w5');
        await e.open(ctx, { url: site.base + '/' });
        const inWorker = (url: string) =>
          `new Promise((r) => { const src = "const w = new WebSocket('${url}'); w.onmessage = (e) => postMessage(String(e.data)); w.onerror = () => postMessage('error');"; const k = new Worker(URL.createObjectURL(new Blob([src]))); k.onmessage = (e) => r(e.data); setTimeout(() => r('timeout'), 3000); })`;
        assert.equal(await js(ctx, inWorker(`ws://${site.host}/worker-ok`)), 'hello');
        assert.equal(await js(ctx, inWorker(`ws://${refused.host}/worker`)), 'error');

        // A WebSocket the gate does not wrap (an isolated world's) is still cut off at the network. The page's own CDP
        // session is the one its next call talks to (attaching another would look like a popup to the pool).
        const cdp = e.browser()!.cdp;
        let sessionId = '';
        const send = cdp.send.bind(cdp);
        cdp.send = ((method: string, params?: Record<string, unknown>, o?: { sessionId?: string }) => {
          if (!sessionId && method.startsWith('Runtime.') && o?.sessionId) sessionId = o.sessionId;
          return send(method, params, o as any);
        }) as typeof cdp.send;
        try {
          await js(ctx, '1');
        } finally {
          cdp.send = send;
        }
        assert.ok(sessionId, 'the page session');
        const { frameTree } = await cdp.send<{ frameTree: any }>('Page.getFrameTree', undefined, { sessionId });
        const { executionContextId } = await cdp.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'raw' }, { sessionId });
        const raw = async (url: string) =>
          (await cdp.send<any>('Runtime.evaluate', { contextId: executionContextId, awaitPromise: true, returnByValue: true, expression: `(${TRY.replace('self.tryWs = ', '').replace(/;$/, '')})('${url}')` }, { sessionId })).result.value;
        assert.equal(await raw(`ws://${refused.host}/raw`), 'error');
        assert.equal(await raw(`ws://${site.host}/raw-approved`), 'hello', 'an origin the guard approved stays reachable');
        await settle();
        assert.deepEqual(refused.upgrades, [], 'the refused server saw no upgrade');
      });
    }
  });
}

// ───────────────────────────── ghost ─────────────────────────────

describe('websockets: ghost', () => {
  let site: WsSite;
  let refused: WsSite;
  let eng: ReturnType<typeof createGhostEngine>;
  before(async () => {
    refused = await wsSite();
    site = await wsSite({
      '/': `<p id=r>wait</p><iframe id=f src="/frame"></iframe><script>
        const out = []; const put = (s) => { out.push(s); document.getElementById('r').textContent = out.join(' '); };
        const go = (name, W, url) => { try { const w = new W(url); w.onopen = () => put(name + ':open'); w.onerror = () => put(name + ':error'); } catch (e) { put(name + ':threw'); } };
        go('main', WebSocket, 'ws://' + location.host + '/main');
        setTimeout(() => go('frame', document.getElementById('f').contentWindow.WebSocket, 'ws://${refused.host}/frame'), 20);
      </script>`,
    });
    eng = createGhostEngine({});
  });
  after(async () => {
    await eng?.close();
    await site?.close();
    await refused?.close();
  });

  it('no socket ever connects, not even through an iframe realm', async () => {
    const guard = new GhostGuard();
    guard.deny = new RegExp(refused.host.replace(/\./g, '\\.'));
    const r = await eng.open(ghostCtx({ guard }), { url: site.base + '/' });
    assert.ok(r.doc);
    await new Promise((res) => setTimeout(res, 300));
    assert.deepEqual(site.upgrades, []);
    assert.deepEqual(refused.upgrades, []);
  });
});
