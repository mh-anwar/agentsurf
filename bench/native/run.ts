// Compare the checked-out TypeScript entry points in fresh Node processes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { html, serve } from '../../test/ghost.helpers.ts';
import type { SurfSession } from '../../src/native.mjs';

const rounds = Number(process.argv[2] ?? 5);
assert(Number.isSafeInteger(rounds) && rounds > 0, 'Usage: node bench/native/run.ts [warm rounds] [native|test]');
const viewport = { width: 390, height: 844 };
const head = '<meta name="viewport" content="width=device-width"><link rel="icon" href="data:,"><title>Orders</title>';
const orders = Array.from({ length: 100 }, (_, i) => `<article><h2>Order ${i}</h2><a href="/details/${i}">Details ${i}</a></article>`).join('');

type Adapter = 'native' | 'test';
interface Sample {
  ms: Record<string, number>;
  output: Record<string, string[]>;
}

async function run(adapter: Adapter) {
  let round = 0;
  const site = await serve({
    '/orders': (req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
      res.end(html(req.headers.cookie === 'account=demo'
        ? `<main><h1>Orders</h1><p id="status">Loading</p><button onclick="this.textContent='All orders';document.querySelector('h1').textContent='Late orders'">Show late</button>
          ${orders}</main><script>
          fetch('/latest').then(r => r.json()).then(data => {
            document.querySelector('#status').textContent = [localStorage.team, data.parcel, innerWidth, innerHeight].join(' ');
          })</script>`
        : `<main><h1>Sign in required</h1></main><script>if (localStorage.team) document.querySelector('h1').textContent = 'Leaked team'</script>`, head));
    },
    '/latest': (req, res) => {
      if (req.headers.cookie !== 'account=demo') return void res.writeHead(403).end();
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ parcel: 'Parcel-' + round }));
    },
  });
  const storageState = {
    cookies: [{ name: 'account', value: 'demo', domain: new URL(site.url).hostname, path: '/', httpOnly: true,
      secure: false, sameSite: 'Lax' as const, expires: -1 }],
    origins: [{ origin: site.url, localStorage: [{ name: 'team', value: 'Dispatch' }] }],
  };
  const samples: Sample[] = [];
  try {
    const start = performance.now();
    let session: (member: boolean) => Promise<Pick<SurfSession, 'surf' | 'close'>>;
    let close: () => Promise<void>;
    if (adapter === 'native') {
      const { createSurf } = await import('../../src/native.ts');
      const pool = await createSurf({ engine: 'chrome', viewport, allowPrivate: true });
      session = async member => pool.newSession(member ? { storageState } : {});
      close = pool.close;
    } else {
      const { createSurfTest } = await import('../../src/test/session.ts');
      const { chromium } = await import('../../src/test/browsers.ts');
      const browser = await chromium.launch({ executablePath: process.env.AGENTSURF_CHROME });
      session = member => createSurfTest(browser, { allowPrivate: true, context: { viewport, storageState: member ? storageState : undefined } });
      close = () => browser.close();
    }
    const startup = performance.now() - start;
    try {
      for (round = 0; round <= rounds; round++) {
        site.hits.length = 0;
        const ms: Record<string, number> = {};
        const output: Record<string, string[]> = {};
        const begin = performance.now();
        let previous = begin;
        function mark(label: string, text?: string) {
          const now = performance.now();
          ms[label] = (ms[label] ?? 0) + now - previous;
          previous = now;
          if (text !== undefined) (output[label] ??= []).push(text);
        }
        const member = await session(true);
        mark('member');
        const open = `open('${site.url}/orders')`;
        const status = `Dispatch Parcel-${round} 390 844`;
        mark('open', await member.surf(`${open}; expect('${status}')`));
        assert.deepEqual(site.hits, ['GET /orders', 'GET /latest']);
        const role = (name: string) => `expect(role='button', name='${name}', exact=1, timeout=0)`;
        for (let i = 0; i < 5; i++) {
          mark('role5', await member.surf(role('Show late')));
          mark('text5', await member.surf(`expect('${status}', timeout=0)`));
        }
        mark('filter', await member.surf("click('Show late'); expect('Late orders')"));
        mark('changed', await member.surf(role('All orders')));
        const guest = await session(false);
        mark('guest');
        mark('denied', await guest.surf(`${open}; expect('Sign in required')`));
        await assert.rejects(guest.surf(`expect('${status}', timeout=0)`), (error: Error) => {
          assert(error.message.includes(status), error.message);
          mark('negative', error.message);
          return true;
        });
        mark('isolated', await member.surf(`expect('${status}', timeout=0)`));
        await guest.close();
        await member.close();
        mark('close');
        ms.total = previous - begin;
        assert.deepEqual(site.hits, ['GET /orders', 'GET /latest', 'GET /orders']);
        samples.push({ ms, output });
      }
    } finally { await close(); }
    await report(adapter, startup, samples);
  } finally { await site.close(); }
}

// Keep tokenization and its module import outside the measured work.
async function report(adapter: Adapter, startup: number, samples: Sample[]) {
  const { encode } = await import('gpt-tokenizer/encoding/o200k_base');
  const count = (output: Record<string, string[]>) => {
    const tokens = Object.fromEntries(Object.entries(output).map(([k, texts]) => [k, texts.reduce((n, text) => n + encode(text).length, 0)]));
    tokens.total = Object.values(tokens).reduce((a, b) => a + b);
    return tokens;
  };
  const cold = samples[0];
  const warm = samples.slice(1);
  const median = (values: number[]) => {
    values.sort((a, b) => a - b);
    return (values[Math.floor(values.length / 2)] + values[Math.floor((values.length - 1) / 2)]) / 2;
  };
  const summarize = (rows: Record<string, number>[]) => Object.fromEntries(Object.keys(rows[0]).map(k => [k, +median(rows.map(row => row[k])).toFixed(1)]));
  console.log(JSON.stringify({ adapter, rounds, startupMs: +startup.toFixed(1), coldMs: +(startup + cold.ms.total).toFixed(1),
    firstMs: summarize([cold.ms]), firstTokens: count(cold.output),
    warmMedianMs: summarize(warm.map(s => s.ms)), warmMedianTokens: summarize(warm.map(s => count(s.output))) }));
}

const mode = process.argv[3];
if (mode === 'native' || mode === 'test') await run(mode);
else {
  assert.equal(mode, undefined);
  const { findBrowser } = await import('../../src/engines/chrome/launch.ts');
  const executable = findBrowser();
  assert(executable, 'Set AGENTSURF_CHROME to a Chromium executable');
  for (const adapter of ['native', 'test']) {
    execFileSync(process.execPath, [import.meta.filename, String(rounds), adapter], {
      stdio: 'inherit', env: { ...process.env, AGENTSURF_CHROME: executable, AGENTSURF_USAGE_TEST: '1' },
    });
  }
}
