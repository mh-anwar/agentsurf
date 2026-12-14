// The repeat view after an action shows what changed, in place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHtml } from '../src/parse.ts';
import { compile } from '../src/compile.ts';
import { renderView, type Refs, type ViewState } from '../src/render.ts';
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
