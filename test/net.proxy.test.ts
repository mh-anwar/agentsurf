// AGENTSURF_PROXY: HTTP-tier requests go through the proxy, not straight to the site.

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';

it('sends wire requests through the configured proxy', async () => {
  const seen: string[] = [];
  const proxy = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<title>via proxy</title><h1>proxied</h1>');
  });
  proxy.on('connect', (req, sock) => {
    seen.push(`CONNECT ${req.url}`);
    sock.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
  });
  await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
  const port = (proxy.address() as AddressInfo).port;
  const rt = await createAgentsurf({ store: 'memory:', ghost: false, chrome: false, atlas: false, env: { AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_PROXY: `http://127.0.0.1:${port}` } });
  try {
    await rt.run('p', "open('http://example.invalid/page')");
    assert.ok(seen.some((s) => s.includes('example.invalid')), `proxy saw: ${seen.join(' | ')}`);
  } finally {
    await rt.close?.();
    proxy.close();
  }
});

it('only the file server owned by this process stays direct on both wire and Ghost', async t => {
  const seen: string[] = [];
  const proxy = createServer((req, res) => {
    seen.push(req.url!);
    res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Proxy answer</h1>');
  });
  t.after(() => { proxy.closeAllConnections(); proxy.close(); });
  await new Promise<void>(r => proxy.listen(0, '127.0.0.1', r));
  const address = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  const rt = await createAgentsurf({ store: 'memory:', chrome: false, atlas: false, proxy: address, env: {} });
  t.after(() => rt.close());
  const file = new URL('./fixtures/localfiles/site/mock%20up.html', import.meta.url);
  for (const engine of ['wire', 'ghost']) {
    const r = await rt.run(engine, `engine('${engine}'); open('${file}'); click('Two'); expect('Second')`);
    assert.ok(r.ok, r.text);
    assert.equal(r.stats.tier, engine);
  }
  assert.deepEqual(seen, []);
  const proxied = await rt.run('other', "open('http://127.0.0.1:1234/ordinary'); expect('Proxy answer')");
  assert.ok(proxied.ok, proxied.text);
  assert.deepEqual(seen, ['http://127.0.0.1:1234/ordinary']);
});
