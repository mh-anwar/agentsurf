// CDP coverage: every method the chrome engine sends (and a few it may need), tried over a raw WebSocket
// against lightpanda and against headless Chrome, on small local fixture pages plus one real page.
//
//   node bench/lightpanda/cdp-coverage.ts                 # both browsers, writes results/cdp-coverage.json and prints a table
//   node bench/lightpanda/cdp-coverage.ts --only lightpanda
//
// Each probe returns one of: ok | error (the browser answered with an error) | ignored (accepted, no effect, or the
// expected event never came) | wrong (a result, but not what Chrome gives) | n/a. The detail says what was seen.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { Conn, delay, poll, startChrome, startLightpanda, type Running } from './cdp.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

// ───────────────────────────── fixture server ─────────────────────────────

function fixture(): Promise<{ url: string; other: string; seen: string[]; close(): void }> {
  const seen: string[] = [];
  const page = (body: string, head = '') => `<!doctype html><html><head><meta charset="utf-8"><title>fixture</title>${head}</head><body>${body}</body></html>`;
  const handler = (otherRef: { url: string }) => (req: IncomingMessage, res: ServerResponse) => {
    const u = new URL(req.url!, 'http://x');
    seen.push(req.method + ' ' + u.pathname + (req.headers['x-test'] ? ' x-test=' + req.headers['x-test'] : ''));
    const html = (s: string, extra: Record<string, string | string[]> = {}) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...extra });
      res.end(s);
    };
    switch (u.pathname) {
      case '/page':
        return html(
          page(
            `<h1 id="h">Fixture page</h1>
<div id="box" style="position:absolute;left:30px;top:80px;width:200px;height:50px;background:#eee">box</div>
<button id="b" style="position:absolute;left:30px;top:150px;width:120px;height:40px" onclick="window.__clicks.push({x:event.clientX,y:event.clientY,trusted:event.isTrusted})">Press</button>
<input id="t" style="position:absolute;left:30px;top:210px;width:200px;height:24px" onkeydown="window.__keys.push(event.key)">
<input id="f" type="file" style="position:absolute;left:30px;top:250px">
<a id="dl" href="/download" style="position:absolute;left:30px;top:290px">download</a>
<div id="wide" style="position:absolute;left:0;top:330px;width:3000px;height:10px"></div>
<p id="pre"></p>
<script>window.__clicks=[];window.__keys=[];document.getElementById('pre').textContent=String(window.__pre);console.log('hello-console');document.cookie='js=1';</script>`,
          ),
          { 'set-cookie': 'srv=1; Path=/' },
        );
      case '/sub':
        return html(page(`<p id="r">waiting</p><script>fetch('/api').then(r=>r.text()).then(t=>{document.getElementById('r').textContent='api:'+t}).catch(e=>{document.getElementById('r').textContent='failed:'+e})</script>`));
      case '/api':
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{"real":true}');
      case '/headers':
        return html(page(`<pre id="hd">${JSON.stringify(req.headers).replace(/</g, '&lt;')}</pre>`));
      case '/auth': {
        const a = req.headers.authorization;
        if (a !== 'Basic ' + Buffer.from('u:p').toString('base64')) {
          res.writeHead(401, { 'www-authenticate': 'Basic realm="x"', 'content-type': 'text/html' });
          return res.end(page('<p id="a">denied</p>'));
        }
        return html(page('<p id="a">granted</p>'));
      }
      case '/download':
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="f.bin"' });
        return res.end(Buffer.alloc(2048, 1));
      case '/frames':
        return html(page(`<p>outer</p><iframe id="same" src="/frame"></iframe><iframe id="cross" src="${otherRef.url}/frame"></iframe>`));
      case '/frame':
        return html(page('<p id="inframe">frame text</p>'));
      case '/popup':
        return html(page(`<button id="o" onclick="window.__w=String(window.open('/frame','_blank'))">open</button>`));
      case '/dialog':
        return html(page(`<button id="d" onclick="window.__r=confirm('sure?')">ask</button><script>window.__r='unset'</script>`));
      case '/history':
        return html(page(`<p>history</p><a id="hash" href="#sec">hash</a>`));
      case '/err':
        return html(page(`<script>setTimeout(()=>{throw new Error('boom-uncaught')},10)</script>`));
      case '/form':
        return html(page(`<form action="/headers" method="get"><input id="q" name="q"></form>`));
      case '/flow':
        return html(
          page(
            `<div style="max-width:600px;margin:0 auto;font:16px/20px sans-serif"><h2 id="h2" style="margin:0">Title</h2><p id="p1" style="margin:0">${'word '.repeat(80)}</p>
<div style="display:flex;gap:10px"><span id="c1" style="flex:1">a</span><span id="c2" style="flex:1">b</span><span id="c3" style="flex:1">c</span></div>
<button id="fb">Go</button></div>`,
            '<link rel="stylesheet" href="/s.css">',
          ),
        );
      case '/s.css':
        res.writeHead(200, { 'content-type': 'text/css' });
        return res.end('.ext{display:none} #p1{color:rgb(1,2,3)}');
      case '/styles':
        return html(
          page(
            `<p id="s1" class="ext">ext css hidden</p><p id="s2" style="opacity:0">opacity</p><p id="s3" style="font-size:0">fontsize</p><p id="s4" style="clip-path:inset(100%)">clip</p><p id="s5" style="visibility:hidden">vis</p>`,
            '<link rel="stylesheet" href="/s.css">',
          ),
        );
      case '/media':
        return html(page(`<p id="m"></p><script>document.getElementById('m').textContent=[matchMedia('(prefers-color-scheme: dark)').matches,matchMedia('print').matches,innerWidth,innerHeight,Intl.DateTimeFormat().resolvedOptions().locale,Intl.DateTimeFormat().resolvedOptions().timeZone,navigator.userAgent,'ontouchstart' in window].join('|')</script>`));
      default:
        res.writeHead(404);
        return res.end('nope');
    }
  };
  return new Promise((resolve) => {
    const ref = { url: '' };
    const a = createServer(handler(ref));
    const b = createServer(handler(ref));
    a.listen(0, '127.0.0.1', () => {
      b.listen(0, '127.0.0.1', () => {
        // a second origin: a different host name too, so the cross-origin iframe really is cross-site
        ref.url = `http://localhost:${(b.address() as any).port}`;
        resolve({
          url: `http://127.0.0.1:${(a.address() as any).port}`,
          other: ref.url,
          seen,
          close() {
            a.close();
            b.close();
          },
        });
      });
    });
  });
}

// ───────────────────────────── harness ─────────────────────────────

type Status = 'ok' | 'error' | 'ignored' | 'wrong' | 'n/a';
interface Row {
  method: string;
  used: string;
  status: Status;
  detail: string;
}

interface Pg {
  c: Conn;
  sid: string;
  targetId: string;
  ctx: string;
  send: <T = any>(m: string, p?: object, ms?: number) => Promise<T>;
  ev: <T = any>(expr: string, opts?: object) => Promise<T>;
  nav: (url: string, ms?: number) => Promise<void>;
  close: () => Promise<void>;
}

