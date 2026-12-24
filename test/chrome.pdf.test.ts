// A PDF opened in Chrome: the file itself is read, from the one answer the page got. Nothing is asked for twice, so
// no request can be led past the guard, the session's routes or its proxy, and a link that works once still works.

import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser } from '../src/engines/chrome/index.ts';
import { defaultPolicy } from '../src/guard/index.ts';
import { createAgentsurf } from '../src/index.ts';
import type { RuntimeImpl } from '../src/runtime.ts';
import { samplePdf } from './fixtures/readers/make-pdf.ts';

describe('a PDF in Chrome', { skip: findBrowser() ? false : 'no Chromium' }, () => {
  let site: Server;
  let inner: Server;
  let rt: RuntimeImpl;
  let home = '';
  let base = '';
  let refused = '';
  /** requests for the PDF, and every request the refused address got */
  let asked = 0;
  let reached: string[] = [];
  let n = 0;

  before(async () => {
    home = mkdtempSync(join(tmpdir(), 'aw-pdf-'));
    inner = createServer((q, r) => {
      reached.push(`${q.method} ${q.url}`);
      r.writeHead(200, { 'content-type': 'application/pdf' }).end(samplePdf());
    }).listen(0, '127.0.0.2');
    await new Promise((r) => inner.once('listening', r));
    refused = `http://127.0.0.2:${(inner.address() as AddressInfo).port}`;
    site = createServer((q, r) => {
      if (q.url === '/favicon.ico') return r.writeHead(404).end();
      if (q.url === '/to-refused') return r.writeHead(302, { location: `${refused}/direct.pdf` }).end();
      asked++;
      // the file once; whoever asks again is sent to the address the guard refuses
      if (asked > 1) return r.writeHead(302, { location: `${refused}/secret.pdf` }).end();
      return r.writeHead(200, { 'content-type': 'application/pdf', 'cache-control': 'no-store' }).end(samplePdf());
    }).listen(0, '127.0.0.1');
    await new Promise((r) => site.once('listening', r));
    base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    // a guard that enforces: this one host may be opened or asked for anything, no other
    const policy = defaultPolicy('local');
    policy.allow = ['127.0.0.1'];
    rt = await createAgentsurf({ store: 'memory:', atlas: false, policy, env: { ...process.env, AGENTSURF_FILES: home, AGENTSURF_HOME: home, AGENTSURF_NO_SANDBOX: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0' } });
  });
  after(async () => {
    await rt?.close();
    site?.close();
    inner?.close();
    if (home) rmSync(home, { recursive: true, force: true });
  });
  beforeEach(() => {
    asked = 0;
    reached = [];
  });
  const open = (steps: string) => rt.run(`p${++n}`, `engine('chrome'); ${steps}`, { interactive: true });

  it('is read from the answer the page got: one request, and the refused address gets none', async () => {
    const r = await open(`open('${base}/once.pdf'); view()`);
    assert.deepEqual(reached, [], 'the refused address was asked');
    assert.equal(asked, 1);
    assert.match(r.text, /PDF, \d+ pages?/);
    assert.match(r.text, /^#+ /m);
  });

  it('is read from a HAR file too, recorded and replayed, without asking the site again', async () => {
    const id = `har${++n}`;
    const file = join(home, 'pdf.har');
    const rec = await rt.run(id, `engine('chrome'); route(har='${file}', update=1); open('${base}/once.pdf'); route(har='${file}', off=1); view()`, { interactive: true });
    assert.match(rec.text, /PDF, \d+ pages?/);
    const again = await rt.run(id, `route(har='${file}'); open('${base}/once.pdf'); view()`, { interactive: true });
    assert.match(again.text, /PDF, \d+ pages?/);
    assert.equal(asked, 1);
    assert.deepEqual(reached, []);
  });

  it('the guard does refuse that address when a page redirects there', async () => {
    const r = await open(`open('${base}/to-refused')`);
    assert.equal(r.ok, false, r.text);
    assert.deepEqual(reached, []);
  });
});
