import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { createAgentsurf } from '../src/index.ts';
import { parseTestFile } from '../src/test/parse.ts';
import { htmlReport, summarize } from '../src/test/report.ts';
import { runCase, type TestResult } from '../src/test/runner.ts';
import { serve } from './ghost.helpers.ts';

function result(overrides: Partial<TestResult>): TestResult {
  return { file: 'orders.aw', name: 'View orders', line: 3, ok: true, steps: 2, ms: 120, ...overrides };
}

test('the saved HTML masks URLs everywhere, including text copied to image attributes', () => {
  const url = 'https://privateUser:privatePass@example.test/orders?filter[]=privateRegion&token=privateKey&token=privateAgain#privateAnchor';
  const masked = 'https://***@example.test/orders?filter[]=***&token=***&token=***#***';
  const failed = result({
    ok: false, name: 'Checkout ' + url, file: 'orders.aw ' + url, engine: 'wire ' + url,
    emulation: 'Mobile ' + url, warnings: ['Warning ' + url], wrote: ['Snapshot ' + url],
    shots: [{ file: 'before.png', label: 'Before ' + url }],
    failure: {
      line: 9, step: `open('${url}')`, message: 'Missing order at ' + url, excerpt: 'Pending ' + url,
      evidence: ['Failed request ' + url, 'Console ' + url],
    },
  });
  const flaky = result({ flaky: true, attempts: 2, firstFailure: failed.failure });
  const summary = { ...summarize([failed, flaky], 240), agentsurf: 'Version ' + url };
  const original = structuredClone(summary);
  const html = htmlReport(summary);
  assert.doesNotMatch(html, /private[A-Z]/);
  assert.deepEqual(summary, original);
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  assert.equal(doc.querySelector('h2')!.textContent, 'Checkout ' + masked);
  assert.equal(doc.querySelector('img')!.alt, 'Before ' + masked);
  assert.equal(doc.querySelector('figure a')!.getAttribute('aria-label'), 'Open Before ' + masked);
  assert.equal(doc.querySelector('figure a')!.getAttribute('href'), 'before.png');
  assert.equal(doc.querySelector('img')!.getAttribute('src'), 'before.png');
  assert.ok(doc.querySelector('.flaky.test')!.textContent!.includes(`open('${masked}')`));
  for (const label of ['orders.aw', 'wire', 'Mobile', 'Warning', 'Snapshot', 'Missing order at', 'Pending',
    'Failed request', 'Console', 'Version']) assert.ok(doc.body.textContent!.includes(label + ' ' + masked), label);
  dom.window.close();
});

test('relative URLs and query-only references keep useful diagnostics and literal markup', () => {
  const warnings = [
    'GET /api?item=privateA&user=privateB → 503',
    'Try ../checkout.html#privatePart or ./cart?q=privateQuery',
    "open('?privateOpaque'); open('#privateFragment')",
    'navigate("//privateAccount@shop.example/path?ref=privateRef#privateHash")',
    'callback?redirect=https%3A%2F%2Fexample.test%2FprivateValue&alias=privateAlias',
    "open('/orders?filter=visible privateOnlyAfterSpace#privatePart')",
    'open("https://privateAccount@shop.example/orders?name=O\'privateAfterQuote")',
    "open('/orders?name=O\\'privateEscaped')",
    "See https://o'privateName@example.test/cart#o'privateFragment",
    "open('https://o\\'privateName:privatePass@example.test/cart?key=privateKey')",
    "GET /search?q=O'privateName → 404",
    "querySelector('#orders'); expect(css='#cart')",
    "Order #42: expect(css='#orders'); open('#123')",
    'Ready? # Heading <script>example()</script> & "ordinary text"',
  ];
  const html = htmlReport(summarize([result({ warnings })], 100));
  assert.doesNotMatch(html, /private[A-Z]/);
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  assert.equal(doc.scripts.length, 1);
  assert.equal(doc.querySelector('pre')!.textContent, [
    'GET /api?item=***&user=*** → 503',
    'Try ../checkout.html#*** or ./cart?q=***',
    "open('?***'); open('#***')",
    'navigate("//***@shop.example/path?ref=***#***")',
    'callback?redirect=***&alias=***',
    "open('/orders?filter=***#***')",
    'open("https://***@shop.example/orders?name=***")',
    "open('/orders?name=***')",
    'See https://***@example.test/cart#***',
    "open('https://***@example.test/cart?key=***')",
    'GET /search?q=*** → 404',
    "querySelector('#orders'); expect(css='#cart')",
    "Order #42: expect(css='#orders'); open('#***')",
    warnings.at(-1),
  ].join('\n'));
  dom.window.close();
});

