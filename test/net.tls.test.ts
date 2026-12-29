import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAgentsurf } from '../src/index.ts';
import { netError, type WireEngine } from '../src/net/http.ts';
import { SESSION_NS, type SessionRecord } from '../src/session.ts';
import { makeCtx } from './fixtures/net/helpers.ts';

const url = new URL('https://portal.example.test/');
const missingIssuer = { code: 'UND_ERR_PRX_TLS', cause: { code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' } };

test('a chain error offers a manual browser retry without changing engines or retrying the request', async t => {
  const rt = await createAgentsurf({ store: 'memory:', atlas: false, env: {} });
  t.after(() => rt.close());
  const wire = rt.deps.engines.wire as WireEngine;
  const request = t.mock.method(wire.dispatcher, 'request', async () => { throw missingIssuer; });
  const chrome = t.mock.method(rt.deps.engines.chrome!, 'open', async () => { throw new Error('unexpected browser launch'); });
  for (const pin of [false, true]) {
    const id = pin ? 'pinned' : 'auto';
    const result = await rt.run(id, (pin ? "engine('wire'); " : '') + `open('${url}')`);
    assert.equal(result.ok, false);
    assert.match(result.text, /TLS error with portal\.example\.test: untrusted certificate chain/);
    assert.match(result.text, /If available, try engine\('chrome'\).*open/);
    assert.equal((await rt.deps.store.get<SessionRecord>(SESSION_NS, id))?.engine, pin ? 'wire' : undefined);
  }
  assert.equal(request.mock.callCount(), 2);
  assert.equal(chrome.mock.callCount(), 0);
  await assert.rejects(wire.open(makeCtx(), { url: url.href, method: 'POST' }), { hint: /full certificate chain/ });
});

test('chain hints respect browser settings and never suggest a browser with validation disabled', async t => {
  for (const [env, expected] of [
    [{ AGENTSURF_NO_BROWSER: '1' }, /full certificate chain/],
    [{ AGENTSURF_IGNORE_HTTPS_ERRORS: '1' }, /full certificate chain/],
    [{ AGENTSURF_BROWSER: 'firefox' }, /engine\('firefox'\)/],
  ] as const) {
    const rt = await createAgentsurf({ store: 'memory:', atlas: false, env });
    t.after(() => rt.close());
    const wire = rt.deps.engines.wire as WireEngine;
    t.mock.method(wire.dispatcher, 'request', async () => { throw { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }; });
    const result = await rt.run('chain', `open('${url}')`);
    assert.equal(result.ok, false);
    assert.match(result.text, expected);
    assert.doesNotMatch(result.text, /chrome|ignore.https/i);
  }
});

test('expiry, wrong host and revocation never get a browser retry hint', () => {
  for (const code of ['CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_REVOKED']) {
    const error = netError(new AggregateError([missingIssuer, { code }]), url, undefined, () => 'chrome');
    assert.equal(error.code, 'net');
    assert.doesNotMatch(error.hint ?? '', /engine|browser/i);
    if (code === 'CERT_HAS_EXPIRED') {
      assert.match(error.message, /certificate expired/);
      assert.match(error.hint!, /renew/);
    }
  }
});
