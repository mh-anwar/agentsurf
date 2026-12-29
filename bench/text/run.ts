// Compare the same AgentSurf API with automatic routing and pinned engines.
// Each open must return the current value. The server counts all data requests.
import assert from 'node:assert/strict';
import { createSurf } from '../../src/native.ts';
import type { Surf, SurfSession } from '../../src/native.mjs';
import { html, serve } from '../../test/ghost.helpers.ts';

const rounds = Number(process.argv[2] ?? 12);
assert.ok(Number.isSafeInteger(rounds) && rounds > 0);
const engines = ['auto', 'lightpanda', 'ghost', 'chrome'] as const;
type Engine = typeof engines[number];
const scripts = {
  literal: () => `document.getElementById('item').textContent = 'Bin ${serial}';`,
  text: () => `fetch('/label').then(r => r.text()).then(s => document.querySelector('#item').textContent = s)`,
  json: () => `(async () => {
    const r = await fetch('/bins');
    const data = await r.json();
    document.getElementById('item').textContent = 'Bin ' + data.locations[0].index;
  })()`,
};
let serial = 0;
const site = await serve({
  '*': (req, res) => {
    res.setHeader('cache-control', 'no-store');
    if (req.url === '/label') return void res.writeHead(200, { 'content-type': 'text/plain' }).end('Bin ' + serial);
    if (req.url === '/bins') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ locations: [{ index: serial }] }));
    const name = req.url?.slice(1) as keyof typeof scripts;
    if (!Object.hasOwn(scripts, name)) return void res.writeHead(404).end();
    const head = '<title>Inventory</title><link rel="icon" href="data:,">';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html(
      `<main><h1>Warehouse</h1><p id="item">Loading</p></main><script>${scripts[name]()}</script>`, head));
  },
});
const sessions: { engine: Engine; pool: Surf; run: SurfSession['run'] }[] = [];
const samples = new Map<string, number[]>();
try {
  for (const engine of engines) {
    try {
      const pool = await createSurf({ engine, allowPrivate: true });
      sessions.push({ engine, pool, run: pool.newSession().run });
    } catch (error) {
      if (engine === 'auto' || !/Install (Lightpanda|Chrome)|requires jsdom/.test(String(error))) throw error;
      console.log(engine, 'unavailable');
    }
  }
  for (let round = 0; round <= rounds; round++) {
    for (let j = 0; j < sessions.length; j++) {
      const { engine, run } = sessions[(j + round) % sessions.length];
      for (const name of Object.keys(scripts)) {
        serial++;
        site.hits.length = 0;
        const start = performance.now();
        const result = await run(`open('${site.url}/${name}', fresh=1); expect('Bin ${serial}')`);
        const elapsed = performance.now() - start;
        assert.ok(result.ok, engine + ' ' + name + ' ' + result.text);
        assert.equal(result.stats.tier, engine === 'auto' ? 'wire' : engine);
        const expected = ['GET /' + name];
        if (name !== 'literal') expected.push(name === 'json' ? 'GET /bins' : 'GET /label');
        assert.deepEqual(site.hits.filter(hit => hit !== 'GET /favicon.ico'), expected);
        const key = engine + '/' + name;
        if (round === 0) samples.set(key, []);
        else samples.get(key)!.push(elapsed);
      }
    }
  }
  for (const [key, series] of samples) {
    series.sort((a, b) => a - b);
    const median = (series[Math.floor((rounds - 1) / 2)] + series[Math.floor(rounds / 2)]) / 2;
    console.log(key, series.length, median.toFixed(2), 'ms median');
  }
} finally {
  await Promise.all(sessions.map(s => s.pool.close()));
  await site.close();
}
