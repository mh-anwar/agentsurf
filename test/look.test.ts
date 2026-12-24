// look(): one step that opens a page, takes a picture per width, and says what is wrong with it. The page here has one
// fault of each kind planted, next to things that only look like faults.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentsurf } from '../src/index.ts';
import { pictureInfo } from '../src/pictures/files.ts';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><rect width="200" height="80" fill="#2a7"/></svg>';
const page = (body: string, css = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Shop</title><link rel="icon" href="data:,"><style>body{margin:0;font:16px sans-serif}main{padding:16px}button{padding:8px 16px}${css}</style></head><body>${body}</body></html>`;
const SITE: Record<string, string> = {
  '/faults': page(
    `<header><a href="/ok">Home</a></header><main><h1>Shop</h1><img src="/logo.svg" alt="Logo"><img src="/gone.png" alt="Hero" width="120" height="60">
<div class="price">A price table that needs room</div>
<div class="spot"><button>Buy now</button><div class="promo">Winter sale</div></div>
<div class="crop"><button class="send">Send the order</button></div>
<p style="height:900px">Long text</p><button>Below the fold</button>
<label class="box"><input type="checkbox"><span></span> Styled checkbox</label>
<div class="line">A long line that ends in <a href="/ok">a link that does not fit</a></div>
<div class="track"><a href="/ok">Slide 1</a><a href="/ok">Slide 2</a></div></main><script>console.error('cart total is NaN')</script>`,
    `header{position:sticky;top:0;background:#eee;padding:8px}.price{width:600px;background:#fdd}.spot{position:relative;margin:16px 0}.promo{position:absolute;inset:0;background:#ffd}
.crop{width:60px;overflow:hidden}.send{width:150px}.box input{position:absolute;opacity:0}.line{width:260px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.track{width:200px;overflow:hidden;white-space:nowrap}.track a{display:inline-block;width:200px}`,
  ),
  '/ok': page('<main><h1>Fine</h1><img src="/logo.svg" alt="Logo"><button>Go</button></main>'),
  '/modal': page('<main><h1>Shop</h1><button>One</button><button>Two</button><button>Three</button><button>Four</button></main><div class="veil"><div class="dialog">Cookies? <button>Accept</button></div></div>', '.veil{position:fixed;inset:0;background:#0008}.dialog{background:#fff;margin:200px auto;width:200px;padding:20px}'),
};

let server: Server;
let base = '';
let dir = '';
let rt: Awaited<ReturnType<typeof createAgentsurf>>;

before(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'aw-look-')));
  server = createServer((q, s) => {
    if (q.url === '/logo.svg') return void s.writeHead(200, { 'content-type': 'image/svg+xml' }).end(SVG);
    const html = SITE[q.url!];
    s.writeHead(html ? 200 : 404, { 'content-type': 'text/html' }).end(html ?? 'no');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  rt = await createAgentsurf({ store: 'memory:', ghost: false, env: { AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_DOWNLOADS: dir, AGENTSURF_NO_SANDBOX: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0' } });
});

after(async () => {
  await rt?.close();
  server?.close();
  rmSync(dir, { recursive: true, force: true });
});

const run = (sid: string, program: string, files?: 'only') => rt.run(sid, program, { interactive: true, value: true, files });

describe('look()', { concurrency: false }, () => {
  it('names each planted fault once per width, and nothing else, in under 20 lines', async () => {
    const r = await run('f', `look('${base}/faults', widths='390,1280')`);
    assert.ok(r.ok, r.text);
    const lines = r.text.split('\n');
    assert.ok(lines.length <= 20, r.text);
    const split = r.text.search(/^1280 px: /m);
    const [phone, laptop] = [r.text.slice(0, split), r.text.slice(split)];
    assert.match(phone, /390 px: \S+\.jpg \(390x800\)/);
    assert.match(phone, /the page scrolls sideways: \d+ px of content in a 390 px viewport/);
    assert.match(phone, /overflows by \d+ px: <div\.price>/);
    assert.doesNotMatch(laptop, /sideways|overflows/);
    for (const part of [phone, laptop]) {
      assert.match(part, /covered: <button>\[Buy now\]\d+ by <div\.promo> "Winter sale"/);
      assert.match(part, /cut off: <button\.send>\[Send the order\]\d+ shows 60 px of 150 px/);
      assert.equal(part.match(/covered:|cut off:/g)!.length, 2, part);
    }
    assert.match(laptop, /console: 1 error\n {2}error: cart total is NaN\nrequests: 1 failed\n {2}GET 404 \/gone\.png/);
    assert.match(r.text, /note: 1 picture is missing from this screenshot \(gone\.png\)/);
    for (const m of r.text.matchAll(/^\d+ px: (\S+) \((\d+)x(\d+)\)$/gm)) {
      assert.ok(existsSync(m[1]) && m[1].startsWith(dir), m[1]);
      assert.deepEqual(pictureInfo(readFileSync(m[1])), { type: 'image/jpeg', w: Number(m[2]), h: Number(m[3]) });
    }
    assert.equal(r.images?.length, 2);
  });

  it('leaves the page as it was: viewport, scroll position, DOM', async () => {
    const state = "js('return [innerWidth, scrollX, scrollY, document.documentElement.outerHTML.length].join()')";
    await run('s', `open('${base}/faults'); engine('chrome'); js('scrollTo(0,300)')`);
    const was = (await run('s', state)).value;
    const r = await run('s', 'look()');
    assert.ok(r.ok, r.text);
    assert.equal((await run('s', state)).value, was);
    assert.match(was!, /^1280,0,300,/);
  });

  it('a page without faults is five short lines', async () => {
    const r = await run('ok', `look('${base}/ok')`);
    const lines = r.text.split('\n');
    assert.equal(lines.length, 7, r.text);
    assert.match(r.text, /^Shop — .*\/ok\n390 px: .*\n {2}nothing overflows, no control is covered or cut off\n1280 px: .*\n {2}nothing overflows.*\nconsole: no errors\nrequests: none failed$/);
  });

  it('one line for everything a dialog covers', async () => {
    const r = await run('m', `look('${base}/modal', widths='800')`);
    assert.match(r.text, /covered: <button>\[One\]\d+, <button>\[Two\]\d+, <button>\[Three\]\d+ and 1 more by <div\.veil>/);
    assert.doesNotMatch(r.text, /covered: .*Accept\]/);
  });

  it('returns only the pictures worth their tokens; over the shell only the files', async () => {
    const r = await run('w', `look('${base}/ok', widths='390,768,1280')`);
    assert.equal(r.images?.length, 2);
    assert.match(r.text, /note: the pictures at 390 and 768 px are attached; the others are only in their files/);
    const sh = await run('w', `look('${base}/ok', widths='390', full=1)`, 'only');
    assert.equal(sh.images, undefined);
    assert.match(sh.text, /390 px: \S+\.jpg/);
  });

  it('takes an address, not words', async () => {
    const r = await run('ok', "look('the price list')");
    assert.match(r.text, /look takes an address/);
  });
});
