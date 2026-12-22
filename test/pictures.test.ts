// images() and download(): the largest file a page names for each picture, on every engine, and saving files past
// hostile names, redirects, error pages and what is already there. A gallery, a "CDN" on another port, one refused host.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { createAgentsurf } from '../src/index.ts';
import { downloadName } from '../src/engines/chrome/page.ts';
import { pictureInfo, safeName } from '../src/pictures/files.ts';
import { largestListed, parseSrcset, pickPictures, sizeInUrl } from '../src/pictures/pick.ts';

function png(w: number, h: number, seed = 0): Buffer {
  const head = Buffer.alloc(33);
  head.write('\x89PNG\r\n\x1a\n', 'latin1');
  head.writeUInt32BE(13, 8);
  head.write('IHDR', 12);
  head.writeUInt32BE(w, 16);
  head.writeUInt32BE(h, 20);
  return Buffer.concat([head, deflateSync(Buffer.alloc(300, seed))]);
}
const jpeg = (w: number, h: number) => {
  // an EXIF block with bytes that look like markers comes first
  const sof = Buffer.from([0xff, 0xc2, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 8, 0xff, 0xc0, 1, 2, 3, 4]), sof, Buffer.alloc(200, 7)]);
};

const ALBUM = `<!doctype html><html><head><title>Album</title><meta property="og:image" content="/og/cover_1200x630.jpg"></head><body><main><h1>Album</h1>
<img src="/icons/heart.png" width=16 height=16 alt=like><img src="/t.gif?id=1" width=1 height=1><img src="/static/logo.svg" class="logo">
<a href="/photo/1"><img src="/a_300.png" srcset="/a_300.png 300w, /a,b_1200.png 1200w, /a_600.png 600w" alt="Harbour at dusk"></a>
<picture><source type="image/webp" srcset="/b_2000.webp 2000w"><img src="/b_400.jpg" srcset="/b_400.jpg 400w" alt="Pine wood"></picture>
<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="/c_small.jpg" data-original="/c_full.jpg" alt="Lazy lake" width=320 height=200>
<a href="/files/d_orig.jpg"><img src="/d_thumb.jpg" width=60 height=60 alt="Thumb to full"></a>
<div class="photos"><div class="row" style="width:300px;height:200px;background-image: url('/bg/e.jpg?size=807x605')" aria-label="Wall photo"></div></div>
<div class=sheet style="width:240px;height:160px"></div>
<figure><img src="/f.jpg" width=500 height=300><figcaption>Old mill</figcaption></figure>
</main><style>.sheet{background:url(/bg/fromcss.jpg)}</style></body></html>`;

let site: Server;
let cdn: Server;
let base = '';
let cdnBase = '';
let dir = '';
let cwd = '';
const was = process.cwd();
let rt: Awaited<ReturnType<typeof createAgentsurf>>;
const hits: { url: string; headers: IncomingHttpHeaders }[] = [];
let flaky = 0;

