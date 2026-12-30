// A consequential request is checked where it leaves the browser (src/writes, src/guard/actions.ts), however it came
// about; after approval that very request goes out. The shop's own record of orders is the judge.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';
import type { RuntimeImpl } from '../src/runtime.ts';
import { questionText, type AskingRunOptions } from '../src/guard/ask.ts';
import { findBrowser } from '../src/engines/chrome/index.ts';

const page = (body: string, script = '') => `<!doctype html><title>Shop</title><main><h1>Shop</h1>${body}<p id="o" role="status"></p></main><script>const say=(t)=>document.getElementById('o').textContent=t;const post=(p,b,o={})=>fetch(p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b),...o}).then(async r=>say('answer '+r.status),e=>say('failed '+e.name));${script}</script>`;
const PAGES: Record<string, string> = {
  '/app': page('<label>Name <input id="n" value="Ada"></label><button id="go">Continue</button>', `document.getElementById('go').onclick=()=>{say('Placing…');post('/order',{item:'mug',name:document.getElementById('n').value,password:'hunter2',ts:Date.now()})}`),
  '/form': page('<form method="post" action="/order?from=form"><label>Name <input name="name" value="Ada"></label><input type="hidden" name="csrf" value="tok"></form><button id="go">Continue</button>', `document.getElementById('go').onclick=()=>document.forms[0].submit()`),
  '/hasty': page('<button id="go">Continue</button>', `document.getElementById('go').onclick=()=>post('/order',{item:'mug'},{signal:AbortSignal.timeout(1200)})`),
  '/late': page('<button id="go">Continue</button>', `document.getElementById('go').onclick=()=>setTimeout(()=>post('/order',{item:'mug'}),1500)`),
  '/two': page('<button id="go">Continue</button>', `document.getElementById('go').onclick=async()=>{await post('/api/payment_methods',{card:'x'});await post('/order',{item:'mug'})}`),
  '/named': page('<button id="go">Place order</button>', `document.getElementById('go').onclick=()=>post('/order',{item:'mug'})`),
  '/self': page('<p>Dashboard</p><button id="go">Show more</button>', `post('/orders/sync',{});document.getElementById('go').onclick=()=>say('more')`),
  '/spa': page('<button id="go">Continue</button>', `const g=(n,k)=>post('/graphql',{operationName:n,query:k+' '+n+' { x }'});g('Shop','query');g('Cart','query');document.getElementById('go').onclick=()=>g('PlaceOrder','mutation')`),
  '/byget': page('<button id="go">Buy now</button>', `document.getElementById('go').onclick=()=>location.href='/order?item=7'`),
  '/small': page('<button id="go">Continue</button>', `document.getElementById('go').onclick=()=>post('/cart/add',{item:'mug'})`),
};

let srv: Server;
let rt: RuntimeImpl;
let base = '';
let n = 0;
const gets: string[] = [];
const got: { url: string; body: string; origin?: string; run: string }[] = [];
const HELD = /✗ .* — POST 127\.0\.0\.1:\d+\/order: (.*)\. This looks like a purchase \(POST to \/order on \S+\) and needs the user's approval; it is held, not sent\. If the user approves, confirm\('([0-9a-f]{8})'\) sends exactly this \(do not repeat the step\)/;

function visit(path: string, engine = 'chrome') {
  const id = `a${++n}`;
  const go = (steps: string, o: AskingRunOptions = {}) => rt.run(id, steps, { interactive: true, ...o });
  return {
    id,
    go,
    open: `engine('${engine}'); headers('X-Run: ${id}'); open('${base}${path}')`,
    orders: () => got.filter((x) => x.run === id && x.url.startsWith('/order')).length,
    got: () => got.filter((x) => x.run === id),
  };
}
const token = (text: string) => /confirm\('([0-9a-f]{8})'\)/.exec(text)?.[1] ?? assert.fail(`no token in: ${text}`);

