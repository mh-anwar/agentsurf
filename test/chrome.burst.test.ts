// Repeated interactive sessions can get a fresh blank page while Chrome is idle.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createChromeEngine } from '../src/engines/chrome/index.ts';
import { makeCtx, textOf } from './chrome.helpers.ts';

test('only repeated interactive sessions prepare one blank page, isolated from the last account', async () => {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url + ' ' + (req.headers.cookie || 'guest'));
    if (req.url === '/data') {
      // The readiness words already exist while this answer and the later render are pending.
      setTimeout(() => res.end(req.headers.cookie || 'guest'), 120);
      return;
    }
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><link rel="icon" href="data:,"><main>
      <h1>Account details</h1><p id="out" aria-busy="true">Pending</p>
      <script>fetch('/data').then(r=>r.text()).then(who=>setTimeout(()=>{
        out.textContent=who+' '+(localStorage.getItem('marker')||'clean');
        out.removeAttribute('aria-busy');
      },${req.headers.cookie ? 100 : 200}))</script></main>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const origin = 'http://127.0.0.1:' + addr.port;
  const engine = createChromeEngine({ noSandbox: false });
  const visit = async (id: string, agent: boolean, signedIn: boolean) => {
    const ctx = makeCtx(id, { agent });
    if (signedIn) {
      ctx.jar.set({ name: 'sid', value: id, domain: '127.0.0.1', path: '/', hostOnly: true, httpOnly: true });
      ctx.storage[origin] = { marker: id };
    }
    const page = await engine.open(ctx, { url: origin + '/account', readyText: 'Account details' });
    const who = signedIn ? 'sid=' + id : 'guest';
    assert.ok(textOf(page.doc!.root).includes(who + ' ' + (signedIn ? id : 'clean')));
    assert.deepEqual(requests.splice(0), ['/account ' + who, '/data ' + who]);
    await engine.release(id);
  };
  try {
    await visit('test', false, false);
    await visit('first', true, true);
    assert.equal(engine.stats().spares, 0);
    await visit('second', true, true);
    assert.equal(engine.stats().spares, 1);
    assert.equal(engine.stats().contexts, 0);
    // Wait for the already reserved page. It must never visit the site in anticipation.
    await engine.prewarm(1);
    assert.deepEqual(requests, []);
    await visit('third', true, false);
    assert.equal(engine.stats().sparesUsed, 1);
    assert.equal(engine.stats().spares, 1);
    assert.deepEqual(requests, []);
  } finally {
    await engine.close();
    server.close();
  }
});
