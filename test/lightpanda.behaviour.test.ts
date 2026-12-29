// Behaviour Lightpanda gets wrong on its own, made to match Chrome (src/engines/chrome/page.ts, lightpanda profile):
// dialogs (its confirm() returned false before the dialog event), downloads (it navigated to the file), a 204 (it
// committed an empty page), iframes (it loaded none), window.open (no new target), redirect hops (no
// redirectedRequestId: the guard was asked about each as a new navigation) and console problems (no
// Log.entryAdded). Every scenario runs on Chrome and on Lightpanda and the results must be the same.
// Skipped when either browser is missing.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createChromeEngine, findBrowser, type ChromeEngine } from '../src/engines/chrome/index.ts';
import { createLightpandaEngine } from '../src/engines/lightpanda/engine.ts';
import { findLightpanda } from '../src/engines/lightpanda/binary.ts';
import type { Loaded } from '../src/types.ts';
import { byId, makeCtx, textOf } from './chrome.helpers.ts';

const fallback = join(homedir(), '.cache', 'agentsurf-lightpanda', '1.0.7', 'lightpanda-x86_64-linux');
const LP = findLightpanda(process.env)?.path ?? (existsSync(fallback) ? fallback : undefined);
const skip = !LP ? 'lightpanda is not installed' : !findBrowser() ? 'no Chromium' : false;

