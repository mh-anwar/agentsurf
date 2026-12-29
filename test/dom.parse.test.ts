import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeHTML, decodeHTMLAttribute } from 'entities';
import { parse, parseFragment, serialize } from 'parse5';
import { transformSync } from 'esbuild';
import { installEvents } from '../src/engines/ghost/dom/events.ts';
import { installNodes } from '../src/engines/ghost/dom/nodes.ts';
import { installSelectors } from '../src/engines/ghost/dom/select.ts';
import { installParser } from '../src/engines/ghost/dom/parse.ts';

function setup(install = installParser) {
  const win: any = {},
    host = { entities: (s: string, a: boolean) => (a ? decodeHTMLAttribute(s) : decodeHTML(s)), url: (s: string, b: string) => new URL(s, b).href };
  const K = installEvents(win, host);
  installNodes(win, host, K);
  installSelectors(win, host, K);
  install(win, host, K);
  K.create = (d: any, t: string, ns: string, p: string) => new win.Element(K.TOKEN, d, t, ns, p);
  K.contentOf = (e: any) =>
    e.localName === 'template' && e.namespaceURI === K.HTML ? (K.stateOf(e).content ??= e.ownerDocument.createDocumentFragment()) : e;
  win.document = K.newDocument();
  return K;
}
const K = setup();
function page(s: string, k = K) {
  const d = k.newDocument();
  k.parseInto(d, s);
  return d;
}
test('document construction and serialization', () => {
  for (const s of [
    '',
    '<script><!--<script>inside</script>--></script><p>outside',
    '<title>unfinished',
    '<!doctype html> <!--a--><title>A &amp; B</title> <body id=x ID=y>ok',
    '<?abc?><!bogus><p>a\0b\r\n<br><textarea>\n&lt;x</textarea>',
    '<noscript><p>a</noscript><script>if(a<b) f("&");</script><pre>\nx',
    '<p>one<b><i>two</b>three</i><hr><b>bold<div>four</b>five',
    '<a href=x>1<a>2</a>3<ul><li>a<li>b<dl><dt>c<dd>d',
    '<table>abc<caption>title<col><tr><td>a<td>b<tr><th>c</table>',
    '<table><b>hi<tr><td>test</table>after',
    '<form><form><button>one<button>two</form>',
    '<select><optgroup><option>a<option>b<div>c<optgroup><option>d</select>',
    '<template><tr><td><template>hi</template></template>',
    '<svg viewbox="0"><lineargradient xlink:href="#x"/><foreignobject><div>a</div></foreignobject></svg>',
    '<math><mi><b>x</b></mi><annotation-xml encoding="text/html"><p>y',
    '<frameset><frame src=a><frameset><frame></frameset></frameset>',
    '<!doctype html><p>a<table><td>1</table><!--b--></body></html><!--c-->',
  ])
    assert.equal(K.serialize(page(s)), serialize(parse(s)), s);
});
test('attributes are present at insertion, with handlers and foreign namespaces', () => {
  const d = page('<div ID=x id=y onclick="return false"><svg><use xlink:href="#x"/></svg></div>');
  const el = d.getElementById('x');
  assert.equal(K.listens(el), true);
  assert.equal(d.getElementById('y'), null);
  assert.equal(el.firstChild.namespaceURI, K.SVG);
  assert.equal(el.firstChild.firstChild.getAttributeNS('http://www.w3.org/1999/xlink', 'href'), '#x');
});
test('fragment contexts', () => {
  const d = page('<!doctype html>');
  for (const [tag, s] of [
    ['div', '<script>x</script>'],
    ['table', '<td>x<tr><th>y'],
    ['select', '<option>a<option>b'],
    ['template', '<tr><td>1'],
    ['textarea', '<br>&amp;'],
    ['style', 'a<b'],
    ['textarea', 'a</textarea><b>hi'],
  ]) {
    const ctx = parse('<body><' + tag + '>').childNodes.find((n: any) => n.tagName === 'html') as any;
    const fragment = K.fragment(s, d.createElement(tag));
    assert.equal(K.serialize(fragment), serialize(parseFragment(ctx.childNodes[1].childNodes[0], s, {})), tag);
    if (tag === 'div') assert.equal(K.stateOf(fragment.firstChild).started, true);
  }
});
// Deliberately keep the template boundary when an invalid nested table would
// otherwise close an outer table (parse5 8.1.1 crosses it in these cases).
test('malformed tables stay inside their template', () => {
  const s = '<table><template><tr><table>x<body></table><span>xx</tr><section>';
  assert.equal(
    K.serialize(K.fragment(s, page('').createElement('div'))),
    '<table><template><tr></tr>x<span>xx<section></section></span></template></table>',
  );
});
for (const alphabet of [
  'p div span b i u a em strong button ul li h2 h3 dl dt dd br hr input form section',
  'table tbody tr td th caption col colgroup div p b select option optgroup input form',
  'svg math foreignObject mi g title desc annotation-xml p b div span a table tr td',
  'div head body html title noscript meta link style script p table form span b',
])
  test('seeded malformed markup vs parse5 (' + alphabet.split(' ')[0] + ')', () => {
    const tokens = alphabet.split(' ');
    let seed = 0x192837;
    const rand = (max: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 4294967296) * max);
    };
    const d = page('<!doctype html>'),
      ctx = d.createElement('div');
    const ref = parseFragment('<div></div>').childNodes[0] as any;
    const errors: string[] = [];
    for (let i = 0; i < Number(process.env.PARSE_CASES || 3000); i++) {
      let s = '';
      const seen: string[] = [];
      for (let j = 0; j < 12; j++) {
        const t = tokens[rand(tokens.length)];
        if (rand(4) === 0) s += 'x';
        else if (rand(3) === 0) s += '</' + (seen[rand(seen.length)] || t) + '>';
        else {
          s += '<' + t + '>';
          seen.push(t);
        }
      }
      const document = tokens[0] === 'div';
      const actual = K.serialize(document ? page(s) : K.fragment(s, ctx)),
        expected = document ? serialize(parse(s)) : serialize(parseFragment(ref, s, {}));
      if (actual !== expected) errors.push([s, actual, expected].join('\n'));
    }
    assert.equal(errors.length, 0, errors.slice(0, 5).join('\n'));
  });
