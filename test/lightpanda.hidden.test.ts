// Hidden text: Lightpanda's getComputedStyle reports opacity 1, font-size 16px and no clip-path for rules from
// stylesheets, so the extractor reads those rules itself there (ExtractOptions.styleRules). The same page through
// Chrome and through Lightpanda must agree on what is hidden and what is screen-reader-only.
// Skipped when either browser is missing.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createChromeEngine, findBrowser } from '../src/engines/chrome/index.ts';
import { createLightpandaEngine } from '../src/engines/lightpanda/engine.ts';
import { findLightpanda } from '../src/engines/lightpanda/binary.ts';
import type { Engine } from '../src/types.ts';
import type { LNode } from '../src/tree.ts';
import { byId, makeCtx } from './chrome.helpers.ts';

const fallback = join(homedir(), '.cache', 'agentsurf-lightpanda', '1.0.7', 'lightpanda-x86_64-linux');
const LP = findLightpanda(process.env)?.path ?? (existsSync(fallback) ? fallback : undefined);
const skip = !LP ? 'lightpanda is not installed' : !findBrowser() ? 'no Chromium' : false;

const CSS = `
.op{opacity:0} .fs{font-size:0} .cp{clip-path:inset(50%)} .cr{position:absolute;clip:rect(0 0 0 0);width:1px;height:1px;overflow:hidden}
.dn{display:none} .vh{visibility:hidden} .shown{color:red} .op0half{opacity:.5}`;
const CASES: Record<string, string> = {
  v1: '<p id=v1>visible plain</p>',
  v2: '<p id=v2 class=shown>visible styled</p>',
  v3: '<p id=v3 class=op0half>half transparent</p>',
  h1: '<p id=h1 class=op>sheet opacity</p>',
  h2: '<p id=h2 class=fs>sheet font-size</p>',
  h3: '<p id=h3 style="opacity:0">inline opacity</p>',
  h4: '<p id=h4 class=dn>display none</p>',
  h5: '<p id=h5 class=vh>visibility hidden</p>',
  h6: '<p id=h6 style="font-size:0">inline font-size</p>',
  s1: '<p id=s1 class=cp>clip path</p>',
  s2: '<span id=s2 class=cr>clip rect</span>',
};

describe('hidden text parity: chrome vs lightpanda', { skip }, () => {
  let server: Server;
  let base = '';
  const engines: Engine[] = [];
  before(async () => {
    server = createServer((req, res) => {
      if (req.url === '/s.css') {
        res.writeHead(200, { 'content-type': 'text/css' });
        return res.end(CSS);
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><html><head><title>hidden</title><link rel=stylesheet href=/s.css><style>.inl{opacity:0}</style></head><body><main>${Object.values(CASES).join('')}<p id=h7 class=inl>style element opacity</p></main></body></html>`);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    for (const e of engines) await e.close();
    await new Promise<void>((r) => server.close(() => r()));
  });

  const states = async (e: Engine): Promise<Record<string, string>> => {
    const r = await e.open(makeCtx('h-' + e.tier), { url: base + '/' });
    const out: Record<string, string> = {};
    for (const id of [...Object.keys(CASES), 'h7']) {
      const n = byId(r.doc!.root, id) as (LNode & { h?: unknown; sr?: unknown }) | undefined;
      out[id] = !n ? 'absent' : n.h ? 'hidden' : n.sr ? 'sr' : 'visible';
    }
    return out;
  };

  it('both engines mark the same elements hidden and screen-reader-only', async () => {
    const chrome = createChromeEngine({ noSandbox: false });
    const lp = createLightpandaEngine({ bin: LP });
    engines.push(chrome, lp);
    const c = await states(chrome);
    const l = await states(lp);
    // what Chrome decides is the reference; absent (hidden subtrees dropped) and hidden count the same
    const norm = (s: Record<string, string>) => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v === 'absent' ? 'hidden' : v]));
    assert.deepEqual(norm(l), norm(c));
    for (const id of ['v1', 'v2', 'v3']) assert.equal(c[id], 'visible', `chrome: ${id}`);
    for (const id of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7']) assert.notEqual(norm(l)[id], 'visible', `lightpanda: ${id} must not read as visible`);
  });
});
