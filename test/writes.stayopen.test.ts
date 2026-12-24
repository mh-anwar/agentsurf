// A held request between two shell calls: the helper keeps the page and the request, confirm() in the next call sends that
// very one; when the helper ends, however it ends, the request is gone and was never sent. The site counts what arrives.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { alive, go, home, only, run, setUp, skip, until } from './stayopen.helpers.ts';

describe('a held request and the helper', { skip }, () => {
  setUp();
  let shop: Server;
  let url = '';
  let orders: string[] = [];
  const env = { AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_NO_SANDBOX: '1', AGENTSURF_CONFIRM: 'consequential' };
  before(async () => {
    shop = createServer((q, r) => {
      if (q.method === 'POST') {
        let b = '';
        q.on('data', (d) => (b += d)).on('end', () => orders.push(b));
      }
      r.setHeader('content-type', 'text/html').end(`<title>Shop</title><main><h1>Shop</h1><button id=go>Continue</button><p id=o></p></main><script>let n=0;go.onclick=()=>fetch('/order',{method:'POST',body:JSON.stringify({item:'mug',click:++n})}).then(r=>o.textContent='answer '+r.status,()=>o.textContent='failed')</script>`);
    }).listen(0, '127.0.0.1');
    await new Promise((r) => shop.once('listening', r));
    url = `http://127.0.0.1:${(shop.address() as AddressInfo).port}/`;
  });
  after(() => {
    shop.closeAllConnections();
    shop.close();
  });
  const hold = async (h: string): Promise<string> => {
    orders = [];
    const r = await go(h, `engine('chrome'); open('${url}'); click('Continue')`, { env });
    const t = /it is held, not sent.*confirm\('([0-9a-f]{8})'\)/.exec(r.out + r.err)?.[1];
    assert.ok(t, r.out + r.err);
    assert.equal(orders.length, 0);
    return t;
  };
  const settled = () => new Promise((r) => setTimeout(r, 1500));

  it('survives between two calls, looking in between included', async () => {
    const h = home();
    const t = await hold(h);
    assert.match((await go(h, `find('Shop')`, { env })).out, /Shop/);
    const r = await go(h, `confirm('${t}'); find('answer')`, { env });
    assert.match(r.out, /sent: POST \/order → 200/);
    assert.deepEqual(orders, ['{"item":"mug","click":1}'], 'the very request, not a second click');
  });

  it('without the helper the browser ends with the call: the reply says to repeat the step, and that works once', async () => {
    const h = home();
    orders = [];
    const off = { env: { ...env, AGENTSURF_STAY_OPEN: '0' } };
    const r = await go(h, `engine('chrome'); open('${url}'); click('Continue')`, off);
    assert.match(r.out, /it was not sent\. If the user approves, run it again preceded by confirm\('[0-9a-f]{8}'\), then the same step/);
    assert.doesNotMatch(r.out, /held|sends exactly this/);
    const t = /confirm\('([0-9a-f]{8})'\)/.exec(r.out)![1];
    const again = await go(h, `confirm('${t}'); engine('chrome'); open('${url}'); click('Continue'); find('answer')`, off);
    assert.equal(orders.length, 1, again.out + again.err);
  });

  it('is dropped, not sent, when the helper is stopped', async () => {
    const h = home();
    await hold(h);
    const { pid } = await only(h);
    await run(h, ['stop']);
    await until('the helper ends', () => !alive(pid));
    await settled();
    assert.equal(orders.length, 0);
  });

  it('is dropped, not sent, when the helper is killed; the approval then covers one repeated step', async () => {
    const h = home();
    const t = await hold(h);
    const { pid } = await only(h);
    process.kill(pid, 'SIGKILL');
    await until('the helper ends', () => !alive(pid));
    await settled();
    assert.equal(orders.length, 0);
    const r = await go(h, `confirm('${t}'); engine('chrome'); open('${url}'); click('Continue')`, { env });
    await settled();
    assert.equal(orders.length, 1, r.out + r.err);
  });
});