const ENV = () => ({ AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_DENY: 'denied.test', AGENTSURF_DOWNLOADS: dir, AGENTSURF_NO_SANDBOX: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0' });
const listen = (s: Server) => new Promise<string>((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));

before(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'aw-dl-')));
  cwd = realpathSync(mkdtempSync(join(tmpdir(), 'aw-cwd-')));
  process.chdir(cwd);
  cdn = createServer((q, s) => {
    hits.push({ url: 'cdn' + q.url, headers: q.headers });
    s.writeHead(200, { 'content-type': 'image/png' }).end(png(90, 80));
  });
  cdnBase = await listen(cdn);
  site = createServer((q, s) => {
    const u = q.url!;
    hits.push({ url: u, headers: q.headers });
    const html = (b: string, h: Record<string, string> = {}) => s.writeHead(200, { 'content-type': 'text/html', ...h }).end(b);
    if (u === '/album') return void html(ALBUM, { 'set-cookie': 'sid=abc123; Path=/' });
    if (u === '/many') return void html(`<title>Many</title><h1>Many</h1><main>${Array.from({ length: 7 }, (_, i) => `<img src="/m/${i + 1}.png" width=300 height=200 alt="No ${i + 1}">`).join('')}</main>`);
    if (u === '/scripted') return void html(`<title>S</title><h1>Gallery</h1><p>Our pictures follow below, as a list that the page puts together.</p><main id=m></main><script>document.getElementById('m').innerHTML='<div style="background-image:url(/s/late.jpg);width:200px;height:200px" title="Late one"></div>'</script>`);
    if (u === '/mixed') return void html(`<title>Mixed</title><h1>Mixed</h1><main><img src="/ok.png" alt=ok width=200 height=200><img src="/signin-page.jpg" alt=html width=200 height=200><img src="/missing.jpg" alt=gone width=200 height=200><img src="/to-denied.jpg" alt=denied width=200 height=200><img src="/json.jpg" alt=json width=200 height=200><img src="/empty.jpg" alt=empty width=200 height=200><a href="/viewer.jpg"><img src="/spare.png" alt=spare width=200 height=200></a><a href="/docs/report.pdf">Annual report</a></main>`);
    if (u === '/limited') return void html(`<title>L</title><h1>L</h1><main>${[1, 2, 3].map((i) => `<img src="/lim/${i}.png" width=300 height=200 alt=x>`).join('')}</main>`);
    if (u === '/lim/2.png' && !flaky) return void s.writeHead(429, { 'retry-after': '40' }).end();
    if (u === '/signin-page.jpg' || u === '/viewer.jpg') return void s.writeHead(200, { 'content-type': u === '/viewer.jpg' ? 'text/html' : 'image/jpeg' }).end('<!doctype html><title>Sign in</title><form><input type=password></form>');
    if (u === '/missing.jpg') return void s.writeHead(404, { 'content-type': 'image/jpeg' }).end(jpeg(1, 1));
    if (u === '/to-denied.jpg') return void s.writeHead(302, { location: 'http://denied.test/x.jpg' }).end();
    if (u === '/to-cdn.jpg') return void s.writeHead(302, { location: cdnBase + '/far.png' }).end();
    if (u === '/json.jpg') return void s.writeHead(200, { 'content-type': 'application/json' }).end('{"error":"expired"}');
    if (u === '/empty.jpg') return void s.writeHead(200, { 'content-type': 'image/jpeg' }).end();
    if (u === '/evil') return void s.writeHead(200, { 'content-type': 'image/png', 'content-disposition': `attachment; filename="..\\\\..\\\\.ssh/..%2f.bash_rc.php"` }).end(png(5, 6));
    if (u === '/same/x.png') return void s.writeHead(200, { 'content-type': 'image/png' }).end(png(10, 10, 1));
    if (u === '/other/x.png') return void s.writeHead(200, { 'content-type': 'image/png' }).end(png(20, 20, 2));
    if (u === '/docs/report.pdf') return void s.writeHead(200, { 'content-type': 'application/pdf' }).end('%PDF-1.4 x');
    if (/\.png/.test(u)) return void s.writeHead(200, { 'content-type': 'image/png' }).end(png(300, 200, u.length + Number(/\d+/.exec(u)?.[0] ?? 0)));
    s.writeHead(200, { 'content-type': 'image/jpeg' }).end(jpeg(1920, 1080));
  });
  base = await listen(site);
  rt = await createAgentsurf({ store: 'memory:', chrome: 'auto', env: ENV() });
});

after(async () => {
  process.chdir(was);
  await rt.close();
  site.close();
  cdn.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
});

const run = (s: string, p: string, o = {}) => rt.run(s, p, { budget: 6000, ...o });

