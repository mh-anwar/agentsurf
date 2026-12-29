import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transformSync } from 'esbuild';
import { installEvents } from '../src/engines/ghost/dom/events.ts';
import { installNodes } from '../src/engines/ghost/dom/nodes.ts';
import { installSelectors } from '../src/engines/ghost/dom/select.ts';
import { installCss } from '../src/engines/ghost/dom/css.ts';

function page(install = installCss) {
  const loads: string[] = [];
  const host = {
    url: (url: string, base: string) => new URL(url, base).href,
    load(kind: string, url: string, cb: Function) {
      loads.push(kind + ' ' + url);
      cb(null, 'p{opacity:0}', url, 200);
    },
  };
  const w: any = { matchMedia: (q: string) => ({ matches: q === 'screen' }) };
  const K = installEvents(w, host);
  installNodes(w, host, K);
  installSelectors(w, host, K);
  K.create = (...args: any[]) => new w.Element(K.TOKEN, ...args);
  install(w, host, K);
  const doc = (w.document = K.newDocument('https://example.test/'));
  const html = doc.createElement('html');
  K.append(doc, html);
  // dom/page.ts does this on a real page
  K.childrenChanged = (parent: any) => {
    if (parent.localName === 'style') K.cssVer++;
  };
  function add(tag: string, cls = '', parent = html) {
    const el = doc.createElement(tag);
    if (cls) el.className = cls;
    K.append(parent, el);
    return el;
  }
  function sheet(text: string, parent = html) {
    const el = add('style', '', parent);
    el.textContent = text;
    return el;
  }
  return { K, w, doc, html, add, sheet, loads, cs: w.getComputedStyle };
}

test('live declaration, aliases, priorities and shorthand serialization', () => {
  const { K, add, cs } = page(),
    el = add('p'),
    s = K.inlineStyle(el),
    c = cs(el);
  assert.ok('gridArea' in s && 'WebkitTextFillColor' in s);
  s.cssFloat = 'left';
  s.webkitTextFillColor = 'red';
  assert.equal(s['-webkit-text-fill-color'], 'red');
  assert.match(el.getAttribute('style'), /float: left/);
  el.setAttribute('style', 'margin:1px 2px;--A:"a;b";color:blue!important;color:red');
  assert.equal(K.inlineStyle(el), s);
  assert.equal(s.item(0), 'margin-top');
  assert.equal(s[0], s.item(0));
  assert.equal(s.length, 6);
  assert.equal(s.marginLeft, '2px');
  s.marginRight = '3px';
  assert.equal(s.margin, '1px 3px 1px 2px');
  assert.equal(s.getPropertyValue('--A'), '"a;b"');
  assert.equal(s.getPropertyPriority('color'), 'important');
  assert.equal(s.removeProperty('color'), 'blue');
  s.setProperty('opacity', '.5', 'important');
  assert.equal(c.opacity, '0.5');
  assert.throws(() => (c.opacity = '0'), /read-only/);
  s.cssText =
    'padding:1px;inset:0;overflow:hidden auto;border:2px solid red;background:blue url("a;b") center / cover;font:italic bold 2em/1.2 serif;flex:1;gap:2px 3px;animation:fade 1s ease;transition:color .2s;list-style:square inside;outline:thin dashed red;text-decoration:underline dotted;place-items:center start';
  assert.deepEqual(
    [
      s.paddingBottom,
      s.left,
      s.overflowY,
      s.borderTopWidth,
      s.backgroundColor,
      s.backgroundSize,
      s.fontSize,
      s.flexBasis,
      s.columnGap,
      s.animationName,
      s.transitionDuration,
      s.listStyleType,
      s.outlineStyle,
      s.textDecorationLine,
      s.justifyItems,
    ],
    ['1px', '0', 'auto', '2px', 'blue', 'cover', '2em', '0%', '3px', 'fade', '.2s', 'square', 'dashed', 'underline', 'start'],
  );
  el.removeAttribute('style');
  assert.equal(s.length, 0);
  el.remove();
  assert.equal(c.display, '');
});

