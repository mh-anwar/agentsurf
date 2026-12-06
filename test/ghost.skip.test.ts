// When the light script engine (ghost) is a poor bet, escalation goes straight to the real browser; when it is tried,
// it gets a few seconds and falls through to the browser. Fake ghost/chrome engines record what was opened.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRuntime, ghostUnfit, type RuntimeImpl } from '../src/runtime.ts';
import { createJar, createWireEngine, encodeForm } from '../src/net/index.ts';
import { createGuard, defaultPolicy } from '../src/guard/index.ts';
import { MemoryStore } from '../src/store/index.ts';
import { readBody, mineEmbedded } from '../src/readers/index.ts';
import { parseHtml } from '../src/parse.ts';
import { AwError } from '../src/types.ts';
import type { Engine, Loaded, Tier } from '../src/types.ts';

const SHELL = (scripts: string) => `<!doctype html><html><head><title>App</title>${scripts}</head><body><div id="root"></div></body></html>`;
const pages: Record<string, { status?: number; html: string }> = {
  '/small': { html: SHELL('<script>document.getElementById("root").textContent="hi"</script>') },
  '/many': { html: SHELL(Array.from({ length: 45 }, (_, i) => `<script src="/s${i}.js"></script>`).join('')) },
  '/inline': { html: SHELL(`<script>var x="${'a'.repeat(160_000)}"</script>`) },
  '/challenge': { status: 202, html: SHELL('<script src="/challenge.js"></script><script>/* solve and reload */</script>') },
  '/slow': { html: SHELL('<script>1</script>') },
  '/oom': { html: SHELL('<script>1</script>') },
  '/jsbutton': { html: `<!doctype html><html><head><title>Btn</title><script>${'var y=1;'.repeat(20_000)}</script></head><body><main><h1>Scores</h1><p>${'word '.repeat(200)}</p><button onclick="go()">Previous date</button></main></body></html>` },
};

let srv: http.Server;
let base = '';
let rt: RuntimeImpl;
const opened: { tier: Tier; path: string }[] = [];
let n = 0;
const fresh = () => 'g' + ++n;

function fake(tier: 'ghost' | 'chrome', behave?: (path: string) => Promise<void> | void): Engine {
  return {
    tier,
    available: async () => true,
    async open(ctx, req): Promise<Loaded> {
      const path = new URL(req.url).pathname;
      opened.push({ tier, path });
      await behave?.(path);
      const html = `<!doctype html><html><head><title>${tier} ${path}</title></head><body><main><h1>Rendered by ${tier}</h1><p>${'content '.repeat(150)}</p><button>Previous date</button></main></body></html>`;
      return { url: req.url, status: 200, method: 'GET', contentType: 'text/html', doc: parseHtml(html), bytes: html.length, ms: path === '/slow' ? 5200 : 50 };
    },
    async act(ctx): Promise<Loaded> {
      const html = `<!doctype html><html><head><title>${tier}</title></head><body><main><h1>Acted in ${tier}</h1></main></body></html>`;
      return { url: ctx.url ?? '', status: 200, method: 'GET', contentType: 'text/html', doc: parseHtml(html), bytes: html.length, ms: 5 };
    },
    live: () => true,
    release: async () => {},
    close: async () => {},
  };
}

