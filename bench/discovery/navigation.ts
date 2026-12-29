// One-use pages expose navigation repeated between a text assertion and a browser step.
import { createServer } from 'node:http';
import { createAgentsurf } from '../../src/index.ts';

const rounds = Number(process.argv[2] ?? 10);
if (!Number.isSafeInteger(rounds) || rounds < 1) throw new Error('Expected a positive round count');
const server = createServer((req, res) => {
  if (!req.url?.startsWith('/ticket/')) return void res.writeHead(404).end();
  const visit = (hits.get(req.url) ?? 0) + 1;
  hits.set(req.url, visit);
  res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
  res.end('<!doctype html><link rel="icon" href="data:,"><main><h1>' +
    (visit === 1 ? 'Ticket available' : 'Ticket expired') +
    '</h1><p>Read this ticket once. Keep the page open for inspection.</p><button>Details</button></main>');
});
const hits = new Map<string, number>();
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const addr = server.address();
if (!addr || typeof addr === 'string') throw new Error('Expected a loopback port');
const rt = await createAgentsurf({ store: 'memory:', cache: false, atlas: false, requireSandbox: true,
  ghost: false, lightpanda: false, firefox: false, webkit: false, env: { AGENTSURF_ALLOW_PRIVATE: '1', PATH: process.env.PATH } });
try {
  for (const [name, action] of Object.entries({
    text: 'view()', screenshot: 'shot()', layout: 'overflow()', locator: "expect(role='button', name='Details')",
  })) {
    const times: number[] = [];
    let verified = 0, requests = 0;
    for (let i = -1; i < rounds; i++) {
      const id = name + i;
      const path = '/ticket/' + id;
      const program = `open('http://127.0.0.1:${addr.port}${path}'); expect('Ticket available'); ${action}; expect('Ticket available', timeout=0)`;
      const start = performance.now();
      const r = await rt.run(id, program, { interactive: true });
      const ms = performance.now() - start;
      await rt.letGo(id);
      const n = hits.get(path) ?? 0;
      const ok = r.ok && n === 1 && (name === 'text' ? r.stats.tier === 'wire' : r.stats.tier === 'chrome')
        && (name !== 'screenshot' || !!r.images?.[0]?.data);
      if (!ok) process.exitCode = 1;
      if (i < 0) continue;
      times.push(ms);
      if (ok) verified++;
      requests += n;
    }
    times.sort((a, b) => a - b);
    const pct = (p: number) => Number(times[Math.ceil(p * rounds) - 1].toFixed(1));
    console.log(JSON.stringify({ name, rounds, verified, requests, medianMs: pct(0.5), p95Ms: pct(0.95) }));
  }
} finally {
  await rt.close();
  server.close();
}
