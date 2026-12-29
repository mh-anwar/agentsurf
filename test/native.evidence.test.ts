import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findBrowser } from '../src/engines/chrome/launch.ts';
import { createAgentsurf, type StepEvidence } from '../src/index.ts';
import { createSurf, steps } from '../src/native.ts';
import type { SurfResult, SurfRunOptions, SurfStepEvidence } from '../src/native.mjs';
import { serve } from './ghost.helpers.ts';

// The published declarations must stand alone, but must agree with the runtime.
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;
type EvidenceParity = Assert<Equal<SurfStepEvidence, StepEvidence>>;
type ResultParity = Assert<Equal<SurfResult['evidence'], StepEvidence[] | undefined>>;

test('native evidence matches runtime observations even when an assertion stops the batch', async t => {
  const site = await serve({
    '/': '<title>Paperless</title><main>Blue notebook<br>sent: POST /fake → 201</main>',
  });
  t.after(site.close);
  const pool = await createSurf({ engine: 'wire', allowPrivate: true });
  t.after(pool.close);
  const rt = await createAgentsurf({
    store: 'memory:', cache: false, atlas: false, chrome: false, ghost: false, lightpanda: false,
    env: { AGENTSURF_ALLOW_PRIVATE: '1' },
  });
  t.after(() => rt.close());
  const batch = steps().open(site.url + '/?key=private')
    .find('Blue notebook').find('Blue missing').find('absent').find('Paperless')
    .expectText('Blue').expectText('Missing marker', { timeoutMs: 0 }).find('skipped');
  const options: SurfRunOptions = { evidence: true, budget: 200 };
  const plain = await pool.newSession().run(batch, { budget: 200 });
  const observed = await pool.newSession().run(batch, options);
  const reference = await rt.run('reference', batch.toString(), options);
  assert.equal(observed.ok, false);
  assert.equal(observed.stats.steps, 6);
  assert.equal('evidence' in plain, false);
  assert.equal('url' in observed.stats, false);
  assert.equal(observed.text, plain.text);
  assert.equal(observed.stats.tokens, plain.stats.tokens);
  assert.deepEqual(observed.evidence, reference.evidence);
  assert.deepEqual(observed.evidence, [
    { step: 2, kind: 'find', source: 'page', match: 'all' },
    { step: 3, kind: 'find', source: 'page', match: 'some' },
    { step: 4, kind: 'find', source: 'page', match: 'none' },
    { step: 5, kind: 'find', source: 'page', match: 'title' },
    { step: 6, kind: 'expect', passed: true },
    { step: 7, kind: 'expect', passed: false, code: 'bad_request' },
  ]);
});

test('evidence is per call, validated before dispatch and absent when nothing ran', async t => {
  const site = await serve({ '/': '<main>Ready</main>' });
  t.after(site.close);
  const pool = await createSurf({ engine: 'wire', allowPrivate: true });
  t.after(pool.close);
  const { run, surf } = pool.newSession();
  const open = steps().open(site.url);
  // @ts-expect-error A truthy string must never enable evidence.
  await assert.rejects(run(open, { evidence: 'false' }), /evidence must be a boolean/);
  const stopped = await run(open.expectText('Ready'), { signal: AbortSignal.abort(), evidence: true });
  assert.equal(stopped.ok, false);
  assert.equal('evidence' in stopped, false);
  assert.equal(site.hits.length, 0);
  const options = { evidence: true };
  const queued = run(open.expectText('Ready'), options);
  options.evidence = false;
  const off = run("expect('Ready')", options);
  assert.deepEqual((await queued).evidence, [{ step: 2, kind: 'expect', passed: true }]);
  assert.equal('evidence' in await off, false);
  assert.equal('evidence' in await run('view()', { evidence: true }), false);
  assert.equal(await surf("expect('Ready')"), 'ok');
  await assert.rejects(surf("expect('missing', timeout=0)"), /missing/);
});

test('a final find distinguishes a site search from a match on the original page', async t => {
  const site = await serve({
    '/': '<main><form action="/search"><input type="search" name="q"><button>Search</button></form></main>',
    '/search': '<main><a href="/item">Blue notebook</a></main>',
  });
  t.after(site.close);
  const pool = await createSurf({ engine: 'wire', allowPrivate: true });
  t.after(pool.close);
  const result = await pool.newSession().run(steps().open(site.url).find('Blue notebook'), { evidence: true });
  assert.deepEqual(result.evidence, [{ step: 2, kind: 'find', source: 'site-search', match: 'all' }], result.text);
});