before(async () => {
  srv = http.createServer((req, res) => {
    const p = pages[new URL(req.url!, 'http://x').pathname];
    if (!p) return void res.writeHead(404).end();
    res.writeHead(p.status ?? 200, { 'content-type': 'text/html' }).end(p.html);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const policy = defaultPolicy('local');
  rt = createRuntime({
    store: new MemoryStore(),
    engines: {
      wire: createWireEngine({ polite: false }),
      ghost: fake('ghost', (path) => {
        if (path === '/oom') throw new AwError('too_large', 'the page used more than 256 MB of memory and was stopped');
      }),
      chrome: fake('chrome'),
    },
    createJar,
    createGuard: (state) => createGuard(policy, state),
    encodeForm,
    readBody,
    mineEmbedded,
  });
});
after(async () => {
  await rt.close();
  srv.close();
});

// every page here is on one origin: what one test teaches the runtime about it must not leak into the next
beforeEach(() => rt?.ghostMisfits.clear());

const tiersFor = (path: string) => opened.filter((o) => o.path === path).map((o) => o.tier);

test('ghostUnfit: small script pages are worth a try; challenges, script-heavy and huge pages are not', () => {
  const st = (o: Partial<{ bytes: number; scripts: number; js: number }>) => ({ bytes: 10_000, ms: 0, hidden: 0, scripts: 3, words: 0, acts: 0, ...o });
  assert.equal(ghostUnfit({ status: 200, stats: st({}) }), undefined);
  assert.equal(ghostUnfit({ status: 202, stats: st({ scripts: 0 }) }), undefined, 'no scripts: nothing for any script engine to do');
  assert.match(ghostUnfit({ status: 202, stats: st({}) })!, /challenge/);
  assert.match(ghostUnfit({ status: 200, stats: st({ scripts: 60 }) })!, /60 scripts/);
  assert.match(ghostUnfit({ status: 200, stats: st({ js: 200_000 }) })!, /inline script/);
  assert.match(ghostUnfit({ status: 200, stats: st({ bytes: 1_300_000, scripts: 12 }) })!, /KB page/);
  assert.equal(ghostUnfit({ status: 200, stats: st({ bytes: 1_300_000, scripts: 3 }) }), undefined, 'a long article with a few scripts');
});

test('a small script-built page still goes to ghost', async () => {
  const r = await rt.run(fresh(), `open('${base}/small')`);
  assert.equal(r.ok, true, r.text);
  assert.deepEqual(tiersFor('/small'), ['ghost']);
});

for (const path of ['/many', '/inline', '/challenge']) {
  test(`a shell that is too heavy for ghost (${path}) opens in chrome directly`, async () => {
    const r = await rt.run(fresh(), `open('${base}${path}')`);
    assert.equal(r.ok, true, r.text);
    assert.deepEqual(tiersFor(path), ['chrome']);
    assert.equal(r.stats.tier, 'chrome');
  });
}

test('ghost out of memory falls through to chrome, and later opens of that site skip ghost', async () => {
  const s = fresh();
  const r = await rt.run(s, `open('${base}/oom')`);
  assert.equal(r.ok, true, r.text);
  assert.match(r.text, /256 MB.*opened in chrome instead/);
  assert.deepEqual(tiersFor('/oom'), ['ghost', 'chrome']);
  // another session of the same process: wire first (cheap), then straight to chrome
  const r2 = await rt.run(fresh(), `open('${base}/small')`);
  assert.equal(r2.ok, true, r2.text);
  assert.deepEqual(tiersFor('/small').slice(-1), ['chrome'], 'the origin is remembered as a ghost misfit');
});

test('a slow ghost read with a browser above it moves to chrome', async () => {
  const r = await rt.run(fresh(), `open('${base}/slow')`);
  assert.equal(r.ok, true, r.text);
  assert.deepEqual(tiersFor('/slow'), ['ghost', 'chrome']);
  assert.ok(rt.ghostMisfits.size > 0);
});

test('engine("ghost") pinned: no budget cut, no fall-through', async () => {
  const r = await rt.run(fresh(), `engine('ghost'); open('${base}/slow')`);
  assert.equal(r.ok, true, r.text);
  assert.equal(tiersFor('/slow').slice(-1)[0], 'ghost');
  assert.equal(r.stats.tier, 'ghost');
});

test('a JavaScript control on a script-heavy wire page re-opens it in chrome, not ghost', async () => {
  // (the fake browser's act does not know the page's elements: only where the page was re-opened matters here)
  const r = await rt.run(fresh(), `open('${base}/jsbutton'); click('Previous date')`);
  assert.match(r.text, /re-opened with the chrome engine because \[Previous date\] is driven by JavaScript/);
  assert.deepEqual(tiersFor('/jsbutton'), ['chrome']);
});