test('no-layout extractor inputs and Chromium defaults on synthetic elements', () => {
  const { add, cs, sheet } = page();
  sheet(
    '.op{opacity:0}.half{opacity:.5}.fs{font-size:0}.cp{clip-path:inset(50%)}.cr{position:absolute;clip:rect(0 0 0 0);width:1px;height:1px;overflow:hidden;transform:scale(0);color:red}.dn{display:none}.vh{visibility:hidden}.vc{visibility:collapse}.zero{scale:0}.anim{transform:scaleX(0);animation:grow 1s}',
  );
  for (const [cls, p, v] of [
    ['op', 'opacity', '0'],
    ['half', 'opacity', '0.5'],
    ['fs', 'fontSize', '0px'],
    ['cp', 'clipPath', 'inset(50%)'],
    ['dn', 'display', 'none'],
    ['vh', 'visibility', 'hidden'],
    ['vc', 'visibility', 'collapse'],
    ['zero', 'scale', '0'],
    ['anim', 'animationName', 'grow'],
  ])
    assert.equal(cs(add('p', cls))[p], v);
  const inline = add('span');
  inline.setAttribute('style', 'opacity:0;font-size:0;clip:rect(1px,1px,1px,1px);left:-2px;width:50%;pointer-events:none');
  const box = cs(inline);
  assert.deepEqual(
    [box.opacity, box.fontSize, box.clip, box.left, box.width, box.pointerEvents],
    ['0', '0px', 'rect(1px, 1px, 1px, 1px)', '-2px', 'auto', 'none'],
  );
  inline.setAttribute('style', 'font-size:12px;visibility:visible');
  assert.deepEqual([box.opacity, box.fontSize, box.visibility], ['1', '12px', 'visible']);
  const s = cs(add('span', 'cr'));
  assert.deepEqual(
    [s.display, s.clip, s.width, s.height, s.overflow, s.transform, s.color],
    ['block', 'rect(0px, 0px, 0px, 0px)', '1px', '1px', 'hidden', 'matrix(0, 0, 0, 0, 0, 0)', 'rgb(255, 0, 0)'],
  );
  const h = cs(add('h1')),
    a = add('a'),
    det = add('details');
  a.setAttribute('href', '#');
  assert.deepEqual(
    [
      h.fontSize,
      h.fontWeight,
      cs(add('pre')).whiteSpace,
      cs(add('textarea')).whiteSpace,
      cs(a).cursor,
      cs(add('dialog')).display,
      cs(add('li')).display,
      cs(add('td')).display,
    ],
    ['32px', '700', 'pre', 'pre-wrap', 'pointer', 'none', 'list-item', 'table-cell'],
  );
  assert.equal(cs(add('summary', '', det)).display, 'list-item');
  const body = add('div', '', det);
  assert.equal(cs(body).display, 'none');
  det.setAttribute('open', '');
  assert.equal(cs(body).display, 'block');
  body.setAttribute('hidden', '');
  assert.equal(cs(body).display, 'none');
});

test('cascade, nesting, layers, variables, inheritance, pseudo-elements and live edits', () => {
  const { add, cs, sheet, K, html } = page();
  const el = add('p', 'item'),
    c = cs(el);
  el.id = 'target';
  sheet(
    'html{font-size:20px;--zero:0;visibility:hidden} @layer a,b; @layer b { #target{color:red!important} } @layer a {p{color:blue!important}} .item{opacity:.4} #target{opacity:.2} @media print {p{display:none}} @supports (display:grid){html{& > .item{font-size:calc(1rem + 10%);visibility:visible;--a:var(--b);--b:var(--a);opacity:var(--a,var(--zero))!important}}} p::before{content:"ok"}',
  );
  assert.deepEqual(
    [c.color, c.fontSize, c.opacity, c.visibility, c.display, cs(el, '::before').content],
    ['rgb(0, 0, 255)', '22px', '0', 'visible', 'block', '"ok"'],
  );
  const s = K.inlineStyle(el);
  s.cssText = 'opacity:1;display:initial;font-size:50%;visibility:unset';
  assert.deepEqual([c.opacity, c.display, c.fontSize, c.visibility], ['0', 'inline', '10px', 'hidden']);
  s.setProperty('opacity', '1', 'important');
  s.display = 'revert';
  s.fontSize = 'inherit';
  assert.deepEqual([c.opacity, c.display, c.fontSize], ['1', 'block', '20px']);
  K.inlineStyle(html).fontSize = 'large';
  assert.equal(c.fontSize, '18px');
  s.cssText = '';
  el.className = '';
  assert.equal(c.opacity, '0.2');
  sheet('p {opacity: .6} #target {opacity: .3} .item {opacity: 0}');
  assert.equal(c.opacity, '0.3');
});

