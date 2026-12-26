// A reply that ends on a bot check or a refusal says so in its first line, with one next step that can work, and never
// begins with "ok:". Ordinary pages that speak of captchas, or came with an odd status, are not blocked.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createAgentsurf, parseHtml, type Runtime } from '../src/index.ts';
import { createRuntime } from '../src/runtime.ts';
import { createJar, encodeForm } from '../src/net/index.ts';
import { createGuard, defaultPolicy } from '../src/guard/index.ts';
import { MemoryStore } from '../src/store/index.ts';
import { AwError, type Engine } from '../src/types.ts';
import { parseProgram } from '../src/dsl.ts';

const page = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
const long = 'A paragraph of the article that was asked for, with its facts and figures. '.repeat(30);
const PAGES: Record<string, [number, string, Record<string, string>?]> = {
  // refusals
  '/usb-hub/check': [403, page('Just a moment...', '<h1>shop.example</h1><p>Verify you are human by completing the action below.</p>'), { server: 'cloudflare', 'cf-mitigated': 'challenge' }],
  '/check200': [200, page('Robot Check', '<main><p>Enter the characters you see below</p><p>Sorry, we just need to make sure you are not a robot.</p><img src="/c.png"></main>')],
  '/usb-hub/denied.html': [403, page('Access Denied', '<h1>Access Denied</h1><p>You don\'t have permission to access this page.</p>')],
  '/pay': [402, page('Access blocked', '<h1>Access blocked</h1>')],
  '/slow': [429, page('Too Many Requests', '<h1>Too Many Requests</h1>'), { 'retry-after': '120' }],
  '/passes': [200, page('Just a moment...', `<main id=m><p>Verify you are human</p></main><script>setTimeout(()=>{document.title='Shop';m.innerHTML='<h1>Shop</h1><p>Usb hubs and cables</p>'},4000)</script>`)],
  // not refusals
  '/': [200, page('Shop', '<main><h1>Shop</h1><p>Usb hubs and cables</p></main>')],
  '/article': [200, page('How captchas work', `<main><h1>Are you a robot?</h1><p>"Verify you are human" is what a captcha says. ${long}</p></main>`)],
  '/note': [200, page('Privacy', '<nav><a href=/a>A</a><a href=/b>B</a><a href=/c>C</a><a href=/d>D</a><a href=/e>E</a><a href=/f>F</a><a href=/g>G</a></nav><main><h1>Privacy</h1><p>We may ask you to complete the captcha to post. Press and hold to record.</p></main>')],
  '/contact': [200, page('Contact', '<main><h1>Contact</h1><form method=post><label>Email <input name=email type=email></label><label>Message <textarea name=m></textarea></label><div class="g-recaptcha"></div><p>Please complete the captcha below.</p><button>Send it</button></form></main>')],
  '/paywall': [402, page('The article', `<main><h1>The article</h1><p>${long}</p></main>`)],
  '/app403': [403, page('Dashboard', `<main><h1>Dashboard</h1><p>${long}</p></main>`)],
  '/signin403': [403, page('Sign in', '<main><h1>Sign in</h1><form method=post><label>Email <input name=email type=email></label><label>Password <input name=p type=password></label><button>Sign in</button></form></main>')],
  '/missing': [404, page('Not found', '<h1>Not found</h1>')],
};

