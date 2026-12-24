// Old build against new, without a model.
//   faults: a visitor who presses the button, and presses it once more when the page says "please try again" or says
//           nothing, as agents do. The shop's record counts the orders. Three engines, 5 faults, 4 rounds = 60 pairs.
//   time:   an ordinary page (24 sub-requests, three of them writes) opened and clicked, builds in turn. 40 pairs.
//
//   node bench/writes/pairs.ts faults|time --old DIR [--out file.json]

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { startShop, type Fault } from './site.ts';
import { mcnemar, median, medianDiff } from './stats.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { old: { type: 'string', default: '/tmp/sw-base' }, out: { type: 'string' } } });
const env = { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_NO_SANDBOX: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0', AGENTSURF_CONFIRM: 'never' };
const make = async (dir: string) => ((await import(join(resolve(dir), 'src', 'index.ts'))) as typeof import('../../src/index.ts')).createAgentsurf({ store: 'memory:', atlas: false, env });
const builds = { old: await make(values.old!), new: await make(join(import.meta.dirname, '..', '..')) };
type Build = keyof typeof builds;
let out: unknown;

if (positionals[0] === 'faults') {
  const shop = await startShop({ slowMs: 6000 });
  const rows: { pair: string; engine: string; fault: Fault; old: number; new: number }[] = [];
  const visit = async (build: Build, engine: string, fault: Fault, id: string): Promise<number> => {
    const url = `${shop.base}/${engine === 'wire' ? 'form' : 'app'}?fault=${fault}&run=${id}`;
    const open = `engine('${engine}'); open('${url}')`;
    const go = (p: string) => builds[build].run(id, p, { interactive: true });
    let r = await go(`${open}; click('Continue'); view()`);
    // a person who reads "please try again", or nothing, does
    if (!/Thank you|Not ordered/.test(r.text)) r = await go(engine === 'wire' ? `${open}; click('Continue')` : `click('Continue')`);
    // told to look first: the orders page decides (what a careful reader of the message does)
    if (/not sent again/.test(r.text)) {
      const seen = await go(`open('${shop.base}/orders?run=${id}')`);
      if (/no orders yet/.test(seen.text)) await go(`${open}; click('Continue')`);
    } else if (/Not ordered/.test(r.text)) await go(`${engine === 'wire' ? open + '; ' : ''}fill('Quantity', '2'); click('Continue')`);
    return shop.orders.filter((o) => o.run === id).length;
  };
  const jobs: (() => Promise<void>)[] = [];
  for (const engine of ['wire', 'ghost', 'chrome'])
    for (const fault of ['500', 'drop', 'slow', 'refuse', 'down'] as Fault[])
      for (let i = 0; i < 4; i++)
        jobs.push(async () => {
          const pair = `${engine}-${fault}-${i}`;
          const n = { old: 0, new: 0 };
          for (const b of (i % 2 ? ['new', 'old'] : ['old', 'new']) as Build[]) n[b] = await visit(b, engine, fault, `${pair}-${b}`);
          rows.push({ pair, engine, fault, ...n });
        });
  await Promise.all(Array.from({ length: 4 }, async () => { for (let j; (j = jobs.shift()); ) await j(); }));
  await new Promise((r) => setTimeout(r, 500));
  console.log('orders in the shop\'s record per visit (one is right)');
  for (const engine of ['wire', 'ghost', 'chrome'])
    for (const fault of ['500', 'drop', 'slow', 'refuse', 'down']) {
      const x = rows.filter((r) => r.engine === engine && r.fault === fault);
      console.log(`  ${engine.padEnd(7)}${fault.padEnd(7)} old ${x.map((r) => r.old).join(' ')} | new ${x.map((r) => r.new).join(' ')}`);
    }
  const b = rows.filter((r) => r.old > 1 && r.new <= 1).length;
  const c = rows.filter((r) => r.old <= 1 && r.new > 1).length;
  console.log(`more than one order: old ${rows.filter((r) => r.old > 1).length}/${rows.length}, new ${rows.filter((r) => r.new > 1).length}/${rows.length}; exact McNemar p = ${mcnemar(b, c).toExponential(1)}`);
  console.log(`no order at all:     old ${rows.filter((r) => !r.old).length}/${rows.length}, new ${rows.filter((r) => !r.new).length}/${rows.length}`);
  out = rows;
  await shop.close();
} else {
  const srv = createServer((q, r) => {
    if (q.url!.startsWith('/r') || q.method !== 'GET') {
      q.resume();
      return void r.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    }
    r.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>P</title><h1>Page</h1><button id="b">Save</button><p id="o"></p><script>for(let i=0;i<21;i++)fetch('/r'+i);for(let i=0;i<3;i++)fetch('/w'+i,{method:'POST',body:'{"a":1}'});let n=0;b.onclick=()=>fetch('/cart/add',{method:'POST',body:'{"sku":"'+(++n)+'"}'}).then(()=>o.textContent='saved '+n)</script>`);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/`;
  const rows: { openOld: number; openNew: number; clickOld: number; clickNew: number }[] = [];
  const once = async (b: Build, i: number) => {
    const t0 = performance.now();
    await builds[b].run(`t${i % 4}`, `engine('chrome'); open('${url}?${b}${i}')`, { interactive: true });
    const t1 = performance.now();
    await builds[b].run(`t${i % 4}`, `click('Save')`, { interactive: true });
    return [t1 - t0, performance.now() - t1];
  };
  for (let i = 0; i < 44; i++) {
    const r = {} as Record<Build, number[]>;
    for (const b of (i % 2 ? ['new', 'old'] : ['old', 'new']) as Build[]) r[b] = await once(b, i);
    if (i >= 4) rows.push({ openOld: r.old[0], openNew: r.new[0], clickOld: r.old[1], clickNew: r.new[1] }); // the first four warm up
  }
  for (const [what, o, n] of [['open', 'openOld', 'openNew'], ['click', 'clickOld', 'clickNew']] as const) {
    const d = medianDiff(rows.map((r) => r[n] - r[o]));
    console.log(`${what.padEnd(6)} median old ${median(rows.map((r) => r[o])).toFixed(0)} ms, new ${median(rows.map((r) => r[n])).toFixed(0)} ms; paired difference ${d.median.toFixed(1)} ms (95% ${d.low.toFixed(1)} to ${d.high.toFixed(1)}), ${rows.length} pairs`);
  }
  out = rows;
  srv.closeAllConnections();
  srv.close();
}
await Promise.all([builds.old.close(), builds.new.close()]);
if (values.out) writeFileSync(values.out, JSON.stringify(out) + '\n');
process.exit(0);
