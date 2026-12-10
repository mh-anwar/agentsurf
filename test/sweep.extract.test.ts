// Sweep of the extract area (records, collect, pagination, coverage receipts, sitemap): one test per fixed bug.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractRow } from '../src/extract/collect.ts';
import { textBlock } from '../src/blocks.ts';
import type { Page } from '../src/types.ts';

const page = { url: 'https://test.example/' } as Page;

test('money: the amount ends at the number; a rating, count or sentence punctuation after it is not part of it', () => {
  const cases: [string, number, string][] = [
    ['Oak Desk $29.99 4.5 out of 5 stars', 29.99, '$29.99'],
    ['Oak Desk $29.99 128 reviews', 29.99, '$29.99'],
    ['Pine Stool $20 3 left', 20, '$20'],
    ['Only $12.00, while stocks last', 12, '$12.00'],
    ['Price: $1,250.50.', 1250.5, '$1,250.50'],
    ['USD 12.00 2 colours', 12, 'USD 12.00'],
  ];
  for (const [text, value, quote] of cases) {
    const row = extractRow(page, textBlock(text), { price: 'money' });
    assert.equal(row.values.price, value, `${text}: ${JSON.stringify(row)}`);
    assert.equal(row.evidence.price, quote, text);
  }
  // a space that could group thousands stays ambiguous, never a truncated value
  for (const text of ['€1 250,00', '$1 250.00', '$20 100 sold']) {
    const row = extractRow(page, textBlock(text), { price: 'money' });
    assert.equal(row.values.price, null, `${text}: ${JSON.stringify(row)}`);
  }
});