test('writes, nested scripts and suspension', () => {
  for (const [writes, expected] of [
    [['<b>1</b>'], '<b>1</b>'],
    [['<di', 'v id="', 'a">2</div>'], '<div id="a">2</div>'],
    [['<script>inner</script>3'], '<script>inner</script>23'],
    [['<script>pause</script>3'], '<script>pause</script>3'],
  ] as const) {
    const d = K.newDocument();
    let ends = 0;
    const p = K.parser(d, '<body><script>outer</script>4', {
      script(e: any) {
        assert.ok(e.isConnected);
        if (e.textContent === 'outer') for (const w of writes) p.write(w);
        if (e.textContent === 'inner') p.write('2');
        return e.textContent === 'pause';
      },
      end() {
        ends++;
      },
    });
    p.run();
    if (writes[0].includes('pause')) {
      assert.equal(p.done, false);
      assert.ok(!d.body.textContent.includes('3'));
      p.resume();
    }
    assert.equal(d.body.innerHTML, '<script>outer</script>' + expected + '4');
    p.write('<i>5</i>');
    p.close();
    assert.equal(d.body.lastChild.textContent, '5');
    assert.equal(ends, 1);
  }
});
test('external script insertion, popped elements and split writes', () => {
  const d = K.newDocument(),
    closed: string[] = [];
  const p = K.parser(d, '<body><script src=x></script><select><option>end</select>', {
    popped(e: any) {
      closed.push(e.localName);
    },
    script() {
      return true;
    },
  });
  p.run();
  assert.equal(p.done, false);
  p.write('<textarea>&am');
  p.write('p;ok</text');
  p.write('area>');
  assert.equal(d.body.lastChild.textContent, '&ok');
  p.resume();
  assert.equal(p.done, true);
  assert.deepEqual(closed.slice(-4), ['script', 'textarea', 'option', 'select']);
});
test('minified installer, shadow DOM, quirks and XML', () => {
  const js = transformSync('globalThis.install=' + installParser.toString(), { minify: true }).code;
  const k = setup(Function('globalThis', js + ';return globalThis.install')({}));
  const d = page('<!doctype bad><div id=x><template shadowrootmode=open><b>hi</b></template></div>', k);
  const el = d.getElementById('x');
  assert.equal(d.compatMode, 'BackCompat');
  assert.equal(el.shadowRoot.innerHTML, '<b>hi</b>');
  assert.equal(k.stateOf(el.shadowRoot).declared, true);
  assert.equal(el.innerHTML, '');
  el.innerHTML = '<template shadowrootmode=open>light</template>';
  assert.equal(el.firstChild.localName, 'template');
  const xml = '<r xmlns="urn:r"><A x="&amp;"><![CDATA[a<b]]></A></r>';
  assert.equal(k.toXml(k.parseXml(xml, 'application/xml')), xml);
  const prefixed = '<root xmlns:p="urn:p"><p:x p:a="1"/></root>';
  assert.equal(k.toXml(k.parseXml(prefixed, 'text/xml')), prefixed);
  assert.equal(k.parseXml('<a></b>', 'text/xml').documentElement.localName, 'parsererror');
});
