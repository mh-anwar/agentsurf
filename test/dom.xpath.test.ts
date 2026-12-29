import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createGhostEngine } from '../src/engines/ghost/index.ts';
import { serve, html, makeCtx, byId, textOf } from './ghost.helpers.ts';

const fixture = '<main lang="en-US"><ul id="a"><li id="one" data-n="2">Alpha</li><li id="two" data-n="3"><b>Beta</b></li><li id="three">Gamma</li></ul><!--note--><ul id="b"><li id="four">Delta</li></ul></main>';
async function page(body: string, code: string) {
  const srv = await serve({ '/': html(body + `<pre id="out"></pre><script>
    try { document.getElementById("out").textContent = encodeURIComponent(JSON.stringify((() => { ${code} })())) }
    catch (e) { document.getElementById("out").textContent = encodeURIComponent(JSON.stringify(String(e))) }
  </script>`) });
  const engine = createGhostEngine({});
  try {
    const loaded = await engine.open(makeCtx(), { url: srv.url + '/' });
    return JSON.parse(decodeURIComponent(textOf(byId(loaded.doc!.root, 'out'))));
  } finally {
    await engine.close();
    await srv.close();
  }
}

test('htmx hx-on scan, compiled expression reuse and iterator invalidation', async () => {
  const result = await page('<main><p hx-on:click="go"></p><p data-hx-on-load="ok"></p><p></p></main>', `
    const e = new XPathEvaluator();
    const expr = e.createExpression('.//*[@*[starts-with(name(), "hx-on:") or starts-with(name(), "hx-on-") or starts-with(name(), "data-hx-on:") or starts-with(name(), "data-hx-on-")]]');
    const root = document.querySelector('main');
    const it = expr.evaluate(root, XPathResult.ORDERED_NODE_ITERATOR_TYPE, null);
    const snap = expr.evaluate(root, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE);
    const out = [expr instanceof XPathExpression, it instanceof XPathResult, it.invalidIteratorState,
      it.iterateNext() === root.firstChild, it.iterateNext() === root.children[1], it.iterateNext()];
    root.firstChild.removeAttribute('hx-on:click');
    out.push(it.invalidIteratorState, snap.snapshotLength, snap.snapshotItem(0) === root.firstChild, snap.snapshotItem(2));
    try { it.iterateNext() } catch (e) { out.push(e.name) }
    out.push(expr.evaluate(root, 9).singleNodeValue === root.children[1]);
    return out;
  `);
  assert.deepEqual(result, [true, true, false, true, true, null, true, 2, true, null, 'InvalidStateError', true]);
});

function read(d: any, source: string) {
  const r = d.evaluate(source, d, null, 0, null);
  if (r.resultType === 1) return String(r.numberValue);
  if (r.resultType === 2) return r.stringValue;
  if (r.resultType === 3) return r.booleanValue;
  const items = [];
  for (let n; (n = r.iterateNext());) items.push([n.nodeName, n.id || n.nodeValue || '']);
  return items;
}

test('XPath differential against jsdom on the same HTML tree', async () => {
  const expressions = [
    '/', '/html', '/html/body/main', '//ul', '//li', '//missing', '//main/*', '//ul/li/b', '//li/text()', '//main/comment()',
    '//ul/node()', '//li/@id', '//@data-n', '//li/@*', '//li[1]', '//li[last()]', '//li[position()=2]', '//li[position()<3]',
    '(//li)[2]', '(//li)[last()]', '//li[@data-n]', '//li[not(@data-n)]', '//li[b]', '//li[.="Alpha"]', '//*[@id="two"]',
    '//li[contains(.,"a")]', '//li[starts-with(@id,"t")]', '//li[@data-n>2]', '//li[@id="one" or @id="two"]',
    '//li[@id and b]', '//b/..', '//b/parent::li', '//b/ancestor::ul', '//b/ancestor-or-self::*', '//b/self::b',
    '//main/child::ul', '//ul/descendant::b', '//b/descendant-or-self::node()', '//b/following::li', '//b/preceding::li',
    '//li[@id="two"]/following-sibling::*', '//li[@id="three"]/preceding-sibling::li[1]', '//li/attribute::data-n',
    '//b | //li', '//li | //li', 'count(//li)', 'count(//missing)', 'string(//b)', 'string(//missing)', 'string(//li/@id)',
    'boolean(//b)', 'boolean(//missing)', 'true()', 'false()', 'not(false())', 'true() and false()', 'false() or true()',
    'concat("a","b","c")', 'starts-with("abc","ab")', 'contains("abc","z")', 'substring-before("abc","b")',
    'substring-after("abc","b")', 'substring("12345",2,3)', 'string-length("hello")', 'normalize-space("  a  b  ")',
    'translate("abc","ac","AC")', 'number("42")', 'number(true())', 'sum(//@data-n)', 'floor(2.7)', 'ceiling(2.1)', 'round(2.5)',
    '1+2*3', '(1+2)*3', '-3 + 4', '7 div 2', '9 mod 4', '2=2', '2!=3', '3>=3', '4<2', '3<=4', '4>1',
    'string(false())', 'string(12.5)', 'number("bad")', 'boolean(0)', 'boolean("")',
  ];
  const dom = new JSDOM(html(fixture));
  try {
    const actual = await page(fixture, `return ${JSON.stringify(expressions)}.map(x => (${read})(document, x))`);
    assert.ok(Array.isArray(actual), String(actual));
    for (const [i, source] of expressions.entries()) assert.deepEqual(actual[i], read(dom.window.document, source), source);
  } finally {
    dom.window.close();
  }
});