describe('reading pictures', () => {
  it('srcset: addresses with commas, missing descriptors, densities', () => {
    assert.deepEqual(parseSrcset('/w_300,h_2/a.jpg 300w, /b.jpg 2x,/c.jpg'), [{ url: '/w_300,h_2/a.jpg', w: 300 }, { url: '/b.jpg', x: 2 }, { url: '/c.jpg' }]);
    assert.deepEqual(parseSrcset('a.jpg, b.jpg 2x'), [{ url: 'a.jpg' }, { url: 'b.jpg', x: 2 }]);
  });

  it('sizes written into addresses', () => {
    assert.deepEqual(sizeInUrl('https://x/p_1280x960.jpg'), { w: 1280, h: 960 });
    assert.deepEqual(sizeInUrl('https://sun9.userapi.com/a.jpg?quality=95&as=32x24,2560x1920&cs=1280x0'), { w: 1280 });
    assert.deepEqual(sizeInUrl('https://x/thumb/330px-Foo.jpg'), { w: 330 });
    assert.deepEqual(sizeInUrl('https://x/0x12ab/20240101.jpg'), {});
  });

  it("VK: the largest size its address lists, the one on the page to fall back on", () => {
    const u = 'https://sun9-7.userapi.com/s/a.jpg?quality=95&as=32x18,2560x1440,1280x720&from=bu&cs=240x0';
    assert.deepEqual(largestListed(u), { url: u.replace('cs=240x0', 'cs=2560x0'), w: 2560, h: 1440 });
    assert.equal(largestListed('https://x/a.jpg?as=1x1'), undefined);
    const [p] = pickPictures({ base: u, items: [{ k: 'bg', a: { 'aria-label': 'Wall<br>photo' }, bg: `url("${u}")` }] }, 'https://vk.com/album1').pictures;
    assert.match(p.url, /cs=2560x0/);
    assert.equal(p.spare, u);
    assert.equal(p.cap, 'Wall photo');
    assert.deepEqual([p.w, p.h], [2560, 1440]);
  });

  it('a link to a wiki page about a picture is not the picture; the blank file the browser gets gives no size', () => {
    const one = (r: object) => pickPictures({ base: 'https://w.org/', items: [{ k: 'img', a: { src: '/t/330px-F.jpg', alt: 'F' }, ...r } as any] }, 'https://w.org/p').pictures[0];
    const p = one({ href: '/wiki/File:F.jpg' });
    assert.equal(p.url, 'https://w.org/t/330px-F.jpg');
    assert.equal(p.href, 'https://w.org/wiki/File:F.jpg');
    const b = one({ a: { src: '/x.jpg' }, box: [24, 24], nat: [24, 24] });
    assert.equal(b.shown, undefined);
    assert.equal(b.small, false);
  });

  it('png, gif, jpeg and webp headers', () => {
    assert.deepEqual(pictureInfo(png(640, 480)), { type: 'image/png', w: 640, h: 480 });
    assert.deepEqual(pictureInfo(jpeg(1920, 1080)), { type: 'image/jpeg', w: 1920, h: 1080 });
    assert.deepEqual(pictureInfo(Buffer.from('GIF89a\x40\x01\xf0\x00', 'latin1')), { type: 'image/gif', w: 320, h: 240 });
    const webp = (tag: string, at: number, bytes: number[]) => {
      const b = Buffer.alloc(40);
      b.write('RIFF', 0);
      b.write('WEBP' + tag, 8);
      b.set(bytes, at);
      return b;
    };
    assert.deepEqual(pictureInfo(webp('VP8X', 24, [0x7f, 7, 0, 0x37, 4, 0])), { type: 'image/webp', w: 1920, h: 1080 });
    assert.deepEqual(pictureInfo(webp('VP8 ', 23, [0x9d, 1, 0x2a, 0x40, 1, 0xf0, 0])), { type: 'image/webp', w: 320, h: 240 });
    assert.deepEqual(pictureInfo(webp('VP8L', 20, [0x2f, 0x3f, 0xc1, 0x3b, 0])), { type: 'image/webp', w: 320, h: 240 });
    assert.deepEqual(pictureInfo(Buffer.from('\xff\xd8\xff', 'latin1')), { type: 'image/jpeg' });
    assert.deepEqual(pictureInfo(Buffer.from('<html>')), {});
  });

  it('names from a server are only names', () => {
    assert.equal(safeName('../../etc/passwd'), 'passwd');
    assert.equal(safeName('..\\..\\.bashrc'), 'bashrc');
    assert.equal(safeName('...'), 'file');
    assert.equal(safeName('a\u0000b\u202egpj.exe\n'), 'abgpj.exe');
    assert.equal(safeName('CON.txt'), '_CON.txt');
    assert.equal(safeName('a:b|c?.png', 'image/png'), 'a_b_c_.png');
    assert.equal(safeName('photo.php', 'image/jpeg'), 'photo.jpg');
    assert.equal(safeName('photo.jpg', 'image/webp'), 'photo.webp');
    assert.equal(safeName('photo.jpeg', 'image/jpeg'), 'photo.jpeg');
    assert.equal(safeName('v1.2', 'image/png'), 'v1.2.png');
    assert.ok(Buffer.byteLength(safeName('ж'.repeat(400) + '.png', 'image/png')) < 255);
    assert.equal(safeName(downloadName('attachment; filename*=UTF-8\'\'%2e%2e%2f%2e%2e%2f.profile', 'http://x/')), 'profile');
  });
});

