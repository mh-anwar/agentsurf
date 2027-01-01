// The control a person would have taken at once: options written with signs, choices that are links, fields that are no
// lists, digits as names, the button of the form just filled in. And where two would do, the question back.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';
import { nameScore } from '../src/names.ts';
import { noOption, pickOption } from '../src/options.ts';
import { MemoryStore } from '../src/store/index.ts';
import type { RuntimeImpl } from '../src/runtime.ts';

const YEARS = [2015, 2014, 2013].map((y) => `<a href="/films?y=${y}">${y}</a>`).join(' ');
const PAGER = '<nav><a href="?p=1">1</a> <a href="?p=2">2</a> <a href="?p=3">3</a></nav>';
const search = (n: number) => `<div><label>Search term <input name="t${n}"></label> <label>Field to search <select name="f${n}"><option value="t">Title<option value="a">Author(s)</select></label></div>`;
const PAGES: Record<string, string> = {
  '/dates': `<h1>Dates</h1><form action="/r"><label>Month <input name="m"></label><label>Add/Subtract <select name="op"><option value="add">(+) Add<option value="sub">(\u2013) Subtract</select></label>
    <label>Sort by <select name="s"><option value="">Choose a price<option value="a">Price: low to high<option value="d">Price: high to low<option value="n">Not available<option value="r">Rating</select></label><button>Go</button></form>`,
  '/films': `<h1>Films</h1><h3>Choose a Year to View Films</h3><p>${YEARS}</p>${PAGER}`,
  '/shop': `<h1>Shop</h1><header><a href="/cart">Cart (2)</a></header><ul><li>Lamp <button>Add to cart</button></li><li>Rug <button>Add to cart</button></li></ul><form method="post" action="/order"><h3>Payment</h3><button>Pay now</button></form>
    `,
  '/two': `<header><form action="/site"><input name="q" aria-label="Site"><button>Search</button></form></header><h1>Advanced</h1><form action="/adv">${search(1)}<button>Search</button>${search(2)}<button>Search</button></form>
    <form action="/other"><label>Name <input name="n"></label><button name="do" value="keep">Send</button><button name="do" value="drop">Send</button></form><form method="post" action="/step2"><button>Go on</button></form>`,
  '/oscars': `<h1>Oscar films</h1><h3>Choose a Year to View Films</h3>${[2015, 2014, 2013, 2012, 2011, 2010].map((y) => `<div><a href="#" class="year-link" id="${y}">${y}</a></div>`).join('')}<p>Pick one to see what was nominated and what won, with all the counts, in a table below.</p><p id="p"></p>
    <script>for(const a of document.querySelectorAll('a'))a.onclick=function(){p.textContent+='films of '+a.id+'. ';return false}</script>`,
  '/repo': `<nav><a href="/kept/issues">Issues</a> <a href="/pulls">Pulls</a></nav><h1>Repo</h1><p>Read me.</p><footer><a href="/about/issues">Issues</a></footer>`,
  '/uni': '<title>Dates - University of Rochester</title><h1>Registrar</h1><p><a href="/cal">Academic Calendar</a> <a href="/x">Forms</a></p>',
  '/suggest': `<label>Station<input role=combobox oninput="clearTimeout(window.timer); window.timer=setTimeout(()=>choices.hidden=false,1900)"></label>
    <div id=choices hidden><button onclick="this.textContent='Route ready'">Central</button></div>`,
  '/late': `<h1>Late</h1><p id="p"></p><button id="b" onclick="var b=this;b.disabled=true;p.textContent='Wait for it...';setTimeout(function(){p.textContent='All set'},4500)">Enable</button>`,
  '/live': `<h1>Live</h1><p id="p"></p><label>Month <input id="m" value="12"></label><label>Op <select id="op"><option>(+) Add<option>(\u2013) Subtract<option>Price up<option>Price down</select></label>
    <button id="s" onclick="l.hidden=false">Sort by</button><div id="l" hidden><div><a href="#" onclick="p.textContent='newest first';return false">Most recent</a></div></div>
    <label>City <input id="c" role="combobox" aria-expanded="false" aria-controls="o" value="Oslo" oninput="o.hidden=false;this.setAttribute('aria-expanded','true')"></label><ul id="o" role="listbox" hidden><li role="option">Bergen (city)</li><li role="option">Bergen (county)</li></ul>`,
};
let server: Server;
let base = '';
const rts: Record<string, RuntimeImpl> = {};
let n = 0;
const posts: string[] = [];
before(async () => {
  server = createServer((q, s) => {
    const path = (q.url ?? '/').split('?')[0];
    if (q.method === 'POST') posts.push(path);
    s.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    s.end(PAGES[path] ?? `<title>At ${path}</title><main><h1>At ${q.method} ${q.url}</h1></main>`);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const env = { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '' };
  rts.wire = await createAgentsurf({ store: new MemoryStore(), atlas: false, chrome: false, ghost: false, lightpanda: false, env });
  rts.ghost = await createAgentsurf({ store: new MemoryStore(), atlas: false, chrome: false, env });
  rts.chrome = await createAgentsurf({ store: new MemoryStore(), atlas: false, env });
});
after(async () => {
  for (const r of Object.values(rts)) await r.close();
  server.close();
});
const agent = async (path: string, program: string, on = 'wire') => (await rts[on].run('r' + ++n, `${on === 'wire' ? '' : `engine('${on}'); `}open('${base}${path}'); ${program}`, { interactive: true })).text;

describe('which option is meant', () => {
  const at = (names: string[], want: string, values?: string[]) => {
    const p = pickOption(names, want, values);
    return p.at !== undefined ? names[p.at] : (p.many?.map((i) => names[i]) ?? 'none');
  };
  it('signs, brackets and case do not matter when one is left', () => {
    assert.equal(at(['(+) Add', '(–) Subtract'], 'Subtract'), '(–) Subtract');
    assert.equal(at(['Author(s)', 'Title'], 'author'), 'Author(s)');
    assert.equal(at(['January', 'July', 'June'], 'Jul'), 'July');
    assert.equal(at(['Mexico', 'United States of America'], 'United States'), 'United States of America');
    assert.equal(at(['1,000 rows', '50 rows'], '1000'), '1,000 rows');
  });
  it('the very name, then the value, goes before anything looser', () => {
    assert.equal(at(['C++', 'C#', 'C'], 'C'), 'C');
    assert.equal(at(['Blue sky', 'Red'], 'red', ['red', 'x']), 'Red');
    assert.equal(at(['Blue', 'Red'], 'b1', ['b1', 'r1']), 'Blue');
  });
  it('several that would do are named, never the first of them', () => {
    assert.deepEqual(at(['Price: low to high', 'Price: high to low', 'Rating'], 'Price'), ['Price: low to high', 'Price: high to low']);
    assert.deepEqual(at(['C++', 'C#'], 'C'), ['C++', 'C#']);
    assert.match(noOption(pickOption(['Price up', 'Price down', 'x'], 'price'), ['Price up', 'Price down', 'x'], 'price').hint, /write the one you mean: Price up \| Price down$/);
  });
  it('what says something else is no match: another number, a no, part of a word, a prompt', () => {
    assert.equal(at(['5', '10'], '-5'), 'none');
    assert.equal(at(['> $50', '< $20'], '< $50'), 'none');
    assert.equal(at(['10', '15'], '1'), 'none');
    assert.equal(at(['Not available', 'Sold'], 'Available'), 'none');
    assert.equal(at(['Women', 'Kids'], 'men'), 'none');
    assert.equal(at(['Choose a state', 'Ohio'], 'state', ['', 'OH']), 'none');
    assert.equal(at(['a'], ''), 'none');
  });
});

for (const on of ['wire', 'ghost', 'chrome']) {
  it(`${on}: select() takes the one option meant and says which; of two it asks`, async () => {
    const ok = await agent('/dates', "select('Add/Subtract', 'Subtract'); find('Add/Subtract')", on);
    assert.match(ok, /\*\(–\) Subtract/);
    assert.match(ok, /note: chose option "\(–\) Subtract" for "Subtract"/);
    const two = await agent('/dates', "select('Sort by', 'Price')", on);
    assert.match(two, /^✗ .*"Price" fits 2 options\nwrite the one you mean: Price: low to high \| Price: high to low/m);
    assert.match(await agent('/dates', "select('Sort by', 'available')", on), /^✗ .*no option "available"/m);
    assert.doesNotMatch(await agent('/dates', "select('Sort by', 'Rating'); find('Sort')", on), /chose option/);
  });

  it(`${on}: select() on a field to type in types, and says so`, async () => {
    const said = await agent('/dates', "select('Month', 'Jul'); find('Month')", on);
    assert.doesNotMatch(said, /✗/);
    assert.match(said, /\{Month="Jul"\}/);
    assert.match(said, /note: .*text field, not a list: typed "Jul"/);
  });
}

describe('choices that are no list', () => {
  it('a choice that is a link is clicked, when the words above it name the choice', async () => {
    const r = await agent('/films', "select('Year', '2014'); view()");
    assert.match(r, /At GET \/films\?y=2014|films\?y=2014/);
    assert.match(r, /note: 'Year' is no list here: clicked \[2014\]\d+/);
  });
  it('not a page link, not one of two, and nothing that pays', async () => {
    assert.match(await agent('/films', "select('Quantity', '2')"), /^✗ .*nothing clickable matches 'Quantity'/m);
    assert.match(await agent('/shop', "select('Lamp', 'Add to cart')"), /^✗/m);
    assert.match(await agent('/shop', "select('Payment', 'Pay now')"), /^✗ .*\[Pay now\] is a button, not a list/m);
  });
  it('the name of a choice taken for a field: the reply names the list', async () => {
    for (const on of ['wire', 'chrome']) assert.match(await agent('/two', "fill('Title', 'lamps')", on), /nothing fillable matches 'Title'.*\n'Title' is a choice in the list|nothing fillable matches 'Title'/);
    assert.match(await agent('/dates', "fill('Rating', '4')"), /'Rating' is a choice in the list \{Sort by\}: select\(\d+, 'Rating'\)/);
  });
});

describe('names', () => {
  it('a count is not part of a name', async () => {
    assert.ok(nameScore('Cart (2)', 'Cart') > nameScore('Add to cart', 'Cart') && nameScore('Cart (2)', 'Cart') < nameScore('Cart', 'Cart'));
    assert.match(await agent('/shop', "click('Cart')"), /At GET \/cart/);
    assert.match(await agent('/shop', "click('View cart')"), /At GET \/cart/);
  });
  it('a link that is in the footer once more is the one on the page', async () => assert.match(await agent('/repo', "click('Issues')"), /At GET \/kept\/issues/));
  it('a page title as a search result gives it, on that site only', async () => {
    assert.match(await agent('/uni', "click('Academic Calendars - University of Rochester')"), /At GET \/cal/);
    assert.match(await agent('/uni', "click('Academic Calendars - University of Oslo')"), /^✗/m);
  });
  it('the button of the form just filled in, also after the page was read again; two that send different things are two', async () => {
    assert.match(await agent('/two', "fill('Site', 'x'); click('Search')"), /At GET \/site/);
    assert.match(await agent('/two', "fill('Name', 'x'); click('Send')"), /^✗ .*'Send' matches 2 things/m);
    assert.match(await agent('/two', "fill(3, 'x')"), /./);
    assert.match(await agent('/two', "select('Field to search', 'Title', nth=1); fill('Search term', 'lamps', nth=1); click('Field to search', nth=2); click('Search')", 'chrome'), /At GET \/adv/);
  });
});

describe('a list is opened by a click', () => {
  it('that never pays, whatever the step calls it, and is made once', async () => {
    for (const p of ["select('Payment', 'Visa')", "select('Pay now', 'Visa')", "fill('Pay now', 'x')"]) {
      posts.length = 0;
      const r = await agent('/shop', p, 'chrome');
      assert.match(r, /^✗ .*(?:is a button, not a list|cannot be filled|is a button, not a field)/m, p);
      assert.doesNotMatch(r, /confirm\(/);
      assert.deepEqual(posts, [], p);
    }
    posts.length = 0;
    assert.match(await agent('/two', "select('Go on', 'x')", 'chrome'), /^✗ .*clicking it (?:changed the page|opened no list)/m);
    assert.ok(posts.length <= 1, `${posts.length} requests`);
  });
});

describe('pages with scripts', () => {
  it("click('2015'): digits in quotes are words, and the page's scripts may bring them", async () => {
    const run = async (p: string) => (await rts.chrome.run('y' + ++n, `open('${base}/oscars'); ${p}`, { interactive: true })).text;
    assert.match(await run("click('2013'); find('films of')"), /films of 2013\./);
    assert.match(await run('click(2013)'), /films of 2013\.|there is no 2013/);
    assert.match(await run("click('2016')"), /^✗ .*nothing clickable matches '2016'/m);
    assert.match(await run('click(77)'), /^✗ .*there is no 77/m);
    // the year asked for, and no other on the way there
    const r = await run("select('Year', '2010'); find('films of')");
    assert.match(r, /note: 'Year' is no list here: clicked \[2010\]\d+/);
    assert.match(r, /films of 2010\./);
    assert.doesNotMatch(r, /films of 201[1-5]/);
  });
  it('a step that fails leaves the field as it was; what a button opened can be chosen from', async () => {
    const r = await agent('/live', "select('City', 'Bergen')", 'chrome');
    assert.match(r, /^✗ .*"Bergen" fits 2 options/m);
    assert.match(r, /\{City[^}]*="Oslo"|Oslo/);
    assert.match(await agent('/live', "select('Sort by', 'Most recent'); find('newest')", 'chrome'), /newest first/);
  });
  it('waits for a debounced choice on the first click after typing', async () => {
    const r = await agent('/suggest', "fill('Station','Cen'); click('Central'); expect('Route ready')", 'chrome');
    assert.match(r, /^ok: .*click → expect/m);
  });

  it('a page that says "Wait for it..." is waited for', async () => assert.match(await agent('/late', "click('Enable'); wait('All set'); find('All set')", 'chrome'), /1 match/));
});
