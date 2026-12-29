// The light script engine slot: wire -> (ghost | lightpanda) -> the real browser, never two light rungs in a row.
// Fake ghost/lightpanda/chrome engines record what was opened; lightpanda declares caps like the real one.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createRuntime, hasCap, isBrowser, isLight, lightUnfit, type RuntimeImpl, type RuntimeOptions } from '../src/runtime.ts';
import { createJar, createWireEngine, encodeForm } from '../src/net/index.ts';
import { createGuard, defaultPolicy } from '../src/guard/index.ts';
import { MemoryStore } from '../src/store/index.ts';
import { readBody, mineEmbedded } from '../src/readers/index.ts';
import { parseHtml } from '../src/parse.ts';
import { AwError } from '../src/types.ts';
import type { Atlas, Engine, EngineCaps, Loaded, Tier } from '../src/types.ts';

const SHELL = (scripts: string) => `<!doctype html><html><head><title>App</title>${scripts}</head><body><div id="root"></div></body></html>`;
const pages: Record<string, { status?: number; html: string }> = {
  '/app': { html: SHELL('<script>document.getElementById("root").textContent="hi"</script>') },
  '/slow': { html: SHELL('<script>1</script>') },
  '/plain': { html: `<!doctype html><html><head><title>Plain</title></head><body><main><h1>Plain</h1><p>${'words '.repeat(150)}</p></main></body></html>` },
  '/crash': { html: SHELL('<script>1</script>') },
  '/half': { html: SHELL('<script>1</script>') },
  '/challenge': { status: 202, html: SHELL('<script src="/c.js"></script>') },
  '/heavy': { html: SHELL(Array.from({ length: 90 }, (_, i) => `<script src="/s${i}.js"></script>`).join('')) },
  '/walled': { html: SHELL('<script>1</script>') },
  // a web component the page's own script fills in (its price is in a shadow root): wire reads the card empty
  '/wc': { html: `<!doctype html><html><head><title>Range</title></head><body><main><h1>Kitchen range</h1><p>${'Kettles, toasters and blenders for every kitchen. '.repeat(10)}</p><product-card sku="1"><span slot="title">Fjord Kettle</span></product-card></main><script>class C extends HTMLElement{constructor(){super();this.attachShadow({mode:'open'}).innerHTML='<b>$29.99</b><slot></slot>'}}customElements.define('product-card',C)</script></body></html>` },
};

const NO_CAPS: EngineCaps = { pixels: false, layout: false, coords: false, upload: false, download: false, emulate: false, intercept: false, pdf: false };

let srv: http.Server;
let base = '';
const opened: { tier: Tier; path: string }[] = [];
const acted: { tier: Tier; what: string }[] = [];
let n = 0;
const fresh = () => 'ls' + ++n;

function fake(tier: Tier, o: { caps?: EngineCaps; available?: boolean; hollow?: boolean; behave?: (path: string) => void } = {}): Engine {
  return {
    tier,
    caps: o.caps,
    available: async () => o.available ?? true,
    async open(ctx, req): Promise<Loaded> {
      const path = new URL(req.url).pathname;
      opened.push({ tier, path });
      o.behave?.(path);
      // lightpanda reads /half as a page that has a heading but no body: hollow, a full browser is needed
      // the script engines are served a verification page on /walled (its title says nothing); chrome gets through
      const body = (tier === 'lightpanda' || o.hollow) && path === '/half' ? '<main><h1>Loading</h1></main>' : path === '/walled' && isLight(tier) ? '<main><h1>One moment</h1><p>Please verify you are human to continue.</p></main>' : `<main><h1>Rendered by ${tier}</h1><p>${'content '.repeat(150)}</p><button>Go</button></main>`;
      const head = path === '/half' ? '<script>1</script>' : '';
      const html = `<!doctype html><html><head><title>${tier} ${path}</title>${head}</head><body>${body}</body></html>`;
      return { url: req.url, status: 200, method: 'GET', contentType: 'text/html', doc: parseHtml(html), bytes: html.length, ms: tier !== 'chrome' && path === '/slow' ? 5200 : 40 };
    },
    async act(ctx, action): Promise<Loaded> {
      acted.push({ tier, what: action.do });
      if (action.do === 'js') return { url: ctx.url ?? '', status: 200, method: 'GET', contentType: 'text/html', bytes: 0, ms: 1, value: JSON.stringify(`${tier} ran it`) };
      const html = `<!doctype html><html><head><title>${tier}</title></head><body><main><h1>Acted in ${tier}</h1><p>${'content '.repeat(60)}</p></main></body></html>`;
      return { url: ctx.url ?? '', status: 200, method: 'GET', contentType: 'text/html', doc: parseHtml(html), bytes: html.length, ms: 5 };
    },
    live: () => true,
    release: async () => {},
    close: async () => {},
  };
}

