// CPU only. Reuse parsed documents for compile() and a compiled page for find().
// Each sample checks the result outside the timed region. No browser or requests.
import { strict as assert } from 'node:assert';
import { compile } from '../src/compile.ts';
import { parseHtml } from '../src/parse.ts';
import { renderFind } from '../src/render.ts';

function measure<T>(name: string, size: number, run: () => T, check: (result: T) => void) {
  const samples: number[] = [];
  for (let trial = -2; trial < 7; trial++) {
    const start = performance.now();
    const result = run();
    const ms = performance.now() - start;
    if (trial >= 0) samples.push(ms);
    check(result);
  }
  samples.sort((a, b) => a - b);
  console.log(name, size, samples[3].toFixed(2), 'ms median');
}

const url = 'https://shop.example/';
const forms = (n: number) => Array.from({ length: n }, (_, i) =>
  `<form action="/cart" method="post"><input type="hidden" name="item" value="${i}"><button>Add</button></form>`).join('');
const links = (n: number) => {
  const items = Array.from({ length: n }, (_, i) => `<a href="/${i}">Item ${i}</a>`).join('');
  return `<nav>${items}${items}</nav>`;
};

const sizes = [500, 2000, 6000];
for (const make of [forms, links]) {
  for (const size of sizes) {
    const doc = parseHtml(make(size));
    measure(make.name, size, () => compile(doc, url, { tier: 'wire' }), page => {
      assert.equal(page.blocks.flatMap(b => b.i).filter(x => typeof x !== 'string').length, size);
      if (make === forms) assert.equal(page.forms.length, size);
    });
  }
}

for (const size of sizes) {
  const rows = Array.from({ length: size - 1 }, (_, i) =>
    `<tr><td>${i < size - 41 ? 'Blue' : 'Green'} mug</td><td>${i}</td><td>$3</td></tr>`).join('');
  const doc = parseHtml(`<table><tr><th>Item</th><th>Count</th><th>Price</th></tr>${rows}</table>`);
  const page = compile(doc, url, { tier: 'wire' });
  measure('table search', size, () => renderFind(page, { seq: 1, seen: {} }, { of: () => 1 }, 'Green', 1000), result => {
    assert.match(result.text, /Item \| Count \| Price/);
    assert.equal(result.text.match(/Green mug/g)?.length, 40);
  });
}
