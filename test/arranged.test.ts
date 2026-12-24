// search() says how the results it leads to are sorted and narrowed, from the page's own controls; and nothing when it has none.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compile, parseHtml } from '../src/index.ts';
import { arranged } from '../src/arranged.ts';
import type { Act } from '../src/types.ts';

const list = '<ul><li><a href="/a">Kettle one, a long review of it</a> 2 Feb</li><li><a href="/b">Kettle two, a long review of it</a> 3 Dec</li></ul>';
const say = (controls: string, url = 'https://shop.example/s?q=kettle') => {
  const page = compile(parseHtml(`<!doctype html><title>Search</title><nav><a href="/latest">Latest</a> <a href="/trending">Trending</a></nav><main><h1>Results</h1>${controls}${list}</main>`), url, { tier: 'wire' });
  const seen: Act[] = [];
  const text = arranged(page, (a) => (seen.includes(a) ? seen.indexOf(a) + 1 : seen.push(a)));
  return { text, seen };
};

describe('how results are sorted', () => {
  it('a select', () => {
    const r = say('<label>Sort by <select name=s><option selected>Relevance</option><option>Newest first</option><option>Price: low to high</option></select></label>');
    assert.equal(r.text, "sorted by relevance; select(1, 'Newest first') sorts by date");
    assert.equal(r.seen[0].k, 'select');
    assert.equal(say('<select aria-label="Sort"><option>Best match</option><option selected>Newest</option></select>').text, 'sorted by date');
    assert.equal(say('<select aria-label="Sort"><option>Newest</option><option selected>Price: low to high</option></select>').text, "sorted by price: low to high; select(1, 'Newest') sorts by date");
  });
  it('links side by side: the chosen one is text, or marked, or nothing says which', () => {
    const r = say('<p>Sort by: Relevance | <a href="?sort=new">Newest</a></p>');
    assert.equal(r.text, 'sorted by relevance; [Newest]1 sorts by date');
    assert.equal(r.seen[0].l, 'Newest');
    assert.equal(say('<p>Sort By:</p><p><a href="?s=n">Newest</a> <a href="?s=o">Oldest</a> <a href="?s=r">Relevance</a></p>').text, '[Newest]1 sorts by date');
    assert.equal(say('<p><a href="?sort=date">Date</a> <a href="?sort=relevance">Relevance</a></p>', 'https://shop.example/s?q=kettle&sort=relevance').text, 'sorted by relevance; [Date]1 sorts by date');
  });
  it('a button that opens the choices', () => {
    assert.equal(say('<button onclick="1">Sort by: Relevance</button>').text, 'sorted by relevance; [Sort by: Relevance]1 changes that');
    assert.equal(say('<p>Sort by</p><button aria-haspopup=listbox onclick="1">Relevance</button>').text, 'sorted by relevance; [Relevance]1 changes that');
    assert.equal(say('<button onclick="1">Sort by: Newest</button>').text, 'sorted by date');
  });
  it('only the choice made is to be read', () => {
    assert.equal(say('<div>Relevance</div>').text, 'sorted by relevance');
    assert.equal(say('<div>Posted</div>', 'https://shop.example/s?q=kettle&sort[field]=posted_at').text, 'sorted by date');
    assert.equal(say('<div>Posted</div>').text, undefined);
  });
  it('German and French', () => {
    assert.equal(say('<select aria-label="Sortieren nach"><option selected>Relevanz</option><option>Neueste zuerst</option></select>').text, "sorted by relevance; select(1, 'Neueste zuerst') sorts by date");
    assert.equal(say('<p>Trier par : <a href="?a">Pertinence</a> <a href="?b">Plus récents</a></p>').text, '[Plus récents]1 sorts by date');
  });
});

describe('how results are narrowed', () => {
  it('periods to choose from, and the one chosen', () => {
    assert.equal(say('<p>Date</p><p><a href="?d=w">Last week</a> <a href="?d=m">Last 30 days</a> <a href="?d=y">Last year</a></p>').text, '[Last week]1 [Last 30 days]2 [Last year]3 narrow by date');
    assert.equal(say('<select aria-label=Date><option>Any time</option><option selected>Past month</option><option>Past year</option></select>').text, 'only past month');
  });
  it('the place a field holds', () => {
    assert.match(say('<form action="/s"><input name=loc aria-label="Choose a location" value="Durham"></form>').text!, /^for Durham \(\{Choose a location\}1\)$/);
  });
});

describe('a page without such controls', () => {
  it('gets no word, whatever its menus and results say', () => {
    assert.equal(say('').text, undefined, 'a menu with "Latest" and "Trending"');
    assert.equal(say('<p><a href="/latest">Latest</a> · <a href="/popular">Popular</a></p>').text, undefined, 'sections of the site');
    assert.equal(say('<p>Sorted out: <a href="/k">how we sort our kettles by hand and why the newest is not the best</a></p>').text, undefined, 'an article');
    assert.equal(say('<p>The best was made last week.</p><a href="/x">Last week in kettles, a round-up</a>').text, undefined);
  });
});