test('all result types, attributes, XPath syntax and conversion rules', async () => {
  const result = await page(fixture, `
    const x = (s, type = 0) => document.evaluate(s, document, null, type, null);
    const attr = document.getElementById('one').getAttributeNode('data-n');
    const out = Array.from({length:10}, (_,type) => {
      const r = x('//LI/@DATA-N', type);
      if (type === 1) return r.numberValue;
      if (type === 2) return r.stringValue;
      if (type === 3) return r.booleanValue;
      return (type < 6 ? r.iterateNext() : type < 8 ? r.snapshotItem(0) : r.singleNodeValue) === attr;
    });
    out.push(document.evaluate('..', attr, null, 9).singleNodeValue.id);
    for (const s of ['', '//', '//*[', 'bad::x', 'foo()', 'count()', '1 2', '$var', '//@', 'node("x")', '1 +', '/a/']) {
      try { document.createExpression(s); out.push(s) } catch (e) { out.push(e instanceof DOMException && e.name === 'SyntaxError') }
    }
    return out;
  `);
  assert.deepEqual(result, [true, 2, '2', true, true, true, true, true, true, true, 'one', ...Array(12).fill(true)]);
});

// jsdom counts UTF-16 units, returns no namespace nodes, and ignores HTML lang.
// Use explicit expectations for Unicode code points, in-scope namespaces and HTML.
test('XPath conversions, language, node-set comparisons and reverse axis order', async () => {
  const cases = [
    ['string-length("🙂")', '1'], ['substring("a🙂b",2,1)', '🙂'], ['substring("12345",0,3)', '12'],
    ['number("1e2")', 'NaN'], ['string(1 div 10000000)', '0.0000001'], ['string(1000000000000000000000)', '1000000000000000000000'],
    ['string(-0)', '0'], ['string(1 div round(-0.5))', '-Infinity'], ['normalize-space("  x  y  ")', '  x y  '],
    ['count(//li[lang("EN")])', '4'], ['count(id("three one one"))', '2'], ['name(//LI)', 'li'],
    ['//li = //li', 'true'], ['//li != //li', 'true'], ['//missing != "x"', 'false'], ['//missing = false()', 'true'],
    ['//li/@data-n < 3', 'true'], ['4 > //li/@data-n', 'true'], ['//li/@data-n = 3', 'true'],
    ['//b/ancestor::*[1]/@id', 'two'], ['name((//b/ancestor::*)[1])', 'html'],
    ['//li[@id="four"]/preceding::li[1]/@id', 'three'], ['//li/@id/following::b', 'Beta'],
    ['count(//li/ancestor::ul | //ul)', '2'], ['(//li/@id | //li)[2]', 'one'],
  ];
  const result = await page(fixture, `return ${JSON.stringify(cases.map(c => c[0]))}.map(s => document.evaluate(s, document, null, 2).stringValue)`);
  assert.deepEqual(result, cases.map(c => c[1]));
});

test('XML prefixes bind per expression, namespace nodes, processing instructions and CDATA', async () => {
  const result = await page('', `
    const doc = new DOMParser().parseFromString('<r xmlns:p="urn:a" xmlns:q="urn:b"><p:X p:k="yes">a<![CDATA[b]]>c</p:X><q:X/><?info data?></r>', 'application/xml');
    const resolver = doc.createNSResolver(doc.documentElement);
    const s = source => doc.evaluate(source, doc, resolver, 2).stringValue;
    const a = doc.createExpression('//p:X', resolver);
    const b = doc.createExpression('//p:X', () => 'urn:b');
    const out = [a.evaluate(doc, 9).singleNodeValue.prefix, b.evaluate(doc, 9).singleNodeValue.prefix,
      s('name(//p:X)'), s('local-name(//p:X)'), s('namespace-uri(//p:X)'), s('count(//p:x)'), s('//p:*/@p:k'),
      s('count(/r/@*)'), s('/r/namespace::p'), s('count(//p:X/namespace::*)'), s('count(//p:X/text())'),
      s('//p:X/text()'), s('//processing-instruction("info")'), s('name(//processing-instruction())')];
    try { doc.createExpression('//missing:X') } catch (e) { out.push(e.name) }
    return out;
  `);
  assert.deepEqual(result, ['p', 'q', 'p:X', 'X', 'urn:a', '0', 'yes', '0', 'urn:a', '3', '1', 'abc', 'data', 'info', 'NamespaceError']);
});
