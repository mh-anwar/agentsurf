import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGhostEngine, sanitizeDoc } from '../src/engines/ghost/engine.ts';
import { validInbound } from '../src/engines/ghost/inbound.ts';
import { cleanHeaders } from '../src/engines/ghost/net.ts';
import type { LNode } from '../src/tree.ts';
import { html, makeCtx, serve, textOf } from './ghost.helpers.ts';

test('parent validates IPC request shapes and size limits', () => {
  const request = {
    t: 'net', rid: 1, kind: 'xhr', url: 'https://example.test/data', method: 'GET',
    headers: [['accept', 'text/plain']], credentials: 'same-origin', mode: 'cors',
  };
  assert.equal(validInbound(request), true);
  for (const fields of [
    { rid: 0 }, { headers: [null] }, { headers: [['accept', 1]] },
    { headers: [['accept', 'x'.repeat((1 << 17) + 1)]] }, { kind: 'other' },
    { body: new Uint8Array(9 << 20) }, { credentials: 'invalid' },
  ]) assert.equal(validInbound({ ...request, ...fields }), false);
  const cleaned = cleanHeaders([['Host', 'example.test'], ['Cookie', 'private=value'], ['Sec-Test', 'x'], ['Accept', 'text/plain']]);
  assert.deepEqual(Object.entries(cleaned), [['accept', 'text/plain']]);
});

test('an invalid child reply ends the session with a bounded error', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ghost-protocol-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const childPath = join(dir, 'child.mjs');
  await writeFile(childPath, `
    process.on('message', ({ t, id }) => {
      if (t === 'load') process.send({ t: 'res', id, ok: false, code: 'internal', message: 'x'.repeat(4097) });
    });
    process.send({ t: 'ready', pid: process.pid });
  `);
  const engine = createGhostEngine({ childPath, spare: 0 });
  t.after(() => engine.close());
  await assert.rejects(engine.open(makeCtx(), { url: 'about:blank' }), {
    code: 'too_large',
    message: 'the page sent an invalid or oversized message',
  });
});

test('parent cuts a tree that is too deep or has too many attributes, and keeps the rest', () => {
  let root: LNode = { t: 'div' };
  for (let i = 0; i < 3000; i++) root = { t: 'div', c: [root] };
  const meta = { title: '', scripts: 0, json: [], links: [], noscript: '' };
  let depth = 0;
  for (let n: LNode | undefined = sanitizeDoc({ root, meta }).root; n; n = n.c?.[0]) depth++;
  assert.ok(depth > 500 && depth < 1100, String(depth));
  root = { t: 'div', a: Object.fromEntries(Array.from({ length: 300 }, (_, i) => ['data-' + i, 'x'])), c: [{ t: '#text', x: 'kept' }] };
  const wide = sanitizeDoc({ root, meta }).root;
  assert.equal(Object.keys(wide.a!).length, 64);
  assert.equal(wide.c![0].x, 'kept');
});

test('same-origin page requests can follow local redirects and keep HttpOnly cookies private', async (t) => {
  const src = await serve({
    '/': html(`<p id="result">pending</p><script>
      fetch('/redirect', { mode: 'same-origin' }).then(async r => {
        document.getElementById('result').textContent = (await r.text()) + '|' + document.cookie + '|' + r.headers.get('set-cookie');
      });
    </script>`),
    '/redirect': (_req, res) => {
      res.writeHead(302, { location: '/data' });
      res.end();
    },
    '/data': (_req, res) => {
      res.writeHead(200, { 'set-cookie': ['hidden=one; HttpOnly', 'visible=two'] });
      res.end('finished');
    },
  });
  t.after(() => src.close());
  const engine = createGhostEngine({ spare: 0 });
  t.after(() => engine.close());
  const result = await engine.open(makeCtx(), { url: src.url + '/' });
  assert.match(textOf(result.doc!.root), /finished\|visible=two\|null/);
});

test('large HTML fails with too_large and a different session can still open a page', async (t) => {
  const src = await serve({
    '/deep': html('<section>'.repeat(5000) + 'deep' + '</section>'.repeat(5000)),
    '/wide': html('<p ' + Array.from({ length: 300 }, (_, i) => 'data-test-' + i + '=x').join(' ') + '>wide</p>'),
    '/': html('<p>other session</p>'),
  });
  t.after(() => src.close());
  const engine = createGhostEngine({ spare: 0 });
  t.after(() => engine.close());
  await assert.rejects(engine.open(makeCtx(), { url: src.url + '/deep' }), { code: 'too_large' });
  assert.equal(textOf((await engine.open(makeCtx(), { url: src.url + '/wide' })).doc!.root), 'wide');
  const result = await engine.open(makeCtx(), { url: src.url + '/' });
  assert.equal(textOf(result.doc!.root), 'other session');
});

