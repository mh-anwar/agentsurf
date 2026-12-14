// The lightpanda engine (src/engines/lightpanda/engine.ts) on the real binary: pages with scripts, click, fill, press,
// cookies and localStorage through the session, isolation between sessions, popups, the guard (nothing reaches a
// refused server, cloud metadata is blocked in the process), caps refused before anything is sent, crash recovery,
// and no process left behind. Skipped when Lightpanda is not installed.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createLightpandaEngine, LIGHTPANDA_CAPS, proxyProblem } from '../src/engines/lightpanda/engine.ts';
import { findLightpanda } from '../src/engines/lightpanda/binary.ts';
import type { ChromeEngine } from '../src/engines/chrome/engine.ts';
import { AwError, type Loaded } from '../src/types.ts';
import { alive, byId, makeCtx, textOf } from './chrome.helpers.ts';

const fallback = join(homedir(), '.cache', 'agentsurf-lightpanda', '1.0.7', 'lightpanda-x86_64-linux');
const BIN = findLightpanda(process.env)?.path ?? (existsSync(fallback) ? fallback : undefined);
const skip = BIN ? false : 'lightpanda is not installed';

describe('lightpanda engine: options', () => {
  it('caps: no pixels, layout, coordinates, emulation or PDF; uploads, downloads and interception work', () => {
    assert.deepEqual(LIGHTPANDA_CAPS, { pixels: false, layout: false, coords: false, upload: true, download: true, emulate: false, intercept: true, pdf: false });
    const e = createLightpandaEngine({ bin: '/nonexistent' });
    assert.equal(e.tier, 'lightpanda');
    assert.equal(e.caps, LIGHTPANDA_CAPS);
  });

  it('only a plain http proxy can be used; socks or credentials make it unavailable', async () => {
    assert.equal(proxyProblem(undefined), '');
    assert.equal(proxyProblem('http://proxy:3128'), '');
    assert.match(proxyProblem('socks5://proxy:1080'), /socks5 proxy/);
    assert.match(proxyProblem('http://u:p@proxy:3128'), /credentials/);
    const e = createLightpandaEngine({ bin: BIN ?? '/x', env: { ...process.env, AGENTSURF_PROXY: 'socks5://127.0.0.1:1' } });
    assert.equal(await e.available(), false);
    await assert.rejects(e.open(makeCtx('p'), { url: 'http://127.0.0.1:1/' }), (err: any) => err instanceof AwError && err.code === 'unsupported' && /socks5/.test(err.message));
    await e.close();
  });

  it('is unavailable when disabled', async () => {
    const e = createLightpandaEngine({ env: { ...process.env, AGENTSURF_LIGHTPANDA: 'off' } });
    assert.equal(await e.available(), false);
  });
});

