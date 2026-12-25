// Lightpanda in the light slot of the real runtime (createAgentsurf, light: 'lightpanda', memory store) on the real
// binary against the farm: which tier pages open in, the actions an agent uses, escalation to chrome for what
// Lightpanda cannot do (and what survives it), pages Lightpanda cannot read (never ghost in between; slow ones mark
// the origin), sessions holding an identity kept off it, engine('lightpanda'), the binary missing, the guard, the
// cookie jar across tiers, process isolation and crash recovery.
// Skipped when the Lightpanda binary or Chromium is not found.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';
import type { RuntimeImpl } from '../src/runtime.ts';
import { findLightpanda } from '../src/engines/lightpanda/binary.ts';
import { findBrowser } from '../src/engines/chrome/index.ts';
import type { ChromeEngine } from '../src/engines/chrome/engine.ts';
import type { Engine, Tier } from '../src/types.ts';
import { startFarm, type Farm } from '../bench/sites/farm.ts';
import { money } from '../bench/sites/rng.ts';
import { alive } from './chrome.helpers.ts';

const fallback = join(homedir(), '.cache', 'agentsurf-lightpanda', '1.0.7', 'lightpanda-x86_64-linux');
const BIN = findLightpanda(process.env)?.path ?? (existsSync(fallback) ? fallback : undefined);
const skip = !BIN ? 'lightpanda is not installed' : !findBrowser() ? 'no Chromium' : false;

