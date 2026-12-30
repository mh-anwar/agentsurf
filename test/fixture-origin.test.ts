import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '../src/test/browsers.ts';
import { createSurfTest } from '../src/test/session.ts';
import { fixtureOrigin } from '../src/test/origin.ts';
import { findBrowser } from '../src/engines/chrome/launch.ts';
import { serve } from './ghost.helpers.ts';

test('a trusted test fixture requires one explicit loopback origin', () => {
  assert.equal(fixtureOrigin({}), undefined);
  assert.equal(fixtureOrigin({ trustedTestOrigin: 'HTTPS://LOCALHOST:443/' }), 'https://localhost');
  assert.equal(fixtureOrigin({ trustedTestOrigin: 'http://[::1]:8000' }), 'http://[::1]:8000');
  assert.equal(fixtureOrigin({ trustedTestOrigin: 'http://127.0.0.10:8000/' }), 'http://127.0.0.10:8000');
  for (const trustedTestOrigin of [
    '', 'localhost', '*', 'https://example.test', 'http://localhost.example.test', 'http://sub.localhost',
    'http://0.0.0.0', 'http://192.168.1.2', 'https://[::]', 'http://127.0.0.999',
    'http://localhost:0', 'http://localhost:65536', 'https://localhost/path', 'http://localhost/?x',
    'http://localhost#test', 'http://name@localhost', 'http://localhost@example.test', 'ftp://localhost',
    'http://localhost/,http://localhost:3000', true, null, ['http://localhost'],
  ]) assert.throws(() => fixtureOrigin({ trustedTestOrigin: trustedTestOrigin as string }), /trustedTestOrigin/);
  assert.throws(() => fixtureOrigin({ trustedTestOrigin: 'http://localhost', allowPrivate: true }), /instead of allowPrivate/);
});

test('only the opted-in test fixture can drive a mock checkout and send form unattended', { skip: !findBrowser() }, async (t) => {
  const foreign = await serve({ '*': '<p>Other app</p>' });
  t.after(foreign.close);
  const site = await serve({
    '/': `<main>
      <button onclick="fetch('/pay',{method:'POST'}).then(() => document.querySelector('p').textContent='Paid locally')">Pay</button>
      <form method="post" action="/compose"><label>Message<input name="body"></label><button>Send</button></form>
      <form method="post" action="${foreign.url}/pay"><button>Buy now</button></form>
      <button onclick="fetch('${foreign.url}/compose',{method:'POST'}).catch(() => document.querySelector('p').textContent='Blocked')">Publish</button>
      <p>Ready</p></main>`,
    '/delete': '<p>Mock removal</p>',
    'POST /pay': '<p>Receipt</p>',
    'POST /compose': '<p>Sent locally</p>',
  });
  t.after(site.close);
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());

  const regular = await createSurfTest(browser, { allowPrivate: true });
  t.after(regular.close);
  await regular.surf(`open('${site.url}/')`);
  await assert.rejects(regular.surf("click('Pay')"), /approval.*trustedTestOrigin/);
  assert.equal(site.hits.includes('POST /pay'), false);

  const fixture = await createSurfTest(browser, { trustedTestOrigin: site.url });
  t.after(fixture.close);
  await fixture.surf(`open('${site.url}/delete'); expect('Mock removal'); open('about:blank')`);
  assert.equal(fixture.page.url(), 'about:blank');
  await assert.rejects(fixture.surf(`open('${foreign.url}/delete')`), /trustedTestOrigin/);
  await fixture.surf(`open('${site.url}/'); click('Pay'); expect('Paid locally')`);
  await assert.rejects(fixture.surf("click('Buy now')"), /trustedTestOrigin/);
  await fixture.surf("click('Publish'); expect('Blocked')");
  await assert.rejects(fixture.surf(`open('${foreign.url}/')`), /trustedTestOrigin/);
  assert.deepEqual(foreign.hits, []);
  await fixture.surf("fill('Message','A local draft'); press('Enter'); expect('Sent locally')");
  assert.deepEqual(site.hits.filter(x => x.startsWith('POST')), ['POST /pay', 'POST /compose']);
  await assert.rejects(regular.surf("click('Pay')"), /approval/);

  const child = await fixture.fork({ allowPrivate: true });
  t.after(child.close);
  await assert.rejects(child.surf(`open('${site.url}/'); click('Pay')`), /approval/);
  const optedIn = await fixture.fork({ trustedTestOrigin: site.url });
  t.after(optedIn.close);
  await optedIn.surf(`open('${site.url}/'); click('Pay'); expect('Paid locally')`);
  assert.equal(site.hits.filter(x => x === 'POST /pay').length, 2);
});