async function newPage(c: Conn, opts: { autoAttach?: boolean; context?: boolean } = {}): Promise<Pg> {
  let ctx = '';
  if (opts.context !== false) ctx = (await c.send('Target.createBrowserContext', { disposeOnDetach: false })).browserContextId;
  const seenAttach: any[] = [];
  const offA = c.on('Target.attachedToTarget', (q) => seenAttach.push(q));
  const { targetId } = await c.send('Target.createTarget', ctx ? { url: 'about:blank', browserContextId: ctx } : { url: 'about:blank' });
  const at = await poll(() => seenAttach.find((q) => q.targetInfo?.targetId === targetId), 1500);
  offA();
  let sid = at?.sessionId ?? '';
  if (!sid) sid = (await c.send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  const send = <T,>(m: string, p: object = {}, ms = 8000) => c.send<T>(m, p, sid, ms);
  await send('Runtime.runIfWaitingForDebugger').catch(() => {});
  await send('Page.enable');
  await send('Runtime.enable');
  // the engine's viewport (page.ts:317), so both browsers lay out at the same width
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }).catch(() => {});
  const ev = async <T,>(expression: string, o: object = {}) => {
    const r = await send<any>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, ...o });
    if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
    return r.result?.value as T;
  };
  const nav = async (url: string, ms = 10_000) => {
    const loaded = c.wait(`Page.loadEventFired@${sid}`, ms);
    const r = await send<any>('Page.navigate', { url }, ms);
    if (r.errorText) throw new Error('navigate: ' + r.errorText);
    await loaded;
  };
  return {
    c,
    sid,
    targetId,
    ctx,
    send,
    ev,
    nav,
    async close() {
      await c.send('Target.closeTarget', { targetId }).catch(() => {});
      if (ctx) await c.send('Target.disposeBrowserContext', { browserContextId: ctx }).catch(() => {});
    },
  };
}

const s = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
const clip = (t: string, n = 160) => (t.length > n ? t.slice(0, n - 1) + '…' : t);