test('CSSOM, constructed sheets, linked imports and rule mutations', async () => {
  const { add, cs, sheet, K, w, doc, loads } = page();
  const el = sheet(
    '@layer a;@layer a{} @media screen{p{display:none}} @supports (display:grid){} @keyframes grow{from{opacity:0}} @font-face{font-family:x;src:url(x)} @container card (width > 1px){} @property --n{syntax:"<number>";inherits:false;initial-value:1}',
  );
  const a = doc.styleSheets[0],
    p = add('p'),
    c = cs(p);
  assert.equal(a.ownerNode, el);
  assert.deepEqual(
    [...a.cssRules].map((r) => r.constructor.name),
    [
      'CSSLayerStatementRule',
      'CSSLayerBlockRule',
      'CSSMediaRule',
      'CSSSupportsRule',
      'CSSKeyframesRule',
      'CSSFontFaceRule',
      'CSSContainerRule',
      'CSSPropertyRule',
    ],
  );
  assert.equal(c.display, 'none');
  a.cssRules[2].media.mediaText = 'print';
  assert.equal(c.display, 'block');
  a.insertRule('p{display:grid}', 0);
  assert.equal(c.display, 'grid');
  a.cssRules[0].style = 'display:flex';
  assert.equal(c.display, 'flex');
  a.cssRules[0].selectorText = 'div';
  assert.equal(c.display, 'block');
  a.deleteRule(0);
  a.addRule('p', 'display:inline');
  assert.equal(c.display, 'inline');
  el.textContent = 'p{display:grid}';
  assert.equal(c.display, 'grid');
  const b = new w.CSSStyleSheet();
  const list = b.cssRules;
  b.insertRule('p{display:flex}');
  b.insertRule('p{display:grid}');
  b.insertRule('p{display:block}', list.length);
  assert.deepEqual(
    [...list].map((r) => r.style.display),
    ['grid', 'flex', 'block'],
  );
  await b.replace('p{display:none}');
  doc.adoptedStyleSheets.push(b);
  assert.equal(c.display, 'none');
  b.disabled = true;
  assert.equal(c.display, 'grid');
  K.linkSheet(add('link'), '@import "a.css" screen; @import url(b.css) print;', 'https://example.test/css/main.css');
  assert.equal(c.opacity, '0');
  assert.deepEqual(loads, ['style https://example.test/css/a.css']);
  assert.equal(w.CSS.escape('1.a'), '\\31 \\.a');
  assert.ok(w.CSS.supports('display', 'grid') && !w.CSS.supports('display', 'bogus'));
});

test('shadow boundaries, host, slotted, inheritance and minified realm installer', () => {
  const code = transformSync('globalThis.install = ' + installCss.toString(), { minify: true, target: 'es2023' }).code;
  const install = Function('globalThis', code + ';return globalThis.install')({}) as typeof installCss;
  const { add, cs, sheet } = page(Function('return (' + install.toString() + ')')());
  const host = add('div'),
    root = host.attachShadow({ mode: 'open' }),
    child = add('p', '', root),
    light = add('span', '', host);
  add('slot', '', root);
  sheet('p{display:none}');
  sheet('html p{display:none}:host{color:red} :host > p{opacity:.5} slot::slotted(span){visibility:hidden} span{display:none}', root);
  assert.deepEqual(
    [cs(host).color, cs(child).display, cs(child).opacity, cs(light).visibility, cs(light).display],
    ['rgb(255, 0, 0)', 'block', '0.5', 'hidden', 'inline'],
  );
});
