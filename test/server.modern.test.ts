// MCP revision 2026-07-28 next to the versions with a handshake: over the core, stdio and HTTP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { McpCore, SUPPORTED_PROTOCOL_VERSIONS, createHttpServer, serveStdio } from '../src/server/index.ts';
import type { CallContext, HttpOptions } from '../src/server/index.ts';
import { createFakeRuntime, FAKE_TOOL } from '../src/server/testing.ts';

const V = '2026-07-28';
const PV = 'io.modelcontextprotocol/protocolVersion';
const CAPS = 'io.modelcontextprotocol/clientCapabilities';
const meta = (version: unknown = V, caps: unknown = {}) => ({ [PV]: version, ...(caps === undefined ? {} : { [CAPS]: caps }) });
const ctx = (): CallContext => ({ conn: 'c', sessionId: (n) => n, forkId: (r) => r });
const msg = (id: number, method: string, params: Record<string, unknown> = {}, m: unknown = meta()) => ({ jsonrpc: '2.0', id, method, params: { ...params, ...(m ? { _meta: m } : {}) } });

test('server/discover, tools/list and tools/call carry what the revision requires', async () => {
  const core = new McpCore(createFakeRuntime(), { serverVersion: '9.9.9' });
  const ask = async (method: string, params?: Record<string, unknown>) => ((await core.handle(msg(1, method, params), ctx())) as any).result;
  const d = await ask('server/discover');
  assert.deepEqual(d.supportedVersions, [V]);
  assert.deepEqual(d.capabilities, { tools: {} });
  const l = await ask('tools/list');
  assert.equal(l.tools[0].description, FAKE_TOOL.description);
  for (const r of [d, l]) assert.ok(Number.isInteger(r.ttlMs) && r.ttlMs >= 0 && r.cacheScope === 'private');
  const c = await ask('tools/call', { name: 'web', arguments: { run: 'echo hi', session: 's' } });
  assert.equal(c.content[0].text, 's|hi');
  assert.equal(c.ttlMs, undefined);
  const bad = await ask('tools/call', { name: 'web', arguments: {} });
  assert.equal(bad.isError, true);
  for (const r of [d, l, c, bad]) {
    assert.equal(r.resultType, 'complete');
    assert.deepEqual(r._meta['io.modelcontextprotocol/serverInfo'], { name: 'agentsurf', version: '9.9.9' });
  }
});

test('refusals: a version not served, a broken envelope, methods that are gone, batches', async () => {
  const core = new McpCore(createFakeRuntime());
  const err = async (m: unknown) => ((await core.handle(m, ctx())) as any).error;
  const e = await err(msg(1, 'tools/list', {}, meta('2099-01-01')));
  assert.equal(e.code, -32022);
  assert.deepEqual(e.data, { supported: [V], requested: '2099-01-01' });
  // an older version is served after its handshake only
  assert.deepEqual((await err(msg(1, 'tools/list', {}, meta('2025-11-25')))).data.supported, [V]);
  assert.equal((await err(msg(1, 'tools/list', {}, meta(5)))).code, -32602);
  assert.equal((await err(msg(1, 'tools/list', {}, { [PV]: V }))).code, -32602);
  assert.equal((await err(msg(1, 'server/discover', {}, null))).code, -32602);
  for (const m of ['initialize', 'ping', 'logging/setLevel', 'subscriptions/listen', 'prompts/list', 'nope']) assert.equal((await err(msg(1, m))).code, -32601, m);
  assert.equal((await err([msg(1, 'tools/list'), msg(2, 'tools/list')])).code, -32600);
});

test('stdio: old and new clients on one server, in any order', async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let out = '';
  stdout.on('data', (c) => (out += c));
  const srv = serveStdio(createFakeRuntime(), { stdin, stdout, stderr: new PassThrough() });
  const old = (id: number, method: string, params?: unknown) => ({ jsonrpc: '2.0', id, method, params });
  let id = 0;
  for (const m of [
    msg(++id, 'server/discover'),
    ...SUPPORTED_PROTOCOL_VERSIONS.map((v) => old(++id, 'initialize', { protocolVersion: v, capabilities: {} })),
    old(++id, 'initialize', { protocolVersion: V, capabilities: {} }),
    old(++id, 'tools/list'),
    msg(++id, 'tools/call', { name: 'web', arguments: { run: 'echo new', session: 'a' } }),
    old(++id, 'tools/call', { name: 'web', arguments: { run: 'echo old', session: 'b' } }),
  ])
    stdin.write(JSON.stringify(m) + '\n');
  stdin.end();
  await srv.done;
  const got = out.trim().split('\n').map((l) => JSON.parse(l)).sort((a, b) => a.id - b.id);
  assert.equal(got.length, id);
  const r = got.map((g) => g.result);
  assert.deepEqual(r[0].supportedVersions, [V]);
  SUPPORTED_PROTOCOL_VERSIONS.forEach((v, i) => assert.equal(r[1 + i].protocolVersion, v));
  // the handshake has no 2026-07-28: who asks for it there gets the newest version that has one
  assert.equal(r[5].protocolVersion, SUPPORTED_PROTOCOL_VERSIONS[0]);
  // an old client's answers stay as they were
  assert.deepEqual(Object.keys(r[6]), ['tools']);
  assert.equal(r[7].resultType, 'complete');
  assert.equal(r[7].content[0].text, 'a|new');
  assert.deepEqual(r[8], { content: [{ type: 'text', text: 'b|old' }] });
});

