import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/store/index.ts';
import { createAtlas, searchTemplate, feedLinks, bestTier, merge, routeKey } from '../src/atlas/index.ts';
import type { FormDef } from '../src/types.ts';

const O = 'https://shop.example';
const load = (tier: 'wire' | 'ghost' | 'chrome', ok: boolean) => ({ type: 'load' as const, origin: O, url: `${O}/`, tier, ok, shell: !ok, ms: 5 });

test('unknown origin has no hint', async () => {
  const a = createAtlas(new MemoryStore(), { flushEveryMs: 0 });
  assert.equal(await a.site(O), undefined);
  assert.equal(await a.site('file:///etc/passwd'), undefined);
});

test('learns that a site needs scripts after wire shells, and shares it through the store', async () => {
  const store = new MemoryStore();
  const a = createAtlas(store, { flushEveryMs: 0 });
  for (let i = 0; i < 3; i++) {
    a.observe(load('wire', false));
    a.observe(load('ghost', true));
  }
  // visible to the same worker before flushing
  assert.equal((await a.site(O, `${O}/`))?.tier, 'ghost');
  await a.flush();
  const b = createAtlas(store, { flushEveryMs: 0 });
  const info = await b.site(O, `${O}/?x=1`);
  assert.equal(info?.tier, 'ghost');
  assert.ok((info?.tierConf ?? 0) >= 0.6, `conf ${info?.tierConf}`);
});

test('one success is not enough confidence to skip the cheap tier', async () => {
  const a = createAtlas(new MemoryStore(), { flushEveryMs: 0 });
  a.observe(load('wire', false));
  a.observe(load('ghost', true));
  const info = await a.site(O, `${O}/`);
  assert.equal(info?.tier, 'ghost');
  assert.ok((info?.tierConf ?? 1) < 0.6);
});

test('cheapest working tier wins', () => {
  assert.equal(bestTier({ wire: { ok: 5, fail: 0 }, chrome: { ok: 9, fail: 0 } })?.tier, 'wire');
  assert.equal(bestTier({ wire: { ok: 1, fail: 4 }, chrome: { ok: 9, fail: 0 } })?.tier, 'chrome');
  assert.equal(bestTier({ wire: { ok: 0, fail: 4 } }), undefined);
});

test('counts decay so a changed site is re-learned', () => {
  let rec = merge(undefined, O, { tiers: { wire: { ok: 0, fail: 40 } } }, 1, 0.5, 40);
  rec = merge(rec, O, { tiers: { wire: { ok: 10, fail: 0 } } }, 2, 0.5, 40);
  assert.deepEqual(rec.tiers.wire, { ok: 5, fail: 20 });
});

test('routeKey: the first path segment, ids folded, a locale kept with the segment after it', () => {
  assert.equal(routeKey(`${O}/`), '/');
  assert.equal(routeKey(`${O}/About?x=1#y`), '/about');
  assert.equal(routeKey(`${O}/blog/2024/post`), '/blog/*');
  assert.equal(routeKey(`${O}/123/edit`), '/:id/*');
  assert.equal(routeKey(`${O}/en-us/shop/kettle`), '/en-us/shop/*');
  assert.equal(routeKey('not a url'), undefined);
});

const at = (path: string, tier: 'wire' | 'ghost' | 'chrome', ok: boolean) => ({ type: 'load' as const, origin: O, url: `${O}${path}`, tier, ok, shell: !ok, ms: 5 });
const needsChrome = (a: ReturnType<typeof createAtlas>, path: string) => {
  for (let i = 0; i < 3; i++) {
    a.observe(at(path, 'wire', false));
    a.observe(at(path, 'ghost', false));
    a.observe(at(path, 'chrome', true));
  }
};

test("a route that needs chrome does not move the site's other pages; the whole origin moves only when most routes agree", async () => {
  const a = createAtlas(new MemoryStore(), { flushEveryMs: 0 });
  needsChrome(a, '/app/1');
  a.observe(at('/about', 'wire', true));
  assert.equal((await a.site(O, `${O}/app/2`))?.tier, 'chrome');
  assert.equal((await a.site(O, `${O}/about`))?.tier, 'wire');
  assert.notEqual((await a.site(O, `${O}/unknown`))?.tier, 'chrome', 'one route is not the whole origin');
  needsChrome(a, '/cart');
  assert.notEqual((await a.site(O, `${O}/unknown`))?.tier, 'chrome', 'two routes are not the whole origin');
  needsChrome(a, '/account/x');
  needsChrome(a, '/search');
  // four routes of five need chrome: an unknown route starts there; the static one still does not
  assert.equal((await a.site(O, `${O}/unknown`))?.tier, 'chrome');
  assert.equal((await a.site(O, `${O}/about`))?.tier, 'wire');
});

