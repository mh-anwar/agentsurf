// Receipts: after a step that sent something, one line says what and what came back, on plain HTTP, in the script engine
// and in Chrome; telemetry and what pages send by themselves stay out. Against a shop that records what it receives.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createAgentsurf } from '../src/index.ts';
import type { RuntimeImpl } from '../src/runtime.ts';
import { findBrowser } from '../src/engines/chrome/index.ts';
import { startShop, type Shop } from '../bench/writes/site.ts';

let shop: Shop;
let rt: RuntimeImpl;
let n = 0;
const env = { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_NO_SANDBOX: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0', AGENTSURF_CONFIRM: 'never' };
const run = (engine: string, path: string, steps: string, s = `w${++n}`) => rt.run(s, `engine('${engine}'); open('${shop.base}${path}'); ${steps}`, { interactive: true });
const sentLine = (text: string) => text.split('\n').filter((l) => l.startsWith('sent:')).join('\n');

before(async () => {
  shop = await startShop({ slowMs: 7000 });
  rt = await createAgentsurf({ store: 'memory:', atlas: false, env });
});
after(async () => {
  await rt?.close();
  await shop?.close();
});

describe('receipts', () => {
  it('plain HTTP', async () => {
    assert.equal(sentLine((await run('wire', '/form', `fill('Name', 'Ada Lovelace'); click('Continue')`)).text), 'sent: POST /order → 303');
    assert.equal(sentLine((await run('wire', '/form?fault=500', `click('Continue')`)).text), 'sent: POST /order → 500: it may have gone through');
    assert.equal(sentLine((await run('wire', '/form?fault=refuse', `click('Continue')`)).text), 'sent: POST /order → 422');
    const drop = await run('wire', '/form?fault=drop', `click('Continue')`);
    assert.equal(drop.ok, false);
    assert.match(sentLine(drop.text), /^sent: POST \/order → no answer \(connection lost\): it may have gone through$/);
    assert.equal(sentLine((await run('wire', '/orders', `find('order')`)).text), '');
  });

  it('the script engine, for a form and for a script', async () => {
    assert.equal(sentLine((await run('ghost', '/form', `click('Continue')`)).text), 'sent: POST /order → 303');
    assert.equal(sentLine((await run('ghost', '/app?fault=500', `click('Continue')`)).text), 'sent: POST /api/order → 500: it may have gone through');
  });

  const chrome = findBrowser() ? it : it.skip;
  chrome('Chrome, for a form, a script and js()', async () => {
    assert.equal(sentLine((await run('chrome', '/form', `click('Continue')`)).text), 'sent: POST /order → 303');
    assert.equal(sentLine((await run('chrome', '/app', `click('Continue')`)).text), 'sent: POST /api/order → 201');
    assert.equal(sentLine((await run('chrome', '/app?fault=500', `js("document.getElementById('go').click()")`)).text), 'sent: POST /api/order → 500: it may have gone through');
    assert.match(sentLine((await run('chrome', '/app?fault=drop', `click('Continue')`)).text), /^sent: POST \/api\/order → no answer \(connection lost\): it may have gone through$/);
  });

  chrome('Chrome, an answer that comes after the call', async () => {
    const s = `w${++n}`;
    assert.match(sentLine((await run('chrome', '/app?fault=slow', `click('Continue')`, s)).text), /no answer yet: it may have gone through/);
    assert.match(sentLine((await rt.run(s, `wait('Thank you', timeout=12)`, { interactive: true })).text), /^sent: earlier POST \/api\/order → 201$/);
  });

  it('nothing the person typed is in the stored session', async () => {
    const s = `w${++n}`;
    await run('wire', '/form', `fill('Name', 'Ada Lovelace'); click('Continue')`, s);
    const rec = await (rt.deps.store as import('../src/types.ts').Store).get<{ writes?: unknown }>('session', s);
    assert.ok(rec?.writes);
    assert.doesNotMatch(JSON.stringify(rec!.writes), /Ada|mug/);
  });
});