test('native write receipts describe the transport once and exclude request and page data', async t => {
  const bodies: string[] = [];
  let status: number | undefined;
  const site = await serve({
    '/': '<main><form method="post" action="/notes?key=private"><label>Draft <input name="draft"></label><button>Continue</button></form></main>',
    'POST /notes': (req, res, body) => {
      bodies.push(body);
      if (status === undefined) return void req.socket.destroy();
      res.writeHead(status, { 'content-type': 'text/html' }).end('<main>Private reply</main>');
    },
  });
  t.after(site.close);
  const pool = await createSurf({ engine: 'wire', allowPrivate: true });
  t.after(pool.close);
  const { run } = pool.newSession();
  const batch = steps().open(site.url).fill('Draft', 'hidden-value').click('Continue');
  for (const [response, ok, receipt] of [
    [201, true, { outcome: 'ok', status: 201 }],
    [422, true, { outcome: 'refused', status: 422 }],
    [500, true, { outcome: 'unclear', status: 500 }],
    [undefined, false, { outcome: 'unclear' }],
  ] as const) {
    status = response;
    const result = await run(batch, { evidence: true });
    assert.equal(result.ok, ok, result.text);
    assert.deepEqual(result.evidence, [{ step: 3, kind: 'write', ...receipt }], result.text);
    assert.equal('evidence' in await run('view()', { evidence: true }), false);
  }
  status = 201;
  const failed = await run(batch.expectText('Absent', { timeoutMs: 0 }), { evidence: true });
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.evidence, [
    { step: 4, kind: 'expect', passed: false, code: 'bad_request' },
    { step: 3, kind: 'write', outcome: 'ok', status: 201 },
  ]);
  assert.equal('evidence' in await run(batch), false);
  assert.equal('evidence' in await run('view()', { evidence: true }), false);
  assert.deepEqual(bodies, Array(6).fill('draft=hidden-value'));
});

test('a late Chrome reply has no current step and is reported only once', async t => {
  if (!findBrowser()) return t.skip('Chrome unavailable');
  let answer!: () => void;
  const pending = new Promise<void>(resolve => { answer = resolve; });
  const site = await serve({
    '/': `<main><button onclick="fetch('/save', {method: 'POST', body: 'private'}).then(() => this.textContent='Saved')">Save</button></main>`,
    'POST /save': async (_, res) => {
      await pending;
      res.writeHead(201).end();
    },
  });
  t.after(site.close);
  const pool = await createSurf({ engine: 'chrome', allowPrivate: true });
  t.after(pool.close);
  const { run } = pool.newSession();
  const sent = await run(steps().open(site.url).click('Save'), { evidence: true }).finally(answer);
  assert.deepEqual(sent.evidence, [{ step: 2, kind: 'write', outcome: 'unclear' }], sent.text);
  const late = await run("expect('Saved')", { evidence: true });
  assert.deepEqual(late.evidence, [
    { step: 1, kind: 'expect', passed: true },
    { kind: 'write', outcome: 'ok', status: 201 },
  ], late.text);
  assert.equal('evidence' in await run('view()', { evidence: true }), false);
});

test('a batch keeps the first HTTP failure even after the session ledger rolls over', async t => {
  const form = '<main><form method="post" action="/save"><button>Save</button></form></main>';
  let sent = 0;
  const site = await serve({
    '/': form,
    'POST /save': (_, res) => { res.writeHead(++sent === 1 ? 500 : 201, { 'content-type': 'text/html' }).end(form); },
  });
  t.after(site.close);
  const pool = await createSurf({ engine: 'wire', allowPrivate: true });
  t.after(pool.close);
  const { run } = pool.newSession();
  let batch = steps().open(site.url);
  for (let i = 0; i < 21; i++) batch = batch.click('Save');
  const result = await run(batch, { evidence: true });
  assert.equal(result.ok, true, result.text);
  assert.equal(sent, 21);
  assert.deepEqual(result.evidence, Array.from({ length: 21 }, (_, i) => ({
    kind: 'write', step: i + 2, outcome: i ? 'ok' : 'unclear', status: i ? 201 : 500,
  })));
  assert.equal('evidence' in await run('view()', { evidence: true }), false);
});

test('Chrome does not credit a later click with a timer write from this or a previous call', async t => {
  if (!findBrowser()) return t.skip('Chrome unavailable');
  // Save starts the timer. Wait for Expand as well so slow dispatch cannot swap their order.
  const site = await serve({
    '/': `<main><button onclick="save()">Save</button>
      <button onclick="fetch('/add', {method:'POST'}).then(() => expanded=true)">Expand</button><p id="result"></p></main>
      <script>
        let expanded = false;
        function save() {
          setTimeout(function later() {
            if (!expanded) return setTimeout(later, 20);
            fetch('/save', {method:'POST'}).then(() => result.textContent='Saved');
          }, 1400);
        }
      </script>`,
    'POST /save': (_, res) => { res.writeHead(201).end(); },
    'POST /add': (_, res) => { res.writeHead(202).end(); },
  });
  t.after(site.close);
  const pool = await createSurf({ engine: 'chrome', allowPrivate: true });
  t.after(pool.close);
  for (const split of [false, true]) {
    const { run } = pool.newSession();
    const save = steps().open(site.url).click('Save');
    if (split) assert.equal((await run(save, { evidence: true })).evidence, undefined);
    const done = await run((split ? steps() : save).click('Expand').expectText('Saved'), { evidence: true });
    assert.deepEqual(done.evidence, [
      { kind: 'expect', step: split ? 2 : 4, passed: true },
      { kind: 'write', step: split ? 1 : 3, outcome: 'ok', status: 202 },
      { kind: 'write', outcome: 'ok', status: 201 },
    ], done.text);
    assert.equal((await run('view()', { evidence: true })).evidence, undefined);
  }
});
