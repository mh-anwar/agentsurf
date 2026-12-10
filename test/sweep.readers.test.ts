// Sweep: edge inputs for the JSON, feed, CSV and markdown readers.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readCsv, readFeed, readJson, readMarkdown } from '../src/readers/index.ts';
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
  // year-range values that are not in column order are a data row (calories, elevations)
  assert.equal(lines(csv('Pizza,2000,1850\nSalad,300,450\n'))[0], 'col1 | col2 | col3');
  assert.equal(lines(csv('Peak,1850,1920\nHill,300,450\n'))[0], 'col1 | col2 | col3');
  assert.equal(lines(csv('Country,2010,2000,1990\nA,1,2,3\n'))[0], 'Country | 2010 | 2000 | 1990');
});

const rss = (items: string) => readFeed({ url: 'https://m.example/@a.rss', contentType: 'application/rss+xml', text: `<rss version="2.0"><channel><title>A</title>${items}</channel></rss>` });

test('feed: an untitled item is titled by the start of its text, and the summary goes on from there', () => {
  // CJK text has no spaces: the title used to be the whole text, then repeated in the summary
  const cjk = '今日は天気がとても良いので公園に散歩に行きました。'.repeat(8);
  const out = rss(`<item><link>https://m.example/1</link><description>${cjk}</description></item>`);
  const [title, summary] = lines(out)[2].split(' | ');
  assert.equal(title, cjk.slice(0, 90) + '…');
  assert.ok(summary.startsWith('…' + cjk.slice(90, 120)), summary);
  const latin = 'word '.repeat(30).trim();
  const row = lines(rss(`<item><link>https://m.example/2</link><description>${latin}</description></item>`))[2];
  assert.equal(row, `${'word '.repeat(18).trim()}… | …${'word '.repeat(12).trim()}`);
});

test('feed: Atom xhtml content keeps its paragraph and list boundaries', () => {
  const out = readFeed({
    url: 'https://a.example/feed',
    contentType: 'application/atom+xml',
    text: `<feed xmlns="http://www.w3.org/2005/Atom"><title>T</title><entry><title>E1</title><link href="/e1"/><updated>2024-01-02T10:00:00Z</updated>
      <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>First para.</p><p>Second para</p><ul><li>one</li><li>two</li></ul></div></content></entry>
      <entry><title>E2</title><link href="/e2"/><updated>2024-01-03T10:00:00Z</updated><summary type="xhtml"><xhtml:div xmlns:xhtml="http://www.w3.org/1999/xhtml"><xhtml:p>Alpha</xhtml:p><xhtml:p>Beta</xhtml:p></xhtml:div></summary></entry></feed>`,
  });
  assert.equal(lines(out)[2], '2024-01-02 | E1 | First para. Second para; one; two');
  assert.equal(lines(out)[3], '2024-01-03 | E2 | Alpha; Beta');
});

const mdLine = (s: string) => lines(readMarkdown({ url: 'https://x.example/a.md', contentType: 'text/markdown', text: s })).join('\n');

test('markdown: a lone * or ** with no partner is text (5*3, *.ts, Footnote*), paired ones are emphasis', () => {
  // two intraword stars do pair up, as in CommonMark (5<em>3 = 15, so x</em>y)
  assert.equal(mdLine('5*3 = 15, so x*y > 0'), '53 = 15, so xy > 0');
  assert.equal(mdLine('Width is 5*3 = 15'), 'Width is 5*3 = 15');
  assert.equal(mdLine('Match *.ts files'), 'Match *.ts files');
  assert.equal(mdLine('Footnote* applies'), 'Footnote* applies');
  assert.equal(mdLine('a **b c'), 'a **b c');
  assert.equal(mdLine('a*b*c, *it*, **bold**, ***both*** and _under_ but snake_case'), 'abc, it, bold, both and under but snake_case');
  assert.equal(mdLine('*outer **inner** outer*'), 'outer inner outer');
  assert.equal(mdLine('one ~~two~~ three ~~ four'), 'one two three ~~ four');
});

test('JSON Lines cut mid-record (a truncated body) keeps the complete records', () => {
  const recs = Array.from({ length: 4 }, (_, i) => JSON.stringify({ id: i, name: `n${i}`, ok: i % 2 === 0 }));
  const out = readJson({ url: 'https://x.example/a.jsonl', contentType: 'application/x-ndjson', text: recs.join('\n') + '\n{"id": 4, "na' });
  assert.equal(out.kind, 'json');
  assert.deepEqual(out.notes, ['JSON Lines, 4 records (last line cut off, skipped)']);
  assert.equal(lines(out).find((l) => l.startsWith('id | '))!, 'id | name | ok');
  // a bad line that is not the last one, or a complete last line, is still invalid
  assert.equal(readJson({ url: 'https://x.example/a.jsonl', contentType: 'application/json', text: '{"a":1}\n{"a":\n{"a":3}' }).kind, 'text');
  assert.equal(readJson({ url: 'https://x.example/a.jsonl', contentType: 'application/json', text: '{"a":1}\n{"a":2}\nnot json\n' }).kind, 'text');
});

test('feed: a date without a time gets no invented 00:00 when other items show times', () => {
  const entry = (t: string, d: string) => `<entry><title>${t}</title><link href="/${t}"/><updated>${d}</updated></entry>`;
  const out = readFeed({
    url: 'https://a.example/feed',
    contentType: 'application/atom+xml',
    text: `<feed xmlns="http://www.w3.org/2005/Atom"><title>T</title>${entry('E1', '2024-01-02')}${entry('E2', '2024-01-02')}${entry('E3', '2024-01-02T09:30:00Z')}${entry('E4', 'March 5, 2024')}</feed>`,
  });
  assert.deepEqual(lines(out).slice(2), ['2024-01-02 | E1', '2024-01-02 | E2', '2024-01-02 09:30 | E3', '2024-03-05 | E4']);
});

test('feed: a date-only RSS pubDate in GMT keeps its day on any machine timezone', () => {
  const tz = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles'; // west of UTC, where GMT midnight is the day before
  try {
    const out = readFeed({ url: 'https://a.example/rss', contentType: 'application/rss+xml', text: '<rss version="2.0"><channel><title>T</title><item><title>I</title><link>https://a.example/i</link><pubDate>Tue, 05 Mar 2024 GMT</pubDate></item></channel></rss>' });
    assert.equal(lines(out)[2], '2024-03-05 | I');
  } finally {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
});
