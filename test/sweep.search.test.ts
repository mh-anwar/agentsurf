// Sweep regressions for the search module: rendering, parsing and orchestration bugs found by reading.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockText } from '../src/blocks.ts';
import { search, SearchState, toBlocks, type Provider } from '../src/search/index.ts';
import { parseHackerNews, parseStackExchange } from '../src/search/providers/vertical.ts';
import { bing, brave, ddgLite, parseDdgHtml, parseSeznam } from '../src/search/providers/web.ts';
import { hit } from '../src/search/provider.ts';
import { WALL_COOLDOWN_SEC } from '../src/search/util.ts';
import type { Fetcher, SearchResult } from '../src/types.ts';
import { parseHtml } from '../src/parse.ts';
import { fixture, toLoaded } from './search.helpers.ts';

test('toBlocks keeps the facts a vertical appends (score, answers, stars, points) when it trims the snippet', () => {
  const se = parseStackExchange(JSON.parse(fixture('stackexchange.json')), 10);
  const lines = toBlocks(se, 'python dataclass default factory').map(blockText);
  for (let i = 0; i < se.length; i++) {
    const facts = /\((?:answer, )?score -?\d+[^()]*\)(?: \[[^\]]*\])?$/.exec(se[i].snippet)![0];
    assert.ok(lines[i].endsWith(facts), `facts lost: ${lines[i]}`);
  }
  // GitHub: a long description still leaves the stars, language and last push in view
  const desc = 'An extremely long repository description that goes on and on about features, performance, ergonomics, portability, safety, documentation, examples, benchmarks, community and the roadmap for the next several releases of the project';
  const gh = toBlocks([{ title: 'a/b', url: 'https://github.com/a/b', snippet: desc + ' · ★5.1k, Rust, updated 2026-10-16', source: 'github' }], 'rust').map(blockText)[0];
  assert.match(gh, / · ★5\.1k, Rust, updated 2026-10-16$/);
  // Hacker News: a long Ask HN text keeps the points and comments
  const hn = parseHackerNews({ hits: [{ objectID: '1', title: 'Ask HN: x', story_text: desc + ' ' + desc, points: 42, num_comments: 7, created_at_i: 1700000000 }] }, 1);
  assert.match(toBlocks(hn, 'roadmap').map(blockText)[0], / · 42 points, 7 comments, 2023-11-14$/);
  // the snippet stays within the word budget
  for (const l of lines) assert.ok(l.split(' ').length <= 30 + 30, l);
});

test("seznam: a result's sitelinks and Seznam's Czech 'missing word' hints stay out of its snippet", () => {
  const rs = parseSeznam(parseHtml(fixture('seznam.html')), 20);
  const by = (u: string) => rs.find((r) => r.url === u)!.snippet;
  assert.equal(by('https://www.sqlite.org/wal.html'), 'The persistence of WAL mode means that applications can be converted to using SQLite in WAL mode without making any changes to the application itself.');
  assert.doesNotMatch(by('https://en.wikipedia.org/wiki/SQLite'), /History|External links|Neobsahuje|Musí obsahovat/);
  for (const r of rs) assert.doesNotMatch(r.snippet, /Neobsahuje|Musí obsahovat|\b\d+\.? [A-Z][\w-]+(?: [\w-]+)? \d+\.? [A-Z]/, r.url);
});

test('every bot wall gets the 15-minute wall cool-down, not the 60 s rate-limit backoff', async () => {
  const wallHtml = '<html><head><title>Captcha</title></head><body><form action="/anomaly"></form></body></html>';
  const serve = (status: number, url?: string): Fetcher => async (req) => toLoaded(req, url ?? req.url, status, 'text/html', wallHtml, {}, 1);
  const walled = (e: any) => e.code === 'blocked' && e.retryAfterSec === WALL_COOLDOWN_SEC;
  await assert.rejects(ddgLite().search('x', { n: 5, fetch: serve(202) }), walled);
  await assert.rejects(bing().search('x', { n: 5, fetch: serve(200) }), walled);
  const braveCaptcha: Fetcher = async (req) => toLoaded(req, 'https://search.brave.com/search/captcha?q=x', 200, 'text/html', '<html><head><title>Brave Search</title></head><body></body></html>', {}, 1);
  await assert.rejects(brave().search('x', { n: 5, fetch: braveCaptcha }), walled);
});

test("a provider cut off by the deadline is not said to have lost to others when nobody answered", async () => {
  const hang = (name: string): Provider => ({ name, kind: 'web', available: () => true, search: () => new Promise<SearchResult[]>(() => {}) });
  const out = await search('x', { fetch: (async () => { throw new Error('no fetch'); }) as Fetcher, providers: [hang('a'), hang('b')], state: new SearchState(), timeoutMs: 1000, deadlineMs: 60, verticals: false });
  assert.equal(out.results.length, 0);
  assert.equal(out.failed.length, 2);
  for (const f of out.failed) {
    assert.match(f.why, /timed out after \d+ ms/);
    assert.doesNotMatch(f.why, /others answered/, f.why);
  }
  // when another provider did answer, saying so is right
  const ok: Provider = { name: 'ok', kind: 'web', available: () => true, search: async () => [{ title: 't', url: 'https://ok.example/', snippet: '', source: 'ok' }] };
  const mixed = await search('x', { fetch: (async () => { throw new Error('no fetch'); }) as Fetcher, providers: [ok, hang('slow')], state: new SearchState(), graceMs: 20, verticals: false });
  assert.match(mixed.failed.find((f) => f.name === 'slow')!.why, /others answered first/);
});

test("GitHub's stock 'Contribute to owner/repo development…' sentence is dropped from snippets", () => {
  const rs = parseDdgHtml(parseHtml(fixture('ddg.html')), 20);
  const smol = rs.find((r) => r.url === 'https://github.com/smol-rs/smol')!;
  assert.equal(smol.snippet, 'A small and fast async runtime for Rust.');
  for (const r of rs) assert.doesNotMatch(r.snippet, /by creating an account on GitHub/);
  // a snippet that is nothing but the stock sentence becomes empty; other text is untouched
  assert.equal(hit('ddg', 'a/b', 'https://github.com/a/b', 'Contribute to a/b development by creating an account on GitHub.')!.snippet, '');
  assert.equal(hit('ddg', 't', 'https://example.com/', 'Contribute to open source by creating an account.')!.snippet, 'Contribute to open source by creating an account.');
});
