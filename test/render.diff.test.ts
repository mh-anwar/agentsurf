// The repeat view after an action shows what changed, in place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHtml } from '../src/parse.ts';
import { compile } from '../src/compile.ts';
import { renderFind, renderView, type Refs, type ViewState } from '../src/render.ts';
import type { Page } from '../src/types.ts';

const page = (html: string, title = 'Shop'): Page => compile(parseHtml(`<title>${title}</title>` + html), 'https://shop.example/cart', { tier: 'wire' });
const numbering = (): Refs => {
  const m = new Map<string, number>();
  return { of: (a) => m.get(a.f) ?? (m.set(a.f, m.size + 1), m.size) };
};
/** first view of `a`, then the view of `b` as the result of an action on the same page */
function again(a: Page, b: Page): string {
  const st: ViewState = { seq: 1, seen: {} };
  const refs = numbering();
  renderView(a, st, refs, { budget: 4000 });
  st.seq = 2;
  return renderView(b, st, refs, { budget: 4000, prev: a }).text;
}

const cart = (p1: string, p2: string) =>
  page(`<main><h1>Cart</h1><h3>Blue mug</h3><p>Price: ${p1}</p><button>Remove</button><h3>Red mug</h3><p>Price: ${p2}</p><button>Remove</button></main>`);

