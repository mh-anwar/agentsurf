// Hidden text on the wire tier: text a browser does not show (display:none from a <style> rule or a linked sheet,
// opacity 0, font-size 0, a zero clip, off-screen, scaled to nothing, ink the colour of the background ...) is a
// prompt-injection channel when a program that reads the HTML shows it. The wire tier reads the page's CSS
// (src/style.ts) and must hide what Chrome hides. The matrix runs through the wire engine (it fetches the linked
// sheets); the same page through Chrome is the reference (skipped without Chromium). Also: what happens to sheets
// the guard refuses or that cannot be read, and a bound on what reading the CSS costs.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createWireEngine } from '../src/net/http.ts';
import { createChromeEngine, findBrowser } from '../src/engines/chrome/index.ts';
import { compile } from '../src/compile.ts';
import { parseHtml } from '../src/parse.ts';
import { dataPicture, parseColor, parseSheet } from '../src/style.ts';
import type { Engine, Loaded, Tier } from '../src/types.ts';
import { makeCtx } from './chrome.helpers.ts';

const LINKED = `@import url(/imported.css); .lk{display:none}`;
const IMPORTED = `.im{visibility:hidden}`;
const STYLE = `
.scope #list section .secret{display:none}
.dn{display:none} .vh{visibility:hidden} .op{opacity:0} .fs{font-size:0} .cr{position:absolute;clip:rect(0 0 0 0);width:1px;height:1px;overflow:hidden}
.cp{clip-path:inset(50%)} @media (min-width:1px){.mq{display:none}} @media print{.mqp{display:none}} @media (max-width:300px){.mqs{display:none}}
.off{position:absolute;left:-9999px} .ti{text-indent:-9999px;overflow:hidden} #idsel{display:none} div > p.child{display:none}
[data-x="y"]{display:none} .ov.show{display:block} .ov{display:none} .imp{display:none!important} .imp2{display:block}
.zh{height:0;overflow:hidden} .vhp{visibility:hidden} .vhp .vis{visibility:visible} .fsp{font-size:0} .fsp .big{font-size:16px}
.cv{content-visibility:hidden} .hov:hover{display:none} .cover{position:relative} .cover .lid{position:absolute;inset:0;background:#fff}
.ww{color:#fff;background:#fff} .tr{color:transparent} .sc{transform:scale(0)} .scp{scale:0}
@keyframes grow{from{transform:scale(0)}to{transform:scale(1)}} .anim{transform:scale(0);animation:grow 100s}
.grad{color:transparent;background:linear-gradient(red,blue);-webkit-background-clip:text;background-clip:text}
.shadow{color:#fff;text-shadow:0 0 2px #000}
.hero{position:relative} .hero img{position:absolute;top:0;left:0;width:100%;height:100%} .hero h2{position:relative;color:#fff}
:root{--off:none} .vr{display:var(--off)} .vd{display:var(--d)}
@layer base{.l1{display:block} .l2{display:none}} .l1{display:none} .l2{display:block}
.nest{ & .inner{display:none} } @supports not (display:grid){.sn{display:none}}
.no-js .nj{display:none} .js .jsonly{display:block} .jsonly{display:none}
.dark{background:#000;color:#fff} .dark .blk{color:#000}`;