async function start(t: { after: (fn: () => unknown) => void }, opts: HttpOptions = {}) {
  const rt = createFakeRuntime();
  const srv = createHttpServer(rt, { secret: 'test-secret-0123456789abcdef', log: () => {}, ...opts });
  const { url } = await srv.listen(0);
  t.after(() => srv.close());
  const post = async (m: any, headers: Record<string, string | undefined> = {}) => {
    const h: Record<string, string | undefined> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      connection: 'close',
      'mcp-protocol-version': m?.params?._meta?.[PV],
      'mcp-method': m?.method,
      'mcp-name': m?.params?.name,
      ...headers,
    };
    const res = await fetch(url + '/mcp', { method: 'POST', headers: Object.fromEntries(Object.entries(h).filter(([, v]) => v !== undefined)) as Record<string, string>, body: JSON.stringify(m) });
    const text = await res.text();
    return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : undefined };
  };
  return { rt, post };
}
const callMsg = (id: number, args: unknown) => msg(id, 'tools/call', { name: 'web', arguments: args });

test('HTTP: requests stand alone, and the headers must repeat the body', async (t) => {
  const { post } = await start(t);
  const ok = await post(msg(1, 'server/discover'));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('mcp-session-id'), null);
  const code = async (m: unknown, h?: Record<string, string | undefined>) => {
    const r = await post(m, h);
    return [r.status, r.json.error?.code];
  };
  const c = callMsg(2, { run: 'echo x' });
  assert.deepEqual(await code(c, { 'mcp-protocol-version': undefined }), [400, -32020]);
  assert.deepEqual(await code(c, { 'mcp-protocol-version': '2025-11-25' }), [400, -32020]);
  assert.deepEqual(await code(c, { 'mcp-method': undefined }), [400, -32020]);
  assert.deepEqual(await code(c, { 'mcp-method': 'tools/list' }), [400, -32020]);
  assert.deepEqual(await code(c, { 'mcp-name': undefined }), [400, -32020]);
  assert.deepEqual(await code(c, { 'mcp-name': 'other' }), [400, -32020]);
  assert.equal((await post(c, { 'mcp-name': `=?base64?${Buffer.from('web').toString('base64')}?=` })).status, 200);
  assert.deepEqual(await code(msg(3, 'tools/list', {}, meta('2099-01-01'))), [400, -32022]);
  assert.deepEqual(await code(msg(3, 'tools/list', {}, { [PV]: V })), [400, -32602]);
  // the header alone says "new version": the missing envelope is what is wrong
  assert.deepEqual(await code({ jsonrpc: '2.0', id: 4, method: 'tools/list' }, { 'mcp-protocol-version': V }), [400, -32602]);
  assert.deepEqual(await code(msg(5, 'ping')), [404, -32601]);
  assert.deepEqual(await code([msg(6, 'tools/list')], { 'mcp-protocol-version': V, 'mcp-method': 'tools/list' }), [400, -32600]);
  assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/x' }, { 'mcp-protocol-version': V })).status, 202);
});

test('HTTP: a session is a name the server mints, so two clients with one key never share a page', async (t) => {
  const { post, rt } = await start(t, { keys: { k1: 'acme', k2: 'other' } });
  const call = async (args: unknown, key = 'k1') => (await post(callMsg(1, args), { authorization: `Bearer ${key}` })).json.result.content[0].text as string;
  const name = (text: string) => /^session='([^']+)' \(new; pass it in every call to continue here\)\n/.exec(text)![1];
  const a = name(await call({ run: 'echo 1' }));
  const b = name(await call({ run: 'echo 1' }));
  assert.match(a, /^default~[\w-]{16}$/);
  assert.notEqual(a, b);
  assert.equal(await call({ run: 'history', session: a }), 'echo 1');
  assert.equal(await call({ run: 'history', session: a }, 'k2'), '', "another key's name leads nowhere");
  assert.match(name(await call({ run: 'echo 1', session: 'shop' })), /^shop~/);
  assert.ok(rt.calls.every((c) => /^(?:acme|other)\/m\//.test(c.session)));
});

test('HTTP: the older versions work as before beside it', async (t) => {
  const { post } = await start(t);
  const none = { 'mcp-protocol-version': undefined, 'mcp-method': undefined, 'mcp-name': undefined };
  for (const v of SUPPORTED_PROTOCOL_VERSIONS) {
    const i = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: v, capabilities: {} } }, none);
    const sid = i.headers.get('mcp-session-id')!;
    assert.equal(i.json.result.protocolVersion, v);
    const r = await post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'web', arguments: { run: 'echo x' } } }, { ...none, 'mcp-session-id': sid, 'mcp-protocol-version': v });
    assert.match(r.json.result.content[0].text, /\|x$/);
    assert.equal(r.json.result.resultType, undefined);
  }
});
