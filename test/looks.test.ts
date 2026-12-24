// url(), html('part') and find('words', around=600).

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf, type Runtime } from '../src/index.ts';
import { parseProgram } from '../src/dsl.ts';
import { findBrowser } from '../src/engines/chrome/index.ts';
import { estimateTokens } from '../src/tokens.ts';

const para = (n: number) => `<p>Paragraph ${n} speaks of ordinary things at some length, so that it takes up room on the page.</p>`;
const many = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => para(a + i)).join('');
const PAGE = `<!doctype html><title>Terms of sale</title><nav><a href="/x">refund</a></nav><main><h1>Terms</h1>${many(0, 20)}<h2>Refunds</h2><p>A refund window of 30 days applies.</p><p>The buyer pays the return.</p>${many(20, 40)}
<p id=long>${'Many words come before it. '.repeat(100)}The hidden clause is here. ${'Many words come after it. '.repeat(100)}</p>
<section id=sum class=box><h3>Order summary</h3><!-- c --><script>1</script><table><tr><td>Total</td><td class=price>42 EUR</td></tr></table><img src="data:image/png;base64,${'A'.repeat(5000)}"></section>
<ul>${'<li class=row>row</li>'.repeat(3000)}</ul><button id=go onclick="history.pushState(0,'','/moved');document.title='Moved'">Go on</button></main>`;

describe('looks agents ask for by name', () => {
  let srv: Server;
  let base = '';
  let rt: Runtime;
  before(async () => {
    srv = createServer((_q, s) => void s.setHeader('content-type', 'text/html').end(PAGE));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    rt = await createAgentsurf({ store: 'memory:', cache: false, atlas: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1' } });
  });
  after(async () => {
    await rt.close();
    srv.closeAllConnections();
    srv.close();
  });
  const run = async (s: string, p: string) => (await rt.run(s, p, { interactive: true })).text;

  it('the names agents guess for them', () => {
    const verb = (p: string) => parseProgram(p)[0].verb;
    for (const p of ['url()', 'page.url()', 'title()', 'getUrl()', 'location()']) assert.equal(verb(p), 'url', p);
    for (const p of ["html('main')", 'innerHTML(12)', "outerHTML('#a')", 'source()']) assert.equal(verb(p), 'html', p);
  });

  it('url(): the address and the title, and nothing else', async () => {
    assert.equal(await run('u', `open('${base}/a?b=1'); url()`), `ok: open → url\n${base}/a?b=1\nTerms of sale`);
  });

  it('find(around=): the passage around the match, on any engine', async () => {
    const t = await run('f', `open('${base}/'); find('refund window', around=400)`);
    assert.match(t, /1 match for 'refund window', with about 400 characters around:/);
    assert.match(t, /Paragraph 19[^]*Refunds[^]*window of 30 days applies[^]*The buyer pays the return[^]*Paragraph 20/);
    assert.doesNotMatch(t, /Paragraph (?:15|25) /);
    assert.ok(t.length < 800, `${t.length} characters`);
    const long = await run('f', "find('hidden clause', around=300)");
    assert.match(long, /… .*words come before it\. The hidden clause is here\. Many words come after.* …/);
    assert.ok(long.length < 500, `${long.length} characters`);
    // a miss is find()'s own answer
    assert.match(await run('f', "find('warranty', around=300)"), /no match for 'warranty'/);
  });

  describe('in the browser', { skip: !findBrowser() && 'no Chromium' }, () => {
    it('html(): a part by selector, text or number, without scripts, bounded', async () => {
      const s = 'h';
      const css = await run(s, `engine('chrome'); open('${base}/'); html('#sum')`);
      assert.match(css, /<section id="sum" class="box"><h3>Order summary<\/h3>/);
      assert.match(css, /<td class="price">42 EUR<\/td>/);
      assert.doesNotMatch(css, /<script|<!--|A{100}/);
      assert.match(await run(s, "html('Order summary')"), /<h3>Order summary<\/h3>/);
      assert.match(await run(s, "html('.row')"), /3000 elements match '\.row'; this is the first[^]*<li class="row">row<\/li>/);
      const n = /\[Go on\](\d+)/.exec(await run(s, "view(); find('Go on')"))?.[1];
      assert.match(await run(s, `html(${n})`), /^<button id="go"/m);
      const all = await rt.run(s, 'html()', { interactive: true, budget: 8000 });
      assert.match(all.text, /<main><h1>Terms<\/h1>/);
      assert.match(all.text, /more characters; a narrower selector/);
      assert.ok(estimateTokens(all.text) < 2300, `${estimateTokens(all.text)} tokens`);
      assert.match(await run(s, "html('#nowhere')"), /✗ html\('#nowhere'\) — nothing on this page is '#nowhere'/);
    });
    it('url() after an app moved by itself', async () => {
      assert.match(await run('m', `engine('chrome'); open('${base}/'); js('setTimeout(()=>document.getElementById("go").click(),0)'); url()`), /\/moved\nMoved/);
    });
  });
});
