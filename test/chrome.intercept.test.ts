// Pure pattern building for the Chrome engine's request interception (no browser).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hostMatcher, TRACKER_HOSTS } from '../src/engines/chrome/blocklist.ts';
import { ALL_REQUESTS, blockedUrls, fetchPatterns, hasExoticHosts, interceptAll, trackerBlockPatterns, trackerSubdomainPatterns } from '../src/engines/chrome/intercept.ts';
import { permissiveGuard } from '../src/guard/guard.ts';
import { createGuard } from '../src/guard/guard.ts';
import { defaultPolicy } from '../src/guard/policy.ts';
import type { NetRoute } from '../src/types.ts';

const real = createGuard(defaultPolicy('local'));
const route = { pattern: '*/x', hits: 0 } as NetRoute;

describe('chrome interception patterns', () => {
  it('a real guard pauses every request (subresource SSRF / deny checks)', () => {
    assert.deepEqual(fetchPatterns({ guard: real, images: false, net: undefined }), [{ urlPattern: '*', requestStage: 'Request' }]);
  });
  it('a guard of unknown kind is assumed to enforce', () => {
    const g = { ...real };
    assert.equal(interceptAll({ guard: g, images: true, net: undefined }), true);
  });
  it('a wrapper around a permissive guard (spread, Object.assign) is not permissive: it may check more', () => {
    const p = permissiveGuard();
    assert.equal(interceptAll({ guard: p, images: true, net: undefined }), false);
    const wrapped = { ...p, checkUrl: async () => ({ ok: false as const, reason: 'no' }) };
    assert.equal(interceptAll({ guard: wrapped, images: true, net: undefined }), true);
    assert.equal(interceptAll({ guard: Object.assign({}, p), images: true, net: undefined }), true);
  });
  it('permissive guard: documents and dropped types only (no tracker list given)', () => {
    const p = fetchPatterns({ guard: permissiveGuard(), images: false, net: undefined });
    assert.ok(p.every((x) => x.resourceType && !x.urlPattern));
    const types = p.map((x) => x.resourceType);
    assert.ok(types.includes('Document') && types.includes('Font') && types.includes('Image'));
    assert.ok(!fetchPatterns({ guard: permissiveGuard(), images: true, net: undefined }).some((x) => x.resourceType === 'Image'));
  });
  it('routes, auth and exotic tracker hosts bring back full interception', () => {
    const g = permissiveGuard();
    assert.equal(interceptAll({ guard: g, images: true, net: { routes: [route] } }), true);
    assert.equal(interceptAll({ guard: g, images: true, net: { auth: { user: 'a', pass: 'b' } } }), true);
    assert.equal(interceptAll({ guard: g, images: true, net: { routes: [] }, exoticTrackers: true }), true);
    assert.equal(interceptAll({ guard: g, images: true, net: { routes: [] } }), false);
  });
  it('tracker block patterns are anchored to the exact host; subdomains are paused and judged in Node; odd hosts are flagged', () => {
    assert.deepEqual(trackerBlockPatterns(['Doubleclick.net', '.hotjar.com']), ['http://doubleclick.net/*', 'https://doubleclick.net/*', 'http://hotjar.com/*', 'https://hotjar.com/*']);
    assert.deepEqual(trackerSubdomainPatterns(['Doubleclick.net', 'x y']), ['*://*.doubleclick.net/*']);
    assert.equal(hasExoticHosts(['a.com', 'b*.com']), true);
    assert.equal(hasExoticHosts(['a.com']), false);
    assert.deepEqual(trackerBlockPatterns(['x y']), []);
  });
  it('the built-in list: plain hosts, each once, and none that a site is made of', () => {
    assert.equal(hasExoticHosts(TRACKER_HOSTS), false);
    assert.equal(new Set(TRACKER_HOSTS).size, TRACKER_HOSTS.length);
    const drops = hostMatcher(TRACKER_HOSTS);
    for (const h of ['sync.smilewanted.com', 'mc.yandex.ru', 'static.cloudflareinsights.com', 'o1.ingest.us.sentry.io']) assert.equal(drops(h), true, h);
    // a consent manager, a bot check, a tag manager, a player, a CDN, a chat, and the companies behind some of the hosts
    for (const h of ['cdn.cookielaw.org', 'challenges.cloudflare.com', 'cdnjs.cloudflare.com', 'assets.adobedtm.com', 'cdn.jwplayer.com', 'cdn.jsdelivr.net', 'widget.intercom.io', 'www.yahoo.com', 'yandex.ru', 'www.reddit.com', 'sentry.io', 'mail.ru', 'open.spotify.com', 'qualtrics.com']) assert.equal(drops(h), false, h);
  });
  it('a block pattern never matches a URL that only names the tracker in its path or query', () => {
    // CDP's glob: * matches any run of characters; the pattern must match the whole URL
    const glob = (pat: string) => new RegExp('^' + pat.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
    const pats = trackerBlockPatterns(['tracker.test']).map(glob);
    const hit = (u: string) => pats.some((re) => re.test(u));
    assert.equal(hit('https://tracker.test/pixel.gif'), true);
    assert.equal(hit('http://tracker.test/'), true);
    assert.equal(hit('https://site.test/r?u=https://tracker.test/x'), false);
    assert.equal(hit('https://site.test/https://tracker.test/x'), false);
    assert.equal(hit('https://nottracker.test/x'), false);
  });
  it('the block list is used only in the narrowed mode: a real guard, a route or auth leave trackers to Node', () => {
    const hosts = ['tracker.test'];
    assert.deepEqual(blockedUrls({ guard: real, images: true, net: undefined, trackers: hosts }, hosts), []);
    assert.deepEqual(blockedUrls({ guard: permissiveGuard(), images: true, net: { routes: [route] }, trackers: hosts }, hosts), []);
    assert.deepEqual(blockedUrls({ guard: permissiveGuard(), images: true, net: { auth: { user: 'a', pass: 'b' } }, trackers: hosts }, hosts), []);
    assert.deepEqual(blockedUrls({ guard: permissiveGuard(), images: true, net: undefined, trackers: hosts }, hosts), ['http://tracker.test/*', 'https://tracker.test/*']);
    // narrowed: subdomains are paused (Node checks the host)
    const p = fetchPatterns({ guard: permissiveGuard(), images: true, net: undefined, trackers: hosts });
    assert.ok(p.some((x) => x.urlPattern === '*://*.tracker.test/*'));
    // full interception is what a page starts with
    assert.deepEqual(fetchPatterns({ guard: real, images: true, net: undefined, trackers: hosts }), [...ALL_REQUESTS]);
  });
});
