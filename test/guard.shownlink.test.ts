// The data-flow note through the whole tool: following a link the agent was shown is no leak, an address it put together
// from what it saw on another site still is, and "signed in" is said only when it is so. Plain HTTP, two local sites.
import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';
import type { RuntimeImpl } from '../src/runtime.ts';

const KEY = '9b2f7c1e3c1a4a559b7e';
const NOTE = /note: data going to \S+ contains an identifier or key shown to you on \S+/;
let a: Server;
let b: Server;
let rt: RuntimeImpl;
const base = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
const site = (body: () => string) => createServer((_q, r) => void r.setHeader('content-type', 'text/html').setHeader('set-cookie', 'visit=1; Path=/').end(`<title>S</title><main><h1>S</h1>${body()}</main>`)).listen(0, '127.0.0.1');

before(async () => {
  b = site(() => '<p>Album</p>');
  await new Promise((r) => b.once('listening', r));
  a = site(() => `<p>Item ${KEY}</p><p><a href="${base(b)}/album/${KEY}">The album</a></p><form method="post" action="/in"><label>Password <input type="password" name="password"></label><button>Sign in</button></form>`);
  await new Promise((r) => a.once('listening', r));
  rt = await createAgentsurf({ store: 'memory:', atlas: false, chrome: false, ghost: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0', AGENTSURF_FLOW: 'warn' } });
});
after(async () => {
  await rt?.close();
  for (const s of [a, b]) {
    s?.closeAllConnections();
    s?.close();
  }
});
// (the first visit sets the cookie, the second is with it)
const seen = (s: string) => rt.run(s, `open('${base(a)}/'); reload(); view()`, { interactive: true });

it('a link that was shown may be opened by its address, by open() and by read()', async () => {
  await seen('link');
  for (const step of [`open('${base(b)}/album/${KEY}')`, `read('${base(b)}/album/${KEY}')`]) assert.doesNotMatch((await rt.run('link', step, { interactive: true })).text, NOTE);
});

it('an address put together from it is still said, without claiming a sign-in', async () => {
  await seen('made');
  const r = await rt.run('made', `open('${base(b)}/collect?d=${KEY}')`, { interactive: true });
  assert.match(r.text, NOTE);
  assert.match(r.text, /, where this session has cookies/);
  assert.doesNotMatch(r.text, /signed in/);
});

it('after a password was typed there, it says so', async () => {
  await seen('pw');
  await rt.run('pw', `fill('Password', 'x-y-z')`, { interactive: true });
  assert.match((await rt.run('pw', `open('${base(b)}/collect?d=${KEY}')`, { interactive: true })).text, /while signed in there/);
});
