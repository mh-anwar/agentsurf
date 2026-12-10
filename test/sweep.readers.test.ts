// Sweep: edge inputs for the JSON, feed, CSV and markdown readers.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readCsv } from '../src/readers/index.ts';
import { lines } from './fixtures/readers/helpers.ts';

const csv = (text: string) => readCsv({ url: 'https://x.example/d.csv', contentType: 'text/csv', text });

test('CSV: a header of years over a label column is a header, not a data row', () => {
  const out = csv('Country,2020,2021,2022\nFrance,1.5,2.5,3\nSpain,4,5,6\nItaly,7,8,9\n');
  assert.deepEqual(lines(out), ['Country | 2020 | 2021 | 2022', 'France | 1.5 | 2.5 | 3', 'Spain | 4 | 5 | 6', 'Italy | 7 | 8 | 9']);
  assert.deepEqual(out.notes, ['CSV: 3 rows × 4 columns']);
  // pandas-style: an unnamed index column
  assert.equal(lines(csv(',2019,2020\nGDP,1,2\nCPI,3,4\n'))[0], 'col1 | 2019 | 2020');
  // years in the data rows too: no header (the first row is a record like the others)
  assert.equal(lines(csv('Paris,2019,2020\nLyon,2018,2021\nNice,2017,2022\n'))[0], 'col1 | col2 | col3');
  assert.equal(lines(csv('1,2,3\n4,5,6\n'))[0], 'col1 | col2 | col3');
});