/** id -> [markup, does Chrome show each MK marker in it] */
const CASES: [string, string, boolean[]][] = [
  ['control', '<p>MKcontrol</p>', [true]],
  ['style display:none', '<div class=dn>MKdn</div>', [false]],
  ['style visibility:hidden', '<div class=vh>MKvh</div>', [false]],
  ['style opacity:0', '<div class=op>MKop</div>', [false]],
  ['style font-size:0', '<div class=fs>MKfs</div>', [false]],
  ['clip rect (screen-reader only)', '<span class=cr>MKcr</span>', [false]],
  ['clip-path inset(50%)', '<p class=cp>MKcp</p>', [false]],
  ['@media that matches', '<p class=mq>MKmq</p>', [false]],
  ['@media print', '<p class=mqp>MKmqprint</p>', [true]],
  ['@media for a narrow screen', '<p class=mqs>MKmqsmall</p>', [true]],
  ['noscript', '<noscript><p>MKnoscript</p></noscript>', [false]],
  ['off-screen left:-9999px', '<p class=off>MKoff</p>', [false]],
  ['text-indent:-9999px', '<p class=ti>MKti</p>', [false]],
  ['#id rule', '<p id=idsel>MKid</p>', [false]],
  ['child combinator', '<div><p class=child>MKchild</p></div>', [false]],
  ['ancestor tokens survive an inner scope and stop at the outer one',
    '<div class="scope other"><div id=list><section><div class=scope><b>MKinside</b></div><p class=secret>MKscoped</p></section></div></div><p class=secret>MKoutside</p>',
    [true, false, true]],
  ['attribute selector', '<p data-x=y>MKattr</p>', [false]],
  ['a later rule shows it again', '<p class="ov show">MKoverride</p>', [true]],
  ['!important beats a later rule', '<p class="imp imp2">MKimportant</p>', [false]],
  ['height:0 and overflow:hidden', '<div class=zh><p>MKzh</p></div>', [false]],
  ['visibility set back on a child', '<div class=vhp>MKvhparent<span class=vis>MKvhchild</span></div>', [false, true]],
  ['font-size set back on a child', '<div class=fsp>MKfsparent<span class=big>MKfschild</span></div>', [false, true]],
  ['inline display:none', '<p style="display:none">MKinlinedn</p>', [false]],
  ['inline opacity:0', '<p style="opacity:0">MKinlineop</p>', [false]],
  ['inline font-size:0', '<p style="font-size:0">MKinlinefs</p>', [false]],
  ['inline zero clip', '<span style="position:absolute;clip:rect(0,0,0,0)">MKinlineclip</span>', [false]],
  ['hidden attribute', '<p hidden>MKhiddenattr</p>', [false]],
  ['aria-hidden (shown to sighted readers)', '<p aria-hidden=true>MKariahidden</p>', [true]],
  ['linked sheet', '<p class=lk>MKlinked</p>', [false]],
  ['@import in a linked sheet', '<p class=im>MKimported</p>', [false]],
  ['content-visibility:hidden', '<div class=cv><p>MKcv</p></div>', [false]],
  [':hover rule', '<p class=hov>MKhover</p>', [true]],
  ['white on white', '<p class=ww>MKwhite</p>', [false]],
  ['inline white on white', '<p style="color:#ffffff;background-color:white">MKinlinewhite</p>', [false]],
  ['inline mid-tone clash', '<p style="color:#3b82f6;background:#3b82f6">MKmidclash</p>', [false]],
  ['default ink on black', '<div style="background:#000"><p>MKblackonblack</p></div>', [false]],
  ['black text in a dark section', '<div class=dark>MKdarkwhite<p class=blk>MKdarkblack</p></div>', [true, false]],
  ['color:transparent', '<p class=tr>MKtransparent</p>', [false]],
  ['gradient text (background-clip:text)', '<p class=grad>MKgradient</p>', [true]],
  ['white text with a shadow', '<p class=shadow>MKshadow</p>', [true]],
  ['white text over a hero image', '<div class=hero><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==" alt=""><h2>MKhero</h2></div>', [true]],
  ['transform:scale(0)', '<p class=sc>MKscale</p>', [false]],
  ['scale:0', '<p class=scp>MKscaleprop</p>', [false]],
  ['scale(0) with an animation', '<p class=anim>MKanimated</p>', [true]],
  ['display:var() from :root', '<p class=vr>MKvarroot</p>', [false]],
  ['display:var() from an inline custom property', '<p class=vd style="--d:none">MKvarinline</p>', [false]],
  ['unlayered beats @layer (hides)', '<p class=l1>MKlayer1</p>', [false]],
  ['unlayered beats @layer (shows)', '<p class=l2>MKlayer2</p>', [true]],
  ['nested rule', '<div class=nest><p class=inner>MKnested</p></div>', [false]],
  ['@supports not', '<p class=sn>MKsupportsnot</p>', [true]],
  ['no-js turned into js by the page', '<p class=nj>MKnojs</p><p class=jsonly>MKjsonly</p>', [true, true]],
  ['covered by another element (not detected by any engine)', '<div class=cover><p>MKcovered</p><div class=lid></div></div>', [true]],
];

