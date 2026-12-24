// NavRequest.enough: a page is handed over once it is parsed when it holds what the caller asked for, and settled as usual when not.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createChromeEngine, type ChromeEngine } from '../src/engines/chrome/index.ts';
import { walk, type Doc } from '../src/tree.ts';
import { makeCtx } from './chrome.helpers.ts';

const says = (doc: Doc | undefined, t: string) => !!doc && [...walk(doc.root)].some((x) => x.x?.includes(t));

describe('a page that has enough once parsed', () => {
  let srv: Server;
  let base = '';
  let eng: ChromeEngine;
  let held: ServerResponse[] = [];
  before(async () => {
    srv = createServer((q, s) => {
      if (q.url === '/never.js') return void held.push(s); // keeps the load event back for as long as the test likes
      if (q.url === '/late.js') return void setTimeout(() => s.end("document.getElementById('o').textContent='late words'"), 300);
      s.setHeader('content-type', 'text/html');
      s.end(`<!doctype html><title>t</title><p>first words</p><p id=o></p><script async src="${q.url === '/held' ? '/never.js' : '/late.js'}"></script>`);
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    eng = createChromeEngine({});
  });
  after(async () => {
    await eng.close();
    for (const s of held) s.end();
    srv.close();
  });
  const ctx = (id: string) => makeCtx(id, { timeoutMs: 30_000 });

  it('is not waited for any longer', async () => {
    const l = await eng.open(ctx('a'), { url: base + '/held', enough: (d) => says(d, 'first words') });
    assert.ok(says(l.doc, 'first words'));
    assert.equal(l.events?.some((e) => /not settled/.test(e)) ?? false, false);
    assert.equal(held.length, 1, 'the script was still under way');
  });
  it('without what was asked for it is settled as ever', async () => {
    const l = await eng.open(ctx('b'), { url: base + '/late', enough: (d) => says(d, 'late words') });
    assert.ok(says(l.doc, 'late words'));
  });
  it('a request given up ends', async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 400);
    await assert.rejects(eng.open({ ...ctx('c'), signal: stop.signal }, { url: base + '/held', enough: () => false }), /cancelled/);
  });
});
