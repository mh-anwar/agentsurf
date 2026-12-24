// What a person sees and can press on a page, an agent sees and can press too, and a shortened list never looks complete.
// Each part stands for a public site where that was not so (docs/research/SEE-IT.md). Local pages only.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentsurf } from '../src/index.ts';

type Answer = string | ((q: IncomingMessage, s: ServerResponse) => void);
const pages: Record<string, Answer> = {};
const page = (title: string, body: string, bodyAttrs = '') => `<!doctype html><html lang=en><head><title>${title}</title></head><body ${bodyAttrs}>${body}</body></html>`;

let server: Server;
let base = '';
let home = '';
let rt: Awaited<ReturnType<typeof createAgentsurf>>;
let n = 0;

before(async () => {
  home = mkdtempSync(join(tmpdir(), 'aw-seeit-'));
  server = createServer((q, s) => {
    const a = pages[new URL(q.url!, 'http://x').pathname];
    if (typeof a === 'function') return a(q, s);
    s.writeHead(a ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(a ?? page('Not found', '<h1>Not found</h1>'));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  rt = await createAgentsurf({ store: 'memory:', atlas: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_HOME: home, AGENTSURF_NO_SANDBOX: '1' } });
});
after(async () => {
  await rt?.close();
  server?.close();
  rmSync(home, { recursive: true, force: true });
});

/** a session of its own on `path`, in Chrome unless told otherwise: what open() said, and the calls after it */
async function visit(path: string, engine = 'chrome') {
  const s = `s${n++}`;
  const go = (p: string, budget?: number) => rt.run(s, p, { interactive: true, budget });
  const first = await go(`${engine ? `engine('${engine}'); ` : ''}open('${base}${path}')`);
  return { first: first.text, go };
}

// ── 1. bandcamp ──
pages['/cookie-body'] = page('Search: lamp', '<div class=results><ul><li><a href="/a">Take The Lamp</a> artist, Los Angeles</li><li><a href="/b">Lamp Post</a> album</li></ul></div><div class="cookie-banner"><p>We use cookies to improve this site.</p><button>Accept all</button></div>', 'class="webkit enable-cookie-control has-menubar"');
pages['/cookie-wrap'] = page('Shop', '<div id=app class="app cookie-notice-open"><h1>Lamps</h1><p>Twelve lamps in stock today.</p></div>');

describe('a cookie class on the page itself', () => {
  for (const engine of ['', 'chrome']) {
    it(`does not hide the page (${engine || 'plain HTTP'})`, async () => {
      const a = await visit('/cookie-body', engine);
      assert.match(a.first, /Take The Lamp/, a.first);
      assert.match((await a.go("find('lamp post')")).text, /Lamp Post/);
      assert.match(a.first, /cookie banner hidden/);
      assert.doesNotMatch(a.first, /Accept all/, 'the banner itself stays out');
      assert.match((await visit('/cookie-wrap', engine)).first, /Twelve lamps in stock/);
    });
  }
});