async function probes(c: Conn, fx: { url: string; other: string; seen: string[] }, label: string): Promise<Row[]> {
  const rows: Row[] = [];
  const add = (method: string, used: string, status: Status, detail: unknown) => {
    rows.push({ method, used, status, detail: clip(s(detail ?? '').replace(/\s+/g, ' ')) });
    console.error(`[${label}] ${status.padEnd(7)} ${method}  ${clip(s(detail ?? ''), 100)}`);
  };
  /** run one probe; a thrown CDP error becomes status=error */
  const t = async (method: string, used: string, fn: () => Promise<[Status, unknown]>) => {
    try {
      const [st, d] = await fn();
      add(method, used, st, d);
    } catch (e: any) {
      add(method, used, 'error', e?.message ?? String(e));
    }
  };

  await t('Browser.getVersion', 'launch.ts:639 handshake', async () => {
    const v = await c.send('Browser.getVersion');
    return ['ok', `${v.product} / ${v.userAgent}`];
  });

  await t('Target.setAutoAttach', 'pool.ts:278 every page attached paused', async () => {
    await c.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'page', exclude: false }] });
    const ctx = (await c.send('Target.createBrowserContext', { disposeOnDetach: false })).browserContextId;
    const att = c.wait('Target.attachedToTarget', 3000);
    const { targetId } = await c.send('Target.createTarget', { url: 'about:blank', browserContextId: ctx });
    const p = await att;
    await c.send('Target.closeTarget', { targetId }).catch(() => {});
    await c.send('Target.disposeBrowserContext', { browserContextId: ctx }).catch(() => {});
    if (!p) return ['ignored', 'accepted, but no Target.attachedToTarget event for a new page'];
    return ['ok', `attachedToTarget fired, waitingForDebugger=${p.waitingForDebugger}`];
  });

  // ── contexts ──
  await t('Target.createBrowserContext (x2 at once)', 'pool.ts:504 one isolated context per session', async () => {
    const a = await newPage(c);
    let b: Pg | undefined;
    try {
      b = await newPage(c);
    } catch (e: any) {
      await a.close();
      return ['error', 'second context while the first is open: ' + e.message];
    }
    try {
      await a.nav(fx.url + '/page');
      await b.nav(fx.url + '/history');
      const ta = await a.ev<string>('document.body.innerText.slice(0,30)');
      const tb = await b.ev<string>('document.body.innerText.slice(0,30)');
      const ca = await a.ev<string>('document.cookie');
      const cb = await b.ev<string>('document.cookie');
      const okDocs = /Fixture/.test(ta) && /history/.test(tb);
      const isolated = !/srv=1/.test(cb);
      return [okDocs && isolated ? 'ok' : 'wrong', `A="${ta.slice(0, 14)}" B="${tb.slice(0, 14)}" cookies A="${ca}" B="${cb}"`];
    } finally {
      await a.close();
      await b.close();
    }
  });

  await t('Target.createTarget (2 pages, 1 context)', 'popups / tabs() in one session', async () => {
    const a = await newPage(c);
    try {
      const r = await c.send('Target.createTarget', { url: 'about:blank', browserContextId: a.ctx });
      await c.send('Target.closeTarget', { targetId: r.targetId }).catch(() => {});
      return ['ok', 'second page in the same context'];
    } finally {
      await a.close();
    }
  });

  await t('Target.getTargets', 'engine.ts:898 tabs()', async () => {
    const a = await newPage(c);
    try {
      await a.nav(fx.url + '/history');
      const r = await c.send('Target.getTargets');
      const mine = (r.targetInfos ?? []).find((x: any) => x.targetId === a.targetId);
      return [mine ? 'ok' : 'wrong', `${r.targetInfos?.length} targets listed; the open page ${mine ? 'is listed, url ' + mine.url : 'is missing'}`];
    } finally {
      await a.close();
    }
  });

  // ── one page for most probes ──
  const p = await newPage(c);
  const P = (m: string, used: string, fn: () => Promise<[Status, unknown]>) => t(m, used, fn);

  await P('Network.enable', 'page.ts:314', async () => (await p.send('Network.enable', { maxTotalBufferSize: 6_000_000, maxResourceBufferSize: 3_000_000 }), ['ok', '']));
  await P('Log.enable', 'page.ts:321', async () => (await p.send('Log.enable'), ['ok', '']));
  await P('Emulation.setFocusEmulationEnabled', 'page.ts:318', async () => (await p.send('Emulation.setFocusEmulationEnabled', { enabled: true }), ['ok', 'accepted']));
  await P('Page.setInterceptFileChooserDialog', 'page.ts:319', async () => (await p.send('Page.setInterceptFileChooserDialog', { enabled: true }), ['ok', 'accepted']));

  await P('Page.addScriptToEvaluateOnNewDocument', 'page.ts:320 helper boot (isolated world) + probes', async () => {
    const main = await p.send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__pre="early"' });
    const iso = await p.send('Page.addScriptToEvaluateOnNewDocument', { source: 'self.__isoMark=1', worldName: 'awtest' });
    await p.nav(fx.url + '/page');
    const pre = await p.ev<string>('document.getElementById("pre").textContent');
    let isoSeen = 'n/a';
    try {
      const w = await p.send('Page.createIsolatedWorld', { frameId: p.targetId, worldName: 'awtest' });
      const r = await p.send('Runtime.evaluate', { expression: 'typeof self.__isoMark', contextId: w.executionContextId, returnByValue: true });
      isoSeen = r.result?.value;
    } catch (e: any) {
      isoSeen = 'createIsolatedWorld failed: ' + e.message;
    }
    await p.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: main.identifier }).catch(() => {});
    await p.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: iso.identifier }).catch(() => {});
    const ok = pre === 'early' && isoSeen === 'number';
    return [ok ? 'ok' : 'wrong', `main-world script ran before page script: ${pre === 'early'}; worldName script visible in that world: ${isoSeen}`];
  });

  await P('Page.removeScriptToEvaluateOnNewDocument', 'page.ts:763 setUA/extra scripts', async () => {
    const r = await p.send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__pre="again"' });
    await p.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: r.identifier });
    await p.nav(fx.url + '/page');
    const pre = await p.ev<string>('document.getElementById("pre").textContent');
    return [pre === 'undefined' ? 'ok' : 'wrong', `after removal the page saw __pre=${pre}`];
  });

  await P('Page.createIsolatedWorld', 'page.ts:1292 all engine helpers run here', async () => {
    await p.ev('window.__mainOnly = 7');
    const w = await p.send('Page.createIsolatedWorld', { frameId: p.targetId, worldName: 'iso2' });
    const r = await p.send('Runtime.evaluate', { expression: '[typeof window.__mainOnly, document.getElementById("h").textContent]', contextId: w.executionContextId, returnByValue: true });
    const v = r.result?.value;
    return [v?.[0] === 'undefined' && v?.[1] === 'Fixture page' ? 'ok' : 'wrong', `world sees page global: ${v?.[0] !== 'undefined'}; DOM: ${v?.[1]}`];
  });

  await P('Runtime.evaluate (awaitPromise, returnByValue, userGesture)', 'page.ts:1304', async () => {
    const r = await p.send('Runtime.evaluate', { expression: 'new Promise(r=>setTimeout(()=>r({a:[1,2]}),20))', awaitPromise: true, returnByValue: true, userGesture: true });
    return [s(r.result?.value) === '{"a":[1,2]}' ? 'ok' : 'wrong', r.result?.value];
  });

  await P('Runtime.callFunctionOn / releaseObject / releaseObjectGroup', 'page.ts:979, engine.ts:537', async () => {
    const r = await p.send('Runtime.evaluate', { expression: 'document.getElementById("h")', objectGroup: 'g1' });
    const id = r.result?.objectId;
    if (!id) return ['wrong', 'no objectId for an element'];
    const f = await p.send('Runtime.callFunctionOn', { objectId: id, functionDeclaration: 'function(){return this.textContent}', returnByValue: true });
    await p.send('Runtime.releaseObject', { objectId: id });
    await p.send('Runtime.releaseObjectGroup', { objectGroup: 'g1' });
    return [f.result?.value === 'Fixture page' ? 'ok' : 'wrong', f.result?.value];
  });

  await P('Runtime.consoleAPICalled', 'page.ts:448 console log for expect(console=0)', async () => {
    const got = c.wait(`Runtime.consoleAPICalled@${p.sid}`, 3000, (q) => s(q.args?.[0]?.value).includes('hello-console'));
    const log = c.wait(`Log.entryAdded@${p.sid}`, 3000);
    await p.nav(fx.url + '/page');
    const [a, b] = await Promise.all([got, log]);
    return [a ? 'ok' : 'ignored', `consoleAPICalled: ${!!a}; Log.entryAdded: ${!!b}`];
  });

  await P('Runtime.exceptionThrown', 'page.ts:458 page errors', async () => {
    const got = c.wait(`Runtime.exceptionThrown@${p.sid}`, 3000);
    await p.nav(fx.url + '/err');
    const e = await got;
    return [e ? 'ok' : 'ignored', e ? clip(e.exceptionDetails?.exception?.description ?? e.exceptionDetails?.text ?? '', 80) : 'no event for an uncaught error'];
  });

  await P('Runtime.executionContextCreated/Destroyed/Cleared', 'page.ts:438-445 world bookkeeping', async () => {
    const cr = c.wait(`Runtime.executionContextCreated@${p.sid}`, 3000);
    const cl = c.wait(`Runtime.executionContextsCleared@${p.sid}`, 3000);
    const de = c.wait(`Runtime.executionContextDestroyed@${p.sid}`, 3000);
    await p.nav(fx.url + '/page');
    const [a, b, d] = await Promise.all([cr, cl, de]);
    return [a && (b || d) ? 'ok' : 'ignored', `created=${!!a} cleared=${!!b} destroyed=${!!d}`];
  });

  await P('Runtime.addBinding', 'not used today (would replace polling)', async () => {
    await p.send('Runtime.addBinding', { name: '__awBind' });
    const got = c.wait(`Runtime.bindingCalled@${p.sid}`, 2000);
    await p.ev('typeof __awBind === "function" ? (__awBind("x"), 1) : 0');
    const e = await got;
    return [e ? 'ok' : 'ignored', e ? `payload=${e.payload}` : 'binding not called / no event'];
  });

  // ── navigation and lifecycle ──
  await P('Page lifecycle events', 'page.ts:346-403 settle / waiter', async () => {
    const names = ['frameStartedLoading', 'frameNavigated', 'domContentEventFired', 'loadEventFired', 'frameStoppedLoading'];
    const got = names.map((n) => c.wait(`Page.${n}@${p.sid}`, 5000));
    await p.send('Page.navigate', { url: fx.url + '/history' });
    const r = await Promise.all(got);
    const missing = names.filter((_, i) => !r[i]);
    return [missing.length ? 'ignored' : 'ok', missing.length ? 'missing: ' + missing.join(', ') : 'all five events'];
  });

  await P('Page.navigatedWithinDocument', 'page.ts:394 SPA / hash navigation', async () => {
    const got = c.wait(`Page.navigatedWithinDocument@${p.sid}`, 3000);
    await p.ev('history.pushState({}, "", "/history?pushed=1"); 1');
    const e = await got;
    return [e ? 'ok' : 'ignored', e ? e.url : 'no event after history.pushState'];
  });

  await P('Page.frameRequestedNavigation', 'page.ts:359 script-started navigation', async () => {
    const got = c.wait(`Page.frameRequestedNavigation@${p.sid}`, 3000);
    const loaded = c.wait(`Page.loadEventFired@${p.sid}`, 5000);
    await p.ev(`location.href = ${JSON.stringify(fx.url + '/page')}; 1`);
    const e = await got;
    await loaded;
    return [e ? 'ok' : 'ignored', e ? e.reason : 'no event for location.href='];
  });

  await P('Page.getNavigationHistory / navigateToHistoryEntry', 'engine.ts:501 back()/forward()', async () => {
    await p.nav(fx.url + '/history');
    await p.nav(fx.url + '/page');
    const h = await p.send('Page.getNavigationHistory');
    const cur = h.currentIndex;
    const prev = h.entries?.[cur - 1];
    if (!prev) return ['wrong', `entries=${h.entries?.length} currentIndex=${cur}`];
    const loaded = c.wait(`Page.loadEventFired@${p.sid}`, 5000);
    await p.send('Page.navigateToHistoryEntry', { entryId: prev.id });
    await loaded;
    const u = await p.ev<string>('location.pathname');
    return [u === '/history' ? 'ok' : 'wrong', `entries=${h.entries.length} back -> ${u}`];
  });

  await P('Page.stopLoading', 'page.ts:1035 navigation timeout', async () => (await p.send('Page.stopLoading'), ['ok', 'accepted']));

  // ── network ──
  await P('Network events (requestWillBeSent/responseReceived/loadingFinished)', 'page.ts:488-541 settle + requests log', async () => {
    const a = c.wait(`Network.requestWillBeSent@${p.sid}`, 4000, (q) => /\/api$/.test(q.request?.url));
    const b = c.wait(`Network.responseReceived@${p.sid}`, 4000, (q) => /\/api$/.test(q.response?.url));
    const d = c.wait(`Network.loadingFinished@${p.sid}`, 4000);
    await p.nav(fx.url + '/sub');
    const [x, y, z] = await Promise.all([a, b, d]);
    return [x && y && z ? 'ok' : 'ignored', `requestWillBeSent=${!!x} (type ${x?.type}) responseReceived=${!!y} status=${y?.response?.status} loadingFinished=${!!z}`];
  });

  await P('Network.loadingFailed', 'page.ts:541 failed requests', async () => {
    const got = c.wait(`Network.loadingFailed@${p.sid}`, 4000);
    await p.ev(`fetch('http://127.0.0.1:1/nothing').catch(()=>0)`);
    const e = await got;
    return [e ? 'ok' : 'ignored', e ? e.errorText : 'no event'];
  });

  await P('Network.getResponseBody', 'page.ts:947 non-HTML documents (JSON, text)', async () => {
    let reqId = '';
    const off = c.on(`Network.responseReceived@${p.sid}`, (q) => {
      if (/\/api$/.test(q.response?.url)) reqId = q.requestId;
    });
    await p.nav(fx.url + '/api');
    off();
    if (!reqId) return ['ignored', 'no responseReceived for the document'];
    await delay(200);
    const r = await p.send('Network.getResponseBody', { requestId: reqId });
    return [r.body?.includes('real') ? 'ok' : 'wrong', clip(r.body ?? '', 60)];
  });

  await P('Network.setExtraHTTPHeaders', 'page.ts:757 headers()', async () => {
    await p.send('Network.setExtraHTTPHeaders', { headers: { 'X-Test': 'yes' } });
    await p.nav(fx.url + '/headers');
    const t = await p.ev<string>('document.body.innerText');
    await p.send('Network.setExtraHTTPHeaders', { headers: {} });
    return [/x-test/.test(t) ? 'ok' : 'ignored', /x-test/.test(t) ? 'header reached the server' : 'header not sent'];
  });

  await P('Emulation.setUserAgentOverride', 'page.ts:740 UA (agentsurf sends a Chrome-like one)', async () => {
    const r1 = await p.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (X11) Chrome/124 agentsurf-test' }).then(() => 'accepted', (e) => 'error: ' + e.message);
    await p.nav(fx.url + '/headers');
    const t1 = await p.ev<string>('navigator.userAgent');
    await p.send('Emulation.setUserAgentOverride', { userAgent: 'agentsurf-test/1' }).catch(() => {});
    await p.nav(fx.url + '/headers');
    const t2 = await p.ev<string>('navigator.userAgent');
    const hdr = await p.ev<string>('document.body.innerText');
    const mozOk = t1.includes('agentsurf-test');
    const plainOk = t2.includes('agentsurf-test') && hdr.includes('agentsurf-test');
    return [mozOk && plainOk ? 'ok' : 'ignored', `Mozilla UA ${r1}, applied=${mozOk}; plain UA applied=${plainOk} (navigator.userAgent=${clip(t2, 50)})`];
  });

  await P('Network.setBlockedURLs', 'page.ts:790 tracker block list', async () => {
    await p.send('Network.setBlockedURLs', { urls: ['*/api'] });
    await p.nav(fx.url + '/sub');
    await delay(300);
    const t = await p.ev<string>('document.getElementById("r").textContent');
    await p.send('Network.setBlockedURLs', { urls: [] });
    return [/failed/.test(t) ? 'ok' : 'ignored', `page saw: ${t}`];
  });

  await P('Network.emulateNetworkConditions', 'page.ts:829 emulate(network=…)', async () => (await p.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }), ['ok', 'accepted']));

  // ── Fetch (SSRF guard, route(), auth) ──
  await P('Fetch.enable + requestPaused + continueRequest', 'page.ts:316/551 SSRF guard: every request paused in Node', async () => {
    await p.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }], handleAuthRequests: true });
    const paused: string[] = [];
    const off = c.on(`Fetch.requestPaused@${p.sid}`, (q) => {
      paused.push(`${q.resourceType}:${new URL(q.request.url).pathname}`);
      void p.send('Fetch.continueRequest', { requestId: q.requestId }).catch(() => {});
    });
    try {
      await p.nav(fx.url + '/sub');
      await delay(400);
      const t = await p.ev<string>('document.getElementById("r").textContent');
      const doc = paused.some((x) => x.endsWith('/sub'));
      const sub = paused.some((x) => x.endsWith('/api'));
      return [doc && sub && /api:/.test(t) ? 'ok' : 'wrong', `paused: ${paused.join(', ') || 'none'}; page: ${t}`];
    } finally {
      off();
    }
  });

  await P('Fetch.failRequest', 'page.ts:567 guard blocks a request', async () => {
    const off = c.on(`Fetch.requestPaused@${p.sid}`, (q) => {
      if (/\/api$/.test(q.request.url)) void p.send('Fetch.failRequest', { requestId: q.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
      else void p.send('Fetch.continueRequest', { requestId: q.requestId }).catch(() => {});
    });
    try {
      const before = fx.seen.filter((x) => x.endsWith('/api')).length;
      await p.nav(fx.url + '/sub');
      await delay(400);
      const t = await p.ev<string>('document.getElementById("r").textContent');
      const reached = fx.seen.filter((x) => x.endsWith('/api')).length - before;
      return [/failed/.test(t) && !reached ? 'ok' : 'wrong', `page: ${t}; server hits for /api: ${reached}`];
    } finally {
      off();
    }
  });

  await P('Fetch.failRequest (document)', 'page.ts:567 guard blocks a navigation', async () => {
    const off = c.on(`Fetch.requestPaused@${p.sid}`, (q) => {
      if (/\/headers$/.test(q.request.url)) void p.send('Fetch.failRequest', { requestId: q.requestId, errorReason: 'AccessDenied' }).catch(() => {});
      else void p.send('Fetch.continueRequest', { requestId: q.requestId }).catch(() => {});
    });
    try {
      const before = fx.seen.filter((x) => x.includes('/headers')).length;
      const r = await p.send('Page.navigate', { url: fx.url + '/headers' }).catch((e) => ({ errorText: 'threw ' + e.message }));
      await delay(500);
      const reached = fx.seen.filter((x) => x.includes('/headers')).length - before;
      return [r.errorText && !reached ? 'ok' : 'wrong', `navigate errorText=${r.errorText ?? 'none'}; server hits: ${reached}`];
    } finally {
      off();
    }
  });

  await P('Fetch.fulfillRequest', 'page.ts:607 route() mocks', async () => {
    const off = c.on(`Fetch.requestPaused@${p.sid}`, (q) => {
      if (/\/api$/.test(q.request.url))
        void p.send('Fetch.fulfillRequest', { requestId: q.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from('{"mocked":1}').toString('base64') }).catch(() => {});
      else void p.send('Fetch.continueRequest', { requestId: q.requestId }).catch(() => {});
    });
    try {
      await p.nav(fx.url + '/sub');
      await delay(400);
      const t = await p.ev<string>('document.getElementById("r").textContent');
      return [/mocked/.test(t) ? 'ok' : 'wrong', `page: ${t}`];
    } finally {
      off();
    }
  });

  await P('Fetch.continueRequest (modified headers/url)', 'page.ts:632-660 POST reshaping, header changes', async () => {
    const off = c.on(`Fetch.requestPaused@${p.sid}`, (q) => {
      if (/\/headers$/.test(q.request.url)) {
        const headers = Object.entries(q.request.headers).map(([name, value]) => ({ name, value: String(value) }));
        headers.push({ name: 'X-Test', value: 'via-fetch' });
        void p.send('Fetch.continueRequest', { requestId: q.requestId, headers }).catch(() => {});
      } else void p.send('Fetch.continueRequest', { requestId: q.requestId }).catch(() => {});
    });
    try {
      await p.nav(fx.url + '/headers');
      const t = await p.ev<string>('document.body.innerText');
      return [/via-fetch/.test(t) ? 'ok' : 'ignored', /via-fetch/.test(t) ? 'header added' : 'header change ignored'];
    } finally {
      off();
    }
  });

  await P('Fetch.authRequired + continueWithAuth', 'page.ts:552/696 auth()', async () => {
    let asked = false;
    const off1 = c.on(`Fetch.requestPaused@${p.sid}`, (q) => void p.send('Fetch.continueRequest', { requestId: q.requestId }).catch(() => {}));
    const off2 = c.on(`Fetch.authRequired@${p.sid}`, (q) => {
      asked = true;
      void p.send('Fetch.continueWithAuth', { requestId: q.requestId, authChallengeResponse: { response: 'ProvideCredentials', username: 'u', password: 'p' } }).catch(() => {});
    });
    try {
      await p.nav(fx.url + '/auth');
      const t = await p.ev<string>('document.body.innerText');
      return [asked && /granted/.test(t) ? 'ok' : asked ? 'wrong' : 'ignored', `authRequired fired=${asked}; page: ${t.trim()}`];
    } finally {
      off1();
      off2();
    }
  });

  await P('Fetch.enable (resourceType patterns)', 'intercept.ts:46 narrowed patterns (Document + dropped types)', async () => {
    await p.send('Fetch.enable', { patterns: [{ resourceType: 'Document', requestStage: 'Request' }, { resourceType: 'Font', requestStage: 'Request' }] });
    const paused: string[] = [];
    const off = c.on(`Fetch.requestPaused@${p.sid}`, (q) => {
      paused.push(`${q.resourceType}:${new URL(q.request.url).pathname}`);
      void p.send('Fetch.continueRequest', { requestId: q.requestId }).catch(() => {});
    });
    try {
      await p.nav(fx.url + '/sub');
      await delay(400);
      const sub = paused.some((x) => x.endsWith('/api'));
      return [paused.length && !sub ? 'ok' : 'wrong', `paused: ${paused.join(', ') || 'none'} (the fetch() to /api should not be)`];
    } finally {
      off();
      await p.send('Fetch.disable').catch(() => {});
    }
  });

  // ── storage ──
  await P('Storage.getCookies / setCookies (browserContextId)', 'page.ts:1411/1452 cookies(), session save/restore', async () => {
    await p.nav(fx.url + '/page');
    const g = await c.send('Storage.getCookies', p.ctx ? { browserContextId: p.ctx } : {});
    const names = (g.cookies ?? []).map((k: any) => k.name).sort();
    await c.send('Storage.setCookies', { cookies: [{ name: 'set1', value: 'v', domain: '127.0.0.1', path: '/' }], ...(p.ctx ? { browserContextId: p.ctx } : {}) });
    await p.nav(fx.url + '/headers');
    const t = await p.ev<string>('document.body.innerText');
    const sent = /set1=v/.test(t);
    return [names.includes('srv') && names.includes('js') && sent ? 'ok' : 'wrong', `read: [${names.join(',')}]; set cookie sent to server: ${sent}`];
  });

  await P('Network.setCookies / getCookies / deleteCookies', 'page.ts:1447 cookie clearing', async () => {
    await p.send('Network.setCookies', { cookies: [{ name: 'n1', value: 'x', domain: '127.0.0.1', path: '/' }] });
    const g = await p.send('Network.getCookies', { urls: [fx.url + '/'] });
    const has = (g.cookies ?? []).some((k: any) => k.name === 'n1');
    await p.send('Network.deleteCookies', { name: 'n1', domain: '127.0.0.1', path: '/' });
    const g2 = await p.send('Network.getCookies', { urls: [fx.url + '/'] });
    const gone = !(g2.cookies ?? []).some((k: any) => k.name === 'n1');
    return [has && gone ? 'ok' : 'wrong', `set+get: ${has}; deleted: ${gone}`];
  });

  await P('localStorage (via page) across navigation', 'session save/restore, sites that keep state', async () => {
    await p.nav(fx.url + '/page');
    await p.ev('localStorage.setItem("k","v1"); sessionStorage.setItem("s","v2"); 1');
    await p.nav(fx.url + '/history');
    const v = await p.ev<string>('[localStorage.getItem("k"), sessionStorage.getItem("s")].join(",")');
    return [v === 'v1,v2' ? 'ok' : 'wrong', `after navigation: ${v}`];
  });

  await P('DOMStorage.getDOMStorageItems', 'not used today (session export)', async () => {
    await p.send('DOMStorage.enable');
    const r = await p.send('DOMStorage.getDOMStorageItems', { storageId: { securityOrigin: fx.url, isLocalStorage: true } });
    return [s(r.entries).includes('v1') ? 'ok' : 'wrong', s(r.entries)];
  });

  // ── layout and pixels ──
  await P('getBoundingClientRect (in page)', 'inpage.ts aim/rect: every click target, visibility, overflow', async () => {
    await p.nav(fx.url + '/page');
    const r = await p.ev<any>('(()=>{const r=document.getElementById("box").getBoundingClientRect();const b=document.getElementById("b").getBoundingClientRect();return {box:[r.x,r.y,r.width,r.height],btn:[b.x,b.y,b.width,b.height],sw:document.documentElement.scrollWidth,iw:innerWidth,ih:innerHeight,efp:(document.elementFromPoint(90,170)||{}).id||null}})()');
    const right = s(r.box) === '[30,80,200,50]' && s(r.btn) === '[30,150,120,40]';
    return [right ? 'ok' : 'wrong', r];
  });

  await P('getBoundingClientRect (normal flow, no explicit sizes)', 'inpage.ts aim/rect on real pages', async () => {
    await p.nav(fx.url + '/flow');
    const r = await p.ev<any>('(()=>{const g=(id)=>{const r=document.getElementById(id).getBoundingClientRect();return [Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)]};return {iw:innerWidth,h2:g("h2"),p1:g("p1"),c1:g("c1"),c2:g("c2"),c3:g("c3"),btn:g("fb")}})()');
    return ['ok', r];
  });

  await P('getComputedStyle (external CSS, opacity, font-size, clip-path)', 'inpage visibility checks, audit contrast', async () => {
    await p.nav(fx.url + '/styles');
    const r = await p.ev<any>('(()=>{const o={};for(const id of ["s1","s2","s3","s4","s5"]){const e=document.getElementById(id);const cs=getComputedStyle(e);o[id]=[cs.display,cs.opacity,cs.fontSize,cs.clipPath,cs.visibility,e.offsetHeight].join(",")}return o})()');
    return ['ok', r];
  });

  await P('Emulation.setDeviceMetricsOverride', 'page.ts:317/824 viewport, shot(widths=), overflow(widths=)', async () => {
    await p.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 700, deviceScaleFactor: 1, mobile: false });
    await p.nav(fx.url + '/media');
    const m = await p.ev<string>('document.getElementById("m").textContent');
    const [, , w, h] = m.split('|');
    await p.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    return [w === '375' && h === '700' ? 'ok' : 'ignored', `innerWidth x innerHeight = ${w} x ${h}`];
  });

  await P('Emulation.setEmulatedMedia', 'page.ts:828 emulate(dark=1, print)', async () => {
    await p.send('Emulation.setEmulatedMedia', { media: 'print', features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await p.nav(fx.url + '/media');
    const m = await p.ev<string>('document.getElementById("m").textContent');
    await p.send('Emulation.setEmulatedMedia', { media: '', features: [] });
    const [dark, print] = m.split('|');
    return [dark === 'true' && print === 'true' ? 'ok' : 'ignored', `dark=${dark} print=${print}`];
  });

  await P('Emulation.setLocaleOverride / setTimezoneOverride', 'page.ts:826-827 emulate(locale, timezone)', async () => {
    const a = await p.send('Emulation.setLocaleOverride', { locale: 'de-DE' }).then(() => 'ok', (e) => 'err ' + e.message);
    const b = await p.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Tokyo' }).then(() => 'ok', (e) => 'err ' + e.message);
    await p.nav(fx.url + '/media');
    const m = (await p.ev<string>('document.getElementById("m").textContent')).split('|');
    await p.send('Emulation.setLocaleOverride', {}).catch(() => {});
    await p.send('Emulation.setTimezoneOverride', { timezoneId: '' }).catch(() => {});
    const ok = m[4] === 'de-DE' && m[5] === 'Asia/Tokyo';
    return [ok ? 'ok' : a.startsWith('err') || b.startsWith('err') ? 'error' : 'ignored', `locale ${a} -> Intl locale=${m[4]}; tz ${b} -> ${m[5]}`];
  });

  await P('Emulation.setTouchEmulationEnabled', 'page.ts:825 emulate(device=…)', async () => {
    await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await p.nav(fx.url + '/media');
    const m = (await p.ev<string>('document.getElementById("m").textContent')).split('|');
    await p.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    return [m[7] === 'true' ? 'ok' : 'ignored', `ontouchstart in window = ${m[7]}`];
  });

  await P('Emulation.setGeolocationOverride + Browser.grantPermissions', 'page.ts:835-839 emulate(geo=…)', async () => {
    const g = await c.send('Browser.grantPermissions', { permissions: ['geolocation'], ...(p.ctx ? { browserContextId: p.ctx } : {}) }).then(() => 'ok', (e) => 'err ' + e.message);
    await p.send('Emulation.setGeolocationOverride', { latitude: 48.85, longitude: 2.35, accuracy: 10 });
    await p.nav(fx.url + '/history');
    const v = await p.ev<string>('new Promise(r=>{ if(!navigator.geolocation) return r("no navigator.geolocation"); navigator.geolocation.getCurrentPosition(x=>r(x.coords.latitude+","+x.coords.longitude),e=>r("error "+e.message),{timeout:2000}); setTimeout(()=>r("no answer"),2500)})');
    await c.send('Browser.resetPermissions', p.ctx ? { browserContextId: p.ctx } : {}).catch(() => {});
    return [v === '48.85,2.35' ? 'ok' : 'ignored', `grantPermissions ${g}; page got: ${v}`];
  });

  await P('Emulation.setCPUThrottlingRate', 'page.ts:830 emulate(cpu=…)', async () => (await p.send('Emulation.setCPUThrottlingRate', { rate: 1 }), ['ok', 'accepted']));

  await P('Page.getLayoutMetrics', 'engine.ts:585 screenshots, full-page size', async () => {
    await p.nav(fx.url + '/page');
    const m = await p.send('Page.getLayoutMetrics');
    const size = m.cssContentSize ?? m.contentSize;
    return [size?.width > 2000 ? 'ok' : 'wrong', `contentSize ${size?.width}x${size?.height}; viewport ${s(m.cssLayoutViewport ?? m.layoutViewport)}`];
  });

  await P('DOM.getBoxModel', 'not used today (aim uses getBoundingClientRect)', async () => {
    const d = await p.send('DOM.getDocument', { depth: 1 });
    const q = await p.send('DOM.querySelector', { nodeId: d.root.nodeId, selector: '#box' });
    const b = await p.send('DOM.getBoxModel', { nodeId: q.nodeId });
    return [s(b.model?.content?.slice(0, 2)) === '[30,80]' && b.model?.width === 200 ? 'ok' : 'wrong', `content=${s(b.model?.content)} ${b.model?.width}x${b.model?.height}`];
  });

  await P('Page.captureScreenshot', 'engine.ts:603 shot(), record()', async () => {
    let r: any;
    try {
      r = await p.send('Page.captureScreenshot', { format: 'jpeg', quality: 60, clip: { x: 0, y: 0, width: 400, height: 300, scale: 1 }, captureBeyondViewport: true, optimizeForSpeed: true }, 15_000);
    } catch (e: any) {
      const png = await p.send('Page.captureScreenshot', { format: 'png' }, 15_000).then((x: any) => Buffer.from(x.data ?? '', 'base64'), (e2: any) => 'png also failed: ' + e2.message);
      const what = typeof png === 'string' ? png : `png works: ${png.length} bytes`;
      return ['error', `jpeg: ${e.message}; ${what}`];
    }
    const bytes = Buffer.from(r.data ?? '', 'base64');
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
    const png = bytes[0] === 0x89 && bytes[1] === 0x50;
    return [jpeg ? 'ok' : bytes.length ? 'wrong' : 'wrong', `${bytes.length} bytes, ${jpeg ? 'jpeg' : png ? 'PNG (asked for jpeg)' : 'unknown format'}`];
  });

  await P('Page.printToPDF', 'engine.ts:570 shot(pdf=1)', async () => {
    const r = await p.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true }, 20_000);
    const bytes = Buffer.from(r.data ?? '', 'base64');
    return [bytes.subarray(0, 4).toString() === '%PDF' ? 'ok' : 'wrong', `${bytes.length} bytes`];
  });

  await P('Page.startScreencast', 'record.ts:47 record() gif', async () => {
    const got = c.wait(`Page.screencastFrame@${p.sid}`, 3000);
    await p.send('Page.startScreencast', { format: 'jpeg', quality: 50, maxWidth: 400, maxHeight: 300 });
    const f = await got;
    if (f) await p.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
    await p.send('Page.stopScreencast').catch(() => {});
    return [f ? 'ok' : 'ignored', f ? 'frame received' : 'no frame'];
  });

  // ── input ──
  await P('Input.dispatchMouseEvent (click at x,y)', 'engine.ts:211 every click()', async () => {
    await p.nav(fx.url + '/page');
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
      await p.send('Input.dispatchMouseEvent', { type, x: 90, y: 170, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1, pointerType: 'mouse' });
    await delay(100);
    const clicks = await p.ev<any[]>('window.__clicks');
    const ok = clicks.length === 1 && clicks[0].x === 90 && clicks[0].y === 170 && clicks[0].trusted;
    return [ok ? 'ok' : clicks.length ? 'wrong' : 'ignored', `button handler saw: ${s(clicks)}`];
  });

  await P('Input.dispatchMouseEvent (miss: x,y off the button)', 'checks the hit test is real', async () => {
    await p.ev('window.__clicks = []');
    for (const type of ['mousePressed', 'mouseReleased']) await p.send('Input.dispatchMouseEvent', { type, x: 600, y: 600, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
    await delay(100);
    const clicks = await p.ev<any[]>('window.__clicks');
    return [clicks.length === 0 ? 'ok' : 'wrong', `clicks registered on the button: ${clicks.length}`];
  });

  await P('Input.dispatchMouseEvent (mouseWheel)', 'engine.ts:387 scroll(x,y)', async () => {
    await p.ev('document.body.style.height="5000px"; scrollTo(0,0); 1');
    await p.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 100, y: 100, deltaX: 0, deltaY: 600 });
    await delay(300);
    const y = await p.ev<number>('scrollY');
    return [y > 0 ? 'ok' : 'ignored', `scrollY after wheel: ${y}`];
  });

  await P('Input.insertText', 'engine.ts:339 fill()', async () => {
    await p.ev('document.getElementById("t").focus(); 1');
    await p.send('Input.insertText', { text: 'hello' });
    const v = await p.ev<string>('document.getElementById("t").value');
    return [v === 'hello' ? 'ok' : v ? 'wrong' : 'ignored', `value=${s(v)}`];
  });

  await P('Input.dispatchKeyEvent', 'engine.ts:280 press(), fill(keys=1)', async () => {
    await p.ev('document.getElementById("t").value=""; window.__keys=[]; document.getElementById("t").focus(); 1');
    await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', text: 'a', windowsVirtualKeyCode: 65 });
    await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
    const v = await p.ev<any>('({v:document.getElementById("t").value, k:window.__keys})');
    return [v.v === 'a' && v.k.includes('a') ? 'ok' : v.k.length ? 'wrong' : 'ignored', `value=${s(v.v)} keydown seen=${s(v.k)}`];
  });

  await P('Input.dispatchKeyEvent (Enter submits)', 'press("Enter") in a search box', async () => {
    await p.nav(fx.url + '/form');
    await p.ev('document.getElementById("q").focus(); 1');
    await p.send('Input.insertText', { text: 'zig' });
    const loaded = c.wait(`Page.loadEventFired@${p.sid}`, 4000);
    await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
    await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await loaded;
    const u = await p.ev<string>('location.pathname + location.search');
    return [u.startsWith('/headers?q=zig') ? 'ok' : 'ignored', `now at ${u}`];
  });

  await P('Input.setInterceptDrags / dispatchDragEvent', 'engine.ts:230 drag()', async () => {
    await p.nav(fx.url + '/page');
    await p.send('Input.setInterceptDrags', { enabled: true });
    await p.send('Input.setInterceptDrags', { enabled: false });
    await p.send('Input.dispatchDragEvent', { type: 'dragEnter', x: 10, y: 10, data: { items: [], dragOperationsMask: 1 } });
    return ['ok', 'accepted'];
  });

  await P('DOM.setFileInputFiles (objectId)', 'engine.ts:536 upload()', async () => {
    const f = join(tmpdir(), 'lp-cov-upload.txt');
    writeFileSync(f, 'hello upload');
    const r = await p.send('Runtime.evaluate', { expression: 'document.getElementById("f")' });
    await p.send('DOM.setFileInputFiles', { files: [f], objectId: r.result.objectId });
    const v = await p.ev<string>('(async()=>{const x=document.getElementById("f").files; if(!x||!x.length) return "no files"; return x[0].name+":"+(await x[0].text())})()');
    return [v === 'lp-cov-upload.txt:hello upload' ? 'ok' : 'wrong', v];
  });

  await P('Page.fileChooserOpened', 'page.ts:431 upload() via a button', async () => {
    const got = c.wait(`Page.fileChooserOpened@${p.sid}`, 2000);
    await p.ev('document.getElementById("f").click(); 1', { userGesture: true });
    const e = await got;
    return [e ? 'ok' : 'ignored', e ? `backendNodeId=${e.backendNodeId}` : 'no event'];
  });

  await P('Browser.setDownloadBehavior + Page.downloadWillBegin', 'page.ts:323/425/858 download()', async () => {
    const b = await c.send('Browser.setDownloadBehavior', { behavior: 'deny', ...(p.ctx ? { browserContextId: p.ctx } : {}), eventsEnabled: true }).then(() => 'ok', (e) => 'err ' + e.message);
    const got = c.wait('Page.downloadWillBegin', 3000);
    const got2 = c.wait('Browser.downloadWillBegin', 3000);
    await p.ev('document.getElementById("dl").click(); 1');
    const [e, e2] = await Promise.all([got, got2]);
    await delay(500);
    const u = await p.ev<string>('location.pathname + " body=" + JSON.stringify((document.body && document.body.innerText || "").slice(0,30))').catch(() => '?');
    return [e || e2 ? 'ok' : 'ignored', `setDownloadBehavior ${b}; downloadWillBegin: ${!!(e || e2)}; page now at ${u}`];
  });

  await P('Page.setDownloadBehavior', 'older API (not used)', async () => (await p.send('Page.setDownloadBehavior', { behavior: 'deny' }), ['ok', 'accepted']));

  // ── dialogs, popups, frames ──
  await P('Page.javascriptDialogOpening + handleJavaScriptDialog', 'page.ts:406 dialogs (confirm accepted)', async () => {
    await p.nav(fx.url + '/dialog');
    const off = c.on(`Page.javascriptDialogOpening@${p.sid}`, () => void p.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}));
    let opened = false;
    const off2 = c.on(`Page.javascriptDialogOpening@${p.sid}`, () => (opened = true));
    try {
      await p.ev('document.getElementById("d").click(); 1').catch(() => {});
      await delay(300);
      const r = await p.ev<any>('window.__r');
      return [opened && r === true ? 'ok' : opened ? 'wrong' : 'ignored', `dialog event: ${opened}; confirm() returned ${s(r)}`];
    } finally {
      off();
      off2();
    }
  });

  await P('Page.windowOpen / popup target', 'page.ts:417, pool.ts closePopup', async () => {
    await p.nav(fx.url + '/popup');
    const wo = c.wait(`Page.windowOpen@${p.sid}`, 2500);
    const at = c.wait('Target.attachedToTarget', 2500, (q) => q.targetInfo?.targetId !== p.targetId);
    const tc = c.wait('Target.targetCreated', 2500);
    // a popup is attached paused (setAutoAttach waitForDebuggerOnStart); resume it at once or the opener's click waits on it
    const offR = c.on('Target.attachedToTarget', (q) => {
      if (q.targetInfo?.targetId !== p.targetId) void c.send('Runtime.runIfWaitingForDebugger', {}, q.sessionId).catch(() => {});
    });
    await p.ev('document.getElementById("o").click(); 1', { userGesture: true });
    const [a, b, d] = await Promise.all([wo, at, tc]);
    offR();
    if (b) await c.send('Target.closeTarget', { targetId: b.targetInfo.targetId }).catch(() => {});
    const ret = await p.ev<string>('String(window.__w)').catch((e) => 'threw ' + e.message);
    return [a || b ? 'ok' : 'ignored', `windowOpen=${!!a} attached=${!!b} targetCreated=${!!d} (window.open() returned ${ret})`];
  });

  await P('iframes (same-origin + cross-origin)', 'inpage extract reads frames; aim into frames', async () => {
    const at = c.wait('Target.attachedToTarget', 3000, (q) => q.targetInfo?.type === 'iframe');
    await p.nav(fx.url + '/frames');
    await delay(1500);
    const v = await p.ev<any>('(()=>{const a=document.getElementById("same"),b=document.getElementById("cross");let sameText=null,crossText=null;try{sameText=a.contentDocument&&a.contentDocument.body?a.contentDocument.body.innerText:(a.contentDocument?"no body":null)}catch(e){sameText="err "+e.message}try{crossText=b.contentDocument?b.contentDocument.body.innerText:null}catch(e){crossText="blocked"}return {sameText,crossText,frames:window.frames.length,body:document.body.innerText.slice(0,80)}})()');
    const tree = await p.send('Page.getFrameTree').catch((e) => ({ err: e.message }));
    const childFrames = (tree as any).frameTree?.childFrames?.length ?? 0;
    const oopif = await at;
    const ok = /frame text/.test(v.sameText ?? '') && (v.crossText === null || v.crossText === 'blocked');
    return [ok ? 'ok' : 'wrong', `same-origin text=${s(v.sameText)}; cross-origin contentDocument=${s(v.crossText)}; frame tree children=${childFrames}; window.frames.length=${v.frames}; OOPIF target=${!!oopif}`];
  });

  // ── a real page ──
  await P('Real page (news.ycombinator.com)', 'open() on the live web', async () => {
    await p.send('Fetch.disable').catch(() => {});
    await p.nav('https://news.ycombinator.com/', 15_000);
    const n = await p.ev<number>('document.querySelectorAll("tr.athing").length');
    return [n >= 20 ? 'ok' : 'wrong', `${n} stories`];
  });

  // ── teardown ──
  await t('Target.detachFromTarget / closeTarget / disposeBrowserContext', 'pool.ts:196 session end', async () => {
    await c.send('Target.detachFromTarget', { sessionId: p.sid });
    await c.send('Target.closeTarget', { targetId: p.targetId });
    if (p.ctx) await c.send('Target.disposeBrowserContext', { browserContextId: p.ctx });
    const g = await c.send('Target.getTargets');
    const left = (g.targetInfos ?? []).filter((x: any) => x.targetId === p.targetId).length;
    return [left ? 'wrong' : 'ok', `target still listed: ${!!left}`];
  });

  await t('Many contexts in sequence (20)', 'pool.ts: a session per agent, created and disposed all day', async () => {
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) {
      const q = await newPage(c);
      await q.nav(fx.url + '/history');
      await q.close();
    }
    return ['ok', `${Math.round((performance.now() - t0) / 20)} ms per create+open+dispose`];
  });

  return rows;
}

