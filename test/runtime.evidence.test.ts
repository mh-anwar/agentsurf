import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAgentsurf } from '../src/index.ts';
import { startShop } from '../bench/writes/site.ts';
import { Evidence } from '../src/evidence.ts';
import { Ledger } from '../src/writes/ledger.ts';
import { base, home, run, setUp } from './stayopen.helpers.ts';

setUp();

test('find describes the visible match and expect reports only steps that ran', async (t) => {
  const rt = await createAgentsurf({ store: 'memory:', ghost: false, chrome: false, lightpanda: false, atlas: false });
  t.after(() => rt.close());
  const program = `engine('wire'); open('${base}'); find('count 0'); find('count unknown'); find('absent'); expect('Add'); expect('missing', timeout=0); find('Add')`;
  const plain = await rt.run('plain', program);
  const r = await rt.run('observed', program, { evidence: true });
  assert.equal(r.ok, false);
  assert.equal(plain.evidence, undefined);
  assert.equal(plain.text, r.text);
  assert.equal(plain.stats.tokens, r.stats.tokens);
  assert.deepEqual(r.evidence, [
    { step: 3, kind: 'find', source: 'page', match: 'all' },
    { step: 4, kind: 'find', source: 'page', match: 'some' },
    { step: 5, kind: 'find', source: 'page', match: 'none' },
    { step: 6, kind: 'expect', passed: true },
    { step: 7, kind: 'expect', passed: false, code: 'bad_request' },
  ]);
});

test('wire receipts keep transport uncertainty separate from program success and expose no request data', async (t) => {
  const shop = await startShop();
  t.after(() => shop.close());
  const rt = await createAgentsurf({ store: 'memory:', atlas: false, env: { AGENTSURF_CONFIRM: 'never' } });
  t.after(() => rt.close());
  for (const [fault, outcome, status] of [['500', 'unclear', 500], ['refuse', 'refused', 422], ['drop', 'unclear', undefined], ['', 'ok', 303]] as const) {
    const program = `engine('wire'); open('${shop.base}/form?fault=${fault}'); fill('Name', 'private example'); click('Continue')`;
    const r = await rt.run('receipt' + fault, program, { interactive: true, evidence: true });
    assert.deepEqual(r.evidence, [{ step: 4, kind: 'write', outcome, ...(status ? { status } : {}) }], r.text);
  }
});

test('a late receipt is not attributed to a later read or marked as seen by collecting observations', () => {
  const l = new Ledger({ k: 'test', n: 1, e: [{ id: 1, step: 2, method: 'POST', path: '/order', at: 10, told: 'no answer yet' }] });
  const e = new Evidence();
  e.begin(l);
  l.answered(1, 201);
  assert.deepEqual(e.finish(l), [{ kind: 'write', outcome: 'ok', status: 201 }]);
  assert.equal(l.receipt(), 'sent: earlier POST /order → 201');
  assert.deepEqual(new Evidence().finish(l), []);
});

test('shell JSON includes the same evidence with and without a helper', async () => {
  for (const mode of ['0', '1']) {
    const result = await run(home(), ['run', '--json', `engine('wire'); open('${base}'); find('count'); expect('Add')`], { env: { AGENTSURF_STAY_OPEN: mode } });
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(JSON.parse(result.out).evidence, [
      { step: 3, kind: 'find', source: 'page', match: 'all' },
      { step: 4, kind: 'expect', passed: true },
    ]);
  }
});
