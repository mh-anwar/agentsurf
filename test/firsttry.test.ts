// The first try: names, quotes and section titles as agents really write them, and what must still be refused.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { parseProgram } from '../src/dsl.ts';
import { createAgentsurf } from '../src/index.ts';
import { anyField, cutShort, nameScore, PART, pasted, withoutRole } from '../src/names.ts';
import { MemoryStore } from '../src/store/index.ts';
import type { RuntimeImpl } from '../src/runtime.ts';

const PAGES: Record<string, string> = {
  '/shop': `<title>Shop</title><nav><a href="/women">Women</a> <a href="/menu">Menu</a> <a href="/history">Order history</a></nav><main><h1>Shop</h1>
    <form action="/find"><input name="q" placeholder="Search products"><button>Go</button></form>
    <ul><li><a href="/p/1?k=wool+socks">Children’s Café Set</a></li><li><a href="/p/2?k=wool+socks">Rug &amp; Mat</a></li>
    <li><a href="/p/3?k=wool+socks">Aurora VivoLamp Stand...</a></li><li><a href="/p/4?k=wool+socks">Phone 18 Pro</a></li>
    <li><a href="/p/5?k=wool+socks">History of rugs</a></li></ul>
    <form method="post" action="/buy"><button>Buy now</button></form></main>`,
  '/two': `<title>Two</title><main><h1>Two</h1><p>Red kettle <a href="/r?id=1">Details</a></p><p>Blue kettle <a href="/r?id=2">Details</a></p>
    <ul><li><a href="/a/spec">Spec</a></li></ul><ul><li><a href="/b/spec">Spec</a></li></ul></main><footer><a href="/c">Details</a></footer>`,
  '/doc': `<title>Doc</title><main><h1>Guide</h1><p>Intro.</p><h2>Set-up &amp; first run</h2><p>Plug it in.</p><h2>Team Schedule 2025-26</h2><p>Mon: rest.</p>
    <h2>Notes</h2><p>Before.</p><p>Abstract: lamps are bright.</p><p>More on lamps.</p><h2>End</h2><p>Bye.</p></main>`,
  '/prices': `<title>Prices</title><main><h1>Prices</h1><ul>${[['Lamp', '£14.19'], ['Rug', '£20.00'], ['Kettle', '₹900'], ['Mug', '9.50€'], ['Gift card', 'free']].map(([a, b]) => `<li><a href="/i/${a}">${a}</a> <span>${b}</span></li>`).join('')}</ul></main>`,
  '/qty': `<title>Qty</title><main><h1>Cart</h1><form method="get" action="/less"><button>\u2212</button></form><form method="get" action="/more"><button>+</button></form><p><a href="/x">Pre-order - now</a></p></main>`,
  '/form': `<title>Form</title><main><h1>Form</h1><form action="/find"><label>E-mail address <input name="mail" type="email"></label><label>Title type <select name="tt"><option>is<option>has</select></label>
    <label>Title query <input name="t"></label><label><input type="checkbox" name="n"> Newsletter</label></form></main>`,
};

