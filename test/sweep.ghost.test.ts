// Sweep of the ghost engine: regressions for lifecycle, network and settle bugs found by reading the code.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createGhostEngine } from '../src/engines/ghost/index.ts';
import type { GhostFetch } from '../src/engines/ghost/net.ts';
import { html, makeCtx, byId, textOf } from './ghost.helpers.ts';

const engines: { close(): Promise<void> }[] = [];
after(async () => {
  await Promise.all(engines.map((e) => e.close()));
});

const enc = new TextEncoder();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** an in-memory site: path -> [delay ms, content type, body] */
function site(routes: Record<string, [number, string, string]>): GhostFetch {
  return async (_ctx, req) => {
    const u = new URL(req.url);
    const r = routes[u.pathname];
    if (!r) return { url: req.url, status: 404, headers: { 'content-type': 'text/plain' }, bytes: enc.encode('not found') };
    if (r[0]) await wait(r[0]);
    return { url: req.url, status: 200, headers: { 'content-type': r[1] }, bytes: enc.encode(r[2]) };
  };
}

test('a reply to the previous document\'s request is not handed to the next document', async () => {
  const eng = createGhostEngine({
    fetch: site({
      // the first document starts a slow request, then navigates away before it answers
      '/a': [0, 'text/html', html('<p>a</p><script>fetch("/slow"); setTimeout(() => { location.href = "/b"; }, 10);</script>')],
      '/slow': [300, 'text/plain', 'STALE'],
      '/b': [0, 'text/html', html('<p id="out">waiting</p><script>fetch("/data").then((r) => r.text()).then((t) => { document.getElementById("out").textContent = t; });</script>')],
      '/data': [900, 'text/plain', 'FRESH'],
    }),
  });
  engines.push(eng);
  const l = await eng.open(makeCtx(), { url: 'http://site.test/a' });
  assert.equal(new URL(l.url).pathname, '/b');
  assert.equal(textOf(byId(l.doc!.root, 'out')), 'FRESH');
});

test('a script that redirects while the document is parsed is followed', async () => {
  const eng = createGhostEngine({
    fetch: site({
      '/old': [0, 'text/html', html('<p>moved</p><script>location.replace("/new");</script>')],
      '/new': [0, 'text/html', html('<h1 id="h">new home</h1>')],
    }),
  });
  engines.push(eng);
  const l = await eng.open(makeCtx(), { url: 'http://site.test/old' });
  assert.equal(new URL(l.url).pathname, '/new');
  assert.equal(textOf(byId(l.doc!.root, 'h')), 'new home');
});

test('a step cancelled before the page answers does not leave an unhandled rejection', async () => {
  const seen: unknown[] = [];
  const onRej = (e: unknown) => seen.push(e);
  process.on('unhandledRejection', onRej);
  try {
    const eng = createGhostEngine({ fetch: site({ '/': [0, 'text/html', html('<p>hello</p>')] }) });
    engines.push(eng);
    const ctx = makeCtx();
    await eng.open(ctx, { url: 'http://site.test/' });
    await assert.rejects(eng.snapshot!({ ...ctx, signal: AbortSignal.abort() }), (e: any) => e.code === 'timeout');
    await wait(300);
    assert.deepEqual(seen.map(String), []);
  } finally {
    process.off('unhandledRejection', onRej);
  }
});

test('module graphs imported at the same time, sharing modules, all load', async () => {
  const js = 'text/javascript';
  const eng = createGhostEngine({
    fetch: site({
      '/': [0, 'text/html', html(`<p id="out">-</p><script type="module">
        Promise.all([import('/a.js'), import('/b.js'), import('/a.js')]).then(
          ([a, b, a2]) => { document.getElementById('out').textContent = a.v + b.v + a2.v; },
          (e) => { document.getElementById('out').textContent = 'ERR ' + e.message; });
      </script>`)],
      '/a.js': [0, js, `import { s } from '/shared.js'; export const v = 'A' + s;`],
      '/b.js': [20, js, `import { s } from '/shared.js'; export const v = 'B' + s;`],
      '/shared.js': [0, js, `import { d } from '/dep.js'; export const s = d;`],
      '/dep.js': [200, js, `export const d = 'x';`],
    }),
  });
  engines.push(eng);
  const l = await eng.open(makeCtx(), { url: 'http://site.test/' });
  assert.equal(textOf(byId(l.doc!.root, 'out')), 'AxBxAx');
});

test('independent module graphs fetch their dependencies at the same time', async () => {
  const js = 'text/javascript';
  const routes: Record<string, [number, string, string]> = {
    '/': [0, 'text/html', html('<p id="out"></p><script type="module" src="/a.js"></script><script type="module" src="/b.js"></script>')],
    '/a.js': [0, js, `import { d } from '/da.js'; document.getElementById('out').textContent += 'A' + d;`],
    '/b.js': [0, js, `import { d } from '/db.js'; document.getElementById('out').textContent += 'B' + d;`],
    '/da.js': [300, js, `export const d = 1;`],
    '/db.js': [300, js, `export const d = 2;`],
  };
  const inner = site(routes);
  let now = 0;
  let most = 0;
  const eng = createGhostEngine({
    fetch: async (ctx, req) => {
      const dep = /\/d[ab]\.js$/.test(new URL(req.url).pathname);
      if (dep) most = Math.max(most, ++now);
      try {
        return await inner(ctx, req);
      } finally {
        if (dep) now--;
      }
    },
  });
  engines.push(eng);
  const l = await eng.open(makeCtx(), { url: 'http://site.test/' });
  assert.equal(textOf(byId(l.doc!.root, 'out')), 'A1B2');
  assert.equal(most, 2, 'the second graph waited for the first one to finish fetching');
});
