import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { htmlReport, summarize } from '../src/test/report.ts';
import type { TestResult } from '../src/test/runner.ts';

const result = (name: string, fields: Partial<TestResult> = {}): TestResult =>
  ({ name, file: 'store.aw', line: 3, steps: 4, ms: 230, engine: 'chrome', ok: true, ...fields });
const failure = {
  line: 9, step: "expect('Receipt')", message: "Missing receipt\nOrder pending", excerpt: 'Card declined',
  evidence: ['POST /orders → 503', 'Console: try again'],
};

test('report shows failures first, preserving the input order, evidence and run metadata without scripts', () => {
  const tests = [
    result('Search', { wrote: ['catalog'], warnings: ['No cookies'], engines: ['wire', 'chrome'], emulation: '390 × 844' }),
    result('Checkout', { ok: false, failure, attempts: 2, shot: '003-checkout.jpg', shots: [{ label: 'Before', file: '002-before.png' }] }),
  ];
  const dom = new JSDOM(htmlReport({
    ...summarize(tests, 4200), executions: 3,
    resources: { cpuMs: 700, peakRssMb: 123, processes: 8, samples: 12 },
  }));
  const doc = dom.window.document;
  assert.equal(tests[0].name, 'Search');
  assert.match(doc.querySelector('.run')!.textContent!, /Run failed[\s\S]*4\.2s.*3 executions.*chrome 2[\s\S]*123 MiB/);
  const [bad, good] = doc.querySelectorAll('details.test');
  assert.equal(bad.hasAttribute('open'), true);
  assert.equal(good.hasAttribute('open'), false);
  for (const value of ['Checkout', 'store.aw:9', '4 steps', '2 attempts', failure.step, failure.message, failure.excerpt, ...failure.evidence]) {
    assert.ok(bad.textContent!.includes(value), value);
  }
  for (const value of ['store.aw:3', 'wire → chrome', '390 × 844', 'catalog', 'No cookies']) assert.ok(good.textContent!.includes(value));
  assert.deepEqual([...bad.querySelectorAll('a img')].map(img => [img.getAttribute('alt'), img.getAttribute('loading'), img.getAttribute('src'), img.parentElement!.getAttribute('href')]), [
    ['Before', 'lazy', '002-before.png', '002-before.png'], ['Final screen', 'lazy', '003-checkout.jpg', '003-checkout.jpg'],
  ]);
  dom.window.close();
});

test('flaky results separate first failure evidence from passing screenshots and explain strict runs', () => {
  const t = result('Repeat checkout', { flaky: true, firstFailure: failure, runs: 3, failedRuns: 1, attempts: 4, shot: 'ok.webp' });
  const dom = new JSDOM(htmlReport(summarize([t], 900, { failOnFlaky: true })));
  const doc = dom.window.document;
  assert.match(doc.body.textContent!, /Run failed[\s\S]*--fail-on-flaky/);
  const row = doc.querySelector('details.flaky[open]')!;
  for (const value of ['failed 1 of 3 runs', '4 attempts', 'First failure', 'store.aw:9', failure.step, failure.excerpt, ...failure.evidence, 'Passing run']) {
    assert.ok(row.textContent!.includes(value), value);
  }
  dom.window.close();
});

