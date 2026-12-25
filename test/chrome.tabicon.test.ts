// A full Chrome asks every site for /favicon.ico; the headless shell does not. A site without one is not broken.

import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';
import { MemoryStore } from '../src/store/index.ts';
import type { RuntimeImpl } from '../src/runtime.ts';

let server: Server;
let base = '';
let rt: RuntimeImpl;
before(async () => {
  server = createServer((q, s) => {
    if (q.url === '/favicon.ico') return void s.writeHead(404).end('no');
    s.writeHead(200, { 'content-type': 'text/html' });
    s.end(q.url === '/asks' ? "<title>A</title><h1>Asks</h1><script>fetch('/favicon.ico')</script>" : '<title>P</title><h1>Plain</h1>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  rt = await createAgentsurf({ store: new MemoryStore(), atlas: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1' } });
});
after(async () => {
  await rt.close();
  server.close();
});

it("the browser's own request for a missing tab icon is no error", async () => {
  const r = await rt.run('i1', `engine('chrome'); open('${base}/plain'); wait(timeout=1); expect(console=0, requests=0)`);
  assert.ok(r.ok, r.text);
});

it("the page's own request for the same file still is one", async () => {
  const r = await rt.run('i2', `engine('chrome'); open('${base}/asks'); wait(timeout=1); expect(requests=0)`);
  assert.equal(r.ok, false, r.text);
  assert.match(r.text, /404 .*favicon\.ico/);
});
