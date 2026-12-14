// agentsurf test with the lightpanda tier: `# engine: lightpanda`, the engine tally, the engine memory, layout and pixel
// steps that never run there, and prewarm. Fake ghost / lightpanda / chrome engines record what they were asked to open
// (the same pattern as runtime.lightslot.test.ts); nothing here needs a browser.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createRuntime, type RuntimeImpl, type RuntimeOptions } from '../src/runtime.ts';
import { createJar, createWireEngine, encodeForm } from '../src/net/index.ts';
import { createGuard, defaultPolicy } from '../src/guard/index.ts';
import { MemoryStore } from '../src/store/index.ts';
import { readBody, mineEmbedded } from '../src/readers/index.ts';
import { parseHtml } from '../src/parse.ts';
import type { Engine, EngineCaps, Loaded, Tier } from '../src/types.ts';
import { parseTestFile } from '../src/test/parse.ts';
import { lintTestText } from '../src/test/lint.ts';
import { formatReport, summarize } from '../src/test/report.ts';
import { loadTierMemory, saveTierMemory } from '../src/test/memory.ts';
import { ghostPages, lightpandaPages, lightpandaRefusal, lightSlotOf, NEEDS_BROWSER, planRun, prewarmEngines, runAll, type RunOptions, type TestResult } from '../src/test/runner.ts';

process.env.AGENTSURF_TEST_MEMORY = '0';

const NO_CAPS: EngineCaps = { pixels: false, layout: false, coords: false, upload: false, download: false, emulate: false, intercept: false, pdf: false };
const SHELL = (scripts: string) => `<!doctype html><html><head><title>App</title>${scripts}</head><body><div id="root"></div></body></html>`;

let srv: http.Server;
let base = '';
const opened: { tier: Tier; path: string }[] = [];
const prewarmed: Tier[] = [];

function fake(tier: Tier, o: { caps?: EngineCaps; available?: boolean; prewarm?: boolean } = {}): Engine {
  return {
    tier,
    caps: o.caps,
    available: async () => o.available ?? true,
    async open(_ctx, req): Promise<Loaded> {
      const path = new URL(req.url).pathname;
      opened.push({ tier, path });
      // lightpanda reads /half as a heading without a body: hollow, a full browser is needed
      const body = tier === 'lightpanda' && path === '/half' ? '<main><h1>Loading</h1></main>' : `<main><h1>Rendered by ${tier}</h1><p>${'content '.repeat(150)}</p><button>Go</button></main>`;
      const html = `<!doctype html><html><head><title>${tier} ${path}</title>${path === '/half' ? '<script>1</script>' : ''}</head><body>${body}</body></html>`;
      return { url: req.url, status: 200, method: 'GET', contentType: 'text/html', doc: parseHtml(html), bytes: html.length, ms: 40 };
    },
    async act(ctx): Promise<Loaded> {
      const html = `<!doctype html><html><head><title>${tier}</title></head><body><main><h1>Acted in ${tier}</h1><p>${'content '.repeat(60)}</p></main></body></html>`;
      return { url: ctx.url ?? '', status: 200, method: 'GET', contentType: 'text/html', doc: parseHtml(html), bytes: html.length, ms: 5 };
    },
    live: () => true,
    release: async () => {},
    close: async () => {},
    ...(o.prewarm ? { prewarm: async () => void prewarmed.push(tier) } : {}),
  };
}

const runtimes: RuntimeImpl[] = [];
function mk(o: { light?: RuntimeOptions['light']; lp?: { available?: boolean } | false } = {}): RuntimeImpl {
  const policy = defaultPolicy('local');
  const engines: Record<string, Engine> = { wire: createWireEngine({ polite: false }), ghost: fake('ghost', { prewarm: true }), chrome: fake('chrome', { prewarm: true }) };
  if (o.lp !== false) engines.lightpanda = fake('lightpanda', { caps: NO_CAPS, prewarm: true, ...(o.lp ?? {}) });
  const rt = createRuntime({ store: new MemoryStore(), engines: engines as never, createJar, createGuard: (s) => createGuard(policy, s), encodeForm, readBody, mineEmbedded, options: { light: o.light } });
  runtimes.push(rt);
  return rt;
}