test('a changed line is reported where it changed, even when its new text is on the page already', () => {
  const text = again(cart('$10', '$12'), cart('$10', '$10'));
  assert.match(text, /^\(same page; 1 new or changed line, 1 removed, \d+ unchanged\)$/m, text);
  // the change is shown under the item it belongs to, with what it replaced
  assert.match(text, /### Red mug\nPrice: \$10\nremoved: Price: \$12/, text);
  assert.doesNotMatch(text, /Blue mug/, text);
});

test('with no heading between the items, the line above a changed line that reads like another says which one it is', () => {
  const rows = (p1: string, p2: string) => page(`<main><h1>Cart</h1><ul><li>Blue mug</li><li>Price: ${p1}</li><li>Red mug</li><li>Price: ${p2}</li></ul></main>`);
  const text = again(rows('$10', '$12'), rows('$10', '$10'));
  assert.match(text, /# Cart\n- Red mug\n- Price: \$10\nremoved: Price: \$12/, text);
  assert.doesNotMatch(text, /Blue mug/, text);
});

test('an item moved within a list shows up in its new place', () => {
  const list = (xs: string[]) => page(`<main><h1>Queue</h1><ol>${xs.map((x) => `<li>${x}</li>`).join('')}</ol><p>Footer note</p></main>`);
  const text = again(list(['Alpha', 'Bravo', 'Charlie', 'Delta']), list(['Bravo', 'Charlie', 'Alpha', 'Delta']));
  assert.match(text, /\(same page; 1 new or changed line, 1 removed, \d+ unchanged\)/, text);
  assert.match(text, /Alpha/, text);
  assert.match(text, /removed: Alpha/, text);
  assert.doesNotMatch(text, /Bravo|Charlie|Delta|Footer/, text);
});

const shelf = (n: number, cartCount: number) =>
  page(
    `<header><a href="/cart">Cart (${cartCount})</a></header><main><h1>Mugs</h1>` +
      Array.from({ length: n }, (_, k) => `<div><p>Mug</p><p>$10</p><a href="/cart/add">Add to cart</a></div>`).join('') +
      '</main>',
  );

test('many identical rows that did not change are left out of the repeat view', () => {
  const text = again(shelf(40, 0), shelf(40, 1));
  assert.match(text, /\(same page; 1 new or changed line, 1 removed, \d+ unchanged\)/, text);
  assert.match(text, /Cart \(1\)/, text);
  assert.doesNotMatch(text, /Add to cart|Mug/, text);
  assert.ok(text.split('\n').length <= 4, text);
});

test('one row fewer among identical rows is a removal, not "no change"', () => {
  const text = again(shelf(40, 1), shelf(39, 1));
  assert.doesNotMatch(text, /no visible change/, text);
  assert.match(text, /removed: Mug/, text);
  assert.ok(text.split('\n').length <= 6, text);
});

test('unchanged pages refresh the address periodically and always show a change of context', () => {
  const p = page('<main><h1>Cart</h1></main>');
  const st: ViewState = { seq: 1, seen: {} };
  const refs = numbering();
  const show = (next: Page) => renderView(next, st, refs, { budget: 400, prev: p }).text;
  assert.match(show(p), /https:\/\/shop.example\/cart/);
  st.seq++;
  assert.equal(show(p), '(no visible change on the page)');
  st.seq++;
  assert.match(show({ ...p, notes: ['check this notice'] }), /check this notice/);
  for (st.seq++; st.seq <= 10; st.seq++) {
    assert.equal(show(p).includes(p.url), st.seq === 10);
  }
  assert.match(show({ ...p, url: p.url + '#orders' }), /cart#orders/);
  assert.match(show({ ...p, title: 'Orders' }), /Orders — /);
  assert.match(show({ ...p, title: 'Orders', tier: 'chrome' }), /\[chrome\]/);
  const failed = { ...p, status: 503 };
  show(failed);
  assert.match(show(failed), /HTTP 503/);
});

test('find shares identical results within one call only, preserving refs and changed lines', () => {
  const p = page('<main><h1>Catalog</h1>' + [1, 2, 3].map((i) => `<p><a href="/${i}">Book ${i}</a> in stock $10</p>`).join('') + '</main>');
  const st: ViewState = { seq: 1, seen: {} };
  const refs = numbering();
  const find = (q: string) => renderFind(p, st, refs, q, 1000).text;
  const first = find('stock');
  assert.match(first, /\[Book 1\]1/);
  assert.match(first, /\[Book 3\]3/);
  assert.match(find('Book'), /3 matches for 'Book':\n\(same lines as 'stock' above\)/);
  assert.match(find('$'), /same lines as 'stock' above/);
  st.seq++;
  assert.match(find('Book'), /\[Book 3\]3/);
  p.blocks[1].sus = 1;
  assert.match(find('stock'), /⚠ \[Book 1\]1/);
  assert.match(find('Book 2'), /\[Book 2\]2/);
});

test('a repeated code sample in find keeps every heading and preserves any different sample', () => {
  const code = 'settings = {\n  option: "sample",\n  mode: "local",\n  args: ["read", "test", "long enough for a realistic example"]\n}';
  const p = page('<main>' + ['One', 'Two', 'Three'].map((h) => `<h2>${h}</h2><pre>${h === 'Two' ? code.replace('local', 'shared') : code}</pre>`).join('') + '</main>');
  const result = renderFind(p, { seq: 1, seen: {} }, numbering(), 'settings', 2000).text;
  assert.match(result, /3 matches/);
  assert.ok(result.includes('## One\n(code 1)\n```\n' + code + '\n```'), result);
  assert.match(result, /## Two\n```[\s\S]*"shared"/);
  assert.match(result, /## Three\n\(same as code 1\)/);
  assert.equal(result.match(/"local"/g)?.length, 1);
});

test('find shows the answer after the usual prose cutoff, with omissions and warnings intact', () => {
  const p = page(`<main><p>${'intro '.repeat(100)}No refunds after thirty days. ${'postscript '.repeat(70)}</p></main>`);
  p.blocks[0].sus = 1;
  const result = renderFind(p, { seq: 1, seen: {} }, numbering(), 'REFUNDS AFTER', 500);
  assert.match(result.text, /⚠ … intro .*No refunds after thirty days\. postscript .* …$/);
  assert.equal(result.match, 'all');
  assert.ok(result.tokens < 100);
  assert.match(renderView(p, { seq: 2, seen: {} }, numbering(), { budget: 2000, full: true }).text, /intro (?:intro ){99}No refunds/);
});

test('find keeps a late code hit inside a safe fence and makes room for the next result', () => {
  const code = 'irrelevant = false;\n'.repeat(120) + 'before\n```\nneedle = 37;\nafter\n' + 'unrelated = true;\n'.repeat(40);
  const p = page(`<main><h2>Settings</h2><pre>${code}</pre><pre>${code.replace('37', '42')}</pre></main>`);
  const result = renderFind(p, { seq: 1, seen: {} }, numbering(), 'needle', 400);
  assert.match(result.text, /## Settings\n````\n… \(\+\d+ lines above\)/);
  assert.match(result.text, /before\n```\nneedle = 37;\nafter/);
  assert.match(result.text, /needle = 42;[\s\S]*lines below\)\n````$/);
  assert.ok(result.tokens < 400);
});

test('find preserves distant code matches without consuming the intervening lines', () => {
  const code = 'needle = 1;\n' + 'unrelated = true;\n'.repeat(200) + 'needle = 2;';
  const p = page(`<main><pre>${code}</pre></main>`);
  const state = { seq: 1, seen: {} };
  const result = renderFind(p, state, numbering(), 'needle', 200);
  assert.match(result.text, /needle = 1;[\s\S]*190 lines between matches[\s\S]*needle = 2;/);
  assert.ok(result.tokens < 200);
  assert.deepEqual(state.seen, {}, 'excerpt does not mark the entire block read');
});

test('find selects the nearest table heading and rechecks changed figures on the next search', () => {
  const p = page(`<table><tr><th>Item</th><th>Stock</th><th>Price</th></tr>
    <tr><td>Blue</td><td>14</td><td>3</td></tr>
    <tr><td>Colour</td><td>Count</td><td>Cost</td></tr>
    <tr><td>Green mug</td><td>15</td><td>2</td></tr>
    <tr><td>Green jar</td><td>16</td><td>2</td></tr></table>`);
  const find = () => renderFind(p, { seq: 1, seen: {} }, numbering(), 'Green', 500).text;
  const first = find();
  assert.match(first, /Colour \| Count \| Cost\nGreen mug \| 15 \| 2\nGreen jar \| 16 \| 2/);
  assert.doesNotMatch(first, /Stock/);
  p.blocks[2].i = ['Yellow | 4 | 2'];
  const next = find();
  assert.match(next, /Item \| Stock \| Price/);
  assert.doesNotMatch(next, /Colour|Yellow/);
});

test('find continues below the 40-hit cap in the same list order, with stable controls', () => {
  const items = Array.from({ length: 61 }, (_, i) =>
    '<li><a href="/' + i + '">Garden ' + (i + 1) + '</a> ' + (i % 5 ? 'Seeds' : 'A longer description of the growing season') + '</li>');
  const p = page('<main><ul>' + items.join('') + '</ul></main>');
  const refs = numbering();
  const find = (from?: number) => renderFind(p, { seq: 1, seen: {} }, refs, 'garden', 2000, from).text;
  const first = find();
  assert.match(first, /61 matches for 'garden', first 40 shown.*next: from=41/);
  const last = find(41);
  assert.match(last, /41-61 of 61 matches for 'garden'/);
  assert.doesNotMatch(last, /next: from=/);
  assert.deepEqual(Array.from((first + last).matchAll(/Garden (\d+)\]/g), m => Number(m[1])), items.map((_, i) => i + 1));
  assert.equal(find(41), last);
  assert.throws(() => find(62), /only 61/);
});

test('find offsets count ranked hits after phrase filtering, excluding headings and looser hits', () => {
  const p = page('<main><h2>Offers</h2><p>Green tea for two with a snack</p><p>Green tea</p><p>Green mint tea</p></main>');
  const result = renderFind(p, { seq: 1, seen: {} }, numbering(), 'green tea', 500, 2);
  assert.match(result.text, /2 of 2 matches.*1 looser match left out/);
  assert.match(result.text, /## Offers\nGreen tea for two/);
  assert.doesNotMatch(result.text, /Green mint tea|\nGreen tea$/);
  assert.equal(result.match, 'all');
});

test('continuing a partial match keeps its warning and gives no false evidence', () => {
  const p = page('<p>Notebook in stock</p><p>Spiral binding available</p>');
  const result = renderFind(p, { seq: 1, seen: {} }, numbering(), 'spiral notebook', 500, 2);
  assert.match(result.text, /no line .*closest 2 of 2/);
  assert.equal(result.match, 'some');
  assert.equal(result.partial, true);
});

test('a continued table search keeps the column labels and each intervening group', () => {
  const rows = ['North', 'South', 'West'].map(name =>
    '<tr><th colspan="3">' + name + '</th></tr>' +
    '<tr><td>Green cup</td><td>2</td><td>8</td></tr><tr><td>Green pot</td><td>1</td><td>7</td></tr>');
  const p = page('<table><tr><th>Item</th><th>Stock</th><th>Price</th></tr>' + rows.join('') + '</table>');
  const result = renderFind(p, { seq: 1, seen: {} }, numbering(), 'Green', 500, 3);
  assert.match(result.text, /Item \| Stock \| Price/);
  assert.doesNotMatch(result.text, /North/);
  assert.match(result.text, /South\nGreen cup[^]*West\nGreen cup/);
});

test('the evidence describes the returned batch when only earlier matches have every word', () => {
  const p = page('<p>Salmon and rice</p><p>Rice pudding</p>');
  const result = renderFind(p, { seq: 1, seen: {} }, numbering(), 'salmon rice', 500, 2);
  assert.match(result.text, /only partial matches in this batch/);
  assert.match(result.text, /Rice pudding/);
  assert.equal(result.match, 'some');
});