// ───────────────────────────── main ─────────────────────────────

async function runOne(label: string, start: () => Promise<Running>, fx: Awaited<ReturnType<typeof fixture>>): Promise<Row[]> {
  const b = await start();
  try {
    const c = await Conn.open(b.ws);
    try {
      return await probes(c, fx, label);
    } finally {
      c.close();
    }
  } finally {
    await b.stop();
  }
}

const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '';
const fx = await fixture();
const out: Record<string, Row[]> = {};
try {
  if (!only || only === 'lightpanda') out.lightpanda = await runOne('lightpanda', startLightpanda, fx);
  if (!only || only === 'chrome') out.chrome = await runOne('chrome', startChrome, fx);
} finally {
  fx.close();
}

const file = join(HERE, 'results', only ? `cdp-coverage-${only}.json` : 'cdp-coverage.json');
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...out }, null, 1));

// markdown table: lightpanda result next to chrome's
const lp = out.lightpanda ?? [];
const ch = new Map((out.chrome ?? []).map((r) => [r.method, r]));
// probes that only report values: lightpanda is right when it reports what Chrome reports
for (const r of lp) {
  const c = ch.get(r.method);
  if (c && /getComputedStyle|normal flow/.test(r.method) && r.detail !== c.detail) {
    r.status = 'wrong';
    r.detail += ' (chrome: ' + c.detail + ')';
  }
}
if (out.chrome) writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...out }, null, 1));
const lines = ['| method | used for | lightpanda | detail | chrome |', '|---|---|---|---|---|'];
for (const r of lp.length ? lp : out.chrome ?? []) {
  const c = ch.get(r.method);
  lines.push(`| ${r.method} | ${r.used} | ${r.status} | ${r.detail.replace(/\|/g, '/')} | ${c ? c.status : '-'} |`);
}
console.log(lines.join('\n'));
writeFileSync(file.replace(/\.json$/, '.md'), lines.join('\n') + '\n');