before(async () => {
  srv = http.createServer((req, res) => {
    const path = new URL(req.url!, 'http://x').pathname;
    if (!['/app', '/half', '/other'].includes(path)) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/html' }).end(SHELL('<script>document.getElementById("root").textContent="hi"</script>'));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
after(async () => {
  await Promise.all(runtimes.map((r) => r.close()));
  srv.close();
});

const O: RunOptions = { workers: 1, timeoutMs: 20_000, excerptTokens: 300, exec: false };
const cases = (text: string, file = 't.aw') => parseTestFile(`# base: ${base}\n${text}`, file);
const run = async (rt: RuntimeImpl, text: string, o: Partial<RunOptions> = {}): Promise<TestResult[]> => (await runAll(rt, cases(text), { ...O, ...o })).filter((r): r is TestResult => !!r);
const since = (from: number) => opened.slice(from).map((o) => `${o.tier}${o.path}`);

test('# engine: lightpanda parses and lints; a misspelling is caught', () => {
  assert.equal(cases("## a\n# engine: lightpanda\nopen('/app')\n")[0].engine, 'lightpanda');
  assert.deepEqual(lintTestText("# engine: lightpanda\n## a\nopen('/app')\n"), []);
  const bad = lintTestText("# engine: lightpnda\n## a\nopen('/app')\n");
  assert.equal(bad.length, 1);
  assert.match(bad[0].message, /lightpanda/);
});

test('# engine: lightpanda: the page loads there, the test result and the tally say lightpanda', async () => {
  const rt = mk();
  const at = opened.length;
  const res = await run(rt, "## on lightpanda\n# engine: lightpanda\nopen('/app')\nexpect('Rendered by lightpanda')\n");
  assert.equal(res[0].ok, true, JSON.stringify(res[0].failure));
  assert.equal(res[0].engine, 'lightpanda');
  assert.deepEqual(since(at), ['lightpanda/app'], 'neither ghost nor chrome was tried');
  const s = summarize(res, 10);
  assert.deepEqual(s.engines, { lightpanda: 1 });
  assert.match(formatReport(s), /lightpanda 1/);
});

test('--engine lightpanda overrides the headers; the summary counts it as its own engine next to ghost and chrome', async () => {
  const rt = mk();
  const forced = await run(rt, "## a\nopen('/app')\nexpect('Rendered by lightpanda')\n", { engine: 'lightpanda' });
  assert.equal(forced[0].engine, 'lightpanda', JSON.stringify(forced[0].failure));
  const mixed: TestResult[] = [
    { ...forced[0], engine: 'ghost' },
    { ...forced[0], engine: 'ghost' },
    { ...forced[0], engine: 'lightpanda' },
    { ...forced[0], engine: 'chrome' },
  ];
  const s = summarize(mixed, 5);
  assert.deepEqual(s.engines, { ghost: 2, lightpanda: 1, chrome: 1 });
  assert.match(formatReport(s), /ghost 2, (?:lightpanda 1, chrome 1|chrome 1, lightpanda 1)/);
});

test('# engine: lightpanda where it is not installed: one clear failure, nothing opened', async () => {
  for (const rt of [mk({ lp: { available: false } }), mk({ lp: false })]) {
    const at = opened.length;
    const res = await run(rt, "## no binary\n# engine: lightpanda\nopen('/app')\nexpect('hi')\n");
    assert.equal(res[0].ok, false);
    assert.match(res[0].failure!.message, /lightpanda engine, which is not installed here/);
    assert.match(res[0].failure!.message, /agentsurf lightpanda install/);
    assert.equal(res[0].failure!.step, '# engine: lightpanda');
    assert.deepEqual(since(at), []);
  }
});

test('pinned to lightpanda, a test that needs layout or pixels is refused up front, not run there', async () => {
  const rt = mk();
  const at = opened.length;
  for (const [step, what] of [['shot()', 'shot'], ['expect(overflow=0)', 'overflow'], ["expect(audit='contrast')", 'audit'], ['click(x=10, y=20)', 'x=']] as const) {
    const res = await run(rt, `## layout\n# engine: lightpanda\nopen('/app')\n${step}\n`);
    assert.equal(res[0].ok, false, step);
    assert.match(res[0].failure!.message, /no layout and no pixels/, step);
    assert.ok(res[0].failure!.message.includes(what), step);
    assert.match(res[0].failure!.message, /# engine: auto/);
  }
  const con = await run(rt, "## console\n# engine: lightpanda\n# console: clean\nopen('/app')\n");
  assert.equal(con[0].ok, false);
  assert.match(con[0].failure!.message, /console/);
  assert.deepEqual(since(at), [], 'no page was opened in any engine');
  // --engine lightpanda says where the pin came from
  const forced = await run(rt, "## s\nopen('/app')\nshot()\n", { engine: 'lightpanda' });
  assert.match(forced[0].failure!.message, /^--engine lightpanda, but/);
});

test('lightpandaRefusal: states and elements by role are not layout; the runtime moves those to chrome itself', async () => {
  const rt = { available: async () => true };
  const tc = (src: string[]) => ({ steps: src.map((s, i) => ({ line: i + 1, src: s })), console: undefined, viewport: undefined });
  assert.equal(await lightpandaRefusal(rt, tc(["open('/')", "expect('Saved')", "expect(role='button', name='Save', disabled=1)", "click('Go')"]), 'x'), undefined);
  assert.match((await lightpandaRefusal(rt, tc(["screenshot('home')"]), 'x'))!, /line 1/);
  assert.match((await lightpandaRefusal(rt, tc(["expect(css='.a', visible=1)"]), 'x'))!, /layout or pixels/);
  assert.match((await lightpandaRefusal({ available: async () => false }, tc([]), 'x'))!, /not installed/);
});

test('NEEDS_BROWSER names every verb the light engines cannot serve, plain steps stay light', () => {
  for (const src of ['shot()', "screenshot('home')", 'pdf()', 'click(x=5, y=6)', 'scroll(dy=300)', 'console()', 'network()', 'tools()', "call('x')", "peek('1')", 'expect(axe=1)', "expect(audit='contrast')", 'expect(overflow=0)']) assert.ok(NEEDS_BROWSER.test(src), src);
  for (const src of ["open('/')", "expect('Saved')", "click('Save')", "fill('Name', 'Ada')", "press('Enter')", "scroll('Footer')", "expect(url='/home')", "expect(role='heading', level=1)"]) assert.ok(!NEEDS_BROWSER.test(src), src);
});

test('a test that needs a browser starts there whatever fills the light slot; lightpanda and ghost are never both tried', async () => {
  for (const light of ['lightpanda', 'ghost'] as const) {
    const rt = mk({ light });
    const at = opened.length;
    const res = await run(rt, "## picture\nopen('/app')\nshot()\n");
    assert.deepEqual(since(at).filter((s) => !s.startsWith('chrome')), [], `${light}: only chrome opened pages`);
    assert.equal(res[0].engine, 'chrome', JSON.stringify(res[0].failure));
  }
});

test('lightpanda in the light slot: a page it reads is remembered as lightpanda, the second test starts there, ghost is never tried', async () => {
  const rt = mk({ light: 'lightpanda' });
  assert.equal(lightSlotOf(rt), 'lightpanda');
  const at = opened.length;
  const res = await run(rt, "## one\nopen('/app')\nexpect('Rendered by lightpanda')\n## two\nopen('/app')\nexpect('Rendered by lightpanda')\n");
  assert.deepEqual(res.map((r) => r.ok), [true, true], JSON.stringify(res.map((r) => r.failure)));
  assert.deepEqual(res.map((r) => r.engine), ['lightpanda', 'lightpanda']);
  assert.equal(rt.tierHints.get(`${base}/app`), 'lightpanda');
  assert.equal(since(at).some((s) => s.startsWith('ghost')), false);
});

test('a page lightpanda could not do and chrome did is pinned to chrome for the next test; ghost is not tried', async () => {
  const rt = mk({ light: 'lightpanda' });
  const at = opened.length;
  const res = await run(rt, "## first\nopen('/half')\nexpect('Rendered by chrome')\n## second\nopen('/half')\nexpect('Rendered by chrome')\n");
  assert.deepEqual(res.map((r) => r.ok), [true, true], JSON.stringify(res.map((r) => r.failure)));
  assert.equal(rt.tierHints.get(`${base}/half`), 'chrome');
  assert.deepEqual(since(at), ['lightpanda/half', 'chrome/half', 'chrome/half'], 'the second test did not try lightpanda again');
  assert.equal(res[1].engine, 'chrome');
});

test("a test pinned with engine('…') teaches the run nothing: the next test on the page climbs as if it had never run", async () => {
  const rt = mk({ light: 'lightpanda' });
  for (const e of ['chrome', 'lightpanda']) {
    const pinned = await run(rt, `## pinned\nengine('${e}')\nopen('/app')\nexpect('Rendered by ${e}')\n`);
    assert.equal(pinned[0].ok, true, JSON.stringify(pinned[0].failure));
    assert.equal(rt.tierHints.has(`${base}/app`), false, `engine('${e}'): nothing learned`);
  }
  // pinned to lightpanda on a page it cannot read: no climb, and no lightpanda entry for /half
  await run(rt, "## pinned\nengine('lightpanda')\nopen('/half')\n");
  assert.equal(rt.tierHints.has(`${base}/half`), false);
  // the unpinned test after them climbs from the start and is the one that teaches
  const at = opened.length;
  const res = await run(rt, "## auto\nopen('/app')\nexpect('Rendered by lightpanda')\n");
  assert.equal(res[0].ok, true, JSON.stringify(res[0].failure));
  assert.deepEqual(since(at), ['lightpanda/app'], 'not started in chrome');
  assert.equal(rt.tierHints.get(`${base}/app`), 'lightpanda');
});

test('a test with a stored view never runs on lightpanda: with that slot it starts in ghost; with the ghost slot nothing changes', async () => {
  const lp = mk({ light: 'lightpanda' });
  const at = opened.length;
  const dir = mkdtempSync(join(tmpdir(), 'awlp-'));
  try {
    const text = `# base: ${base}\n## view\nopen('/app')\nsnapshot('page')\n`;
    const file = join(dir, 'v.aw');
    writeFileSync(file, text);
    const res = (await runAll(lp, parseTestFile(text, file), { ...O, update: true })).filter((r): r is TestResult => !!r);
    assert.equal(res[0].ok, true, JSON.stringify(res[0].failure));
    assert.equal(res[0].engine, 'ghost');
    assert.deepEqual(since(at).filter((s) => s.startsWith('lightpanda')), []);
    // the stored view carries no engine tag, so it compares equal whichever engine made it
    const stored = readFileSync(join(dir, '__aw_snapshots__', 'v', 'view.page.txt'), 'utf8');
    assert.doesNotMatch(stored, /\[(?:wire|ghost|lightpanda|chrome)\]/);
    // the ghost slot: the plain climb as before
    const gh = mk({ light: 'ghost' });
    const at2 = opened.length;
    const r2 = (await runAll(gh, parseTestFile(text, file), O)).filter((r): r is TestResult => !!r);
    assert.equal(r2[0].ok, true, JSON.stringify(r2[0].failure));
    assert.deepEqual(since(at2), ['ghost/app']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("engine memory: light hints are per engine, the other light engine's entries survive in the file, old and odd entries are dropped", () => {
  const dir = mkdtempSync(join(tmpdir(), 'awmem-'));
  try {
    const file = join(dir, 'engines.json');
    const now = Date.now();
    writeFileSync(file, JSON.stringify({
      'http://a.test/x': { tier: 'lightpanda', at: now - 1000 },
      'http://a.test/y': { tier: 'ghost', at: now - 1000 },
      'http://a.test/z': { tier: 'chrome', at: now - 1000 },
      'http://a.test/old': { tier: 'lightpanda', at: now - 8 * 86400_000 },
      'http://a.test/odd': { tier: 'netscape', at: now },
    }));
    const lp = mk({ light: 'lightpanda' });
    const memLp = loadTierMemory(file, lp, now);
    assert.deepEqual([...lp.tierHints].sort(), [['http://a.test/x', 'lightpanda'], ['http://a.test/z', 'chrome']]);
    lp.tierHints.set('http://a.test/new', 'lightpanda');
    saveTierMemory(file, lp, memLp, now);
    const after = JSON.parse(readFileSync(file, 'utf8')) as Record<string, { tier: string; at: number }>;
    assert.equal(after['http://a.test/y'].tier, 'ghost', 'the ghost entry is kept for a ghost run');
    assert.equal(after['http://a.test/new'].tier, 'lightpanda');
    assert.equal(after['http://a.test/x'].at, now - 1000, 'first-seen time is kept');
    assert.equal(after['http://a.test/old'], undefined);
    assert.equal(after['http://a.test/odd'], undefined);
    // a ghost run uses ghost's and chrome's entries and keeps lightpanda's
    const gh = mk({ light: 'ghost' });
    const memGh = loadTierMemory(file, gh, now);
    assert.deepEqual([...gh.tierHints].sort(), [['http://a.test/y', 'ghost'], ['http://a.test/z', 'chrome']]);
    // this run found /x needs chrome: that replaces lightpanda's entry; /new stays
    gh.tierHints.set('http://a.test/x', 'chrome');
    saveTierMemory(file, gh, memGh, now);
    const after2 = JSON.parse(readFileSync(file, 'utf8')) as Record<string, { tier: string }>;
    assert.equal(after2['http://a.test/x'].tier, 'chrome');
    assert.equal(after2['http://a.test/new'].tier, 'lightpanda');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('planRun and prewarm: lightpanda-pinned tests, the climbing tests in a lightpanda slot, stored views in ghost', async () => {
  const t = cases(
    [
      '## pinned',
      '# engine: lightpanda',
      "open('/a')",
      '## by step',
      "engine('lightpanda'); open('/b')",
      '## pinned ghost',
      '# engine: ghost',
      "open('/g')",
      '## climbs',
      "open('/c')",
      '## stored view',
      "open('/d'); snapshot('d')",
    ].join('\n'),
  );
  const slotLp = planRun(t, {}, true, 'lightpanda');
  assert.deepEqual([slotLp.lightpanda, slotLp.ghost, slotLp.climb, slotLp.light], [2, 2, 1, 'lightpanda']);
  assert.equal(lightpandaPages(slotLp, 1), 1);
  assert.equal(lightpandaPages(slotLp, 4), 2);
  assert.equal(ghostPages(slotLp, 4), 2, 'ghost: its pinned test and the stored view');
  const slotGh = planRun(t, {}, true);
  assert.deepEqual([slotGh.lightpanda, slotGh.ghost, slotGh.climb], [2, 1, 2]);
  assert.equal(lightpandaPages(slotGh, 4), 2, 'only the pinned ones');
  const forced = planRun(t, { engine: 'lightpanda' }, true);
  assert.equal(forced.lightpanda, 5);
  assert.equal(forced.browser + forced.ghost + forced.climb, 0);

  // Engine.prewarm: lightpanda's pages are made when the plan wants them, not otherwise
  const rt = mk({ light: 'lightpanda' });
  prewarmed.length = 0;
  await prewarmEngines(rt, slotLp, 4);
  assert.ok(prewarmed.includes('lightpanda') && prewarmed.includes('ghost'));
  prewarmed.length = 0;
  await prewarmEngines(mk({ light: 'lightpanda', lp: { available: false } }), slotLp, 4);
  assert.equal(prewarmed.includes('lightpanda'), false, 'not installed: nothing to prewarm');
  prewarmed.length = 0;
  await prewarmEngines(rt, planRun(cases("## p\nopen('/p')\n"), {}, true), 2);
  assert.deepEqual(prewarmed.filter((x) => x === 'lightpanda'), [], 'no test wants lightpanda');
});