before(async () => {
  srv = createServer((q, r) => {
    const path = q.url!.split('?')[0]!;
    if (q.method === 'POST') {
      let body = '';
      q.on('data', (d) => (body += d)).on('end', () => {
        got.push({ url: q.url!, body, origin: q.headers.origin, run: String(q.headers['x-run'] ?? '') });
        r.writeHead(200, { 'content-type': 'text/html' }).end(page('<p>Thank you</p>'));
      });
      return;
    }
    gets.push(q.url!);
    r.writeHead(200, { 'content-type': 'text/html' }).end(PAGES[path] ?? page('?'));
  }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  rt = await createAgentsurf({ requireSandbox: true, store: 'memory:', atlas: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0', AGENTSURF_CONFIRM: 'consequential' } });
});
after(async () => {
  await rt?.close();
  srv?.closeAllConnections();
  srv?.close();
});

describe('a consequential request in Chrome', { skip: findBrowser() ? false : 'no Chromium' }, () => {
  it('from a script is held, shown with secrets masked, readable meanwhile, and sent by confirm() without a new click', async () => {
    const v = visit('/app');
    const r = await v.go(`${v.open}; click('Continue'); find('Thank')`, { evidence: true });
    assert.equal(r.evidence, undefined);
    assert.equal(r.ok, false);
    const m = HELD.exec(r.text);
    assert.ok(m, r.text);
    assert.equal(m[1], 'item mug · name Ada · password •••• · 1 technical');
    assert.match((await v.go(`find('Placing')`)).text, /Placing/);
    assert.doesNotMatch(JSON.stringify((await rt.deps.store.get<{ last?: unknown }>('session', v.id))?.last ?? 'no record'), /Ada|no record/, 'what bug() would report');
    assert.equal(v.orders(), 0);
    const done = await v.go(`confirm('${m[2]}'); find('answer')`, { evidence: true });
    assert.deepEqual(done.evidence?.filter(e => e.kind === 'write'), [{ kind: 'write', step: 1, outcome: 'ok', status: 200 }]);
    assert.match(done.text, /sent: POST \/order → 200/);
    assert.match(done.text, /answer 200/);
    assert.equal(v.orders(), 1);
  });

  for (const [what, step] of [['js click', `js("document.getElementById('go').click()")`], ['js fetch it waits for', `js("await fetch('/order',{method:'POST',body:'item=mug'}).then(r=>r.status)")`], ['peek', `peek("document.getElementById('go').click()")`], ['Enter', `press('Enter', 'Continue')`]] as const)
    it(`by ${what} is held too`, async () => {
      const v = visit('/app');
      const t0 = Date.now();
      const r = await v.go(`${v.open}; ${step}`);
      assert.match(r.text, HELD);
      assert.ok(Date.now() - t0 < 15_000, 'the call ends with the question');
      assert.equal(v.orders(), 0);
      assert.ok((await v.go(`confirm('${token(r.text)}')`)).ok);
      assert.equal(v.orders(), 1);
    });

  it('a form submission is kept, the page stays, and confirm() sends it as it was', async () => {
    for (const step of [`click('Continue')`, `js("document.forms[0].submit()")`]) {
      const v = visit('/form');
      const r = await v.go(`${v.open}; fill('Name', 'Grace'); ${step}`);
      assert.match(r.text, HELD);
      assert.match((await v.go(`find('Shop')`)).text, /Shop/);
      assert.equal(v.orders(), 0);
      const sent = await v.go(`confirm('${token(r.text)}'); view()`, { evidence: true });
      assert.match(sent.text, /Thank you/);
      assert.deepEqual(sent.evidence, [{ kind: 'write', step: 1, outcome: 'ok', status: 200 }]);
      assert.deepEqual(v.got().map((x) => [x.url, x.body, x.origin]), [['/order?from=form', 'name=Grace&csrf=tok', base]]);
    }
  });

  it('the same step or the whole program written behind confirm() does not send a second one', async () => {
    const v = visit('/app');
    let t = token((await v.go(`${v.open}; click('Continue')`)).text);
    assert.match((await v.go(`confirm('${t}'); click('Continue')`)).text, /was not done again: confirm\(\) has sent the request/);
    assert.equal(v.orders(), 1);
    t = token((await v.go(`${v.open}; click('Continue')`)).text);
    assert.match((await v.go(`confirm('${t}'); ${v.open}; click('Continue')`)).text, /was not done again: confirm\(\) has sent the request/);
    assert.equal(v.orders(), 2);
    // the same order by another step: the request is recognised
    t = token((await v.go(`${v.open}; click('Continue')`)).text);
    assert.match((await v.go(`confirm('${t}'); reload(); js("document.getElementById('go').click()")`)).text, /not sent again: confirm\(\) has already sent this very POST \/order in this call/);
    assert.equal(v.orders(), 3);
    t = token((await v.go(`${v.open}; click('Continue')`)).text);
    await v.go(`click('Continue', confirm='${t}')`);
    assert.equal(v.orders(), 4);
  });

  it('is given up when the agent goes on, and a new step asks again', async () => {
    const v = visit('/app');
    const t = token((await v.go(`${v.open}; click('Continue')`)).text);
    const r = await v.go(`fill('Name', 'Eve'); click('Continue')`);
    assert.match(r.text, /note: the POST \/order that waited for approval was dropped, not sent/);
    assert.match(r.text, /name Eve/);
    assert.notEqual(token(r.text), t, 'another content, another token');
    assert.equal(v.orders(), 0);
  });

  it('when the page stops waiting nothing is sent, and the approval holds for the same request once', async () => {
    const v = visit('/hasty');
    const t = token((await v.go(`${v.open}; click('Continue')`)).text);
    await v.go(`wait('failed', timeout=5)`);
    const r = await v.go(`confirm('${t}'); click('Continue')`);
    assert.match(r.text, /the page had stopped waiting for the POST \/order, so it was not sent\. The approval stands/);
    assert.equal(v.orders(), 1);
    assert.match((await v.go(`click('Continue')`)).text, HELD);
    assert.equal(v.orders(), 1);
  });

  it('one approval covers a payment made of two requests; a delayed one is caught as well', async () => {
    const v = visit('/two');
    const t = token((await v.go(`${v.open}; click('Continue')`)).text);
    assert.match((await v.go(`confirm('${t}'); wait(1)`)).text, /sent: POST \/api\/payment_methods → 200; POST \/order → 200/);
    const late = visit('/late');
    assert.match((await late.go(`${late.open}; click('Continue'); wait('answer', timeout=4)`)).text, /needs the user's approval/);
    assert.equal(late.orders(), 0);
  });

  it('the rule by name stays, and its approval covers the request', async () => {
    const v = visit('/named');
    const r = await v.go(`${v.open}; click('Place order')`);
    assert.match(r.text, /"Place order" on \S+ looks like a purchase step and needs the user's approval\. If the user approves, run it again preceded by confirm\('[0-9a-f]{8}'\), then the same step/);
    assert.ok((await v.go(`confirm('${token(r.text)}'); click('Place order')`)).ok);
    assert.equal(v.orders(), 1);
  });

  it('what the page sends by itself, and small things on the way, are not stopped', async () => {
    const self = visit('/self');
    assert.ok((await self.go(`${self.open}; click('Show more'); find('more')`)).ok);
    assert.equal(self.orders(), 1);
    const spa = visit('/spa');
    const held = await spa.go(`${spa.open}; click('Continue')`);
    assert.match(held.text, /\/graphql \(PlaceOrder\)\. This looks like a purchase .*it is held, not sent/, 'its own questions to the same address do not vouch for it');
    assert.ok(!spa.got().some((x) => /mutation/.test(x.body)));
    const small = visit('/small');
    assert.match((await small.go(`${small.open}; click('Continue')`)).text, /sent: POST \/cart\/add → 200/);
  });

  it('where the client can ask the person: yes sends that very request, no drops it', async () => {
    const v = visit('/app');
    const asked: string[] = [];
    const yes = await v.go(`${v.open}; click('Continue'); find('answer')`, { ask: async (q) => (asked.push(questionText(q)), 'yes') });
    assert.ok(yes.ok, yes.text);
    assert.match(yes.text, /note: the user approved it: POST to \/order/);
    assert.match(asked[0], /^Send this order to 127\.0\.0\.1:\d+\?\nThe website's own words, not checked: it sends item mug, name Ada, password ••••\.\nagentsurf stopped the agent here/);
    assert.equal(asked.length, 1);
    assert.equal(v.orders(), 1);
    for (const answer of ['no', 'timeout', 'gone'] as const) {
      const no = visit(answer === 'no' ? '/form' : '/app');
      const r = await no.go(`${no.open}; click('Continue')`, { ask: async () => answer });
      assert.equal(r.ok, false);
      assert.match(r.text, /POST to \/order on \S+ looks like a purchase step: .*so it was not done/);
      assert.doesNotMatch(r.text, /confirm\('/);
      assert.ok((await no.go(`find('Shop')`)).ok);
      assert.equal(no.orders(), 0);
    }
    const form = visit('/form');
    assert.ok((await form.go(`${form.open}; click('Continue'); find('Thank')`, { ask: async () => 'yes' })).ok);
    assert.equal(form.orders(), 1);
    const named = visit('/named');
    let n = 0;
    assert.ok((await named.go(`${named.open}; click('Place order')`, { ask: async () => (n++, 'yes') })).ok);
    assert.deepEqual([named.orders(), n], [1, 1], 'approved by name: the request is not asked about once more');
  });

  it('where the person decides, a token from the model releases nothing', async () => {
    const v = visit('/app');
    const t = token((await v.go(`${v.open}; click('Continue')`)).text);
    const r = await v.go(`confirm('${t}')`, { ask: async () => 'no' });
    assert.match(r.text, /approves nothing: agentsurf asks the user itself/);
    await v.go(`click('Continue', confirm='${t}')`, { ask: async () => 'no' });
    assert.equal(v.orders(), 0);
  });

  it('a page that gives up during the question: the yes covers that same request once', async () => {
    const v = visit('/hasty');
    let n = 0;
    const ask = async () => {
      await new Promise((r) => setTimeout(r, n++ ? 0 : 2500));
      return 'yes' as const;
    };
    const r = await v.go(`${v.open}; click('Continue'); find('answer')`, { ask });
    assert.ok(r.ok, r.text);
    assert.deepEqual([v.orders(), n], [1, 1]);
  });
});

describe('a rehearsal sends nothing and shows what would go out', () => {
  for (const engine of ['ghost', ...(findBrowser() ? ['chrome'] : [])])
    it(engine, async () => {
      const v = visit('/app', engine);
      const r = await v.go(`${v.open}; click('Continue', rehearse=1); find('answer')`);
      assert.ok(r.ok, r.text);
      assert.match(r.text, /rehearsal: click\('Continue', rehearse=1\) would send POST 127\.0\.0\.1:\d+\/order: item mug · name Ada · password •••• · 1 technical\nnothing was sent\nnot run: find\('answer'\)/);
      const named = visit('/named', engine);
      assert.match((await named.go(`rehearse(); ${named.open}; click('Place order')`)).text, /would send POST .*\/order/);
      const byGet = visit('/byget', engine);
      assert.match((await byGet.go(`${byGet.open}; click('Buy now', rehearse=1)`)).text, /would send GET 127\.0\.0\.1:\d+\/order\nnothing was sent/, 'nobody was asked about that button');
      assert.equal(v.orders() + named.orders() + gets.filter((x) => x.startsWith('/order')).length, 0);
    });
});

describe('without a browser that can hold it', () => {
  it('the script engine stops the request, and the approval lets the repeated step through once', async () => {
    const v = visit('/app', 'ghost');
    const r = await v.go(`${v.open}; click('Continue')`);
    assert.match(r.text, /needs the user's approval; it was not sent\. If the user approves, run it again preceded by confirm\('/);
    assert.equal(v.orders(), 0);
    assert.ok((await v.go(`confirm('${token(r.text)}'); click('Continue')`)).ok);
    assert.equal(v.orders(), 1);
    assert.match((await v.go(`click('Continue')`)).text, /needs the user's approval/);
  });
});