test('status and case-insensitive search combine across closed rows, including evidence, with reset, count and sorting', () => {
  const tests = [
    result('Find an item', { ms: 10 }),
    result('Checkout', { flaky: true, firstFailure: failure, attempts: 2, ms: 5400 }),
    result('History', { skipped: true, steps: 0, ms: 0 }),
    result('Delivery', { ok: false, failure: { ...failure, excerpt: 'Late shipment' } }),
  ];
  const dom = new JSDOM(htmlReport(summarize(tests, 7000)), { runScripts: 'dangerously' });
  const doc = dom.window.document;
  const click = (selector: string) => doc.querySelector<HTMLButtonElement>(selector)!.click();
  const visible = () => [...doc.querySelectorAll('.test:not([hidden]) h2')].map(el => el.textContent);
  const search = doc.querySelector('input')!;
  const query = (value: string) => {
    search.value = value;
    search.dispatchEvent(new dom.window.Event('input'));
  };
  const sort = doc.querySelector('select')!;
  const order = (value: string) => {
    sort.value = value;
    sort.dispatchEvent(new dom.window.Event('change'));
  };
  assert.equal(doc.querySelector('#controls')!.hasAttribute('hidden'), false);
  assert.deepEqual(visible(), ['Delivery', 'Checkout', 'Find an item', 'History']);
  doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: '/' }));
  assert.equal(doc.activeElement, search);
  query('503 STORE.AW');
  assert.deepEqual(visible(), ['Delivery', 'Checkout']);
  click('[data-filter=flaky]');
  assert.equal(doc.querySelector('[aria-pressed=true]')!.getAttribute('data-filter'), 'flaky');
  assert.deepEqual(visible(), ['Checkout']);
  assert.match(doc.querySelector('.flaky.test[open]')!.textContent!, /passed on attempt 2/);
  query('shipment');
  assert.deepEqual(visible(), []);
  assert.equal(doc.querySelector('#empty')!.hasAttribute('hidden'), false);
  search.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(search.value, '');
  assert.deepEqual(visible(), ['Checkout']);
  query('shipment');
  click('[data-filter=failed]');
  assert.deepEqual(visible(), ['Delivery']);
  assert.equal(doc.querySelector('#matches')!.textContent, '1 of 4 tests');
  click('#reset');
  assert.equal(search.value, '');
  assert.equal(doc.querySelector('#empty')!.hasAttribute('hidden'), true);
  click('[data-filter=skipped]');
  assert.deepEqual(visible(), ['History']);
  click('[data-filter=passed]');
  assert.deepEqual(visible(), ['Find an item']);
  click('[data-filter=all]');
  order('index');
  assert.deepEqual(visible(), tests.map(t => t.name));
  order('ms');
  assert.deepEqual(visible(), ['Checkout', 'Delivery', 'Find an item', 'History']);
  order('rank');
  assert.deepEqual(visible(), ['Delivery', 'Checkout', 'Find an item', 'History']);
  dom.window.close();
});

test('page values stay literal and only sibling screenshot files are linked', () => {
  const hostile = '</script></pre><script>document.title="unsafe"</script><img src=x onerror="bad">&';
  const t = result(hostile, {
    ok: false, file: hostile, engine: hostile, emulation: hostile, warnings: [hostile], wrote: [hostile],
    failure: { line: 1, message: hostile, evidence: [hostile], step: hostile, excerpt: hostile },
    shot: 'javascript:alert(1)',
    shots: ['../secret.jpg', '//example.test/a.jpg', 'x" onerror="bad.png', 'data:text/html,bad', 'file:///a.png', 'safe.png'].map(file => ({ label: hostile, file })),
  });
  const dom = new JSDOM(htmlReport({ ...summarize([t], 10), agentsurf: hostile }), { runScripts: 'dangerously' });
  const doc = dom.window.document;
  assert.equal(doc.title, 'agentsurf test report');
  assert.equal(doc.scripts.length, 1);
  assert.equal(doc.querySelectorAll('[onerror]').length, 0);
  assert.equal(doc.querySelector('h2')!.textContent, hostile);
  assert.equal(doc.querySelector('pre')!.textContent, hostile);
  assert.equal(doc.querySelector('figcaption')!.textContent, hostile);
  assert.deepEqual([...doc.querySelectorAll('[src], [href]')].map(el => el.getAttribute('src') ?? el.getAttribute('href')), ['safe.png', 'safe.png']);
  dom.window.close();
});

test('an empty report has no dead controls or misleading search prompt', () => {
  const dom = new JSDOM(htmlReport(summarize([], 0)), { runScripts: 'dangerously' });
  const doc = dom.window.document;
  assert.ok(doc.querySelector('#controls[hidden]'));
  assert.match(doc.querySelector('#empty:not([hidden])')!.textContent!, /No tests/);
  dom.window.close();
});