test("a route's verdict that the wire fails is re-checked after a few days", async () => {
  let now = 1_000_000;
  const a = createAtlas(new MemoryStore(), { flushEveryMs: 0, now: () => now });
  needsChrome(a, '/app/1');
  await a.flush();
  // only chrome loads since: nothing re-confirms that the cheaper tiers fail
  now += 2 * 24 * 3600_000;
  a.observe(at('/app/1', 'chrome', true));
  await a.flush();
  assert.equal((await a.site(O, `${O}/app/2`))?.tier, 'chrome');
  now += 2 * 24 * 3600_000;
  assert.equal((await a.site(O, `${O}/app/2`))?.tier, undefined, 'due a re-check: starts cheap again');
  // the wire still fails: the verdict holds again
  a.observe(at('/app/2', 'wire', false));
  assert.equal((await a.site(O, `${O}/app/2`))?.tier, 'chrome');
});

test('merges concurrent workers through the store', async () => {
  const store = new MemoryStore();
  const a = createAtlas(store, { flushEveryMs: 0, readTtlMs: 0 });
  const b = createAtlas(store, { flushEveryMs: 0, readTtlMs: 0 });
  a.observe(load('wire', true));
  await a.flush();
  b.observe(load('wire', true));
  b.observe(load('wire', true));
  await b.flush();
  const rec = await store.get<{ tiers: { wire: { ok: number } } }>('atlas', O);
  assert.equal(rec?.tiers.wire.ok, 3);
});

const form = (action: string, fields: FormDef['fields'], method: 'GET' | 'POST' = 'GET'): FormDef => ({ key: 'k', action, method, enctype: '', fields });

test('search template from a GET query form, hidden fields kept', () => {
  const t = searchTemplate(
    [
      form(`${O}/login`, [{ name: 'user', type: 'text', value: '' }, { name: 'pw', type: 'password', value: '' }], 'POST'),
      form(`${O}/search?old=1`, [{ name: 'cat', type: 'hidden', value: 'all' }, { name: 'q', type: 'search', value: '' }, { name: '', type: 'submit', value: 'Go' }]),
    ],
    O,
  );
  assert.equal(t, `${O}/search?cat=all&q={q}`);
});

test('search template: a select is kept at its current value, and any search-like name is the query field', () => {
  // a department dropdown beside a box named field-keywords (a big shop's search bar)
  const shop = searchTemplate(
    [
      form(`${O}/s/ref=nb`, [
        { name: 'url', type: 'select', value: 'search-alias=aps', options: [{ l: 'All', v: 'search-alias=aps', s: true }, { l: 'Books', v: 'search-alias=books' }] },
        { name: 'field-keywords', type: 'text', value: '', label: 'Search Shop' },
        { name: '', type: 'submit', value: 'Go' },
      ]),
    ],
    O,
  );
  assert.equal(shop, `${O}/s/ref=nb?url=search-alias%3Daps&field-keywords={q}`);
  // a select with nothing marked selected sends its first option, as a browser does
  const papers = searchTemplate(
    [form(`${O}/search`, [{ name: 'query', type: 'text', value: '' }, { name: 'searchtype', type: 'select', value: '', options: [{ l: 'All fields', v: 'all' }, { l: 'Title', v: 'title' }] }, { name: 'source', type: 'hidden', value: 'header' }])],
    O,
  );
  assert.equal(papers, `${O}/search?searchtype=all&source=header&query={q}`);
  // only a label that says so: still the query field
  assert.equal(searchTemplate([form(`${O}/results`, [{ name: 'x1', type: 'text', value: '', label: 'Search products' }])], O), `${O}/results?x1={q}`);
});

test('no search template from logins, other origins, or ambiguous forms', () => {
  assert.equal(searchTemplate([form(`${O}/login`, [{ name: 'user', type: 'text', value: '' }, { name: 'pw', type: 'password', value: '' }])], O), undefined);
  assert.equal(searchTemplate([form('https://evil.example/s', [{ name: 'q', type: 'search', value: '' }])], O), undefined);
  assert.equal(searchTemplate([form(`${O}/x`, [{ name: 'a', type: 'text', value: '' }, { name: 'b', type: 'text', value: '' }])], O), undefined);
  assert.equal(searchTemplate([form(`${O}/subscribe`, [{ name: 'name', type: 'text', value: '' }])], O), undefined);
});

test('feeds: same-origin alternate links only', () => {
  const f = feedLinks(
    [
      { rel: 'alternate', href: '/feed.xml', type: 'application/rss+xml' },
      { rel: 'alternate', href: 'https://other.example/a.xml', type: 'application/atom+xml' },
      { rel: 'alternate', href: '/fr', type: 'text/html' },
      { rel: 'stylesheet', href: '/s.css', type: 'text/css' },
    ],
    `${O}/blog/`,
    O,
  );
  assert.deepEqual(f, [`${O}/feed.xml`]);
});

test('observe never throws and close flushes', async () => {
  const store = new MemoryStore();
  const a = createAtlas(store, { flushEveryMs: 10 });
  a.observe({ type: 'forms', origin: 'not a url', url: '', forms: [] });
  a.observe(null as never);
  a.observe({ type: 'meta', origin: O, url: `${O}/`, links: [], markdown: true });
  await a.close();
  assert.equal((await createAtlas(store, { flushEveryMs: 0 }).site(O))?.md, true);
});