let server: Server;
let base = '';
let rt: RuntimeImpl;
let n = 0;
before(async () => {
  server = createServer((q, s) => {
    const path = (q.url ?? '/').split('?')[0];
    s.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    s.end(PAGES[path] ?? `<title>At ${path}</title><main><h1>At ${q.method} ${q.url}</h1></main>`);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  rt = await createAgentsurf({ store: new MemoryStore(), atlas: false, chrome: false, ghost: false, lightpanda: false, env: { AGENTSURF_ALLOW_PRIVATE: '1' } });
});
after(async () => {
  await rt.close();
  server.close();
});
const agent = async (path: string, program: string) => (await rt.run('f' + ++n, `open('${base}${path}'); ${program}`, { interactive: true })).text;

describe('names', () => {
  it('the same name spelled another way is that name, a longer word around it is not', () => {
    for (const [name, want] of [['Children’s Café', "children's cafe"], ['Rug & Mat', 'Rug and Mat'], ['Login', 'log in'], ['E-mail', 'Email'], ['Womens Fiction', "Women's Fiction"]]) assert.ok(nameScore(name, want) >= 97, name);
    assert.ok(nameScore('Driving licences', 'Driving licence') >= 70);
    for (const [name, want] of [['Women', 'Men'], ['Menu', 'men'], ['Lighthouse', 'light'], ['Installer', 'all']]) assert.ok(nameScore(name, want) <= PART, name);
    assert.ok(nameScore('Python :: Free Threading :: 2 - Beta', 'Python 2') <= PART);
    assert.ok(nameScore('Python :: 3.12', 'Python 3.12') > PART);
    assert.ok(nameScore('os.stat()', 'os.stat') > nameScore('os.stat_result', 'os.stat'));
    // two names on one page that differ in a dash stay two
    assert.ok(nameScore('Results – Oslo', 'Results – Oslo') > nameScore('Results - Oslo', 'Results – Oslo'));
    // scripts without spaces have no words to stand inside of
    assert.ok(nameScore('東京都の天気', '天気') > PART);
  });
  it('reads the notation of the page view, role words, cut names and plain "search box"', () => {
    assert.deepEqual(pasted('[Sign in]12'), { name: 'Sign in', n: 12 });
    assert.deepEqual(pasted('{Search="wool"}3'), { name: 'Search', n: 3 });
    assert.deepEqual(pasted('{Sort: *New|Old}4'), { name: 'Sort', n: 4 });
    assert.equal(pasted('Sign in'), undefined);
    assert.equal(withoutRole('Sign in button'), 'sign in');
    assert.equal(withoutRole('Sign in'), undefined);
    assert.ok(cutShort('Aurora VivoLamp Stand...', 'Aurora VivoLamp Standing 40W'));
    assert.ok(!cutShort('Aurora...', 'Aurora VivoLamp'));
    assert.ok(anyField('Enter a search term') && anyField('Search shop', 'www.shop.example') && !anyField('Search reviews'));
  });
});

describe('quotes', () => {
  const p = (src: string) => parseProgram(src).map((s) => [s.verb, ...s.args]);
  it("an apostrophe in a '…' value is one when it can be nothing else", () => {
    assert.deepEqual(p("search('men's shoes size 7'); find('shoes')"), [['search', "men's shoes size 7"], ['find', 'shoes']]);
    assert.deepEqual(p("click('Runners' shoes'); select('Men's', 'Women's')"), [['click', "Runners' shoes"], ['select', "Men's", "Women's"]]);
    // a comma left out is still two values
    assert.deepEqual(p("find('James' 'b')"), [['find', 'James', 'b']]);
    assert.throws(() => p("fill('Name', 'abc); click('Buy')"), /quote problem/);
  });
  it('a label copied with its brackets is no CSS selector', () => {
    assert.deepEqual(p("click('[Grammar]4'); click('[Grammar]')"), [['click', '[Grammar]4'], ['click', '[Grammar]']]);
    assert.equal(parseProgram("click('[required]')")[0].opts.css, '[required]');
  });
});

describe('targets', () => {
  it('finds the control the words can only mean', async () => {
    assert.match(await agent('/shop', "click(\"Children's Cafe Set\")"), /At GET \/p\/1/);
    assert.match(await agent('/shop', "click('Rug and Mat link')"), /At GET \/p\/2/);
    assert.match(await agent('/shop', "click('[Rug & Mat]')"), /At GET \/p\/2/);
    const cut = await agent('/shop', "click('Aurora VivoLamp Stand 40W black')");
    assert.match(cut, /At GET \/p\/3/);
    assert.match(cut, /note: took \[Aurora VivoLamp Stand\.\.\.\]\d+ for 'Aurora/);
    assert.match(await agent('/shop', "fill('Enter a search term', 'rug'); submit()"), /At GET \/find\?q=rug/);
    assert.match(await agent('/form', "fill('Title', 'x'); fill('Email', 'a@b.co')"), /Title query="x"/);
    assert.match(await agent('/form', "select('is', 'has')"), /\* ?has|\*has/);
  });
  it('refuses what is another name, and never guesses a button', async () => {
    // "Women" and "Menu" hold "men"; every address on the page holds "wool" and "socks"
    for (const t of ['Men', 'wool+socks', 'Phone 18 Pro Max', 'Buy now and pay later', 'History']) {
      const r = await agent('/shop', `click('${t}')`);
      assert.match(r, /✗ click/, t);
      assert.doesNotMatch(r, /At (GET|POST)/, t);
    }
    assert.match(await agent('/shop', "fill('Search reviews', 'x')"), /✗ fill/);
    assert.match(await agent('/form', "fill('Password', 'x')"), /✗ fill/);
  });
  it('a miss says what is there: the words as text, or the fields', async () => {
    assert.match(await agent('/two', "click('Red kettle')"), /it is text here, not a control: "Red kettle/);
    assert.match(await agent('/form', "fill('Zip code', '1')"), /Fields here: \[E-mail address\]\d+/);
  });
  it('says what tells the candidates apart', async () => {
    const r = await agent('/two', "click('Details')");
    assert.match(r, /\[Details\]\d+ after "Red kettle"\n\[Details\]\d+ after "Blue kettle"\n\[Details\]\d+ \(footer\)/);
    assert.match(await agent('/two', "click('Spec')"), /\[Spec\]\d+ → \/a\/spec\n\[Spec\]\d+ → \/b\/spec/);
  });
});

describe('looks', () => {
  it("read('…') falls back to the heading or line that is meant, and says so", async () => {
    assert.match(await agent('/doc', "read('Setup and first run')"), /this is [^\n]*Set-up & first run[^]*Plug it in/);
    assert.match(await agent('/doc', "read('Team Schedule 2026')"), /this is the closest, "Team Schedule 2025-26"[^]*Mon: rest/);
    const line = await agent('/doc', "read('Abstract')");
    assert.match(line, /this is from the line[^]*Abstract: lamps are bright\.[^]*More on lamps/);
    assert.doesNotMatch(line, /Before\.|Bye\./);
    assert.match(await agent('/doc', "read('Warranty')"), /✗ read/);
  });
  it('a look that found nothing does not stop the looks after it, but does stop an action', async () => {
    const r = await agent('/doc', "read('Warranty'); find('Plug'); click('End'); find('Bye')");
    assert.match(r, /✗ read\('Warranty'\)/);
    assert.match(r, /Plug it in/);
    assert.match(r, /not run: click\('End'\); find\('Bye'\)/);
  });
  it('records() reads a currency sign, and a number glued to one, as find() does', async () => {
    // what matched; the page that follows a short answer (src/around.ts) has the other rows
    const matched = async (program: string) => (await agent('/prices', program)).split(/\nThe (?:whole )?page:\n/)[0];
    for (const verb of ['records', 'find']) {
      const pounds = await matched(`${verb}('£')`);
      assert.match(pounds, /Lamp[^]*£14\.19[^]*Rug/, verb);
      assert.doesNotMatch(pounds, /Kettle|Mug|Gift/, verb);
      assert.match(await matched(`${verb}('₹')`), /Kettle/, verb);
      for (const [q, name] of [['14.19', 'Lamp'], ['9.50', 'Mug']]) {
        const one = await matched(`${verb}('${q}')`);
        assert.match(one, new RegExp(name), verb + q);
        assert.doesNotMatch(one, /Rug|Gift/, verb + q);
      }
    }
  });
  it('a test step keeps to the letter', async () => {
    const r = await rt.run('f' + ++n, `open('${base}/doc'); read('Warranty'); find('Plug')`);
    assert.match(r.text, /not run: find/);
  });
});

describe('buttons that are only a sign', () => {
  it('finds the minus and the plus of a quantity, whichever dash is written', async () => {
    for (const [sign, path] of [['\u2212', '/less'], ['-', '/less'], ['\u2013', '/less'], ['+', '/more']]) {
      const r = await rt.run(`sign${n++}`, `open('${base}/qty'); click('${sign}')`, { interactive: true });
      assert.ok(r.ok, r.text);
      assert.match(r.text, new RegExp(`At GET ${path}`));
    }
  });
});