function checkAlbum(t: string, css: boolean) {
  assert.match(t, /\[Harbour at dusk\]\d+ 1200w http\S+\/a,b_1200\.png → \/photo\/1/);
  assert.match(t, /\[Pine wood\]\d+ 2000w http\S+\/b_2000\.webp/);
  assert.match(t, /\[Lazy lake\]\d+ (shown 320x200 )?http\S+\/c_full\.jpg/);
  assert.match(t, /\[Thumb to full\]\d+ (shown 60x60 )?http\S+\/files\/d_orig\.jpg/);
  assert.match(t, /\[Wall photo\]\d+ 807x605 http\S+\/bg\/e\.jpg\?size=807x605/);
  assert.match(t, /\[Old mill\]\d+ (shown 500x300 )?http\S+\/f\.jpg/);
  assert.match(t, /\[og:image\]\d+ 1200x630 /);
  assert.doesNotMatch(t, /heart|t\.gif|logo/);
  assert.match(t, new RegExp(`${css ? 8 : 7} pictures \\(3 small left out`));
  assert.equal(/fromcss/.test(t), css);
}

describe('images()', { concurrency: false }, () => {
  it('from the HTML: the largest of each, icons and trackers counted', async () => {
    const r = await run('w', `open('${base}/album'); images()`);
    assert.ok(r.ok, r.text);
    assert.equal(r.stats.tier, 'wire');
    checkAlbum(r.text, false);
    const all = await run('w', 'images(all=1)');
    assert.match(all.text, /heart\.png/);
    assert.match(all.text, /10 pictures/);
  });

  it('words filter; a small budget is cut with a count', async () => {
    const r = await run('w', "images('harbour dusk')");
    assert.match(r.text, /^1 picture matching/m);
    assert.match((await run('w', "images('zebra')")).text, /no pictures match 'zebra' \(10 pictures on the page\)/);
    const cut = await run('w', 'images()', { budget: 260 });
    assert.match(cut.text, /… \+\d more .*download\(images=1\) saves all/);
  });

  it('the number follows the link, or opens the picture', async () => {
    const t = (await run('n', `open('${base}/album'); images()`)).text;
    const link = /\[Harbour at dusk\](\d+)/.exec(t)![1];
    const own = /\[Old mill\](\d+)/.exec(t)![1];
    assert.equal((await run('n', `click(${link})`)).stats.url, `${base}/photo/1`);
    assert.equal((await run('n', `click(${own})`)).stats.url, `${base}/f.jpg`);
  });

  for (const engine of ['ghost', 'chrome'] as const) {
    it(`from the live DOM (${engine})`, async (t) => {
      if (!(await rt.available(engine))) return t.skip(`${engine} is not available`);
      const r = await run(engine, `engine('${engine}'); open('${base}/album'); images()`);
      assert.ok(r.ok, r.text);
      assert.equal(r.stats.tier, engine);
      checkAlbum(r.text, engine === 'chrome');
      const s = await run(engine, `open('${base}/scripted'); images()`);
      assert.match(s.text, /\[Late one\]\d+ .*\/s\/late\.jpg/);
    });
  }

  it('a page whose scripts put the pictures in moves to a script engine by itself', async (t) => {
    if (!(await rt.available('ghost')) && !(await rt.available('chrome'))) return t.skip('no script engine');
    const r = await run('esc', `open('${base}/scripted'); images()`);
    assert.match(r.text, /late\.jpg/);
    assert.notEqual(r.stats.tier, 'wire');
  });

  it('shot() of a numbered picture is the picture itself', async () => {
    const t = (await run('sh', `open('${base}/many'); images()`)).text;
    const r = await run('sh', `shot(${/\[No 1\](\d+)/.exec(t)![1]})`);
    assert.ok(r.ok, r.text);
    assert.equal(r.images?.[0].mime, 'image/png');
    assert.match(r.text, /300x200/);
  });
});