const runtimes: RuntimeImpl[] = [];
function mk(o: { light?: RuntimeOptions['light']; lp?: Partial<Parameters<typeof fake>[1]> | false; atlas?: Atlas; opts?: RuntimeOptions } = {}): RuntimeImpl {
  const policy = defaultPolicy('local');
  const engines: Record<string, Engine> = {
    wire: createWireEngine({ polite: false }),
    ghost: fake('ghost'),
    chrome: fake('chrome'),
  };
  if (o.lp !== false) engines.lightpanda = fake('lightpanda', { caps: NO_CAPS, behave: (p) => { if (p === '/crash') throw new Error('CDP: method not found'); }, ...(o.lp ?? {}) });
  const rt = createRuntime({
    store: new MemoryStore(),
    engines: engines as never,
    createJar,
    createGuard: (state) => createGuard(policy, state),
    encodeForm,
    readBody,
    mineEmbedded,
    atlas: o.atlas,
    options: { light: o.light, ...(o.opts ?? {}) },
  });
  runtimes.push(rt);
  return rt;
}

before(async () => {
  srv = http.createServer((req, res) => {
    const p = pages[new URL(req.url!, 'http://x').pathname];
    if (!p) return void res.writeHead(404).end();
    res.writeHead(p.status ?? 200, { 'content-type': 'text/html' }).end(p.html);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
after(async () => {
  await Promise.all(runtimes.map((r) => r.close()));
  srv.close();
});

/** what was opened for `path` since `from` (an index into `opened`) */
const since = (from: number, path: string) => opened.slice(from).filter((o) => o.path === path).map((o) => o.tier);

test('isLight / isBrowser / lightUnfit / hasCap', () => {
  assert.ok(isLight('ghost') && isLight('lightpanda') && !isLight('wire') && !isLight('chrome'));
  assert.ok(!isBrowser('lightpanda'), 'lightpanda is not a real browser (bot-wall retry, Atlas browser mapping)');
  const st = { bytes: 10_000, ms: 0, hidden: 0, scripts: 90, words: 0, acts: 0 };
  assert.equal(lightUnfit('lightpanda', { status: 200, stats: st }), undefined, 'many scripts do not rule lightpanda out');
  assert.match(lightUnfit('ghost', { status: 200, stats: st })!, /90 scripts/);
  assert.match(lightUnfit('lightpanda', { status: 202, stats: st })!, /challenge/);
  const rt = mk({ light: 'lightpanda' });
  assert.equal(hasCap(rt, 'lightpanda', 'pixels'), false);
  assert.equal(hasCap(rt, 'chrome', 'pixels'), true);
  assert.equal(hasCap(rt, 'ghost', 'pixels'), false, 'ghost declares nothing: it keeps its old needChrome paths');
  assert.equal(hasCap(rt, 'wire', 'layout'), false);
});

test('non-interactive calls keep ghost as the default light slot, even with lightpanda installed', async () => {
  const rt = mk();
  assert.deepEqual(rt.ladder, ['wire', 'ghost', 'chrome']);
  const at = opened.length;
  const r = await rt.run(fresh(), `open('${base}/app')`);
  assert.equal(r.ok, true, r.text);
  assert.deepEqual(since(at, '/app'), ['ghost']);
});

test('interactive text reads use our own script engine only when HTTP needs scripts, never an installed lightpanda, even without a browser', async () => {
  for (const browser of [true, false]) {
    const rt = mk();
    if (!browser) delete rt.deps.engines.chrome;
    const at = opened.length;
    const plain = await rt.run(fresh(), `open('${base}/plain')`, { interactive: true });
    assert.equal(plain.stats.tier, 'wire');
    const r = await rt.run(fresh(), `open('${base}/app'); find('Rendered')`, { interactive: true });
    assert.ok(r.ok, r.text);
    assert.match(r.text, /Rendered by ghost/);
    assert.deepEqual(opened.slice(at), [{ tier: 'ghost', path: '/app' }]);
  }
});

test('a likely script page does not start a speculative browser when our own engine can read it', async () => {
  const atlas: Atlas = { site: async (origin) => ({ origin, updated: Date.now(), tier: 'chrome', tierConf: 0.4 }), observe: () => {}, flush: async () => {} };
  const rt = mk({ atlas });
  let starts = 0;
  rt.deps.engines.chrome!.prewarm = async () => void starts++;
  rt.deps.engines.chrome!.live = () => false;
  const r = await rt.run(fresh(), `open('${base}/app')`, { interactive: true });
  assert.equal(r.stats.tier, 'ghost');
  assert.equal(starts, 0);
});

test('default interactive routing respects engine choice, identity and programs needing browser capabilities', async () => {
  for (const [o, tail, want] of [
    [{ lp: { available: false } }, '', 'ghost'],
    [{ light: 'lightpanda' }, '', 'lightpanda'],
    [{ light: 'auto' }, '', 'ghost'],
    [{ light: 'ghost' }, '', 'ghost'],
    [{ opts: { userAgent: 'Custom/1.0' } }, '', 'chrome'],
    [{ opts: { browser: 'chrome' } }, '', 'chrome'],
    [{}, '; shot()', 'chrome'],
    [{}, '; click(x=10, y=10)', 'chrome'],
  ] as const) {
    const rt = mk(o);
    const at = opened.length;
    const r = await rt.run(fresh(), `open('${base}/app')` + tail, { interactive: true });
    assert.ok(r.ok, r.text);
    assert.deepEqual(since(at, '/app'), [want], tail || JSON.stringify(o));
  }
});

test('automatic interactive reads still recover from a hollow or failing light engine', async () => {
  for (const path of ['/half', '/crash']) {
    const rt = mk();
    rt.deps.engines.ghost = fake('ghost', { hollow: true, behave: (p) => { if (p === '/crash') throw new AwError('internal', 'the page process exited'); } });
    const at = opened.length;
    const r = await rt.run(fresh(), `open('${base}${path}')`, { interactive: true });
    assert.ok(r.ok, r.text);
    assert.match(r.text, /Rendered by chrome/);
    assert.deepEqual(since(at, path), ['ghost', 'chrome']);
  }
});

test("light='lightpanda': a script-built page opens in lightpanda and the header says so", async () => {
  const rt = mk({ light: 'lightpanda' });
  assert.deepEqual(rt.ladder, ['wire', 'lightpanda', 'chrome']);
  const at = opened.length;
  const r = await rt.run(fresh(), `open('${base}/app')`);
  assert.equal(r.ok, true, r.text);
  assert.deepEqual(since(at, '/app'), ['lightpanda']);
  assert.equal(r.stats.tier, 'lightpanda');
  assert.match(r.text, /\[lightpanda\]|lightpanda/);
  assert.doesNotMatch(r.text, /escalat|re-opened/i, 'a successful light read is silent');
});

test("light='lightpanda' without the binary: ghost fills the slot", async () => {
  const rt = mk({ light: 'lightpanda', lp: { available: false } });
  const at = opened.length;
  const r = await rt.run(fresh(), `open('${base}/app')`);
  assert.equal(r.ok, true, r.text);
  assert.deepEqual(since(at, '/app'), ['ghost']);
});

test("light='lightpanda' with no lightpanda engine configured: the ladder keeps ghost", () => {
  assert.deepEqual(mk({ light: 'lightpanda', lp: false }).ladder, ['wire', 'ghost', 'chrome']);
});

test('slow in lightpanda: on to chrome, never ghost; the misfit is lightpanda\'s, not ghost\'s', async () => {
  const rt = mk({ light: 'lightpanda' });
  const at = opened.length;
  const r = await rt.run(fresh(), `open('${base}/slow')`);
  assert.equal(r.ok, true, r.text);
  assert.deepEqual(since(at, '/slow'), ['lightpanda', 'chrome']);
  assert.equal(rt.misfits('lightpanda').has(base), true);
  assert.equal(rt.ghostMisfits.has(base), false);
  // the origin is remembered: the next page of the site skips lightpanda (and does not try ghost instead)
  const at2 = opened.length;
  const r2 = await rt.run(fresh(), `open('${base}/app')`);
  assert.equal(r2.ok, true, r2.text);
  assert.deepEqual(since(at2, '/app'), ['chrome']);
});

test('lightpanda failing for its own reasons (a CDP gap) hands the page to chrome', async () => {
  const rt = mk({ light: 'lightpanda' });
  const at = opened.length;
  const r = await rt.run(fresh(), `open('${base}/crash')`);
  assert.equal(r.ok, true, r.text);
  assert.deepEqual(since(at, '/crash'), ['lightpanda', 'chrome']);
  assert.match(r.text, /opened in chrome instead/);
});

test('a hollow lightpanda read goes up to chrome, not sideways to ghost', async () => {
  const rt = mk({ light: 'lightpanda' });
  const at = opened.length;
  const r = await rt.run(fresh(), `open('${base}/half')`);
  assert.equal(r.ok, true, r.text);
  assert.deepEqual(since(at, '/half'), ['lightpanda', 'chrome']);
});

test('a script challenge seen by wire: lightpanda is skipped for the site', async () => {
  const rt = mk({ light: 'lightpanda' });
  const at = opened.length;
  const r = await rt.run(fresh(), `open('${base}/challenge')`);
  assert.equal(r.ok, true, r.text);
  assert.deepEqual(since(at, '/challenge'), ['chrome']);
  assert.equal(rt.misfits('lightpanda').has(base), true);
});

for (const light of ['lightpanda', 'ghost'] as const) {
  test(`a verification page served to ${light}: on to chrome, and the site is a ${light} misfit`, async () => {
    const rt = mk({ light });
    const at = opened.length;
    const r = await rt.run(fresh(), `open('${base}/walled')`);
    assert.equal(r.ok, true, r.text);
    assert.deepEqual(since(at, '/walled'), [light, 'chrome']);
    assert.match(r.text, /Rendered by chrome/);
    assert.equal(rt.misfits(light).has(base), true);
    // the next page of the site that needs scripts skips the light engine
    const at2 = opened.length;
    const r2 = await rt.run(fresh(), `open('${base}/app')`);
    assert.equal(r2.ok, true, r2.text);
    assert.deepEqual(since(at2, '/app'), ['chrome']);
  });
}

test('web components filled in by the page\'s own script: wire hands the page to the light engine', async () => {
  const rt = mk();
  const at = opened.length;
  const r = await rt.run(fresh(), `open('${base}/wc')`);
  assert.equal(r.ok, true, r.text);
  assert.deepEqual(since(at, '/wc'), ['ghost']);
});

test('pages too heavy for ghost still try lightpanda', async () => {
  const rt = mk({ light: 'lightpanda' });
  const at = opened.length;
  const r = await rt.run(fresh(), `open('${base}/heavy')`);
  assert.equal(r.ok, true, r.text);
  assert.deepEqual(since(at, '/heavy'), ['lightpanda']);
});

test('a session that emulates a user agent never goes to lightpanda automatically', async () => {
  const rt = mk({ light: 'lightpanda' });
  const at = opened.length;
  const r = await rt.run(fresh(), `emulate(ua='Custom/1.0'); open('${base}/app')`);
  assert.equal(r.ok, true, r.text);
  assert.deepEqual(since(at, '/app'), ['ghost']);
});

test('a session with a loaded sign-in never goes to lightpanda automatically', async () => {
  const rt = mk({ light: 'lightpanda', opts: { profileFiles: true } });
  const dir = mkdtempSync(join(tmpdir(), 'aw-lightslot-'));
  const file = join(dir, 'state.json');
  writeFileSync(file, JSON.stringify({ cookies: [{ name: 'sid', value: 'x', domain: '127.0.0.1', path: '/' }], origins: [] }));
  const s = fresh();
  const r0 = await rt.run(s, `profile(file='${file}')`);
  assert.equal(r0.ok, true, r0.text);
  const at = opened.length;
  const r = await rt.run(s, `open('${base}/app')`);
  assert.equal(r.ok, true, r.text);
  assert.deepEqual(since(at, '/app'), ['ghost']);
});

test('screenshot on a lightpanda page moves it to chrome (no pixels there)', async () => {
  const rt = mk({ light: 'lightpanda' });
  const s = fresh();
  await rt.run(s, `open('${base}/app')`);
  const at = opened.length;
  const ac = acted.length;
  const r = await rt.run(s, 'shot()');
  assert.equal(r.ok, true, r.text);
  assert.deepEqual(since(at, '/app'), ['chrome']);
  assert.deepEqual(acted.slice(ac).map((a) => a.tier), ['chrome']);
});

test('a light engine that declares the capability keeps the page', async () => {
  const rt = mk({ light: 'lightpanda', lp: { caps: { ...NO_CAPS, coords: true } } });
  const s = fresh();
  await rt.run(s, `open('${base}/app')`);
  const at = opened.length;
  const ac = acted.length;
  const r = await rt.run(s, 'click(x=10, y=10)');
  assert.equal(r.ok, true, r.text);
  assert.deepEqual(since(at, '/app'), [], 'not re-opened');
  assert.deepEqual(acted.slice(ac).map((a) => a.tier + ':' + a.what), ['lightpanda:point']);
});

test("engine('lightpanda') pins it; not installed: unsupported, and engine('auto') continues", async () => {
  const rt = mk();
  const at = opened.length;
  const r = await rt.run(fresh(), `engine('lightpanda'); open('${base}/slow')`);
  assert.equal(r.ok, true, r.text);
  assert.deepEqual(since(at, '/slow'), ['lightpanda'], 'pinned: no budget cut, no fall-through');
  const none = mk({ lp: { available: false } });
  const r2 = await none.run(fresh(), `engine('lightpanda')`);
  assert.equal(r2.ok, false);
  assert.match(r2.text, /lightpanda engine is not installed here; engine\('auto'\) continues/);
  const r3 = await none.run(fresh(), `engine('nope')`);
  assert.doesNotMatch(r3.text, /lightpanda/, 'not offered when it is not installed');
});

for (const pin of ['lightpanda', 'ghost'] as const) {
  test(`engine('${pin}') then engine('auto'): the pin is not remembered as what the site needs`, async () => {
    const rt = mk({ light: 'lightpanda' });
    const s = fresh();
    const at = opened.length;
    const r = await rt.run(s, `engine('${pin}'); open('${base}/slow')`);
    assert.equal(r.stats.tier, pin, r.text);
    const r2 = await rt.run(s, `engine('auto'); open('${base}/plain')`);
    assert.equal(r2.ok, true, r2.text);
    assert.equal(r2.stats.tier, 'wire', r2.text);
    assert.deepEqual(since(at, '/plain'), [], 'no light engine opened the plain page');
  });
}

test('a site the atlas learned as lightpanda starts in the slot engine (ghost by default)', async () => {
  const atlas: Atlas = { site: async (origin) => ({ origin, updated: Date.now(), tier: 'lightpanda', tierConf: 0.9 }), observe: () => {}, flush: async () => {} };
  const rt = mk({ atlas });
  const at = opened.length;
  const r = await rt.run(fresh(), `open('${base}/app')`);
  assert.equal(r.ok, true, r.text);
  assert.deepEqual(since(at, '/app'), ['ghost']);
});

test('js() and peek() stay in a live lightpanda page unless the code reads layout or computed style', async () => {
  const rt = mk({ light: 'lightpanda' });
  const s = fresh();
  const r0 = await rt.run(s, `open('${base}/app')`);
  assert.equal(r0.stats.tier, 'lightpanda', r0.text);
  for (const code of ['document.title', 'document.querySelectorAll("a").length', '[...document.links].map(a => a.href)']) {
    const at = opened.length;
    const ac = acted.length;
    const r = await rt.run(s, `js('${code.replaceAll("'", "\\'")}')`);
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /lightpanda ran it/, code);
    assert.deepEqual(since(at, '/app'), [], `${code}: not re-opened`);
    assert.deepEqual(acted.slice(ac).filter((a) => a.what === 'js').map((a) => a.tier), ['lightpanda'], code);
  }
  const ac = acted.length;
  const p = await rt.run(s, `peek('document.title')`);
  assert.match(p.text, /lightpanda ran it/);
  assert.deepEqual(acted.slice(ac).map((a) => a.tier), ['lightpanda']);
});

for (const code of ['document.body.getBoundingClientRect().height', 'getComputedStyle(document.body).display', 'window.innerWidth', 'document.documentElement.scrollHeight', 'el.offsetWidth', 'matchMedia("(max-width: 600px)").matches']) {
  test(`js('${code}') on a lightpanda page moves it to chrome (layout is made up there)`, async () => {
    const rt = mk({ light: 'lightpanda' });
    const s = fresh();
    await rt.run(s, `open('${base}/app')`);
    const at = opened.length;
    const ac = acted.length;
    const r = await rt.run(s, `js('${code.replaceAll("'", "\\'")}')`);
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /chrome ran it/);
    assert.deepEqual(since(at, '/app'), ['chrome']);
    assert.deepEqual(acted.slice(ac).filter((a) => a.what === 'js').map((a) => a.tier), ['chrome']);
    assert.equal(r.stats.tier, 'chrome');
  });
}

test('js() on a ghost page goes to chrome as before, even without layout reads', async () => {
  const rt = mk();
  const s = fresh();
  const at = opened.length;
  const r0 = await rt.run(s, `open('${base}/app')`);
  assert.equal(r0.stats.tier, 'ghost', r0.text);
  const r = await rt.run(s, `js('document.title')`);
  assert.match(r.text, /chrome ran it/);
  assert.deepEqual(since(at, '/app'), ['ghost', 'chrome']);
});

test('only an interactive open with one final positive text check hints that the page is ready', async () => {
  const rt = mk();
  const hints: [Tier, string | undefined][] = [];
  for (const tier of ['chrome', 'lightpanda', 'ghost'] as const) {
    const engine = rt.deps.engines[tier]!;
    const open = engine.open.bind(engine);
    engine.open = async (ctx, req) => {
      hints.push([tier, req.readyText]);
      return open(ctx, req);
    };
  }
  for (const [tail, interactive, tier, hint] of [
    ["expect('Rendered')", true, 'ghost', 'Rendered'],
    ["expect(not='Error')", true, 'chrome', undefined],
    ["expect('Rendered', count=1)", true, 'chrome', undefined],
    ["expect('Rendered'); view()", true, 'chrome', undefined],
    ["expect('Rendered')", false, 'ghost', undefined],
  ] as const) {
    const r = await rt.run(fresh(), `open('${base}/app'); ${tail}`, { interactive });
    assert.ok(r.ok, r.text);
    assert.deepEqual(hints.pop(), [tier, hint]);
  }
});
