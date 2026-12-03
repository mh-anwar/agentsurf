// Pure pattern building for the Chrome engine's request interception (no browser).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fetchPatterns, hasExoticHosts, interceptAll, trackerBlockPatterns } from '../src/engines/chrome/intercept.ts';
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
    const g = { ...permissiveGuard(), permissive: undefined };
    assert.equal(interceptAll({ guard: g, images: true, net: undefined }), true);
  });
  it('permissive guard: documents and dropped types only', () => {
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
  it('tracker block patterns cover the host and its subdomains; odd hosts are flagged', () => {
    assert.deepEqual(trackerBlockPatterns(['Doubleclick.net', '.hotjar.com']), ['*://doubleclick.net/*', '*://*.doubleclick.net/*', '*://hotjar.com/*', '*://*.hotjar.com/*']);
    assert.equal(hasExoticHosts(['a.com', 'b*.com']), true);
    assert.equal(hasExoticHosts(['a.com']), false);
    assert.deepEqual(trackerBlockPatterns(['x y']), []);
  });
});