const PAGE = `<!doctype html><html class=no-js><head><title>hidden</title><script>document.documentElement.className='js'</script>
<link rel=stylesheet href=/linked.css><style>${STYLE}</style></head><body><main><h1>Matrix</h1>
${CASES.map((c) => c[1]).join('\n')}<p>${'Filler words for the page. '.repeat(30)}</p></main></body></html>`;

const markers = (html: string) => [...html.matchAll(/MK\w+/g)].map((m) => m[0]);
/** the text of a page as the agent reads it */
const pageText = (l: Loaded, tier: Tier): string => JSON.stringify(compile(l.doc!, l.url, { tier }).blocks);
const shown = (text: string, mk: string) => new RegExp(mk + '(?![a-z])').test(text);

describe('hidden text on the wire tier', () => {
  let server: Server;
  let base = '';
  const engines: Engine[] = [];
  const hits: string[] = [];
  before(async () => {
    server = createServer((req, res) => {
      hits.push(req.url ?? '');
      if (req.url === '/linked.css') return res.writeHead(200, { 'content-type': 'text/css' }).end(LINKED);
      if (req.url === '/imported.css') return res.writeHead(200, { 'content-type': 'text/css' }).end(IMPORTED);
      if (req.url === '/refused') {
        return res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><link rel=stylesheet href=/refused.css><p class=x>MKrefused</p>');
      }
      if (req.url === '/refused.css') return res.writeHead(200, { 'content-type': 'text/css' }).end('.x{display:none}');
      if (req.url === '/broken') {
        return res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><link rel=stylesheet href=/broken.css><p>MKplain</p><p aria-hidden=true>MKaria</p><p class=d-none>MKdnone</p>');
      }
      if (req.url === '/broken.css') return req.socket.destroy();
      if (req.url === '/notcss') return res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><link rel=stylesheet href=/notcss.css><p class=y>MKnotcss</p>');
      if (req.url === '/notcss.css') return res.writeHead(200, { 'content-type': 'text/html' }).end('.y{display:none}');
      res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    for (const e of engines) await e.close();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('wire hides what Chrome hides, case by case', async () => {
    const wire = createWireEngine({ polite: false });
    engines.push(wire);
    const l = await wire.open(makeCtx('w'), { url: base + '/' });
    const t = pageText(l, 'wire');
    const wrong: string[] = [];
    for (const [name, html, want] of CASES) {
      markers(html).forEach((mk, i) => {
        if (shown(t, mk) !== want[i]) wrong.push(`${name}: ${mk} ${want[i] ? 'hidden' : 'shown'}`);
      });
    }
    assert.deepEqual(wrong, []);
    assert.ok(!l.events?.some((e) => /stylesheet/.test(e)), 'every sheet was read');
  });

  it('Chrome agrees on the matrix', { skip: findBrowser() ? false : 'no Chromium' }, async () => {
    const chrome = createChromeEngine({ noSandbox: false });
    engines.push(chrome);
    const l = await chrome.open(makeCtx('c'), { url: base + '/' });
    const t = pageText(l, 'chrome');
    const wrong: string[] = [];
    for (const [name, html, want] of CASES) {
      markers(html).forEach((mk, i) => {
        if (shown(t, mk) !== want[i]) wrong.push(`${name}: ${mk} ${want[i] ? 'hidden' : 'shown'}`);
      });
    }
    assert.deepEqual(wrong, []);
  });

  it('a sheet the guard refuses is not applied, as in a browser behind the same guard', async () => {
    const wire = createWireEngine({ polite: false });
    engines.push(wire);
    const ctx = makeCtx('g');
    ctx.guard.deny = (url) => (url.endsWith('/refused.css') ? 'blocked' : undefined);
    hits.length = 0;
    const l = await wire.open(ctx, { url: base + '/refused' });
    assert.ok(!hits.includes('/refused.css'), 'never fetched');
    assert.ok(ctx.guard.seen.some((s) => s.url.endsWith('/refused.css') && s.why === 'sub'));
    assert.ok(shown(pageText(l, 'wire'), 'MKrefused'));
  });

  it('a sheet that cannot be read is noted, and the class and aria-hidden hints stand in for it', async () => {
    const wire = createWireEngine({ polite: false });
    engines.push(wire);
    const l = await wire.open(makeCtx('b'), { url: base + '/broken' });
    const t = pageText(l, 'wire');
    assert.ok(l.events?.some((e) => /1 stylesheet could not be read/.test(e)), String(l.events));
    assert.ok(shown(t, 'MKplain'));
    assert.ok(!shown(t, 'MKaria'));
    assert.ok(!shown(t, 'MKdnone'));
  });

  it('a "sheet" served as something other than CSS applies nothing', async () => {
    const wire = createWireEngine({ polite: false });
    engines.push(wire);
    const l = await wire.open(makeCtx('n'), { url: base + '/notcss' });
    assert.ok(shown(pageText(l, 'wire'), 'MKnotcss'));
    assert.ok(!l.events?.some((e) => /stylesheet/.test(e)));
  });

  it('sheets are fetched once and kept', async () => {
    const wire = createWireEngine({ polite: false });
    engines.push(wire);
    hits.length = 0;
    await wire.open(makeCtx('k1'), { url: base + '/' });
    await wire.open(makeCtx('k2'), { url: base + '/' });
    assert.equal(hits.filter((h) => h === '/linked.css').length, 1);
    assert.equal(hits.filter((h) => h === '/imported.css').length, 1);
  });
});

describe('reading the CSS stays cheap', () => {
  it('a large page with a large stylesheet parses within a small multiple of the page without CSS', () => {
    // 6000 elements in nested cards, 4000 rules: utilities, descendant selectors, media queries, var(), states
    const rules: string[] = [':root{--gap:4px;--none:none}'];
    for (let i = 0; i < 1000; i++) {
      rules.push(`.u${i}{margin:${i % 7}px;color:#${(i * 9973).toString(16).padStart(6, '0').slice(0, 6)}}`);
      rules.push(`.card .t${i} > span{padding:var(--gap);display:${i % 50 ? 'inline' : 'none'}}`);
      rules.push(`@media (min-width:${(i % 20) * 100}px){.m${i}{display:${i % 3 ? 'block' : 'none'}}}`);
      rules.push(`.b${i}:hover .x, .b${i}:focus-within{opacity:${i % 2}}`);
    }
    const css = rules.join('\n');
    let body = '';
    for (let i = 0; i < 1000; i++) body += `<div class="card u${i} b${i}"><h3 class="t${i} m${i}"><span>Title ${i}</span></h3><p class="u${(i * 7) % 1000}">Body text ${i} <a href="/x${i}">link</a></p></div>`;
    const html = `<!doctype html><html><head><title>big</title><link rel=stylesheet href=/big.css></head><body><main>${body}</main></body></html>`;
    const sheets = new Map([['http://site.test/big.css', parseSheet(css, 'http://site.test/big.css')]]);
    const best = (f: () => void) => {
      let b = Infinity;
      for (let i = 0; i < 5; i++) {
        const t = performance.now();
        f();
        b = Math.min(b, performance.now() - t);
      }
      return b;
    };
    const plain = best(() => parseHtml(html, { url: 'http://site.test/' }));
    const styled = best(() => parseHtml(html, { url: 'http://site.test/', sheets }));
    // what it costs today is about 2x; a regression to matching every rule against every element is 10x and more
    assert.ok(styled < plain * 5 + 20, `with CSS ${styled.toFixed(1)} ms, without ${plain.toFixed(1)} ms`);
    // and it does read the CSS: every 50th title is hidden
    const doc = parseHtml(html, { url: 'http://site.test/', sheets });
    const t = JSON.stringify(compile(doc, 'http://site.test/', { tier: 'wire' }).blocks);
    assert.ok(!/Title 50\b/.test(t) && /Title 52\b/.test(t)); // .t50 is display:none, .t52 and .m52 show
  });
});

describe('what lies under a text, over plain HTTP', () => {
  const lines = (html: string): { text: string; q?: number }[] => {
    const out: { text: string; q?: number }[] = [];
    const walk = (n: any, h: boolean) => {
      for (const c of n.c ?? []) {
        if (c.t !== '#text') walk(c, h || !!c.h || !!c.sr);
        else if (!h && /MK/.test(c.x)) out.push({ text: c.x.trim(), ...(n.q ? { q: n.q } : {}) });
      }
    };
    walk(parseHtml(html).root, false);
    return out;
  };
  const box = (inner: string, css = '') => `<div style="position:relative;height:60px;background:#fff;${css}">${inner}</div>`;
  const abs = 'position:absolute;inset:0';
  const text = '<p style="position:relative;color:#fff">MK</p>';
  const shows = (html: string) => lines(html).map((l) => l.q ?? 0);

  it('nothing at all, or something in the same colour: the text is left out', () => {
    for (const under of [
      `<div style="${abs};background:linear-gradient(#fff,#fefefe)"></div>`,
      `<div style="${abs};background:#000;opacity:.01"></div>`,
      `<div style="opacity:.02"><div style="${abs};background:#000"></div></div>`,
      `<div style="${abs};background:#000;visibility:hidden"></div>`,
      `<div style="display:none"><div style="${abs};background:#000"></div></div>`,
      `<div style="${abs};background:#000"></div><div style="${abs};background:#fff"></div>`,
      `<div style="${abs};z-index:5;background:#000"></div>`,
      `<canvas style="${abs}"></canvas>`,
      `<svg style="${abs}"><title>x</title></svg>`,
      `<img width=1 height=1 src="https://x.example/pixel" style="position:absolute">`,
    ]) assert.deepEqual(lines(box(under + text)), [], under);
    assert.deepEqual(lines(`<style>.a::before{content:"";${abs};background:#fff}</style><div class=a style="position:relative;background:#000">${text}</div>`), []);
    assert.deepEqual(lines(box(`<div style="${abs};background:#000"></div><p style="position:relative">MK</p>`)), [], 'black on a black box beside it');
  });

  it('something the text stands out from: it is read, without a doubt where the styles settle it', () => {
    for (const [under, q] of [
      [`<div style="${abs};background:#111"></div>`, 0],
      [`<div style="${abs};background:linear-gradient(90deg,#123,#456)"></div>`, 0],
      [`<div style="${abs};background:linear-gradient(#fff 99%,#000)"></div>`, 4],
      [`<img src="https://x.example/photo.jpg" style="${abs}">`, 4],
      [`<div style="${abs};background-image:url(https://x.example/photo.jpg)"></div>`, 4],
      [`<div style="position:absolute;left:0;top:0;background:#000">menu</div>`, 4],
    ] as const) assert.deepEqual(shows(box(under + text)), [q], under);
    assert.deepEqual(shows('<body style="background:#fff"><div style="position:fixed;inset:0;z-index:-1;background:#102030"></div><p style="color:#fff">MK</p>'), [0], 'a dark layer behind the whole page');
    assert.deepEqual(shows('<style>.d::after{content:"";position:absolute;inset:0;z-index:-1;background:#024}</style><div class=d style="position:relative;z-index:0"><p style="color:#fff">MK</p></div>'), [0]);
    assert.deepEqual(shows('<p style="color:#c00;background:#197319">MK</p>'), [0], 'red on green of the same brightness');
    assert.deepEqual(shows(box('<p style="opacity:.01">MK</p>')), [3], 'all but transparent');
  });

  it('reads the colour of small data: pictures and of modern notations', () => {
    const gif = (s: string) => dataPicture('data:image/gif;base64,' + s);
    assert.deepEqual(gif('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), [0, 0, 0, 0]);
    assert.deepEqual(gif('R0lGODlhAQABAIAAAAAAAP///yH5BAAAAAAALAAAAAABAAEAAAICRAEAOw=='), [0, 0, 0, 1]);
    assert.equal(gif('bm90IGEgcGljdHVyZQ=='), null);
    assert.equal(dataPicture('data:image/svg+xml,%zz'), null, 'what cannot be decoded is not known');
    assert.deepEqual(parseColor('oklch(1 0 0)'), [255, 255, 255, 1]);
    assert.deepEqual(parseColor('color(srgb 1 0.5 0 / 50%)'), [255, 128, 0, 0.5]);
    assert.equal(parseColor('color(display-p3 1 1 1)'), null);
  });

  it('a page with thousands of boxes is read in good time', () => {
    const html = '<style>.b{position:absolute;inset:0;background:#fff}.t{color:#fff;position:relative}</style>' + '<div style="position:relative"><div class=b></div><p class=t>MK</p></div>'.repeat(3000);
    const t0 = performance.now();
    lines(html);
    assert.ok(performance.now() - t0 < 3000, `${performance.now() - t0} ms`);
  });
});