describe('download()', { concurrency: false }, () => {
  it('saves as the session: cookies, user agent, referer', async () => {
    const t = (await run('d1', `open('${base}/album'); images()`)).text;
    hits.length = 0;
    const r = await run('d1', `download(${/\[Harbour at dusk\](\d+)/.exec(t)![1]}, delay=0)`);
    assert.ok(r.ok, r.text);
    assert.match(r.text, new RegExp(`saved 1 file, in ${dir}/d1:\\n.*a,b_1200\\.png 300x200 image/png \\d+ B`));
    assert.ok(existsSync(join(dir, 'd1', 'a,b_1200.png')));
    assert.match(hits[0].headers.cookie ?? '', /sid=abc123/);
    assert.equal(hits[0].headers.referer, `${base}/album`);
    assert.match(hits[0].headers['user-agent'] ?? '', /agentsurf/);
  });

  it('all pictures, in batches that go on, without asking twice', async () => {
    hits.length = 0;
    const a = await run('d2', `open('${base}/many'); download(images=1, max=3, delay=0, to='pics')`);
    assert.ok(a.ok, a.text);
    assert.match(a.text, /saved 3 files, in .*aw-cwd-.*\/pics:/);
    const next = /left: (download\(.*\))$/m.exec(a.text)![1];
    assert.equal(next, "download(images=1, max=3, delay=0, to='pics', from=4)");
    assert.match((await run('d2', next)).text, /saved 3 files/);
    const end = await run('d2', "download(images=1, delay=0, to='pics')");
    assert.match(end.text, /saved 1 file, 6 already there/);
    assert.equal(hits.filter((h) => h.url.startsWith('/m/')).length, 7);
    assert.equal(readdirSync(join(cwd, 'pics')).length, 7);
  });

  it('never overwrites: the same bytes are the same file, others get another name', async () => {
    mkdirSync(join(cwd, 'keep'));
    writeFileSync(join(cwd, 'keep', 'x.png'), png(10, 10, 1));
    const same = await run('d3', `download('${base}/same/x.png', to='keep')`);
    assert.match(same.text, /1 already there/);
    const other = await run('d3', `download('${base}/other/x.png', to='keep')`);
    assert.match(other.text, /x \(1\)\.png 20x20/);
    assert.deepEqual(readFileSync(join(cwd, 'keep', 'x.png')), png(10, 10, 1));
    // changed by hand since: fetched again, and still not replaced
    writeFileSync(join(cwd, 'keep', 'x (1).png'), 'my notes');
    await run('d3', `download('${base}/other/x.png', to='keep')`);
    assert.equal(readFileSync(join(cwd, 'keep', 'x (1).png'), 'utf8'), 'my notes');
    assert.deepEqual(readdirSync(join(cwd, 'keep')).sort(), ['x (1).png', 'x (2).png', 'x.png']);
  });

  it('error pages, wrong types and a redirect to a refused host are failures, and nothing is left behind', async () => {
    const r = await run('d4', `open('${base}/mixed'); download(images=1, delay=0, to='mixed')`);
    assert.ok(r.ok, r.text);
    assert.match(r.text, /signin-page\.jpg: a web page came back, not a file \(sent as image\/jpeg\)/);
    assert.match(r.text, /missing\.jpg: HTTP 404/);
    assert.match(r.text, /to-denied\.jpg: .*denied\.test/);
    assert.match(r.text, /json\.jpg: not a picture \(application\/json\)/);
    assert.match(r.text, /empty\.jpg: an empty file/);
    // the "full size" link was a viewer page: the picture on the page is taken instead
    assert.deepEqual(readdirSync(join(cwd, 'mixed')).sort(), ['ok.png', 'spare.png']);
    const one = await run('d4', `download('${base}/missing.jpg')`);
    assert.equal(one.ok, false);
    assert.match((await run('d4', "download('annual report', to='mixed')")).text, /report\.pdf application\/pdf 10 B/);
  });

  it('a hostile file name stays in the folder', async () => {
    const r = await run('d5', `download('${base}/evil', to='evil')`);
    assert.ok(r.ok, r.text);
    const names = readdirSync(join(cwd, 'evil'));
    assert.equal(names.length, 1);
    assert.match(names[0], /^[^./\\][^/\\]*\.png$/);
  });

  it('to= stays inside the working directory or the downloads folder', async () => {
    symlinkSync(tmpdir(), join(cwd, 'out'));
    for (const to of ['../elsewhere', '/etc/x', '.git/hooks', 'a/../../b', 'out/aw-escape']) {
      const r = await run('d6', `download('${base}/ok.png', to='${to}')`);
      assert.equal(r.ok, false, to);
      assert.match(r.text, /outside the folders files can be saved in/, to);
    }
    assert.ok(!existsSync(join(tmpdir(), 'aw-escape')));
    assert.ok((await run('d6', `download('${base}/ok.png', to='${dir}/mine')`)).ok);
  });

  it("the page's credentials do not follow a redirect to another host", async () => {
    hits.length = 0;
    const r = await run('d7', `headers('Authorization: Bearer s3cret', 'X-Trace: 1'); open('${base}/many'); download('/to-cdn.jpg')`);
    assert.ok(r.ok, r.text);
    assert.equal(hits.find((h) => h.url === '/to-cdn.jpg')!.headers.authorization, 'Bearer s3cret');
    const far = hits.find((h) => h.url === 'cdn/far.png')!;
    assert.equal(far.headers.authorization, undefined);
    assert.equal(far.headers['x-trace'], '1');
  });

  it('a 429 stops the batch and says how to go on', async () => {
    const r = await run('d8', `open('${base}/limited'); download(images=1, delay=0)`);
    assert.match(r.text, /stopped before file 2 of 3 \(.*wait 40 s.*\); 2 left: download\(images=1, delay=0, from=2\)/);
    flaky = 1;
    assert.match((await run('d8', 'download(images=1, delay=0, from=2)')).text, /saved 2 files/);
  });

  it('a range of addresses; downloads turned off; a refused address', async () => {
    assert.match((await run('d9', `download('${base}/scan/{01..03}.png', delay=0, to='scans')`)).text, /saved 3 files/);
    assert.deepEqual(readdirSync(join(cwd, 'scans')), ['01.png', '02.png', '03.png']);
    const off = await createAgentsurf({ store: 'memory:', ghost: false, chrome: false, env: { ...ENV(), AGENTSURF_DOWNLOADS: 'off' } });
    const strict = await createAgentsurf({ store: 'memory:', ghost: false, chrome: false, env: { ...ENV(), AGENTSURF_ALLOW_PRIVATE: '0' } });
    const ro = await createAgentsurf({ store: 'memory:', ghost: false, chrome: false, env: { ...ENV(), AGENTSURF_READ_ONLY: '1' } });
    try {
      assert.match((await off.run('x', `download('${base}/ok.png')`)).text, /downloads are turned off/);
      const n = hits.length;
      assert.equal((await strict.run('x', `download('${base}/ok.png')`)).ok, false);
      assert.equal(hits.length, n);
      // reading is what read-only mode is for: a GET is allowed
      assert.ok((await ro.run('ro', `download('${base}/ok.png')`)).ok);
    } finally {
      await Promise.all([off.close(), strict.close(), ro.close()]);
    }
  });

  it('from a page live in the browser: its cookies and the name it goes by', async (t) => {
    if (!(await rt.available('chrome'))) return t.skip('no chrome');
    const shown = (await run('d10', `engine('chrome'); open('${base}/album'); js('document.cookie="js=1"'); images()`)).text;
    hits.length = 0;
    const r = await run('d10', `download(${/\[Wall photo\](\d+)/.exec(shown)![1]})`);
    assert.ok(r.ok, r.text);
    assert.match(r.text, /e\.jpg 1920x1080 image\/jpeg/);
    const h = hits.find((x) => x.url.startsWith('/bg/e.jpg'))!.headers;
    assert.match(h.cookie ?? '', /sid=abc123/);
    assert.match(h.cookie ?? '', /js=1/);
    const page = await run('d10', "peek('navigator.userAgent')");
    assert.ok(page.text.includes(h['user-agent']!), h['user-agent']);
  });
});
