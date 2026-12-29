// When web search turns to a real browser: as soon as two big engines have refused a plain request, not after all have.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { search, SearchState, type Provider } from '../src/search/index.ts';
import { RateLimited } from '../src/search/util.ts';
import type { Fetcher, NavRequest, SearchResult } from '../src/types.ts';
import { toLoaded } from './search.helpers.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hits = (name: string, k = 6): SearchResult[] => Array.from({ length: k }, (_, i) => ({ title: `red pandas ${i}`, url: `https://${name}.example/${i}`, snippet: 'red pandas', source: name }));
const engine = (name: string, ms: number, res: SearchResult[] | Error, rank = 10): Provider => ({
  name, kind: 'web', rank, family: name, available: () => true,
  async search() {
    await sleep(ms);
    if (res instanceof Error) throw res;
    return res;
  },
});
const wall = () => new RateLimited('refused (HTTP 429)', 900);
const page = (req: NavRequest) => toLoaded(req, req.url, 200, 'text/html', '<p>x</p>', {}, 1);
/** an engine asked through the browser: it fetches, and answers with `res` */
const viaBrowser = (name: string, res: SearchResult[] | Error): Provider => ({
  name, available: () => true,
  async search(_q, { fetch }) {
    await fetch({ url: `https://${name}.example/search` });
    if (res instanceof Error) throw res;
    return res;
  },
});
const fetch: Fetcher = async (req) => page(req);
const base = { fetch, verticals: false as const };

describe('web search in a real browser', () => {
  it('skips excluded hosts in browser fallback too', async () => {
    const out = await search('red pandas -site:excluded.example', {
      ...base, state: new SearchState(), providers: [engine('plain', 0, [])], browse: fetch,
      browseProviders: [viaBrowser('first', hits('excluded')), viaBrowser('second', hits('allowed'))],
    });
    assert.deepEqual(out.used, ['second (browser)']);
    assert.equal(out.results.length, 6);
    assert.match(out.failed.at(-1)!.why, /-site:excluded\.example/);
  });

  it('starts at the second refusal, while the other engines are still out', async () => {
    const t0 = Date.now();
    let at = 0;
    const out = await search('red pandas', {
      ...base, state: new SearchState(),
      providers: [engine('a', 10, wall()), engine('b', 20, wall()), engine('c', 1500, wall())],
      browse: async (req) => ((at = Date.now() - t0), await sleep(50), page(req)),
      browseProviders: [viaBrowser('big', hits('big'))],
    });
    assert.ok(at > 0 && at < 800, `asked after ${at} ms`);
    assert.ok(Date.now() - t0 < 1400, 'did not wait for the last refusal');
    assert.deepEqual(out.used, ['big (browser)']);
    assert.equal(out.results.length, 6);
  });

  it('one refusal starts none, and is not needed when another engine answers', async () => {
    let asked = 0;
    const out = await search('red pandas', {
      ...base, state: new SearchState(), graceMs: 50,
      providers: [engine('a', 5, wall()), engine('b', 80, hits('b'))],
      browse: async (req) => (asked++, page(req)),
      browseProviders: [viaBrowser('big', hits('big'))],
    });
    assert.equal(asked, 0);
    assert.deepEqual(out.used, ['b']);
  });

  it('two refusals after an answer start none', async () => {
    let asked = 0;
    const out = await search('red pandas', {
      ...base, state: new SearchState(), graceMs: 200,
      providers: [engine('a', 5, hits('a')), engine('b', 40, wall()), engine('c', 50, wall())],
      browse: async (req) => (asked++, page(req)),
      browseProviders: [viaBrowser('big', hits('big'))],
    });
    assert.equal(asked, 0);
    assert.deepEqual(out.used, ['a']);
  });

  it('gives the browser up when a plain engine answers after all, and keeps its results out', async () => {
    let gaveUp = false;
    const out = await search('red pandas', {
      ...base, state: new SearchState(), graceMs: 20,
      providers: [engine('a', 5, wall()), engine('b', 5, wall()), engine('c', 100, hits('c'))],
      browse: (req) => new Promise((_, reject) => req.signal!.addEventListener('abort', () => ((gaveUp = true), reject(req.signal!.reason)))),
      browseProviders: [viaBrowser('big', hits('big'))],
    });
    assert.equal(gaveUp, true);
    assert.deepEqual(out.used, ['c']);
  });

  it('with every big engine cooling down it is asked at once, next to the small ones', async () => {
    const state = new SearchState();
    state.strike('a', 900);
    const t0 = Date.now();
    let at = -1;
    const out = await search('red pandas', {
      ...base, state,
      providers: [engine('a', 5, hits('a')), engine('seznam', 100, hits('seznam', 2), 25)],
      browse: async (req) => ((at = Date.now() - t0), await sleep(150), page(req)),
      browseProviders: [viaBrowser('big', hits('big'))],
    });
    assert.ok(at >= 0 && at < 90, `asked after ${at} ms`);
    assert.deepEqual(new Set(out.used), new Set(['seznam', 'big (browser)']));
  });

  it('an engine that refuses the browser too is left alone for a while', async () => {
    const state = new SearchState();
    let asked = 0;
    const run = () => search('red pandas', { ...base, state, providers: [engine('a', 1, wall())], browse: async (req) => (asked++, page(req)), browseProviders: [viaBrowser('big', wall())] });
    await run();
    const again = await run();
    assert.equal(asked, 1);
    assert.ok(again.failed.some((f) => f.name === 'big (browser)' && /cooling down/.test(f.why)));
  });

  it('works without a browser as before', async () => {
    const out = await search('red pandas', { ...base, state: new SearchState(), providers: [engine('a', 1, wall()), engine('b', 1, wall())] });
    assert.deepEqual(out.results, []);
  });
});
