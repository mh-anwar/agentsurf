// Verify optional engines/readers through the built CLI, not TypeScript source imports.
// node scripts/smoke-build.mjs [path/to/agentsurf.mjs]
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

const bundle = resolve(process.argv[2] ?? 'dist/agentsurf.mjs');
const pdf = readFileSync(new URL('../test/fixtures/readers/report.pdf', import.meta.url));
const server = createServer((req, res) => {
  if (req.url === '/report.pdf') {
    res.setHeader('content-type', 'application/pdf');
    res.end(pdf);
  } else {
    res.setHeader('content-type', 'text/html');
    res.end(`<div id="root"></div><script>document.getElementById('root').innerHTML='<main><h1>Bundle JavaScript smoke passed</h1></main>'</script>`);
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
// a proxy that counts, to see that both engines go through it (the bundle carries only parts of undici)
let proxied = 0;
const proxy = createServer((_, res) => {
  proxied++;
  res.setHeader('content-type', 'text/html');
  res.end('<h1>Answered by the proxy</h1>');
});
await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
const run = async (program, env = {}) => (await promisify(execFile)(process.execPath, [bundle, 'run', program], {
  env: { ...process.env, AGENTSURF_USAGE_TEST: '1', AGENTSURF_STORE: 'memory:', AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_CHROME_ENGINE: '0', AGENTSURF_USAGE_LOG: '', ...env },
  timeout: 20_000,
})).stdout;
try {
  assert.match(await run(`engine('ghost'); open('${base}/')`), /Bundle JavaScript smoke passed/);
  assert.match(await run(`open('${base}/report.pdf'); find('Headcount')`), /412 people/);
  for (const engine of ['wire', 'ghost']) {
    proxied = 0;
    assert.match(await run(`engine('${engine}'); open('${base}/${engine}')`, { AGENTSURF_PROXY: `http://127.0.0.1:${proxy.address().port}` }), /Answered by the proxy/);
    assert.ok(proxied > 0, `${engine} did not use the proxy`);
  }
  console.log('Built CLI: JavaScript-only engine, PDF reader and proxy passed.');
} finally {
  server.closeAllConnections();
  proxy.closeAllConnections();
  proxy.close();
  await new Promise(resolve => server.close(resolve));
}
