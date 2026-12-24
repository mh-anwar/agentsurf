// An engine that takes us for a robot may answer with well-formed results about something else (seen live from Bing's
// HTTP endpoints, 2026-12-22: a basketball query answered with a power company's login pages).

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { search, SearchState } from '../src/search/search.ts';
import { dropStrays, offTopic, topicWords } from '../src/search/relevance.ts';
import type { Fetcher, SearchProvider, SearchResult } from '../src/types.ts';

const Q = 'Celtics 126-105 Lakers Dec 5 2025 final score ESPN';
const r = (title: string, url = 'https://x.example/' + title.replace(/\W+/g, '-'), snippet = ''): SearchResult => ({ title, url, snippet, source: 't' });
const HYDRO = ['Manitoba Hydro Login', 'Service Request - Manitoba Hydro', 'User Registration', 'Outages', 'Payment Locations', 'Signed out'].map((t) => r(t));
const GOOD = ['Celtics 126-105 Lakers (Dec 5, 2025) Final Score - ESPN', 'Lakers vs Celtics, December 5, 2025', 'Celtics 126-105 Lakers Box Score', 'Celtics Lakers recap', 'Lakers at Celtics tickets'].map((t) => r(t));
const engine = (name: string, results: SearchResult[], rank = 10): SearchProvider => ({ name, kind: 'web', rank, family: name, available: () => true, search: async () => results }) as unknown as SearchProvider;
const none = async () => {
  throw new Error('not used');
};

describe('results about something else', () => {
  it('knows them from results that are about the query', () => {
    assert.equal(offTopic(HYDRO, Q), true);
    assert.equal(offTopic(GOOD, Q), false);
    // "best usb hub 2026" answered with Best Buy: one word of three is not the subject
    assert.equal(offTopic(['Best Buy', 'Best Buy Canada', 'Best Buy stores', 'Best Buy deals', 'Best Buy hours'].map((t) => r(t)), 'cheap powered usb hub'), true);
    assert.equal(offTopic([r('How AirDrop Over Internet Works'), r('AirDrop - Wikipedia'), r('Use AirDrop'), r('What is AirDrop'), r('AirDrop on iPhone over internet')], 'how do airdrops continue over the internet'), false);
    // too few to judge, and scripts without spaces are not judged
    assert.equal(offTopic(HYDRO.slice(0, 3), Q), false);
    assert.equal(offTopic(HYDRO, '東京の天気'), false);
  });

  it('takes the words that carry the subject', () => {
    assert.deepEqual(topicWords('how to use the "usb hub" site:x.com -cheap'), ['usb', 'hub']);
    assert.deepEqual(topicWords('the who'), ['the', 'who']);
  });

  it('drops strays from a mixed list, but never most of a short one', () => {
    assert.equal(dropStrays([...GOOD, HYDRO[0]], Q).length, GOOD.length);
    assert.equal(dropStrays([GOOD[0], ...HYDRO], Q).length, 1 + HYDRO.length);
  });

  it('an engine that answers so is left out, and named', async () => {
    const out = await search(Q, { fetch: none, providers: [engine('decoy', HYDRO), engine('honest', GOOD, 11)], state: new SearchState() });
    assert.equal(out.results.some((x) => /Hydro/.test(x.title)), false);
    assert.match(out.results[0].title, /Final Score/);
    assert.match(out.failed.find((f) => f.name === 'decoy')!.why, /something else/);
  });

  it('with no honest answer, an engine is asked in the browser; with one, it is not', async () => {
    let asked = 0;
    const inBrowser = { ...engine('bing-html', GOOD), search: async (_q: string, o: { fetch: Fetcher }) => (asked++, await o.fetch({ url: 'https://b.example/' }).catch(() => {}), GOOD) } as unknown as SearchProvider;
    let browsed = 0;
    const browse: Fetcher = () => (browsed++, none());
    const out = await search(Q, { fetch: async () => none(), browse, browseProviders: [inBrowser], providers: [engine('decoy', HYDRO)], state: new SearchState() });
    assert.equal(asked, 1);
    assert.equal(browsed, 1);
    assert.deepEqual(out.used, ['bing-html (browser)']);
    assert.match(out.results[0].title, /Final Score/);
    await search(Q, { fetch: none, browse, browseProviders: [inBrowser], providers: [engine('honest', GOOD)], state: new SearchState() });
    assert.equal(asked, 1);
  });
});