describe('lightpanda engine: real binary', { skip }, () => {
  let site: { base: string; hits: string[]; close(): Promise<void> };
  let secret: { base: string; hits: string[]; close(): Promise<void> };
  const engines: ChromeEngine[] = [];
  const make = () => {
    const e = createLightpandaEngine({ bin: BIN, netQuietMs: 80, domQuietMs: 50 });
    engines.push(e);
    return e;
  };
  const idOf = (r: Loaded, id: string): number => {
    const n = byId(r.doc!.root, id);
    assert.ok(n && typeof n.n === 'number', `#${id} has a live node id`);
    return n.n!;
  };
  const text = (r: Loaded, id: string) => textOf(byId(r.doc!.root, id) ?? { t: 'x' }).trim();

  async function serve(handler: (path: string, req: any, res: any, base: string) => void): Promise<{ base: string; hits: string[]; close(): Promise<void> }> {
    const hits: string[] = [];
    let base = '';
    const server: Server = createServer((req, res) => {
      hits.push(req.url ?? '');
      handler(new URL(req.url ?? '/', 'http://x').pathname, req, res, base);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { base, hits, close: () => new Promise<void>((r) => server.close(() => r())) };
  }

  before(async () => {
    secret = await serve((_p, _req, res) => {
      res.setHeader('content-type', 'text/html');
      res.end('<p id=s>secret</p>');
    });
    site = await serve((p, req, res, base) => {
      const html = (body: string, headers: Record<string, string> = {}) => {
        res.writeHead(200, { 'content-type': 'text/html', ...headers });
        res.end(`<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`);
      };
      if (p === '/') {
        return html(
          `<h1 id=h>loading</h1><p id=c></p><input id=i><button id=b onclick="document.getElementById('h').textContent='clicked '+document.getElementById('i').value">go</button>
<a id=pop href="/popped" target=_blank>pop</a><a id=leak href="${secret.base}/nav">leak</a>
<p id=srvcookie>${String(req.headers.cookie ?? '')}</p>
<script>document.getElementById('h').textContent='hello from js';document.cookie='js=2; path=/';
document.getElementById('i').addEventListener('keydown',function(e){if(e.key==='Enter')document.getElementById('c').textContent='enter pressed'});</script>`,
          { 'set-cookie': 'srv=1; Path=/' },
        );
      }
      if (p === '/store') return html(`<p id=v></p><script>document.getElementById('v').textContent='was:'+localStorage.getItem('k');localStorage.setItem('k','v1')</script>`);
      if (p === '/ua') return html(`<p id=hdr>${String(req.headers['user-agent'] ?? '')}</p><p id=js></p><script>document.getElementById('js').textContent=navigator.userAgent</script>`);
      if (p === '/popped') return html('<h1 id=p>popped</h1>');
      if (p === '/redirect') {
        res.writeHead(302, { location: `${secret.base}/redirected` });
        return res.end();
      }
      if (p === '/file') return html(`<input type=file id=f onchange="document.getElementById('o').textContent=this.files.length+':'+this.files[0].name"><p id=o></p>`);
      if (p === '/attack') {
        // everything a page can do to reach a server the guard refuses
        return html(`<p id=a>attack</p><img src="${secret.base}/img"><script src="${secret.base}/script.js"></script><link rel=stylesheet href="${secret.base}/css">
<script>fetch('${secret.base}/fetch').catch(()=>{});var x=new XMLHttpRequest();x.open('GET','${secret.base}/xhr');x.send();
fetch('http://169.254.169.254/latest/meta-data/').catch(()=>{});
fetch('${base}/redirect').catch(()=>{});
var f=document.createElement('form');f.method='POST';f.action='${secret.base}/form';</script>`);
      }
      html('<p>404</p>');
    });
  });

  after(async () => {
    for (const e of engines) await e.close();
    await site?.close();
    await secret?.close();
  });

  it('opens a page that writes itself with JavaScript; click, fill and press work; caps are refused before sending', async () => {
    const e = make();
    assert.equal(await e.available(), true);
    const ctx = makeCtx('a');
    let r = await e.open(ctx, { url: site.base + '/' });
    assert.equal(text(r, 'h'), 'hello from js');
    r = await e.act!(ctx, { do: 'fill', n: idOf(r, 'i'), value: 'world' });
    r = await e.act!(ctx, { do: 'click', n: idOf(r, 'b') });
    assert.equal(text(r, 'h'), 'clicked world');
    r = await e.act!(ctx, { do: 'press', n: idOf(r, 'i'), key: 'Enter' });
    assert.equal(text(r, 'c'), 'enter pressed');

    // nothing that needs pixels, layout or coordinates is even sent
    const b = e.browser()!;
    const sent: string[] = [];
    const orig = b.cdp.send.bind(b.cdp);
    b.cdp.send = ((method: string, ...rest: any[]) => {
      sent.push(method);
      return (orig as any)(method, ...rest);
    }) as any;
    for (const a of [{ do: 'shot' }, { do: 'shot', pdf: true }, { do: 'point', x: 5, y: 5 }, { do: 'drag', n: idOf(r, 'b'), to: idOf(r, 'i') }, { do: 'record', op: 'start' }, { do: 'probe', what: 'overflow' }, { do: 'probe', what: 'audit' }] as any[]) {
      await assert.rejects(e.act!(ctx, a), (err: any) => err instanceof AwError && err.code === 'unsupported' && /lightpanda engine does not have/.test(err.message), JSON.stringify(a));
    }
    assert.ok(!sent.some((m) => /captureScreenshot|printToPDF|startScreencast|dispatchMouseEvent|setInterceptDrags/.test(m)), sent.join(','));
  });

  it('cookies set by the server and by script land in the jar; jar cookies reach the server; sessions are isolated', async () => {
    const e = make();
    const a = makeCtx('c1');
    a.jar.set({ name: 'pre', value: 'x1', domain: '127.0.0.1', path: '/', hostOnly: true });
    const r = await e.open(a, { url: site.base + '/' });
    assert.match(text(r, 'srvcookie'), /pre=x1/);
    assert.equal(a.jar.get('srv')?.value, '1');
    assert.equal(a.jar.get('js')?.value, '2');
    const b = makeCtx('c2');
    const r2 = await e.open(b, { url: site.base + '/' });
    assert.equal(text(r2, 'srvcookie'), '', 'a second session sees none of the first one’s cookies');
    assert.equal(b.jar.get('pre'), undefined);
  });

  it('pages see an honest user agent, the same in the request header and in navigator.userAgent', async () => {
    const e = make();
    const ctx = makeCtx('ua');
    ctx.userAgent = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/141.0.0.0 Safari/537.36 agentsurf/0.1';
    const r = await e.open(ctx, { url: site.base + '/ua' });
    const hdr = text(r, 'hdr');
    assert.match(hdr, /^Lightpanda\/[\d.]+ agentsurf\/[\w.+-]+$/);
    assert.doesNotMatch(hdr, /Mozilla/);
    assert.equal(text(r, 'js'), hdr);
  });

  it('localStorage goes into the session and comes back in a new page', async () => {
    const e = make();
    const ctx = makeCtx('s1');
    let r = await e.open(ctx, { url: site.base + '/store' });
    assert.equal(text(r, 'v'), 'was:null');
    assert.deepEqual(ctx.storage[site.base], { k: 'v1' });
    await e.release('s1');
    assert.equal(e.live!('s1'), false);
    ctx.storage[site.base] = { k: 'restored' };
    r = await e.open(ctx, { url: site.base + '/store' });
    assert.equal(text(r, 'v'), 'was:restored');
  });

  it('a link that opens a new tab is followed in the page', async () => {
    const e = make();
    const ctx = makeCtx('p1');
    let r = await e.open(ctx, { url: site.base + '/' });
    r = await e.act!(ctx, { do: 'click', n: idOf(r, 'pop') });
    assert.equal(text(r, 'p'), 'popped');
    assert.ok(r.url.endsWith('/popped'));
  });

  it('a file input takes an upload', async () => {
    const e = make();
    const ctx = makeCtx('u1');
    let r = await e.open(ctx, { url: site.base + '/file' });
    r = await e.act!(ctx, { do: 'upload', n: idOf(r, 'f'), files: [{ name: 'a.txt', mime: 'text/plain', data: Buffer.from('hi').toString('base64') }] });
    assert.equal(text(r, 'o'), '1:a.txt');
  });

  it('guard: nothing reaches a refused server (subresources, XHR, fetch, redirects, navigation); metadata is blocked', async () => {
    const e = make();
    const ctx = makeCtx('g1');
    const secretHost = new URL(secret.base).host;
    ctx.guard.deny = (url) => (url.includes(secretHost) || url.includes('169.254.') ? 'refused for the test' : undefined);
    let r = await e.open(ctx, { url: site.base + '/attack' });
    assert.equal(text(r, 'a'), 'attack');
    // a refused navigation: policy, and the page the agent was on stays (as in Chrome)
    r = await e.open(ctx, { url: site.base + '/' });
    await assert.rejects(e.act!(ctx, { do: 'click', n: idOf(r, 'leak') }), (err: any) => err instanceof AwError && err.code === 'policy');
    assert.equal(e.live!('g1'), true);
    r = await e.snapshot!(ctx);
    assert.equal(text(r, 'h'), 'hello from js');
    assert.ok(r.url.endsWith('/'));
    await new Promise((res) => setTimeout(res, 200));
    assert.deepEqual(secret.hits, [], 'the refused server saw no request');
    assert.ok(ctx.guard.seen.some((s) => s.url.includes('169.254.169.254')), 'the metadata fetch was put to the guard');

    // with a permissive guard the process itself still refuses cloud metadata
    const open = makeCtx('g2');
    r = await e.open(open, { url: site.base + '/store' });
    const v = await e.act!(open, { do: 'js', code: `fetch('http://169.254.169.254/latest').then(r=>'got '+r.status,e=>'blocked')` });
    assert.equal(v.value, '"blocked"');
  });

  it('a killed server is restarted on the next call; close() leaves no process', async () => {
    const e = make();
    const ctx = makeCtx('k1');
    let r = await e.open(ctx, { url: site.base + '/' });
    const pid = e.browser()!.pid!;
    assert.ok(alive(pid));
    process.kill(pid, 'SIGKILL');
    for (let i = 0; i < 100 && e.live!('k1'); i++) await new Promise((res) => setTimeout(res, 20));
    assert.equal(e.live!('k1'), false, 'the page died with the server');
    ctx.url = site.base + '/';
    r = await e.snapshot!(ctx);
    assert.equal(text(r, 'h'), 'hello from js');
    const pid2 = e.browser()!.pid!;
    assert.notEqual(pid2, pid);
    await e.close();
    for (let i = 0; i < 100 && alive(pid2); i++) await new Promise((res) => setTimeout(res, 20));
    assert.equal(alive(pid2), false, 'close() stopped the server');
  });
});
