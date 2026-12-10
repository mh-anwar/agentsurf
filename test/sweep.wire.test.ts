// Sweep of the wire (HTTP) engine: redirects, credentials, retries and the shared cache.

import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { createWireEngine, type WireEngine } from '../src/net/http.ts';
import { makeCtx, memStore } from './fixtures/net/helpers.ts';

let srv: http.Server;
let base = '';
let eng: WireEngine;
const seen: { path: string; headers: http.IncomingHttpHeaders }[] = [];
let items = ['a'];
let limited = 0;

before(async () => {
  srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const path = req.url ?? '/';
      seen.push({ path, headers: req.headers });
      // raw UTF-8 bytes in Location, as many servers send them (Node writes a header string as latin-1 bytes)
      if (path === '/utf8-redirect') {
        res.writeHead(302, { location: Buffer.from('/café', 'utf8').toString('latin1') });
        return res.end();
      }
      if (path === '/items' && req.method === 'POST') {
        items.push(body);
        res.writeHead(201, { 'content-type': 'application/json' });
        return res.end('{"ok":true}');
      }
      if (path === '/add' && req.method === 'POST') {
        items.push(body);
        res.writeHead(303, { location: '/items' });
        return res.end();
      }
      if (path === '/items') {
        // no cache headers: the shared cache keeps it for its heuristic lifetime
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(items));
      }
      if (path === '/etag') {
        if (req.headers['if-none-match'] === '"v1"') { res.writeHead(304, { etag: '"v1"' }); return res.end(); }
        res.writeHead(200, { 'content-type': 'text/html', etag: '"v1"', 'cache-control': 'no-cache' });
        return res.end('<title>E</title><p>same</p>');
      }
      if (path === '/limited' && limited++ === 0) {
        res.writeHead(429, { 'retry-after': '0', 'set-cookie': 'chal=1; Path=/' });
        return res.end('slow down');
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ path, auth: req.headers.authorization ?? null, cookie: req.headers.cookie ?? null }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  eng = createWireEngine({ cache: memStore(), polite: false });
});
after(async () => {
  await eng.close();
  await new Promise<void>((r) => srv.close(() => r()));
});

describe('redirects', () => {
  test('a Location with raw UTF-8 bytes is read as UTF-8, as browsers do', async () => {
    const r = await eng.open(makeCtx(), { url: base + '/utf8-redirect' });
    assert.equal(r.url, base + '/caf%C3%A9');
    assert.equal(seen.at(-1)!.path, '/caf%C3%A9');
  });
});

describe('credentials', () => {
  test('a stray % in URL userinfo is sent literally, not a "URI malformed" failure', async () => {
    const r = await eng.open(makeCtx(), { url: `http://u:100%@127.0.0.1:${new URL(base).port}/echo` });
    assert.equal(JSON.parse(r.body!.text!).auth, 'Basic ' + Buffer.from('u:100%').toString('base64'));
  });
});

describe('Retry-After', () => {
  test('the retry after a 429 keeps the Cookie header the request supplied', async () => {
    limited = 0;
    const r = await eng.open(makeCtx(), { url: base + '/limited', headers: { cookie: 'mine=1' } });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body!.text!).cookie, 'chal=1; mine=1');
  });
});

describe('shared cache invalidation (RFC 9111 §4.4)', () => {
  test('a successful POST drops the stored response for its URL', async () => {
    items = ['a'];
    const ctx = makeCtx();
    assert.deepEqual(JSON.parse((await eng.open(ctx, { url: base + '/items', read: true })).body!.text!), ['a']);
    const hit = await eng.open(ctx, { url: base + '/items', read: true });
    assert.equal(hit.cached, true, 'the second read is served from the cache');
    await eng.open(ctx, { url: base + '/items', method: 'POST', body: 'b', contentType: 'text/plain' });
    const after = await eng.open(ctx, { url: base + '/items', read: true });
    assert.deepEqual(JSON.parse(after.body!.text!), ['a', 'b']);
  });

  test('a POST that redirects drops the stored response for the same-origin Location too', async () => {
    items = ['a'];
    const ctx = makeCtx();
    await eng.open(ctx, { url: base + '/items', read: true });
    assert.equal((await eng.open(ctx, { url: base + '/items', read: true })).cached, true);
    await eng.open(ctx, { url: base + '/add', method: 'POST', body: 'c', contentType: 'text/plain' });
    const after = await eng.open(ctx, { url: base + '/items', read: true });
    assert.deepEqual(JSON.parse(after.body!.text!), ['a', 'c']);
  });
});

describe('notes', () => {
  test('a revalidated page says 304 once: the runtime already adds "from shared cache"', async () => {
    const ctx = makeCtx();
    await eng.open(ctx, { url: base + '/etag' });
    const r = await eng.open(ctx, { url: base + '/etag' });
    assert.equal(r.cached, true);
    assert.deepEqual(r.events, ['304 Not Modified']);
  });
});