/** the page header line: "Title — url [tier]" */
const header = (text: string) => text.split('\n').find((l) => / — (https?|about):/.test(l)) ?? '';
/** the ref number of the first control whose label starts with `label` */
const refOf = (text: string, label: string): number => {
  const m = new RegExp(`\\[${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\\]]*\\](\\d+)`).exec(text);
  assert.ok(m, `no control '${label}' in:\n${text}`);
  return Number(m[1]);
};
/** the ref of the control `label` on the line that names `row` (same-named controls carry no row hint when their line already says it) */
const refOnRow = (text: string, row: string, label: string): number => {
  const line = text.split('\n').find((l) => l.includes(row) && l.includes(`[${label}`));
  assert.ok(line, `no line with '${row}' and a '${label}' control in:\n${text}`);
  return refOf(line, label);
};
/** poll `ok` until it holds or `ms` pass (no fixed sleeps) */
async function until(ok: () => boolean | Promise<boolean>, ms = 5000, what = 'condition'): Promise<void> {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
/** record the pages an engine is asked to open (the runtime calls engines through deps.engines); restore() undoes it */
function spy(rt: RuntimeImpl, tier: Tier): { calls: string[]; restore(): void } {
  const e = rt.deps.engines[tier] as Engine;
  const calls: string[] = [];
  const open = e.open;
  e.open = (ctx, req) => {
    calls.push(req.url);
    return open.call(e, ctx, req);
  };
  return { calls, restore: () => void (e.open = open) };
}

describe('lightpanda in the runtime (real binary, farm)', { skip }, () => {
  let farm: Farm;
  let fx: Server;
  let fxUrl = '';
  let home = '';
  let rt: RuntimeImpl;
  const runtimes: RuntimeImpl[] = [];
  const hung: ServerResponse[] = [];
  /** pages the fixture server saw, with the user agent that asked */
  const fxHits: { path: string; ua: string }[] = [];
  let n = 0;
  const fresh = (p = 's') => `lp-${p}-${++n}`;

  const env = (extra: Record<string, string> = {}) => ({
    ...process.env,
    AGENTSURF_ALLOW_PRIVATE: '1',
    AGENTSURF_NO_SANDBOX: '1',
    AGENTSURF_USAGE_LOG: '',
    AGENTSURF_ATLAS: '0',
    AGENTSURF_SETTLE: 'test',
    AGENTSURF_LIGHT: 'lightpanda',
    // these tests ask which engine is chosen, not how fast this machine is today
    AGENTSURF_GHOST_TRY_MS: '20000',
    AGENTSURF_LIGHTPANDA_TRY_MS: '5000',
    AGENTSURF_LIGHTPANDA: BIN!,
    AGENTSURF_HOME: home,
    AGENTSURF_FILES: home,
    AGENTSURF_DOWNLOADS: join(home, 'downloads'),
    AGENTSURF_SECRET_LPTEST: 'hunter2-lightpanda',
    AGENTSURF_SECRET_LPTEST_ORIGINS: farm.url,
    ...extra,
  });
  const make = async (extra: Record<string, string> = {}, o: { profileFiles?: boolean } = {}) => {
    const r = await createAgentsurf({ store: 'memory:', atlas: false, light: 'lightpanda', profileFiles: o.profileFiles, env: env(extra) });
    runtimes.push(r);
    return r;
  };
  const lpEngine = (r: RuntimeImpl) => r.deps.engines.lightpanda as ChromeEngine;

  before(async () => {
    farm = await startFarm({ seed: 7 });
    home = mkdtempSync(join(tmpdir(), 'aw-lp-runtime-'));
    mkdirSync(join(home, 'downloads'));
    writeFileSync(join(home, 'note.txt'), 'hello lightpanda');
    const SHELL = (head: string) => `<!doctype html><html><head><title>Fixture app</title>${head}</head><body><main id="root"></main></body></html>`;
    const RENDER = `document.getElementById('root').innerHTML='<h1>Catalogue</h1><p>'+'Rendered content for the catalogue page. '.repeat(30)+'</p><button>Order now</button>';`;
    fx = createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      const ua = String(req.headers['user-agent'] ?? '');
      fxHits.push({ path, ua });
      const html = (s: string) => res.writeHead(200, { 'content-type': 'text/html' }).end(s);
      // a page whose script stops on an API Lightpanda lacks (WebRTC): its main content never renders there
      if (path === '/needs-rtc') return html(SHELL(`<script>document.addEventListener('DOMContentLoaded',function(){if(typeof RTCPeerConnection!=='function')throw new Error('this app needs WebRTC');${RENDER}})</script>`));
      // a page whose script never arrives in Lightpanda (the server holds the response for its user agent)
      if (path === '/hang' || path === '/hang-next') return html(SHELL(`<script src="/app.js"></script>`));
      if (path === '/app.js') {
        if (/Lightpanda/i.test(ua)) return void hung.push(res);
        return void res.writeHead(200, { 'content-type': 'text/javascript' }).end(`document.addEventListener('DOMContentLoaded',function(){${RENDER}})`);
      }
      // everything a page can do to reach the second origin; '/leak-done' is asked for after all of it
      if (path === '/leak') {
        return html(`<!doctype html><title>Leaky page</title><main><h1>Leaky page</h1><p>${'Ordinary words on a page that reaches out. '.repeat(20)}</p></main>
<img src="${farm.other}/leak-img"><link rel=stylesheet href="${farm.other}/leak-css">
<script>fetch('${farm.other}/leak-fetch').catch(function(){});var x=new XMLHttpRequest();x.open('GET','${farm.other}/leak-xhr');x.send();
setTimeout(function(){fetch('/leak-done?ua='+encodeURIComponent(navigator.userAgent)).catch(function(){})},50)</script>`);
      }
      if (path === '/leak-done') return void res.writeHead(204).end();
      if (path === '/plain') return html(`<!doctype html><title>Plain page</title><main><h1>Plain page</h1><p>${'Words that need no script at all. '.repeat(20)}</p></main>`);
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => fx.listen(0, '127.0.0.1', r));
    fxUrl = `http://127.0.0.1:${(fx.address() as AddressInfo).port}`;
    rt = await make();
  });

  after(async () => {
    for (const r of hung) r.destroy();
    await Promise.all(runtimes.map((r) => r.close().catch(() => {})));
    await farm?.close();
    await new Promise<void>((r) => (fx ? fx.close(() => r()) : r()));
    if (home) rmSync(home, { recursive: true, force: true });
  });

  // ---------------------------------------------------------------- open

  it('the ladder is wire -> lightpanda -> chrome', () => {
    assert.deepEqual(rt.ladder, ['wire', 'lightpanda', 'chrome']);
  });

  it('a React single-page app opens in lightpanda with the farm truth on it; the header says [lightpanda]', async () => {
    const r = await rt.run(fresh('spa'), `open('${farm.url}/spa/')`);
    assert.equal(r.ok, true, r.text);
    assert.equal(r.stats.tier, 'lightpanda');
    assert.match(header(r.text), /Tradewind Store \(SPA\) — .*\/spa\/ \[lightpanda\]$/);
    for (const c of farm.truth.shop.categories) assert.ok(r.text.includes(c.name), `category ${c.name}`);
    assert.doesNotMatch(r.text, /re-opened|opened in chrome/, 'a good light read is silent');
  });

  it("a timer-driven section renders in lightpanda (wait for the SPA's weekly deal)", async () => {
    const r = await rt.run(fresh('deal'), `open('${farm.url}/spa/'); expect('${farm.truth.spa.promoCode}', timeout=8)`);
    assert.equal(r.ok, true, r.text);
    assert.equal(r.stats.tier, 'lightpanda');
    assert.match(r.text, new RegExp(`${farm.truth.spa.dealPct}%`));
  });

  for (const kind of ['vue', 'preact', 'vanilla']) {
    it(`the ${kind} store opens in lightpanda and lists the categories`, async () => {
      const r = await rt.run(fresh(kind), `open('${farm.url}/spa-${kind}/')`);
      assert.equal(r.ok, true, r.text);
      assert.equal(r.stats.tier, 'lightpanda', r.text);
      for (const c of farm.truth.shop.categories) assert.ok(r.text.includes(c.name), `${kind}: category ${c.name}`);
    });
  }

  it('shadow DOM (web components) reads in lightpanda: every price from the truth', async () => {
    const r = await rt.run(fresh('shadow'), `engine('lightpanda'); open('${farm.url}/hard/shadow')`);
    assert.equal(r.ok, true, r.text);
    assert.equal(r.stats.tier, 'lightpanda');
    for (const p of farm.truth.hard.shadow) {
      assert.ok(r.text.includes(p.name), p.name);
      assert.ok(r.text.includes(money(p.priceCents)), `${p.name} ${money(p.priceCents)}`);
    }
  });

  it('/hard/shadow opened automatically leaves wire (its prices are in shadow roots) and reads every price in lightpanda', async () => {
    const r = await rt.run(fresh('shadow'), `open('${farm.url}/hard/shadow')`);
    assert.equal(r.ok, true, r.text);
    assert.equal(r.stats.tier, 'lightpanda', r.text);
    for (const p of farm.truth.hard.shadow) assert.ok(r.text.includes(money(p.priceCents)), `${p.name} ${money(p.priceCents)}`);
  });

  it('a page that needs no script stays on wire', async () => {
    for (const path of ['/forms/contact', '/shop/', '/news/']) {
      const r = await rt.run(fresh('wire'), `open('${farm.url}${path}')`);
      assert.equal(r.ok, true, r.text);
      assert.equal(r.stats.tier, 'wire', path);
      assert.doesNotMatch(header(r.text), /\[lightpanda\]/);
    }
  });

  // ---------------------------------------------------------------- actions

  it('click (SPA navigation), select, find, add to cart (server state), back', async () => {
    const s = fresh('act');
    const head = farm.truth.shop.products.filter((p) => p.category === 'headphones').sort((a, b) => a.priceCents - b.priceCents);
    let r = await rt.run(s, `open('${farm.url}/spa-vanilla/'); click('Headphones'); select('Sort by', 'Price: low to high')`);
    assert.equal(r.ok, true, r.text);
    assert.equal(r.stats.tier, 'lightpanda');
    assert.match(header(r.text), /\/spa-vanilla\/c\/headphones \[lightpanda\]$/);
    assert.match(r.text, /\*Price: low to high/);
    const lines = r.text.split('\n').filter((l) => /Headphones\]\d+ \$/.test(l));
    assert.ok(lines[0]?.includes(head[0]!.name) && lines[0].includes(money(head[0]!.priceCents)), `cheapest first: ${lines[0]}`);
    r = await rt.run(s, `find('${head[1]!.name}')`);
    assert.match(r.text, new RegExp(`${head[1]!.name}\\]\\d+ \\${money(head[1]!.priceCents)}`));
    const before = farm.state().cartEvents.length;
    r = await rt.run(s, `click(${refOnRow(r.text, head[1]!.name, 'Add to cart')}); expect('Added ${head[1]!.name}')`);
    assert.equal(r.ok, true, r.text);
    assert.equal(r.stats.tier, 'lightpanda');
    assert.deepEqual(farm.state().cartEvents.slice(before), [{ site: 'spa', op: 'add', productId: head[1]!.id, qty: 1 }]);
    r = await rt.run(s, 'back()');
    assert.equal(r.ok, true, r.text);
    assert.equal(r.stats.tier, 'lightpanda');
    assert.match(header(r.text), /\/spa-vanilla\/ \[lightpanda\]$/);
  });

  it('fill, select, check (radio and box), upload and submit a form: the server got every field and the file', async () => {
    const before = farm.state().submissions.length;
    const r = await rt.run(
      fresh('form'),
      `engine('lightpanda'); open('${farm.url}/forms/controls'); fill('Full name', 'Maya Lindqvist'); fill('Email address', 'maya@example.com'); fill('Password', 'correct-horse-9'); fill('Age', '34'); fill('Date of birth', '1991-07-14'); select('Country', 'Norway'); select('Interests', 'Chess', 'Hiking'); check('Pro'); check('Tue'); check('I accept the terms and conditions'); upload('Profile picture', '${join(home, 'note.txt')}'); click('Create account'); expect('Account created')`,
      { budget: 3000 },
    );
    assert.equal(r.ok, true, r.text);
    assert.equal(r.stats.tier, 'lightpanda', 'upload is a lightpanda capability: the page stays');
    const sub = farm.state().submissions.slice(before);
    assert.equal(sub.length, 1, JSON.stringify(sub));
    const f = sub[0]!;
    assert.equal(f.path, '/forms/controls');
    assert.deepEqual(
      { name: f.fields.full_name, email: f.fields.email, age: f.fields.age, birth: f.fields.birthdate, country: f.fields.country, interests: f.fields.interests, plan: f.fields.plan, days: f.fields.days, terms: f.fields.terms },
      { name: ['Maya Lindqvist'], email: ['maya@example.com'], age: ['34'], birth: ['1991-07-14'], country: ['Norway'], interests: ['chess', 'hiking'], plan: ['pro'], days: ['tue'], terms: ['accepted'] },
    );
    assert.deepEqual(f.files, [{ field: 'avatar', filename: 'note.txt', type: 'text/plain', size: 16 }]);
  });

  it('press Enter in a field submits its form', async () => {
    const before = farm.state().submissions.length;
    const s = fresh('enter');
    // "Send message" is a sending step: refused until confirmed, as the same submit is without a browser
    const refused = await rt.run(s, `engine('lightpanda'); open('${farm.url}/forms/contact'); fill('Your name', 'Priya Nair'); fill('Email address', 'priya.nair@example.com'); fill('How can we help?', 'Do you ship the standing desk to Canada?'); fill('Subject (optional)', 'Shipping'); press('Enter')`);
    const token = /confirm\('([0-9a-f]{8})'\)/.exec(refused.text)?.[1];
    assert.ok(!refused.ok && token, refused.text);
    assert.equal(farm.state().submissions.length, before);
    const r = await rt.run(s, `confirm('${token}'); press('Enter'); expect('Thanks, Priya Nair')`);
    assert.equal(r.ok, true, r.text);
    assert.equal(r.stats.tier, 'lightpanda');
    const sub = farm.state().submissions.slice(before);
    assert.deepEqual(sub.map((x) => [x.path, x.fields.name, x.fields.subject]), [['/forms/contact', ['Priya Nair'], ['Shipping']]]);
  });

  it("search: the docs site's own search form, run in lightpanda", async () => {
    const page = farm.truth.docs.pages[3]!;
    const word = page.title.split(/\s+/).filter((w) => w.length > 4).pop() ?? page.title;
    const r = await rt.run(fresh('search'), `engine('lightpanda'); open('${farm.url}/docs/'); fill('Search the docs', '${word}'); click('Search')`);
    assert.equal(r.ok, true, r.text);
    assert.equal(r.stats.tier, 'lightpanda');
    assert.match(header(r.text), /\/docs\/search\?q=/);
    assert.ok(r.text.includes(page.title), `${page.title} in the results for '${word}'`);
  });

  it('records across pages: following Next in lightpanda', async () => {
    const r = await rt.run(fresh('rec'), `engine('lightpanda'); open('${farm.url}/news/'); records('points', pages=2)`, { budget: 6000 });
    assert.equal(r.ok, true, r.text);
    assert.equal(r.stats.tier, 'lightpanda');
    const m = /(\d+) records matching 'points' over 2 pages/.exec(r.text);
    assert.ok(m && Number(m[1]) >= 40, r.text.slice(0, 400));
    const titles = farm.truth.news.stories.filter((x) => r.text.includes(x.title));
    assert.ok(titles.length >= 40, `${titles.length} story titles from the truth`);
  });

  // ---------------------------------------------------------------- escalation

  for (const [step, check] of [
    ['shot()', (r: { images?: unknown[]; text: string }) => assert.equal(r.images?.length, 1)],
    ['click(x=10, y=10)', () => {}],
    ['pdf()', (r: { text: string }) => assert.match(r.text, /saved .*\.pdf/)],
    ["emulate('iPhone 15')", (r: { text: string }) => assert.match(r.text, /emulating iphone 15/i)],
  ] as const) {
    it(`${step} moves a lightpanda page to chrome`, async () => {
      const s = fresh('up');
      const r0 = await rt.run(s, `open('${farm.url}/spa/')`);
      assert.equal(r0.stats.tier, 'lightpanda', r0.text);
      const r = await rt.run(s, step);
      assert.equal(r.ok, true, r.text);
      assert.equal(r.stats.tier, 'chrome', r.text);
      assert.match(header(r.text), /\[chrome\]$/);
      check(r as never);
    });
  }

  it('what was typed into a lightpanda page is put back when shot() moves it to chrome', async () => {
    const s = fresh('carry');
    const r = await rt.run(s, `engine('lightpanda'); open('${farm.url}/forms/controls'); engine('auto'); fill('Full name', 'Maya Lindqvist'); fill('Email address', 'maya@example.com'); select('Country', 'Norway'); check('Pro'); shot(); view()`, { budget: 4000 });
    assert.equal(r.ok, true, r.text);
    assert.equal(r.stats.tier, 'chrome');
    assert.match(r.text, /\{Full name="Maya Lindqvist"\}/);
    assert.match(r.text, /\{Email address="maya@example\.com"\}/);
    assert.match(r.text, /\*Norway/);
  });

  it('js() without layout reads stays in lightpanda; a layout read moves the page to chrome', async () => {
    const s = fresh('js');
    let r = await rt.run(s, `open('${farm.url}/spa/'); js('document.title')`);
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /(^|\n)Tradewind Store \(SPA\)$/);
    assert.equal(r.stats.tier, 'lightpanda');
    r = await rt.run(s, `js('document.body.getBoundingClientRect().height > 0')`);
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /(^|\n)true(?:\n|$)/);
    assert.equal(r.stats.tier, 'chrome');
  });

  it("a page whose script stops on an API Lightpanda lacks goes up to chrome, never to ghost; the origin isn't marked (only slowness is)", async () => {
    const ghost = spy(rt, 'ghost');
    const lp = spy(rt, 'lightpanda');
    try {
      const r = await rt.run(fresh('rtc'), `open('${fxUrl}/needs-rtc')`);
      assert.equal(r.ok, true, r.text);
      assert.equal(r.stats.tier, 'chrome', r.text);
      assert.match(r.text, /Order now/);
      assert.deepEqual(lp.calls, [`${fxUrl}/needs-rtc`]);
      assert.deepEqual(ghost.calls, [], 'ghost is never tried after lightpanda');
      assert.equal(rt.misfits('ghost').has(fxUrl), false);
    } finally {
      ghost.restore();
      lp.restore();
    }
  });

  it('a page that never finishes in lightpanda: chrome after the try budget, the origin is a lightpanda misfit, the next open skips lightpanda; ghost never tried', async () => {
    const r2 = await make({ AGENTSURF_LIGHTPANDA_TRY_MS: '1500' });
    const ghost = spy(r2, 'ghost');
    const lp = spy(r2, 'lightpanda');
    const t0 = Date.now();
    let r = await r2.run(fresh('hang'), `open('${fxUrl}/hang')`);
    assert.equal(r.ok, true, r.text);
    assert.equal(r.stats.tier, 'chrome', r.text);
    assert.match(r.text, /Order now/);
    assert.match(r.text, /opened in chrome instead|light script engine/, 'says why');
    assert.ok(Date.now() - t0 < 12_000, `took ${Date.now() - t0} ms`);
    assert.deepEqual(lp.calls, [`${fxUrl}/hang`]);
    assert.equal(r2.misfits('lightpanda').has(fxUrl), true);
    assert.equal(r2.misfits('ghost').has(fxUrl), false, "lightpanda's misfit is not ghost's");
    // another session, another page of the same origin: straight from wire to chrome
    r = await r2.run(fresh('hang'), `open('${fxUrl}/hang-next')`);
    assert.equal(r.ok, true, r.text);
    assert.equal(r.stats.tier, 'chrome', r.text);
    assert.deepEqual(lp.calls, [`${fxUrl}/hang`], 'lightpanda skipped for the origin');
    assert.deepEqual(ghost.calls, [], 'ghost is never tried');
  });

  // ---------------------------------------------------------------- identity

  it('after profile(...) the session never goes to lightpanda automatically', async () => {
    const r1 = await make({}, { profileFiles: true });
    const file = join(home, 'state.json');
    writeFileSync(file, JSON.stringify({ cookies: [{ name: 'sid', value: 'x', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }));
    const lp = spy(r1, 'lightpanda');
    const s = fresh('prof');
    const r0 = await r1.run(s, `profile(file='${file}')`);
    assert.equal(r0.ok, true, r0.text);
    const r = await r1.run(s, `open('${farm.url}/spa/')`);
    assert.equal(r.ok, true, r.text);
    assert.notEqual(r.stats.tier, 'lightpanda', r.text);
    assert.equal(r.stats.tier, 'ghost');
    assert.deepEqual(lp.calls, []);
    // engine('lightpanda') still pins it when asked for by name
    const p = await r1.run(s, `engine('lightpanda'); open('${farm.url}/spa/')`);
    assert.equal(p.stats.tier, 'lightpanda', p.text);
  });

  it('after a typed {{secret:x}} the session never goes to lightpanda automatically', async () => {
    const lp = spy(rt, 'lightpanda');
    try {
      const s = fresh('secret');
      const r0 = await rt.run(s, `open('${farm.url}/forms/contact'); fill('Your name', '{{secret:lptest}}')`);
      assert.equal(r0.ok, true, r0.text);
      assert.ok(!r0.text.includes('hunter2-lightpanda'), 'the secret never reaches the text');
      const r = await rt.run(s, `open('${farm.url}/spa-vue/')`);
      assert.equal(r.ok, true, r.text);
      assert.equal(r.stats.tier, 'ghost', r.text);
      assert.deepEqual(lp.calls, []);
    } finally {
      lp.restore();
    }
  });

  // ---------------------------------------------------------------- pin, absent binary

  it("engine('lightpanda') pins it, also for a page wire could read; engine('auto') goes back", async () => {
    const s = fresh('pin');
    let r = await rt.run(s, `engine('lightpanda'); open('${farm.url}/forms/contact')`);
    assert.equal(r.ok, true, r.text);
    assert.equal(r.stats.tier, 'lightpanda');
    r = await rt.run(s, `engine('auto'); open('${fxUrl}/plain')`);
    assert.equal(r.stats.tier, 'wire', r.text);
  });

  it("after engine('lightpanda') and engine('auto'), a plain page of the same site opens on wire again", async () => {
    const s = fresh('pin');
    await rt.run(s, `engine('lightpanda'); open('${farm.url}/forms/contact')`);
    const r = await rt.run(s, `engine('auto'); open('${farm.url}/shop/')`);
    assert.equal(r.stats.tier, 'wire', r.text);
  });

  for (const [why, value] of [
    ['disabled (AGENTSURF_LIGHTPANDA=0)', '0'],
    ['pointing at a missing file', '/nonexistent/lightpanda'],
  ] as const) {
    it(`binary ${why}: engine('lightpanda') says so and continues; the light slot falls back to ghost`, async () => {
      const r0 = await make({ AGENTSURF_LIGHTPANDA: value });
      const r = await r0.run(fresh('none'), `engine('lightpanda')`);
      assert.equal(r.ok, false);
      assert.match(r.text, /the lightpanda engine is not installed here; engine\('auto'\) continues/);
      const o = await r0.run(fresh('none'), `open('${farm.url}/spa/')`);
      assert.equal(o.ok, true, o.text);
      assert.equal(o.stats.tier, 'ghost', o.text);
      for (const c of farm.truth.shop.categories) assert.ok(o.text.includes(c.name), c.name);
    });
  }

  // ---------------------------------------------------------------- guard

  it('guard: a page reaching the second origin gets through when allowed (control) and nothing does when the policy refuses it, in lightpanda as in chrome', async () => {
    const leaks = () => farm.state().other.filter((o) => o.path.startsWith('/leak')).length;
    const done = (re: RegExp) => fxHits.filter((h) => h.path === '/leak-done' && re.test(h.ua)).length;
    // control: with the second origin allowed, lightpanda's page does reach it
    let d = done(/Lightpanda/);
    let before = leaks();
    let r = await rt.run(fresh('leak'), `engine('lightpanda'); open('${fxUrl}/leak')`);
    assert.equal(r.ok, true, r.text);
    await until(() => done(/Lightpanda/) > d && leaks() > before, 5000, 'the control page to reach the second origin');
    // refused: AGENTSURF_DENY names the second origin's host
    const strict = await make({ AGENTSURF_DENY: new URL(farm.other).hostname });
    for (const [tier, ua] of [['lightpanda', /Lightpanda/], ['chrome', /Chrome/]] as const) {
      d = done(ua);
      before = leaks();
      r = await strict.run(fresh('leak'), `engine('${tier}'); open('${fxUrl}/leak')`);
      assert.equal(r.ok, true, r.text);
      assert.equal(r.stats.tier, tier);
      assert.match(r.text, /Leaky page/);
      await until(() => done(ua) > d, 5000, `${tier}: the page to finish its requests`);
      assert.equal(leaks(), before, `${tier}: the second origin received nothing`);
    }
  });

  it('js() gives the value a script ends with when it is a promise, in lightpanda', async () => {
    const r = await rt.run(fresh('prom'), `open('${farm.url}/spa/'); js('Promise.resolve(6 * 7)')`);
    assert.equal(r.stats.tier, 'lightpanda', r.text);
    assert.match(r.text, /(^|\n)42(?:\n|$)/);
  });

  it('js() gives the value a script ends with when it is a promise, in chrome', async () => {
    const r = await rt.run(fresh('prom'), `engine('chrome'); open('${farm.url}/spa/'); js('Promise.resolve(6 * 7)')`);
    assert.equal(r.stats.tier, 'chrome', r.text);
    assert.match(r.text, /(^|\n)42(?:\n|$)/);
  });

  // ---------------------------------------------------------------- cookies, processes

  it('cookies set in lightpanda (by the server and by script) are there after the move to chrome', async () => {
    const s = fresh('jar');
    const p = farm.truth.shop.products.find((x) => x.category === 'keyboards' && x.stock > 0)!;
    let r = await rt.run(s, `open('${farm.url}/spa-vanilla/'); click('Keyboards'); js('document.cookie = "lpck=1; path=/"; "set"')`);
    assert.equal(r.stats.tier, 'lightpanda', r.text);
    r = await rt.run(s, `find('${p.name}')`);
    r = await rt.run(s, `click(${refOnRow(r.text, p.name, 'Add to cart')}); expect('Added ${p.name}')`);
    assert.equal(r.ok, true, r.text);
    assert.equal(r.stats.tier, 'lightpanda');
    r = await rt.run(s, 'shot()');
    assert.equal(r.stats.tier, 'chrome', r.text);
    r = await rt.run(s, `js('document.cookie')`);
    assert.match(r.text, /lpck=1/);
    // the cart lives in the server session the lightpanda page started (its cookie)
    r = await rt.run(s, `js('var x = new XMLHttpRequest(); x.open("GET", "/spa/api/cart", false); x.send(); JSON.parse(x.responseText).lines.map(l => l.productId).join(",")')`);
    assert.match(r.text, new RegExp(`(^|\n)${p.id}$`), r.text);
    assert.equal(r.stats.tier, 'chrome');
  });

  it('two sessions share one lightpanda process but not their cookies', async () => {
    const a = fresh('iso');
    const b = fresh('iso');
    let r = await rt.run(a, `open('${farm.url}/spa-preact/'); js('document.cookie = "who=a; path=/"; document.cookie')`);
    assert.equal(r.stats.tier, 'lightpanda', r.text);
    assert.match(r.text, /who=a/);
    const pid = lpEngine(rt).browser()?.pid;
    r = await rt.run(b, `open('${farm.url}/spa-preact/'); js('"[" + document.cookie + "]"')`);
    assert.equal(r.stats.tier, 'lightpanda', r.text);
    assert.doesNotMatch(r.text, /who=a/);
    assert.equal(lpEngine(rt).browser()?.pid, pid, 'one server process for both');
  });

  it('the lightpanda process killed mid-session: the next step starts it again and carries on', async () => {
    const s = fresh('kill');
    let r = await rt.run(s, `open('${farm.url}/spa-vanilla/'); click('Monitors')`);
    assert.equal(r.stats.tier, 'lightpanda', r.text);
    const eng = lpEngine(rt);
    const pid = eng.browser()?.pid;
    assert.ok(pid && alive(pid), 'a live lightpanda process');
    process.kill(pid, 'SIGKILL');
    await until(() => !alive(pid), 5000, 'the process to die');
    await until(() => eng.browser()?.pid !== pid || !eng.live?.(s), 5000, 'the engine to notice');
    // an action needs the live page: it is opened again (from the session's URL and cookies) in a new process
    r = await rt.run(s, `select('Sort by', 'Price: high to low')`);
    assert.equal(r.ok, true, r.text);
    assert.equal(r.stats.tier, 'lightpanda', r.text);
    assert.match(r.text, /\*Price: high to low/);
    assert.match(header(r.text), /\/spa-vanilla\/c\/monitors \[lightpanda\]$/);
    const pid2 = eng.browser()?.pid;
    assert.ok(pid2 && pid2 !== pid && alive(pid2), `a new process (${pid} -> ${pid2})`);
  });
});