test('large message payloads fail at the page API and leave the page usable', async (t) => {
  const src = await serve({ '/': html(`<p id="result"></p><script>
    try {
      postMessage(new Uint8Array(65 * 1024 * 1024));
    } catch (e) {
      document.getElementById('result').textContent = e.name;
    }
  </script>`) });
  t.after(() => src.close());
  const engine = createGhostEngine({ spare: 0 });
  t.after(() => engine.close());
  const result = await engine.open(makeCtx(), { url: src.url + '/' });
  assert.equal(textOf(result.doc!.root), 'DataCloneError');
});

test('module metadata and CSS fallback exports belong to the page realm', async (t) => {
  const src = await serve({
    '/': html(`<p id="result"></p><script>
      window.CSSStyleSheet = class { constructor() { throw new Error('stylesheet unavailable'); } };
    </script><script type="module">
      import sheet from '/sheet.css' with {type: 'css'};
      document.getElementById('result').textContent =
        String(import.meta.resolve instanceof Function && sheet instanceof Object &&
          import.meta.resolve('/sheet.css') === location.origin + '/sheet.css');
    </script>`),
    '/sheet.css': (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/css' });
      res.end('body { color: black }');
    },
  });
  t.after(() => src.close());
  const engine = createGhostEngine({ spare: 0 });
  t.after(() => engine.close());
  const result = await engine.open(makeCtx(), { url: src.url + '/' });
  assert.equal(textOf(result.doc!.root), 'true');
});

test('fetch keeps its origin restriction when following redirects', async (t) => {
  const dst = await serve({ '/data': 'data' });
  t.after(() => dst.close());
  const src = await serve({
    '/': html(`<p id="result"></p><script>
      fetch('/redirect', { mode: 'same-origin' }).then(
        () => { document.getElementById('result').textContent = 'followed'; },
        () => { document.getElementById('result').textContent = 'refused'; });
    </script>`),
    '/redirect': (_req, res) => {
      res.writeHead(302, { location: dst.url + '/data' });
      res.end();
    },
  });
  t.after(() => src.close());
  const engine = createGhostEngine({ spare: 0 });
  t.after(() => engine.close());
  const result = await engine.open(makeCtx(), { url: src.url + '/' });
  assert.equal(textOf(result.doc!.root), 'refused');
  assert.deepEqual(dst.hits, []);
});

test('redirects to another origin follow the rules of a browser: CORS, no cookies, an opaque origin after the second one', async (t) => {
  const seen: Record<string, string> = {};
  const open = (name: string, more: Record<string, string> = {}) => (req: any, res: any) => {
    seen[name] = `${req.headers.origin ?? '-'} ${req.headers.cookie ?? '-'}`;
    res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*', ...more });
    res.end(name);
  };
  const third = await serve({ '/end': open('third') });
  const dst = await serve({
    '/ok': open('ok'),
    '/closed': (_q, res) => void res.writeHead(200, { 'content-type': 'text/plain' }).end('secret'),
    '/on': (_q, res) => void res.writeHead(302, { location: third.url + '/end', 'access-control-allow-origin': '*' }).end(),
    '/lib.txt': (_q, res) => void res.writeHead(200, { 'content-type': 'text/plain' }).end('window.lib = 1'),
    '/page.html': (_q, res) => void res.writeHead(200, { 'content-type': 'text/html' }).end('window.page = 1'),
  });
  const to = (path: string) => (_q: any, res: any) => void res.writeHead(302, { location: dst.url + path }).end();
  const src = await serve({
    '/': html(`<p id="r"></p><script src="/lib"></script><script src="/page"></script><script>
      (async () => {
        const out = [window.lib, window.page];
        for (const u of ['/to-ok', '/to-closed', '/to-on']) out.push(await fetch(u).then((r) => r.text(), () => 'refused'));
        document.getElementById('r').textContent = out.join(' ');
      })();
    </script>`),
    '/to-ok': to('/ok'), '/to-closed': to('/closed'), '/to-on': to('/on'), '/lib': to('/lib.txt'), '/page': to('/page.html'),
  });
  const engine = createGhostEngine({ spare: 0 });
  t.after(() => Promise.all([engine.close(), src.close(), dst.close(), third.close()]));
  const ctx = makeCtx();
  ctx.jar.setFromHeaders(src.url + '/', ['sid=1']);
  const l = await engine.open(ctx, { url: src.url + '/' });
  assert.equal(textOf(l.doc!.root).trim().split('\n')[0].trim(), '1  ok refused third', JSON.stringify(l.events));
  assert.deepEqual(seen, { ok: `${src.url} -`, third: 'null -' });
});
