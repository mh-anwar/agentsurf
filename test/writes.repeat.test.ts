// The same request is not sent again after an unclear answer, once; and nothing else is stopped (src/writes). Against a
// shop that records its orders, on plain HTTP, in the script engine and in Chrome.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createAgentsurf } from '../src/index.ts';
import type { AskingRunOptions, Question } from '../src/guard/ask.ts';
import type { RuntimeImpl } from '../src/runtime.ts';
import { findBrowser } from '../src/engines/chrome/index.ts';
import { startShop, type Shop } from '../bench/writes/site.ts';

let shop: Shop;
let rt: RuntimeImpl;
let n = 0;
const env = { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0', AGENTSURF_CONFIRM: 'never' };
const STOP = /✗ .* — not sent again: the same POST \/(?:api\/)?order went out \d+ s ago and got .*, so it may have gone through already\n/;

/** one session on one page, with its own orders in the record */
function visit(engine: string, path: string) {
  const id = `r${++n}`;
  const url = `${shop.base}${path}${path.includes('?') ? '&' : '?'}run=${id}`;
  return {
    go: (steps: string, interactive = true) => rt.run(id, steps, { interactive }).then((r) => r.text),
    open: `engine('${engine}'); open('${url}')`,
    saved: () => shop.orders.filter((o) => o.run === id).length,
  };
}

before(async () => {
  shop = await startShop({ slowMs: 5000 });
  rt = await createAgentsurf({ requireSandbox: true, store: 'memory:', atlas: false, env });
});
after(async () => {
  await rt?.close();
  await shop?.close();
});

const engines = ['wire', 'ghost', ...(findBrowser() ? ['chrome'] : [])];
for (const engine of engines) {
  const page = engine === 'wire' ? '/form' : '/app';
  describe(`a repeat in ${engine}`, () => {
    it('after a 500 is stopped once, says where to look, and goes out when the step is repeated', async () => {
      const v = visit(engine, `${page}?fault=500`);
      assert.match(await v.go(`${v.open}; click('Continue')`), /sent: POST \S+ → 500: it may have gone through/);
      const again = await v.go(`${engine === 'wire' ? v.open + '; ' : ''}click('Continue')`);
      assert.match(again, STOP);
      assert.match(again, /look first: \[Your orders\]\d+; to send it anyway, repeat the step/);
      assert.equal(v.saved(), 1);
      assert.doesNotMatch(await v.go(`click('Continue')`), STOP);
      assert.equal(v.saved(), 2);
    });

    it('is not stopped after a clear success, a clear refusal that was corrected, or a look at the orders', async () => {
      const ok = visit(engine, page);
      await ok.go(`${ok.open}; click('Continue')`);
      assert.doesNotMatch(await ok.go(`${ok.open}; click('Continue')`), STOP);
      assert.equal(ok.saved(), 2);
      const no = visit(engine, `${page}?fault=refuse`);
      await no.go(`${no.open}; click('Continue')`);
      assert.doesNotMatch(await no.go(`${no.open}; click('Continue')`), STOP, 'the same again after a refusal');
      assert.doesNotMatch(await no.go(`${no.open}; fill('Quantity', '2'); click('Continue')`), STOP);
      assert.equal(no.saved(), 1);
      const looked = visit(engine, `${page}?fault=500`);
      await looked.go(`${looked.open}; click('Continue')`);
      await looked.go(`click('Your orders')`);
      assert.doesNotMatch(await looked.go(`${looked.open}; click('Continue')`), STOP);
    });
  });
}

describe('a repeat', () => {
  it('of a changed form is another request', async () => {
    const v = visit('wire', '/form?fault=500');
    await v.go(`${v.open}; click('Continue')`);
    assert.doesNotMatch(await v.go(`${v.open}; fill('Quantity', '3'); click('Continue')`), STOP);
  });

  it('of a consequential request: the person is told of the earlier try', async () => {
    const own = await createAgentsurf({ requireSandbox: true, store: 'memory:', atlas: false, env: { ...env, AGENTSURF_CONFIRM: 'consequential' } });
    const said: (string | undefined)[] = [];
    const ask = async (q: Question) => (said.push(q.said), 'yes' as const);
    for (const page of ['/form', '/app']) {
      const url = `${shop.base}${page}?fault=500&run=told${page}`;
      const go = () => own.run('told', `engine('${page === '/form' ? 'wire' : 'ghost'}'); open('${url}'); click('Continue')`, { interactive: true, ask } as AskingRunOptions);
      await go();
      await go();
    }
    await own.close();
    assert.deepEqual(said.map((s) => s && /got 500: it may have gone through already\.$/.test(s)), [undefined, true, undefined, true]);
    assert.equal(shop.orders.filter((o) => o.run.startsWith('told')).length, 4, 'a yes in full knowledge is not stopped again');
  });

  it('in a test run is not stopped', async () => {
    const v = visit('wire', '/form?fault=500');
    await v.go(`${v.open}; click('Continue')`, false);
    assert.doesNotMatch(await v.go(`${v.open}; click('Continue')`, false), STOP);
  });

  (findBrowser() ? it : it.skip)('in Chrome after a dropped or a still missing answer, and by js(); a form submission leaves the page standing', async () => {
    const drop = visit('chrome', '/app?fault=drop');
    await drop.go(`${drop.open}; click('Continue')`);
    const had = drop.saved();
    assert.match(await drop.go(`js("document.getElementById('go').click()")`), STOP);
    assert.equal(drop.saved(), had);
    const slow = visit('chrome', '/app?fault=slow');
    await slow.go(`${slow.open}; click('Continue')`);
    assert.match(await slow.go(`click('Continue')`), /not sent again: .* got no answer yet/);
    assert.equal(slow.saved(), 1);
    const form = visit('chrome', '/form?fault=500');
    await form.go(`${form.open}; click('Continue')`);
    assert.match(await form.go(`${form.open}; click('Continue'); find('basket')`), STOP);
    assert.match(await form.go(`find('basket')`), /Your basket/);
    assert.equal(form.saved(), 1);
  });
});