describe('lightpanda behaves as chrome does', { skip }, () => {
  let server: Server;
  let other: Server;
  let base = '';
  let cross = '';
  const dirs: string[] = [];
  const engines: { name: string; e: ChromeEngine; dir: string }[] = [];

  const listen = async (s: Server) => {
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  };
  before(async () => {
    other = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<p>cross origin text</p>');
    });
    cross = await listen(other);
    server = createServer((req, res) => {
      const u = req.url ?? '/';
      const html = (body: string) => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<!doctype html><html><head><title>p</title></head><body>${body}</body></html>`);
      };
      if (u === '/dialogs') return html(`<p id=o>none</p><button id=b onclick="var a=confirm('sure?');var p=prompt('name?','def');alert('hi');document.getElementById('o').textContent=a+'|'+p">go</button>`);
      if (u === '/files') return html(`<p id=home>home page</p><a id=dl href="/dl">file</a><a id=zip href="/zip">zip</a><a id=empty href="/empty">nothing</a>`);
      if (u === '/dl') {
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="a.bin"' });
        return res.end('filedata');
      }
      if (u === '/zip') {
        res.writeHead(200, { 'content-type': 'application/zip' });
        return res.end('PK-not-really');
      }
      if (u === '/empty') {
        res.writeHead(204);
        return res.end();
      }
      if (u === '/frames') return html(`<p>top text</p><iframe src="/inner"></iframe><iframe src="${cross}/x"></iframe>`);
      if (u === '/inner') return html('<p>same origin frame text</p>');
      if (u === '/popup') return html(`<button id=w onclick="window.open('/popped')">open</button>`);
      if (u === '/popped') return html('<h1 id=p>popped page</h1>');
      if (u === '/console') return html(`<p>c</p><script>console.error('boom happened');setTimeout(function(){throw new Error('uncaught one')},0)</script>`);
      // a redirect chain (a cookie set on a hop), and a form posted to a 303 and to a 307
      const hop = (to: string, more: Record<string, string> = {}) => res.writeHead(u === '/p7' ? 307 : u === '/p' ? 303 : 302, { location: to, ...more }).end();
      if (u === '/r1') return hop('/r2');
      if (u === '/r2') return hop('/r3', { 'set-cookie': 'hop=1; Path=/' });
      if (u === '/r3') return html(`<p id=r>landed ${req.headers.cookie ?? 'no cookie'}</p>`);
      if (u === '/form') return html('<form method=post action=/p><button id=s>send</button></form><form method=post action=/p7><button id=s7>send7</button></form>');
      if (u === '/p' || u === '/p7') return hop('/done');
      if (u === '/done') return html(`<p id=d>done by ${req.method}</p>`);
      html('<p>404</p>');
    });
    base = await listen(server);
    const make = (name: string) => {
      const dir = mkdtempSync(join(tmpdir(), `aw-par-${name}-`));
      dirs.push(dir);
      const o = { downloadDir: dir, netQuietMs: 80, domQuietMs: 50 };
      engines.push({ name, dir, e: name === 'chrome' ? createChromeEngine({ noSandbox: false, ...o }) : createLightpandaEngine({ bin: LP, ...o }) });
    };
    make('chrome');
    make('lightpanda');
  });
  after(async () => {
    for (const x of engines) await x.e.close();
    await new Promise<void>((r) => server.close(() => r()));
    await new Promise<void>((r) => other.close(() => r()));
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  const idOf = (r: Loaded, id: string): number => {
    const n = byId(r.doc!.root, id);
    assert.ok(n && typeof n.n === 'number', `#${id} has a live node id`);
    return n.n!;
  };
  const text = (r: Loaded, id: string) => textOf(byId(r.doc!.root, id) ?? { t: 'x' }).trim();
  /** run a scenario on both engines; the results must be equal */
  async function same(name: string, run: (e: ChromeEngine, sid: string, dir: string) => Promise<unknown>): Promise<unknown> {
    const out: unknown[] = [];
    for (const x of engines) out.push(await run(x.e, `${name}-${x.name}`, x.dir));
    assert.deepEqual(out[1], out[0], `${name}: lightpanda (second) differs from chrome (first)`);
    return out[0];
  }
  const notes = (r: Loaded, re: RegExp) => (r.events ?? []).filter((e) => re.test(e));

  it('dialogs are answered as the agent asked, and reported', async () => {
    const r = await same('dialogs', async (e, sid) => {
      const ctx = makeCtx(sid);
      let p = await e.open(ctx, { url: base + '/dialogs' });
      p = await e.act!(ctx, { do: 'click', n: idOf(p, 'b') });
      const first = [text(p, 'o'), notes(p, /confirm|prompt|alert/)];
      await e.act!(ctx, { do: 'dialog', accept: false });
      p = await e.act!(ctx, { do: 'click', n: idOf(p, 'b') });
      const second = [text(p, 'o'), notes(p, /confirm|prompt|alert/)];
      await e.act!(ctx, { do: 'dialog', accept: true, text: 'Ann' });
      p = await e.act!(ctx, { do: 'click', n: idOf(p, 'b') });
      return [first, second, [text(p, 'o'), notes(p, /confirm|prompt|alert/)]];
    });
    assert.deepEqual((r as any)[0][0], 'true|def');
    assert.deepEqual((r as any)[1][0], 'false|null');
    assert.deepEqual((r as any)[2][0], 'true|Ann');
  });

  it('downloads are saved in the session folder and the page stays; a 204 leaves the page too', async () => {
    const r = await same('files', async (e, sid, dir) => {
      const ctx = makeCtx(sid);
      let p = await e.open(ctx, { url: base + '/files' });
      const got: unknown[] = [];
      for (const link of ['dl', 'zip', 'empty']) {
        p = await e.act!(ctx, { do: 'click', n: idOf(p, link) });
        const saved = notes(p, /download/).map((n) => n.split(dir).join("<dir>").split(sid).join("<sid>"));
        got.push([link, p.url.replace(base, ''), text(p, 'home'), saved]);
      }
      const file = join(dir, sid, 'a.bin');
      got.push(existsSync(file) ? readFileSync(file, 'utf8') : 'missing');
      // opening a file URL directly is refused the same way
      const err = await e.open(ctx, { url: base + '/dl' }).then(() => 'opened', (x) => `${x.code}: ${x.message}`);
      // (Chrome names the file only when its download event came first: the name is left out of the comparison)
      got.push(err.replace(/file download \([^)]*\)/, 'file download (…)'));
      return got;
    });
    const rows = r as any[];
    assert.deepEqual(rows[0].slice(0, 3), ['dl', '/files', 'home page']);
    assert.match(rows[0][3][0], /^downloaded a\.bin: .*a\.bin \(8 bytes\)$/);
    assert.equal(rows[3], 'filedata');
  });

  it('same-origin frames are read, cross-origin ones stay opaque', async () => {
    const r = await same('frames', async (e, sid) => {
      const p = await e.open(makeCtx(sid), { url: base + '/frames' });
      const all = textOf(p.doc!.root);
      return ['top text', 'same origin frame text', 'cross origin text'].map((t) => all.includes(t));
    });
    assert.deepEqual(r, [true, true, false]);
  });

  it('a window opened by a click is followed in the page', async () => {
    const r = await same('popup', async (e, sid) => {
      const ctx = makeCtx(sid);
      let p = await e.open(ctx, { url: base + '/popup' });
      p = await e.act!(ctx, { do: 'click', n: idOf(p, 'w') });
      return [p.url.replace(base, ''), text(p, 'p'), notes(p, /new tab/).map((n) => n.replace(base, ''))];
    });
    assert.equal((r as any)[0], '/popped');
  });

  it('a second tab is a page of its own, next to the first', async () => {
    await same('tabs', async (e, sid) => {
      const one = makeCtx(sid);
      const two = makeCtx(sid + '~2');
      let a = await e.open(one, { url: base + '/files' });
      const b = await e.open(two, { url: base + '/popped' });
      a = await e.act!(one, { do: 'wait', ms: 0 });
      return [a.url.replace(base, ''), text(a, 'home'), b.url.replace(base, ''), text(b, 'p'), e.live(sid), e.live(sid + '~2')];
    });
  });

  it('a redirect chain lands on the same page, and the guard is asked about each hop as a redirect', async () => {
    const r = await same('redirects', async (e, sid) => {
      const ctx = makeCtx(sid);
      const page = (p: Loaded, id: string) => [p.url.replace(base, ''), p.status, p.method, text(p, id)];
      const got: unknown[] = [page(await e.open(ctx, { url: base + '/r1' }), 'r')];
      for (const b of ['s', 's7']) {
        const p = await e.open(ctx, { url: base + '/form' });
        got.push(page(await e.act!(ctx, { do: 'click', n: idOf(p, b) }), 'd'));
      }
      got.push(page(await e.open(ctx, { url: base + '/p', method: 'POST', body: 'a=1' }), 'd'));
      // (Lightpanda's engine also asks about two private addresses when it starts: only this site's URLs count)
      got.push(ctx.guard.seen.filter((x) => x.url.startsWith(base)).map((x) => `${x.why} ${x.url.replace(base, '')}`));
      return got;
    });
    assert.deepEqual(r, [
      ['/r3', 200, 'GET', 'landed hop=1'],
      ['/done', 200, 'GET', 'done by GET'],
      ['/done', 200, 'POST', 'done by POST'],
      ['/done', 200, 'GET', 'done by GET'],
      ['open /r1', 'redirect /r2', 'redirect /r3', 'open /form', 'submit /p', 'redirect /done', 'open /form', 'submit /p7', 'redirect /done', 'submit /p', 'redirect /done'],
    ]);
  });

  it('console errors and uncaught exceptions reach problems()', async () => {
    await same('console', async (e, sid) => {
      const ctx = makeCtx(sid);
      await e.open(ctx, { url: base + '/console' });
      await e.act!(ctx, { do: 'wait', ms: 300 });
      const texts = (e.problems!(sid) ?? []).map((p) => `${p.kind}/${p.level}: ${p.text}`);
      return [texts.some((t) => /console\/error: .*boom happened/.test(t)), texts.some((t) => /console\/error: .*uncaught one/.test(t))];
    });
  });
});