test('names and screenshot captions mask relative URL values containing apostrophes or spaces', () => {
  const urls = [
    ["/search?name=O'privateName&sort=privateSort#O'privatePart", '/search?name=***&sort=***#***'],
    ["../orders#O'privateAnchor", '../orders#***'],
    ["callback?name=O'privateName", 'callback?name=***'],
    ["?name=O'privateName", '?name=***'],
    ['?name=First privateTail', '?name=***'],
    ['Order #42: ./orders#First privateTail', 'Order #42: ./orders#***'],
    ["'/search?name=O'ÀprivateName' again", "'/search?name=***' again"],
    ["url=//o'privateUser:privatePass@example.test/cart", 'url=//***@example.test/cart'],
    ['//first privateUser:privatePass@example.test/cart', '//***@example.test/cart'],
    ["//o'privateUser:privatePass@example.test/cart?name=O'privateName", '//***@example.test/cart?name=***'],
  ];
  const tests = urls.map(([url]) => result({ name: 'Visit ' + url, shots: [{ file: 'screen.png', label: 'Before ' + url }] }));
  const html = htmlReport(summarize(tests, 100));
  assert.doesNotMatch(html, /private[A-Z]/);
  const dom = new JSDOM(html);
  const rows = dom.window.document.querySelectorAll('.test');
  for (const [i, [, masked]] of urls.entries()) {
    assert.equal(rows[i].querySelector('h2')!.textContent, 'Visit ' + masked);
    assert.equal(rows[i].querySelector('figcaption')!.textContent, 'Before ' + masked);
    assert.equal(rows[i].querySelector('img')!.alt, 'Before ' + masked);
    assert.equal(rows[i].querySelector('a')!.getAttribute('aria-label'), 'Open Before ' + masked);
  }
  dom.window.close();
});

test('failed URL expectations mask the complete unquoted address as well as the source step', async t => {
  const site = await serve({ '/orders': '<main>Orders</main>' });
  t.after(site.close);
  const rt = await createAgentsurf({ store: 'memory:', atlas: false, lightpanda: false,
    env: { AGENTSURF_NO_BROWSER: '1', AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '' } });
  t.after(() => rt.close());
  for (const [url, masked] of [
    ["/search?name=O'privateTail", '/search?name=***'],
    ['?name=First privateTail', '?name=***'],
    ["//first privateUser:privatePass@example.test/path?name=First privateTail#O'privatePart", '//***@example.test/path?name=***#***'],
    ['/search#First privateTail', '/search#***'],
  ]) {
    const [tc] = parseTestFile(`open('${site.url}/orders?key=privateKey#privateHash'); expect(url="${url}", timeout=0.1)`, 'orders.aw');
    const failed = await runCase(rt, tc, { workers: 1, timeoutMs: 10_000, excerptTokens: 300 });
    assert.ok(failed.failure!.message.endsWith(', expected ' + url));
    const html = htmlReport(summarize([failed], failed.ms));
    assert.doesNotMatch(html, /private[A-Z]/);
    const dom = new JSDOM(html);
    const doc = dom.window.document;
    assert.equal(doc.querySelector('.error pre')!.textContent, 'the address is /orders?key=***#***, expected ' + masked);
    assert.ok(doc.body.textContent!.includes(`expect(url="${masked}", timeout=0.1)`));
    dom.window.close();
  }
});

test('a failed local page assertion keeps its route but not URL values in the HTML', async t => {
  const site = await serve({ '/orders': '<main>Orders</main><script>document.title = "Orders"</script>' });
  t.after(site.close);
  const rt = await createAgentsurf({ store: 'memory:', atlas: false, lightpanda: false,
    env: { AGENTSURF_NO_BROWSER: '1', AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '' } });
  t.after(() => rt.close());
  const [tc] = parseTestFile(`open('${site.url}/orders?token=privateKey#privateHash'); expect('Receipt', timeout=0.1)`, 'orders.aw');
  const failed = await runCase(rt, tc, { workers: 1, timeoutMs: 10_000, excerptTokens: 300 });
  assert.equal(failed.ok, false);
  assert.match(failed.failure!.excerpt, /\/orders/);
  const html = htmlReport(summarize([failed], failed.ms));
  assert.doesNotMatch(html, /privateKey|privateHash/);
  assert.match(html, /\/orders/);
  assert.match(html, /Receipt/);
});

test('local file excerpts show relative paths and preserve heading markers', () => {
  const excerpt = 'Quiz — http://127.0.0.1:41573/abcdef0123456789abcdef01/demo/quiz.html?x=secret [chrome]\n## Try again\n### Hint';
  const failed = result({ ok: false, failure: { line: 8, step: "expect('Done')", message: 'Missing answer', excerpt } });
  const html = htmlReport(summarize([failed], 120));
  assert.doesNotMatch(html, /127\.0\.0\.1|abcdef0123456789abcdef01|secret/);
  assert.match(html, /Quiz — file:\.\/demo\/quiz\.html\?x=\*\*\* \[chrome\]\n## Try again\n### Hint/);
  assert.equal(failed.failure!.excerpt, excerpt);
});

test('skipped rows do not advertise steps, attempts or runs from repeat metadata', () => {
  const repeated = { runs: 4, attempts: 6, steps: 3 };
  const dom = new JSDOM(htmlReport(summarize([result({ skipped: true, ...repeated }), result(repeated)], 1)));
  const doc = dom.window.document;
  const skipped = doc.querySelector('.skipped.test')!.textContent!;
  assert.match(skipped, /This test was skipped/);
  assert.doesNotMatch(skipped, /\d+ (?:steps?|attempts?|runs?)/);
  const passed = doc.querySelector('.passed.test')!.textContent!;
  for (const count of ['3 steps', '4 runs', '6 attempts']) assert.ok(passed.includes(count), count);
  dom.window.close();
});
