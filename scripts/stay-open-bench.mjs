// How long do the second and later `agentsurf run` calls take with and without the helper (docs/research/STAY-OPEN.md)?
// Pairs, taken in turn, on local pages: node scripts/stay-open-bench.mjs [seconds]   (needs dist/)
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { loadavg, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const cli = resolve('dist/agentsurf.mjs');
const seconds = Number(process.argv[2] ?? 55);
const dir = mkdtempSync(join(tmpdir(), 'aw-bench-'));
const rows = Array.from({ length: 400 }, (_, i) => `<tr><td>Item ${i}</td><td>${i * 7}</td><td><a href="/item/${i}">open</a></td></tr>`).join('');
const pages = {
  static: ['<main><h1>Plain</h1><p>words here</p></main>', "find('words')"],
  counter: ['<main><p id=n>count 0</p><button onclick="n.textContent=\'count \'+(++c)">Add</button><script>var c=0</script></main>', "click('Add')"],
  table: [`<main><p id=n>sorted 0</p><button onclick="n.textContent='sorted '+(++c)">Sort</button><table>${rows}</table><script>var c=0</script></main>`, "click('Sort'); find('Item 39')"],
};
const site = createServer((q, r) => r.setHeader('content-type', 'text/html').end(`<title>${q.url}</title>${pages[q.url.slice(1)]?.[0] ?? ''}`));
await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${site.address().port}`;
const env = { ...process.env, AGENTSURF_USAGE_LOG: '' };
delete env.CI;
const call = (on, page, program) =>
  new Promise((ok, fail) => {
    const t = performance.now();
    const c = spawn(process.execPath, [cli, 'run', '-s', page, program], { env: { ...env, AGENTSURF_HOME: join(dir, on ? 'on' : 'off'), AGENTSURF_STAY_OPEN: on ? '1' : '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
    c.stdout.resume();
    c.on('close', (code) => (code === 0 ? ok(performance.now() - t) : fail(new Error(`${page} ${on ? 'with' : 'without'}: exit ${code}`))));
  });
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const load0 = loadavg()[0];
const first = { on: [], off: [] };
const later = Object.fromEntries(Object.keys(pages).map((p) => [p, []]));
for (const p of Object.keys(pages)) {
  first.on.push(await call(true, p, `open('${base}/${p}')`));
  first.off.push(await call(false, p, `open('${base}/${p}')`));
}
const end = Date.now() + seconds * 1000;
for (let i = 0; Date.now() < end; i++) {
  for (const p of Object.keys(pages)) {
    const pair = {};
    for (const on of i % 2 ? [true, false] : [false, true]) pair[on ? 'on' : 'off'] = await call(on, p, pages[p][1]);
    later[p].push(pair);
  }
}
const ms = (x) => `${Math.round(x)} ms`;
console.log(`load ${load0.toFixed(0)} to ${loadavg()[0].toFixed(0)}; the very first call: ${ms(first.on[0])} with, ${ms(first.off[0])} without`);
for (const [p, l] of Object.entries(later)) console.log(`${p.padEnd(8)} ${l.length} pairs  without ${ms(median(l.map((x) => x.off)))}  with ${ms(median(l.map((x) => x.on)))}  ratio of a pair, median ${median(l.map((x) => x.off / x.on)).toFixed(1)} (${Math.min(...l.map((x) => x.off / x.on)).toFixed(1)} to ${Math.max(...l.map((x) => x.off / x.on)).toFixed(1)})`);
await new Promise((ok) => spawn(process.execPath, [cli, 'stop'], { env: { ...env, AGENTSURF_HOME: join(dir, 'on') }, stdio: 'inherit' }).on('close', ok));
site.close();
rmSync(dir, { recursive: true, force: true });
