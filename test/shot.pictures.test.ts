// A screenshot shows the page's pictures although the browser does not download them for text work: real pixel colours
// from a page on "another site" (a made-up name mapped to this server, so nothing about it is local), and on localhost.

import { after, before, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import dns from 'node:dns';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { createChromeEngine } from '../src/engines/chrome/index.ts';
import { fontNote, localHost, waitForFonts } from '../src/engines/pictures.ts';
import { createAgentsurf } from '../src/index.ts';
import { parseProgram } from '../src/dsl.ts';
import { browserNeed } from '../src/navigation.ts';
import { wantsFonts, wantsPictures } from '../src/pictures/wanted.ts';
import type { RunResult } from '../src/types.ts';

type Rgb = [number, number, number];
const RED: Rgb = [220, 0, 0];
const GREEN: Rgb = [0, 160, 0];
const BLUE: Rgb = [0, 0, 220];
const PURPLE: Rgb = [140, 0, 200];
const ORANGE: Rgb = [250, 140, 0];
const WHITE: Rgb = [255, 255, 255];

/** a picture of one colour */
function png(w: number, h: number, c: Rgb): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.alloc(w * 3 + 1);
  for (let i = 0; i < w; i++) row.set(c, 1 + i * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(new Array<Buffer>(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}

const FILES: Record<string, [string, Buffer]> = {
  // A one-glyph test font. An I fills the entire advance, 100 by 80 pixels at 100px.
  '/square.woff2': ['font/woff2', readFileSync(new URL('./fixtures/square.woff2', import.meta.url))],
  '/assets/fonts.css': ['text/css', Buffer.from('@font-face{font-family:square;src:url(../square.woff2) format("woff2")}#box{width:70px;font:100px/1 square,monospace}')],
  '/red.png': ['image/png', png(300, 200, RED)],
  '/green.webp': ['image/webp', Buffer.from('UklGRiQAAABXRUJQVlA4TBcAAAAvK8ExAAdQ0Ij+BwAU6f9/iuh/6v/XAAA=', 'base64')],
  '/blue.svg': ['image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="rgb(0,0,220)"/></svg>')],
  '/purple.png': ['image/png', png(300, 200, PURPLE)],
  '/orange.png': ['image/png', png(300, 200, ORANGE)],
  '/small.png': ['image/png', png(100, 50, RED)],
  '/big.png': ['image/png', png(300, 200, GREEN)],
};

const page = (body: string, head = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Pictures</title><style>body{margin:0}img{display:block}</style>${head}</head><body>${body}</body></html>`;
const SITE: Record<string, string> = {
  '/font': page('I', '<style>@font-face{font-family:square;src:url(/square.woff2)}body{font:100px/1 square,monospace;color:rgb(220,0,0)}</style>'),
  '/font-box': page('<div id="box">I</div>', '<link rel="stylesheet" href="/assets/fonts.css">'),
  '/font-list': page('I', '<style>@font-face{font-family:square;src:local(nosuchfont),url(/square.woff2)}body{font:100px/1 square,monospace;color:rgb(220,0,0)}</style>'),
  '/font-read': page('<span id="glyph">I</span><img src="/red.png">', '<style>@font-face{font-family:square;src:url(/square.woff2)}body{font:100px/1 square,monospace}</style>'),
  '/font-late': page('<div id="box">I</div>', '<style>@font-face{font-family:square;src:url(/delayed.woff2);font-display:swap}#box{width:70px;overflow:hidden;font:100px/1 monospace}@media(max-width:600px){#box{font-family:square,monospace}}</style>'),
  '/font-image': page(`I<img src="/red.png" onload="if(this.naturalWidth>24)document.body.style.fontFamily='square'">`, '<style>@font-face{font-family:square;src:url(/delayed.woff2);font-display:swap}body{font:100px/1 monospace;color:rgb(220,0,0)}</style>'),
  '/font-broken': page('I', '<style>@font-face{font-family:broken;src:url(/missing.woff2)}body{font-family:broken}</style>'),
  '/plain': page('<img src="/red.png" alt="r"><img src="/green.webp" alt="g"><img src="/blue.svg" alt="b">'),
  '/css': page('<div class="bg" style="width:300px;height:200px"></div><div class="before"></div><div style="width:300px;height:200px;background:url(/blue.svg#x)"></div>', '<style>.bg{background-image:url(/purple.png)}.before::before{content:"";display:block;width:300px;height:200px;background:url("/orange.png")}</style>'),
  '/srcset': page('<img srcset="/small.png 100w, /big.png 300w" sizes="300px" alt="s"><picture><source type="image/webp" srcset="/green.webp"><img src="/red.png" alt="p"></picture>'),
  '/lazy': page('<div style="height:100px"></div><img src="/red.png" loading="lazy" width="300" height="200" alt="in view"><div style="height:4000px"></div><img src="/purple.png" loading="lazy" width="300" height="200" alt="far down">'),
  '/canvas': page('<canvas id="c" width="300" height="200"></canvas><p id="s">drawing</p><script>const i=new Image();i.onload=()=>{document.getElementById("c").getContext("2d").drawImage(i,0,0);document.getElementById("s").textContent="drawn "+i.naturalWidth};i.src="/red.png"</script>'),
  '/missing': page('<img src="/red.png" alt="r"><img src="/gone1.png" alt="x" width="50" height="50"><img src="/gone2.png" alt="y" width="50" height="50"><div style="width:50px;height:50px;background:url(/gone3.png)"></div><img src="/t.gif" width="1" height="1" alt="">'),
  '/slow': page('<img src="/never.png" alt="n" width="300" height="200">'),
  '/shadow': page('<div id="h"></div><script>document.getElementById("h").attachShadow({mode:"open"}).innerHTML="<style>div{width:300px;height:200px;background:url(/orange.png)}img{display:block}</style><img src=/red.png><div></div>"</script>'),
  '/frame': page('<iframe src="http://frames.example/plain" width="400" height="500" style="border:0;display:block"></iframe>'),
  '/text': page('<p>words</p>'),
  '/long': page('<img src="/red.png" alt="top"><div style="height:7000px"></div><img src="/purple.png" loading="lazy" alt="far"><div style="height:30000px"></div>'),
};

let server: Server;
let rt: Awaited<ReturnType<typeof createAgentsurf>>;
let dir = '';
let port = 0;
const asked = new Map<string, number>();
/** the site as the browser sees it: not on this machine */
const far = (path: string) => `http://pics.example${path}`;
const near = (path: string) => `http://127.0.0.1:${port}${path}`;
const run = (sid: string, program: string): Promise<RunResult> => rt.run(sid, program, { interactive: true, value: true });
/** opened by a call that only reads: its pictures are blocked */
const text = async (sid: string, path: string) => {
  const r = await run(sid, `engine('chrome'); open('${far(path)}')`);
  assert.ok(r.ok, r.text);
};

/** The colours of a picture at some points, decoded by the browser. */
async function colours(im: { mime: string; data: string }, points: [number, number][]): Promise<Rgb[]> {
  const r = await run('decode', `open('${near('/text')}'); js("const b=await createImageBitmap(new Blob([Uint8Array.from(atob('${im.data}'),c=>c.charCodeAt(0))]));const c=new OffscreenCanvas(b.width,b.height).getContext('2d');c.drawImage(b,0,0);return ${JSON.stringify(points)}.map(p=>[...c.getImageData(p[0],p[1],1,1).data].slice(0,3))")`);
  assert.ok(r.ok, r.text.slice(0, 500));
  return JSON.parse(r.value!);
}
function same(got: Rgb, want: Rgb, what: string): void {
  assert.ok(got.every((v, i) => Math.abs(v - want[i]) <= 12), `${what}: rgb(${got}) is not rgb(${want})`);
}
/** `points` are page pixels of a 1280 px wide viewport; the picture in the answer is 1024 wide */
async function shows(r: RunResult, want: [number, number, Rgb][], what: string): Promise<void> {
  assert.ok(r.ok, r.text);
  const got = await colours(r.images!.at(-1)!, want.map(([x, y]) => [Math.round(x * 0.8), Math.round(y * 0.8)]));
  want.forEach(([x, y, c], i) => same(got[i], c, `${what} at ${x},${y}`));
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'aw-shotpics-'));
  server = createServer((q, s) => {
    const path = (q.url ?? '/').split('?')[0];
    asked.set(path, (asked.get(path) ?? 0) + 1);
    if (path === '/never.png') return;
    if (path === '/delayed.woff2') {
      setTimeout(() => s.writeHead(200, { 'content-type': 'font/woff2' }).end(FILES['/square.woff2'][1]), 900);
      return;
    }
    const f = FILES[path];
    if (f) return void s.writeHead(200, { 'content-type': f[0], 'cache-control': 'max-age=60' }).end(f[1]);
    const html = SITE[path];
    s.writeHead(html ? 200 : 404, { 'content-type': 'text/html' }).end(html ?? 'no');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
  const env = { AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_DOWNLOADS: dir, AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0' };
  rt = await createAgentsurf({ store: 'memory:', ghost: false, env });
  await rt.deps.engines.chrome!.close?.();
  rt.deps.engines.chrome = createChromeEngine({ downloadDir: dir, args: [`--host-resolver-rules=MAP *.example 127.0.0.1:${port}`] });
});

after(async () => {
  await rt?.close();
  server?.closeAllConnections();
  server?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('which pages load their pictures from the start', () => {
  it('this machine and private addresses, by name, number or lookup', async () => {
    for (const h of ['localhost', 'app.localhost', '127.0.0.1', '10.1.2.3', '192.168.1.5', '172.16.0.9', '100.116.1.1', '::1', 'nas.local', 'intranet']) assert.equal(await localHost(h), true, h);
    for (const h of ['93.184.216.34', 'no-such-name.invalid', '']) assert.equal(await localHost(h), false, h);
    assert.equal(localHost('example.com', false), false, 'behind a proxy no name is looked up');
  });

  it('routes explicit font measurements to a real browser independently of image downloads', () => {
    for (const p of ["peek('document.fonts.status')", "js('ctx.measureText(s)')", "js('document.body.getBoundingClientRect()')"]) {
      const steps = parseProgram(p);
      assert.equal(browserNeed(steps, 0), 'layout', p);
      assert.equal(wantsFonts(steps), true, p);
      assert.equal(wantsPictures(steps), false, p);
    }
    assert.equal(wantsFonts(parseProgram("js('document.title')")), false);
  });

  it('limits the font wait, and reports an unfinished load separately from an error', async () => {
    const document = { fonts: { status: 'loading', ready: new Promise(() => {}) } };
    const state = await waitForFonts({ document }, 1);
    assert.match(fontNote(state, false)!, /still loading/);
  });

  it('programs that take a picture, check layout or read a picture', () => {
    for (const p of ["open('a.b'); shot()", "open('a.b'); expect(overflow=0)", "js('document.images[0].naturalWidth')", 'overflow()']) assert.equal(wantsPictures(parseProgram(p)), true, p);
    for (const p of ["open('a.b'); find('x')", "js('document.body.scrollHeight')", "expect('ok')"]) assert.equal(wantsPictures(parseProgram(p)), false, p);
  });
});

describe('pictures in a screenshot', { concurrency: false }, () => {
  it('loads web fonts for local pages and visual programs, keeping remote text reads light', async () => {
    asked.clear();
    await text('font-text', '/font');
    assert.equal(asked.get('/square.woff2'), undefined);
    const retry = await run('font-text', 'shot()');
    assert.equal(asked.get('/font'), 1, 'the document was not reloaded');
    assert.equal(asked.get('/square.woff2'), 1);
    assert.doesNotMatch(retry.text, /web fonts were skipped/);
    await shows(retry, [[90, 40, RED]], 'font restored without reload');
    const local = await run('font-local', `engine('chrome'); open('${near('/font')}')`);
    assert.ok(local.ok, local.text);
    await shows(await run('font-local', 'shot()'), [[90, 40, RED]], 'local font');
    await shows(await run('font-far', `engine('chrome'); open('${far('/font')}'); shot()`), [[90, 40, RED]], 'remote font');
  });

  it('measures overflow with the restored font and preserves the live document', async () => {
    asked.clear();
    await text('font-box', '/font-box');
    await run('font-box', `js('document.title="Unsaved"')`);
    assert.equal(asked.get('/square.woff2'), undefined);
    const measured = await run('font-box', "expect(css='#box', overflow_px=1, timeout=0)");
    assert.equal(measured.ok, false, measured.text);
    assert.match(measured.text, /overflows horizontally by 30px/);
    assert.equal(asked.get('/square.woff2'), 1);
    assert.equal(asked.get('/font-box'), 1);
    const same = await run('font-box', "expect(title='Unsaved'); shot()");
    assert.ok(same.ok, same.text);
    assert.doesNotMatch(same.text, /web fonts were skipped/);
    assert.equal(asked.get('/square.woff2'), 1);
  });

  it('reads a font source list from the start when the program inspects the font set', async () => {
    asked.clear();
    const r = await run('font-api', `engine('chrome'); open('${far('/font-list')}'); js('[...document.fonts][0].status')`);
    assert.equal(r.value, 'loaded', r.text);
    assert.equal(asked.get('/font-list'), 1);
    assert.equal(asked.get('/square.woff2'), 1);
  });

  it('restores skipped fonts for geometry reads without downloading images or reloading', async () => {
    asked.clear();
    await text('font-read', '/font-read');
    assert.equal(asked.get('/square.woff2'), undefined);
    const r = await run('font-read', `peek('document.getElementById("glyph").getBoundingClientRect().width')`);
    assert.match(r.text, /(?:^|\n)100$/, r.text);
    assert.equal(asked.get('/font-read'), 1);
    assert.equal(asked.get('/square.woff2'), 1);
    assert.equal(asked.get('/red.png'), undefined);
    await shows(await run('font-read', 'shot()'), [[150, 150, RED]], 'pictures after a font read');
    assert.equal(asked.get('/square.woff2'), 1);
  });

  it('waits for a new web font after a viewport change before measuring overflow', async () => {
    asked.clear();
    const r = await run('font-late', `engine('chrome'); open('${far('/font-late')}'); overflow(widths='400', clipped=1)`);
    assert.ok(r.ok, r.text);
    assert.match(r.text, /needs 100 px, box is 70 px/);
    assert.equal(asked.get('/delayed.woff2'), 1);
  });

  it('captures a font activated by a restored image within the original deadline', async () => {
    asked.clear();
    await text('font-image', '/font-image');
    assert.equal(asked.get('/delayed.woff2'), undefined);
    await shows(await run('font-image', 'shot()'), [[90, 40, RED]], 'image-triggered font');
    assert.equal(asked.get('/delayed.woff2'), 1);
  });

  it('warns when the page itself cannot load a font', async () => {
    const r = await run('font-broken', `engine('chrome'); open('${far('/font-broken')}'); shot()`);
    assert.ok(r.ok, r.text);
    assert.match(r.text, /web font failed to load/);
    assert.doesNotMatch(r.text, /web fonts were skipped/);
  });

  it('keeps the warning for a font source list that cannot be retried individually', async () => {
    asked.clear();
    await text('font-list', '/font-list');
    const fallback = await run('font-list', 'shot()');
    assert.ok(fallback.ok, fallback.text);
    assert.match(fallback.text, /web fonts were skipped/);
    assert.equal(asked.get('/square.woff2'), undefined);
    const retry = await run('font-list', 'reload(); shot()');
    assert.doesNotMatch(retry.text, /web fonts were skipped/);
    await shows(retry, [[90, 40, RED]], 'font list after reload');
  });

  it('PNG, WebP and SVG of a page opened for its text', async () => {
    asked.clear();
    await text('plain', '/plain');
    assert.equal(asked.get('/red.png'), undefined, 'reading a page fetches no picture');
    const r = await run('plain', 'shot()');
    await shows(r, [[150, 100, RED], [150, 300, GREEN], [150, 500, BLUE], [600, 100, WHITE]], 'plain');
    assert.doesNotMatch(r.text, /missing/);
    assert.equal(asked.get('/red.png'), 1);
  });

  it('CSS backgrounds, also of ::before, and the page is left as it was', async () => {
    await text('css', '/css');
    await shows(await run('css', 'shot()'), [[150, 100, PURPLE], [150, 300, ORANGE], [150, 500, BLUE]], 'css');
    const r = await run('css', "js('document.querySelectorAll(\"[data-aw-pic]\").length+\" \"+document.adoptedStyleSheets.length')");
    assert.equal(r.value, '0 0');
    await shows(await run('css', 'shot()'), [[150, 100, PURPLE], [150, 300, ORANGE]], 'a second time');
  });

  it('srcset and <picture> choose the file they would have', async () => {
    await text('srcset', '/srcset');
    await shows(await run('srcset', 'shot()'), [[150, 100, GREEN], [150, 300, GREEN]], 'srcset');
  });

  it('a lazy picture in view, and one far down only for the whole page', async () => {
    asked.clear();
    await text('lazy', '/lazy');
    await shows(await run('lazy', 'shot()'), [[150, 200, RED]], 'lazy');
    assert.equal(asked.get('/purple.png'), undefined);
    const r = await run('lazy', 'shot(full=1)');
    await shows(r, [[150, 200, RED], [150, 4400, PURPLE]], 'lazy full');
    assert.equal((await run('lazy', "js('document.images[1].getAttribute(\"loading\")')")).value, 'lazy');
  });

  it('shadow roots and a frame of another site', async () => {
    await text('shadow', '/shadow');
    await shows(await run('shadow', 'shot()'), [[150, 100, RED], [150, 300, ORANGE]], 'shadow');
    await text('frame', '/frame');
    await shows(await run('frame', 'shot()'), [[150, 100, RED], [150, 300, GREEN]], 'frame');
  });

  it('says that a canvas was drawn without them, and gets it right in one call', async () => {
    await text('canvas', '/canvas');
    const r = await run('canvas', 'shot()');
    assert.match(r.text, /note: pictures were blocked when this page drew its canvas.*reload\(\); shot\(\)/);
    const again = await run('canvas', 'reload(); shot()');
    assert.doesNotMatch(again.text, /canvas, so/);
    await shows(again, [[150, 100, RED]], 'canvas after reload');
    await shows(await run('canvas2', `engine('chrome'); open('${far('/canvas')}'); shot()`), [[150, 100, RED]], 'canvas in one call');
  });

  it('the visible part and the first 8000 px of a very long page, which stays where it was', async () => {
    await text('long', '/long');
    await shows(await run('long', 'shot()'), [[150, 100, RED]], 'long');
    await run('long', "js('scrollTo(0,500)')");
    await shows(await run('long', 'shot(full=1)'), [[150, 100, RED], [150, 7300, PURPLE], [150, 7900, WHITE]], 'long full');
    assert.equal((await run('long', "js('[innerWidth,innerHeight,scrollY].join()')")).value, '1280,800,500');
  });

  it('counts what is still missing, not the counting pixel', async () => {
    await text('missing', '/missing');
    const r = await run('missing', 'shot()');
    assert.match(r.text, /note: 3 pictures are missing from this screenshot \(gone1\.png, gone2\.png, …\)/);
    const one = await run('missing2', `engine('chrome'); open('${far('/missing')}'); shot()`);
    assert.match(one.text, /note: 3 pictures are missing from this screenshot/);
  });

  it('does not wait for a picture that never comes', async () => {
    await text('slow', '/slow');
    const t0 = Date.now();
    const r = await run('slow', 'shot()');
    assert.ok(r.ok, r.text);
    assert.match(r.text, /note: 1 picture is missing from this screenshot \(never\.png\)/);
    assert.ok(Date.now() - t0 < 20_000);
  });
});

describe('js() and pictures', { concurrency: false }, () => {
  it('reading a picture gets the real one', async () => {
    await text('js1', '/plain');
    assert.equal((await run('js1', "js('document.images[0].naturalWidth')")).value, '300');
  });

  it('also when it is not yet known whether the site is on this machine: its name takes a while to look up', async () => {
    const look = mock.method(dns.promises, 'lookup', async () => {
      await new Promise((r) => setTimeout(r, 3500)); // the page is handed over after 3 s
      throw new Error('no such name');
    });
    try {
      await run('js4', "engine('chrome'); open('http://slow.example/plain')");
      const r = await run('js4', "js('document.images[0].naturalWidth')");
      assert.equal(r.value, '300', r.text);
      assert.ok(look.mock.callCount() > 0, 'the name was looked up');
    } finally {
      look.mock.restore();
    }
  });

  it('measuring one is told about the size of the blank one', async () => {
    await text('js2', '/plain');
    const r = await run('js2', "js('document.images[0].getBoundingClientRect().width')");
    assert.equal(r.value, '24');
    assert.match(r.text, /note: 3 pictures on this page are not loaded and measure 24x24; shot\(\) loads/);
    await run('js2', 'shot()');
    const now = await run('js2', "js('document.images[0].getBoundingClientRect().width')");
    assert.equal(now.value, '300');
    assert.doesNotMatch(now.text, /not loaded/);
  });

  it('a local page has them from the start', async () => {
    const r = await run('js3', `engine('chrome'); open('${near('/canvas')}'); wait('drawn')`);
    assert.match(r.text, /drawn 300/);
    assert.equal((await run('js3', "js('[...document.querySelector(\"canvas\").getContext(\"2d\").getImageData(150,100,1,1).data].join()')")).value, '220,0,0,255');
  });
});

describe('pictures fetched for a screenshot pass the address check', () => {
  it('a refused address gets no request: not from an <img>, a background or a redirect', async () => {
    const got: string[] = [];
    const inner = createServer((q, s) => {
      got.push(q.url ?? '');
      s.writeHead(200, { 'content-type': 'image/png' }).end(png(50, 50, RED));
    });
    await new Promise<void>((r) => inner.listen(0, '127.0.0.1', r));
    const at = (inner.address() as AddressInfo).port;
    const site = createServer((q, s) => {
      if (q.url === '/hop.png') return void s.writeHead(302, { location: `http://secret.example:${at}/hop.png` }).end();
      if (q.url === '/ok.png') return void s.writeHead(200, { 'content-type': 'image/png' }).end(png(50, 50, GREEN));
      s.writeHead(200, { 'content-type': 'text/html' }).end(page(`<img src="/ok.png" alt="ok"><img src="http://secret.example:${at}/img.png" alt="a" width="50" height="50"><img src="/hop.png" alt="b" width="50" height="50"><div style="width:50px;height:50px;background:url(http://secret.example:${at}/bg.png)"></div>`));
    });
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
    const open = `http://site.example:${(site.address() as AddressInfo).port}/`;
    const go = async (deny: string) => {
      const env = { AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_DENY: deny, AGENTSURF_DOWNLOADS: dir, AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0' };
      const strict = await createAgentsurf({ store: 'memory:', ghost: false, env });
      await strict.deps.engines.chrome!.close?.();
      strict.deps.engines.chrome = createChromeEngine({ downloadDir: dir, args: ['--host-resolver-rules=MAP *.example 127.0.0.1'] });
      try {
        const first = await strict.run('g', `engine('chrome'); open('${open}')`, { interactive: true });
        assert.ok(first.ok, first.text);
        return await strict.run('g', 'shot()', { interactive: true });
      } finally {
        await strict.close();
      }
    };
    try {
      const refused = await go('secret.example');
      assert.ok(refused.ok, refused.text);
      assert.deepEqual(got, []);
      assert.match(refused.text, /missing from this screenshot/);
      // the same page without the rule does ask for all three: the test can tell
      await go('other.example');
      assert.deepEqual([...new Set(got)].sort(), ['/bg.png', '/hop.png', '/img.png']);
    } finally {
      for (const s of [inner, site]) {
        s.closeAllConnections();
        s.close();
      }
    }
  });
});