describe('blocked:', () => {
  let srv: Server;
  let url = '';
  let rt: Runtime;
  const home = mkdtempSync(join(tmpdir(), 'aw-blocked-'));
  const was = process.env.AGENTSURF_HOME;
  before(async () => {
    process.env.AGENTSURF_HOME = home;
    srv = createServer((q, s) => {
      const [status, body, headers] = PAGES[q.url!] ?? PAGES['/missing'];
      s.writeHead(status, { 'content-type': 'text/html', ...headers }).end(body);
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    rt = await createAgentsurf({ store: 'memory:', cache: false, atlas: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1' } });
  });
  after(async () => {
    if (was === undefined) delete process.env.AGENTSURF_HOME;
    else process.env.AGENTSURF_HOME = was;
    await rt.close();
    srv.closeAllConnections();
    srv.close();
    rmSync(home, { recursive: true, force: true });
  });
  let n = 0;
  const run = (program: string, s = `s${n++}`) => rt.run(s, program, { interactive: true });

  for (const engine of ['auto', 'chrome']) {
    for (const [path, line, next] of [
      ['/usb-hub/check', /^blocked: this site shows a bot check \(HTTP 403\), not the page\n/, /^next: search\('127\.0\.0\.1 usb hub check', site='web'\)/m],
      ['/check200', /^blocked: this site shows a bot check, not the page\n/, /^next: search\(/m],
      ['/usb-hub/denied.html', /^blocked: this site refused the page \(HTTP 403\)\n/, /^next: search\('127\.0\.0\.1 usb hub denied', site='web'\)/m],
      ['/pay', /^blocked: this site refused the page \(HTTP 402\)\n/, /^next: search\(/m],
      ['/slow', /^blocked: this site is limiting requests \(HTTP 429\), it did not send the page\n/, /^next: leave this site alone for a while/m],
    ] as const) {
      it(`${path} (${engine})`, async () => {
        const s = `b${n++}`;
        for (const program of [`engine('${engine}'); open('${url}${path}'); outline()`, 'outline(); outline()', "find('usb hub price')"]) {
          const r = await run(program, s);
          assert.match(r.text, line, program);
          assert.match(r.text, next);
          assert.equal(r.ok, false);
          assert.doesNotMatch(r.text, /^ok:/m);
          assert.doesNotMatch(r.text, /PROXY|stealth/i);
          assert.doesNotThrow(() => parseProgram(/^next: (.*?\))(?= |$)/m.exec(r.text)?.[1] ?? 'view()'));
        }
      });
    }
  }

  it('pages with content, a form or another status are not blocked', async () => {
    for (const p of ['/article', '/note', '/contact', '/paywall', '/app403', '/signin403', '/missing']) {
      for (const engine of ['auto', 'chrome']) {
        const r = await run(`engine('${engine}'); open('${url}${p}'); outline()`);
        assert.doesNotMatch(r.text, /blocked/, `${p} in ${engine}: ${r.text}`);
        assert.match(r.text, /^ok: /);
      }
    }
  });

  it('a wait on a refusal ends at once, on a bot check after 10 s, whatever it was asked for', async () => {
    const timed = async (program: string) => {
      const t0 = Date.now();
      const r = await run(program);
      return { ms: Date.now() - t0, text: r.text };
    };
    const [denied, plain, check, passes] = await Promise.all([
      timed(`engine('chrome'); open('${url}/usb-hub/denied.html'); wait('Prices', timeout=30)`),
      timed(`engine('chrome'); open('${url}/slow'); wait('Prices')`),
      timed(`engine('chrome'); open('${url}/check200'); wait('Prices', or='Compare', timeout=40)`),
      timed(`engine('chrome'); open('${url}/passes'); wait('Usb hubs', timeout=30); find('cables')`),
    ]);
    assert.ok(denied.ms < 9000, `${denied.ms} ms`);
    assert.match(denied.text, /not waited: this site refused the page/);
    assert.ok(plain.ms < 9000, `${plain.ms} ms`);
    assert.match(plain.text, /not waited: this site is limiting requests/);
    assert.ok(check.ms > 9000 && check.ms < 20_000, `${check.ms} ms`);
    assert.match(check.text, /still the site's bot check after 1\d s/);
    const s = `c${n++}`;
    await run(`engine('chrome'); open('${url}/check200'); wait('Prices', timeout=1)`, s);
    const t0 = Date.now();
    assert.match((await run(`wait('Prices', timeout=40)`, s)).text, /still the site's bot check after 2 s/);
    assert.ok(Date.now() - t0 < 6000, 'the same check a second time');
    // one that lets the visitor through by itself is still waited for
    assert.match(passes.text, /^ok:/);
    assert.match(passes.text, /cables/);
  });

  it('a call that goes on to another page is ok, and says which one was blocked', async () => {
    const r = await run(`open('${url}/pay'); open('${url}/'); outline()`);
    assert.match(r.text, /^ok: /);
    assert.match(r.text, /note: \S+\/pay was blocked: this site refused the page \(HTTP 402\)/);
    assert.equal(r.ok, true);
  });

  it("the user's own browser is the next step of a bot check where it was set up; a test's program is reported as before", async () => {
    writeFileSync(join(home, 'bridge.json'), '{}');
    assert.match((await run(`open('${url}/usb-hub/check')`)).text, /^next: engine\('mine'\); open\('http:\S+\/usb-hub\/check'\) opens it in the user's own browser$/m);
    rmSync(join(home, 'bridge.json'));
    const t = await rt.run('t', `open('${url}/usb-hub/denied.html'); expect('Access Denied')`);
    assert.equal(t.ok, true, t.text);
  });
});

it('a second browser that does not work here does not cost the answer the first one got', async () => {
  const engine = (tier: string, open: (url: string) => unknown) => ({ tier, available: async () => true, close: async () => {}, release: async () => {}, live: () => false, open: async (_: unknown, r: { url: string }) => open(r.url) }) as unknown as Engine;
  const denied = (url: string) => ({ url, status: 403, method: 'GET', contentType: 'text/html', bytes: 1, ms: 1, headers: {}, doc: parseHtml('<!doctype html><title>Access denied</title><p>No access.</p>') });
  const rt = createRuntime({
    store: new MemoryStore(), createJar, encodeForm, createGuard: (st) => createGuard(defaultPolicy('local'), st),
    engines: { wire: engine('wire', denied) as never, chrome: engine('chrome', denied), webkit: engine('webkit', () => { throw new AwError('gone', 'the webkit page went away'); }) },
  });
  const r = await rt.run('s', "open('https://shop.example/mugs')", { interactive: true });
  assert.equal(r.ok, false);
  assert.match(r.text, /^blocked: this site refused the page \(HTTP 403\)\nnext: archived\(\) opens [^\n]+; search\('shop\.example mugs', site='web'\)/);
  assert.match(r.text, /note: webkit did not open it: the webkit page went away/);
  await rt.close();
});
