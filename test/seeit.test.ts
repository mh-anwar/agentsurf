// What a person sees and can press on a page, an agent sees and can press too, and a shortened list never looks complete.
// Each part stands for a public site where that was not so (docs/research/SEE-IT.md). Local pages only.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compile, createAgentsurf, parseHtml } from '../src/index.ts';
import { blockText } from '../src/blocks.ts';
import { elsewhere } from '../src/nextstep.ts';
import { loadPolicy } from '../src/guard/index.ts';

type Answer = string | ((q: IncomingMessage, s: ServerResponse) => void);
const pages: Record<string, Answer> = {};
const page = (title: string, body: string, bodyAttrs = '') => `<!doctype html><html lang=en><head><title>${title}</title></head><body ${bodyAttrs}>${body}</body></html>`;

let server: Server;
let base = '';
let home = '';
let rt: Awaited<ReturnType<typeof createAgentsurf>>;
let n = 0;

before(async () => {
  home = mkdtempSync(join(tmpdir(), 'aw-seeit-'));
  server = createServer((q, s) => {
    const a = pages[new URL(q.url!, 'http://x').pathname];
    if (typeof a === 'function') return a(q, s);
    s.writeHead(a ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(a ?? page('Not found', '<h1>Not found</h1>'));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // The fixture distinguishes Chromium by sec-ch-ua. Alternative engines
  // exercise a separate fallback path in xbrowser.runtime.test.ts.
  rt = await createAgentsurf({ store: 'memory:', atlas: false, firefox: false, webkit: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_HOME: home } });
});
after(async () => {
  await rt?.close();
  server?.close();
  rmSync(home, { recursive: true, force: true });
});

/** a session of its own on `path`, in Chrome unless told otherwise: what open() said, and the calls after it */
async function visit(path: string, engine = 'chrome') {
  const s = `s${n++}`;
  const go = (p: string, budget?: number) => rt.run(s, p, { interactive: true, budget });
  const first = await go(`${engine ? `engine('${engine}'); ` : ''}open('${base}${path}')`);
  return { first: first.text, go };
}

// ── 1. bandcamp ──
pages['/cookie-body'] = page('Search: lamp', '<div class=results><ul><li><a href="/a">Take The Lamp</a> artist, Los Angeles</li><li><a href="/b">Lamp Post</a> album</li></ul></div><div class="cookie-banner"><p>We use cookies to improve this site.</p><button>Accept all</button></div>', 'class="webkit enable-cookie-control has-menubar"');
pages['/cookie-wrap'] = page('Shop', '<div id=app class="app cookie-notice-open"><h1>Lamps</h1><p>Twelve lamps in stock today.</p></div>');

describe('a cookie class on the page itself', () => {
  for (const engine of ['', 'chrome']) {
    it(`does not hide the page (${engine || 'plain HTTP'})`, async () => {
      const a = await visit('/cookie-body', engine);
      assert.match(a.first, /Take The Lamp/, a.first);
      assert.match((await a.go("find('lamp post')")).text, /Lamp Post/);
      assert.match(a.first, /cookie banner hidden/);
      assert.doesNotMatch(a.first, /Accept all/, 'the banner itself stays out');
      assert.match((await visit('/cookie-wrap', engine)).first, /Twelve lamps in stock/);
    });
  }
});

// ── 2. trip.com ──
// one listener at the root of the app, as frameworks do it: no element says that it reacts
const DELEGATED = "document.addEventListener('click',e=>{const t=e.target.closest('[data-do]');if(t)out.textContent='did '+t.dataset.do});";
pages['/text-button'] = page('Flights', `<h1>Flights</h1><div>From <input aria-label=From> <div data-do=search><div><span>Search flights</span></div></div></div>
<p>Edit</p><p>Edit</p><div data-do=pay>Pay now</div><button data-do=card>Pay by card</button><p>Our Search flights desk is open.</p><p id=out>nothing yet</p><script>${DELEGATED}</script>`);
const LOREM = 'Two rooms and a kitchen near the harbour, with a balcony to the south, a lift, a cellar and a place for bicycles in the yard behind the house, close to the tram, the market and the school, free from the first of March for one year or longer.';
pages['/pressable'] = page('Press', `<h1>Press</h1><h3 id=h>Opening hours</h3><img id=i alt="Floor plan" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width=40 height=40>
<div id=c><h4>Flat by the harbour</h4><p>${LOREM}</p><p>900 a month</p></div><p id=out>nothing yet</p><script>for(const x of [h,i,c])x.addEventListener('click',()=>{out.textContent='pressed '+x.id})</script>`);

describe('text that reacts to clicks', () => {
  for (const engine of ['chrome', 'ghost']) {
    it(`is clicked when one place says it, and the reply says so (${engine})`, async () => {
      const a = await visit('/text-button', engine);
      const r = await a.go("click('search flights'); find('did')");
      assert.match(r.text, /did search/, r.text);
      assert.match(r.text, /nothing marks 'search flights' as a control; clicked the one place that says it/);
      const two = await a.go("click('Edit')");
      assert.match(two.text, /nothing clickable matches 'Edit'/, 'two places say it');
      assert.match((await a.go("click('Search flights desk')")).text, /nothing clickable matches/, 'words within a sentence are not a button');
    });
  }
  it('is asked about like a button', async () => {
    const a = await visit('/text-button');
    const strict = await createAgentsurf({ store: 'memory:', atlas: false, policy: { ...loadPolicy({ AGENTSURF_ALLOW_PRIVATE: '1' }), confirm: 'consequential' }, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_HOME: home } });
    try {
      const press = async (what: string) => (await strict.run(what, `engine('chrome'); open('${base}/text-button'); click('${what}'); find('did')`, { interactive: true })).text;
      const asked = /✗ click\('Pay [\w ]+'\) — .*needs the user's approval.*confirm\('[0-9a-f]{8}'\)/;
      const text = await press('Pay now');
      assert.match(text, asked);
      assert.doesNotMatch(text, /did pay/);
      assert.match(await press('Pay by card'), asked, 'the real button beside it');
    } finally {
      await strict.close();
    }
    assert.match(a.first, /Pay now/);
  });
  it('a heading, a picture and a card with a handler are controls', async () => {
    const a = await visit('/pressable');
    assert.match(a.first, /^### \[Opening hours\]\d+$/m, a.first);
    assert.match(a.first, /\[Floor plan\]\d+/);
    assert.match(a.first, /\[Flat by the harbour\]\d+ \| .*900 a month/);
    for (const [name, id] of [['Opening hours', 'h'], ['Floor plan', 'i'], ['Flat by the harbour', 'c']] as const) assert.match((await a.go(`click('${name}'); find('pressed')`)).text, new RegExp(`pressed ${id}`));
  });
});

// ── 3. john lewis ──
const FOLD = (name: string, inner: string, tag = 'span') => `<li><details><summary><${tag}>${name}<i class=vh> filter</i></${tag}></summary>${inner}</details></li>`;
pages['/filters'] = page('Pans', `<style>.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}#ck{position:fixed;inset:0;background:#fff;z-index:9}</style>
<h1>Pans</h1><a href="/brands">Brands</a><div role=dialog aria-label=Filters><h2>Filters</h2><ul>${FOLD('Material', '<label><input type=checkbox> Steel</label>')}${FOLD('Brand', '<label><input type=checkbox> Le Creuset (12)</label><label><input type=checkbox> Tefal (30)</label>', 'h3')}</ul>
<details open><summary><h3>On offer</h3></summary><label><input type=checkbox> Reduced (4)</label></details></div>
<div id=ck role=dialog class=cookies><p>We use cookies on this site.</p><button onclick="ck.remove()">Allow all</button></div>`);

describe('a part that is folded away', () => {
  for (const engine of ['chrome', 'ghost']) {
    it(`has a control that opens it, also under a cookie dialog (${engine})`, async () => {
      const a = await visit('/filters', engine);
      assert.match(a.first, /\[Brand(?: filter)?\]\d+/, a.first);
      assert.match(a.first, /### \[On offer ✓\]\d+/);
      if (engine === 'chrome') assert.doesNotMatch(a.first, /Le Creuset/);
      const r = await a.go("click('Brand'); find('Le Creuset')");
      assert.match(r.text, /\{\[ \] Le Creuset \(12\)\}\d+/, r.text);
      assert.match(r.text, /^ok/);
    });
  }
  it('is read whole over plain HTTP, where nothing is folded', async () => {
    const a = await visit('/filters', 'wire');
    assert.match(a.first, /Le Creuset/);
  });
});

// ── 4. radiotimes ──
const json = (v: unknown): Answer => (_q, s) => void s.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
pages['/api/channels'] = json({ groups: [{ label: 'Popular', items: [{ id: 'htfy', name: 'BBC Two' }, { id: 'htpp', name: 'ITV1' }, { id: 'hthg', name: 'Channel 4' }] }] });
pages['/api/htfy/schedule'] = json(['Gardens from Above', 'Countryfile Special', 'The Robe', 'High Society', 'Highland Christmas'].map((title, i) => ({ title, start: `0${i}:00` })));
pages['/api/htpp/schedule'] = json(['Morning News', 'Lorraine Live', 'Loose Talk'].map((title, i) => ({ title, start: `0${i}:30` })));
pages['/api/hthg/schedule'] = json(['Frasier Again', 'Countdown Final', 'Come Dine Here', 'Bake Off Extra'].map((title, i) => ({ title, start: `0${i}:15` })));
pages['/guide'] = page('Guide', `<h1>Guide</h1><button onclick="load('htfy')">BBC Two</button><button onclick="load('htpp')">ITV1</button><button onclick="load('hthg')">Channel 4</button><ul id=l></ul><script>
fetch('/api/channels').then(r=>r.json());const load=id=>fetch('/api/'+id+'/schedule').then(r=>r.json()).then(d=>{l.innerHTML=d.map(x=>'<li>'+x.start+' '+x.title+'</li>').join('')});load('htfy')</script>`);

describe('several answers of one kind', () => {
  for (const engine of ['chrome', 'ghost']) {
    it(`data() takes the last one and says whose it is (${engine})`, async () => {
      const a = await visit('/guide', engine);
      assert.match((await a.go("data('schedule')")).text, /^htfy\/schedule|^schedule.*: 5 rows/m);
      await a.go("click('Channel 4'); find('Frasier')");
      const r = await a.go("click('ITV1'); find('Lorraine'); data('schedule')");
      assert.match(r.text, /^htpp\/schedule \(ITV1\): 3 rows/m, r.text);
      assert.match(r.text, /htpp\/schedule \(ITV1\) is the last of 3 the page loaded; the others: hthg\/schedule \(Channel 4\), htfy\/schedule \(BBC Two\)/);
      assert.match((await a.go("data('channel 4')")).text, /hthg\/schedule \(Channel 4\): 4 rows/);
      const named = await a.go("data('htfy/schedule', find='robe')");
      assert.match(named.text, /htfy\/schedule \(BBC Two\): 1 of 5 rows/);
      assert.doesNotMatch(named.text, /note:/, 'asked for by its own name');
    });
  }
});

// ── 5. eventbrite ──
const EVENTS = ['Fillmore Slim', 'Reindeer Games', 'Secret Comedy Show', 'Lips and Lashes Brunch'].map((name, i) => ({ id: 1000 + i, name, start_date: '2026-12-26', url: `https://x.example/${i}`, tags: [{ price: 1 }], tickets: { is_free: false, minimum_ticket_price: { currency: 'USD', value: 3000 + i * 111 }, maximum_ticket_price: { currency: 'USD', value: 6587 + i * 131 } } }));
pages['/api/events'] = json({ events: EVENTS, page_size: 4, has_more_items: false });
pages['/events'] = page('Events', `<h1>This weekend</h1><ul id=l></ul><script>fetch('/api/events?page_size=4').then(r=>r.json()).then(d=>{l.innerHTML=d.events.map(e=>'<li><a href="/e/'+e.id+'">'+e.name+'</a> From $'+(e.tickets.minimum_ticket_price.value/100).toFixed(2)+'</li>').join('')})</script>`);

describe('data with more in it than the page shows', () => {
  for (const engine of ['chrome', 'ghost']) {
    it(`the few clear fields are named, once, with the call that shows them (${engine})`, async () => {
      const a = await visit('/events', engine);
      assert.match(a.first, /this list is data\('events'\); in its data and not on the page: data\('events', fields='name,maximum_ticket_price'\)/, a.first);
      assert.doesNotMatch(a.first, /reads on/, 'the answer said there is no more');
      const r = await a.go("data('events', fields='name,maximum_ticket_price')");
      assert.match(r.text, /Fillmore Slim.*6587/, r.text);
      assert.doesNotMatch((await a.go('view()')).text, /in its data/);
    });
  }
});

// ── 6. instructables, menshealth ──
const PROJECTS = Array.from({ length: 60 }, (_, i) => (i === 3 ? { t: 'Spider Sense Arduino', d: 'a wearable that warns of whatever comes near from behind, with a long tale of how it came to be made over one winter' } : i % 10 === 5 ? { t: `Clay pot ${i}`, d: 'no electronics' } : { t: `Arduino project ${i} for Arduino`, d: 'Arduino' }));
const cards = (xs: { t: string; d: string }[]) => `<ul>${xs.map((p, i) => `<li><a href="/p/${i}">${p.t}</a><p>${p.d}</p></li>`).join('')}</ul>`;
pages['/projects'] = page('Projects', `<main><h1>Results</h1>${cards(PROJECTS)}</main>`);
// a long card in the middle of a list of short ones
pages['/uneven'] = page('Uneven', `<main><h1>Shop</h1><p>${LOREM}</p>${cards(Array.from({ length: 70 }, (_, i) => ({ t: `Pan number ${i}`, d: i % 7 === 6 ? LOREM.slice(0, 200) : 'steel, in stock' })))}</main>`);
/** the numbers of the rows shown, with what stands between them */
const shown = (text: string, re: RegExp): (number | string)[] => text.split('\n').flatMap((l): (number | string)[] => (re.test(l) ? [Number(re.exec(l)![1])] : /^… \+/.test(l) ? [l] : []));

describe('a shortened list never looks complete', () => {
  /** every step from one row shown to the next is by one, or has a mark that counts what is between */
  const whole = (xs: (number | string)[]) => {
    let at = -1;
    let skipped = 0;
    for (const x of xs) {
      if (typeof x === 'string') skipped += Number(/\+(\d+)/.exec(x)![1]);
      else {
        assert.equal(x, at + 1 + skipped, `after ${at} comes ${x} with ${skipped} counted: ${JSON.stringify(xs)}`);
        [at, skipped] = [x, 0];
      }
    }
    return at + 1 + skipped;
  };
  it('find() keeps the order of the page and counts every row it leaves out', async () => {
    const a = await visit('/projects', 'wire');
    const r = (await a.go("find('Arduino')", 900)).text;
    assert.match(r, /54 matches for 'Arduino', first \d+ shown/, r);
    assert.match(r, /project 2 for[^\n]*\n[^\n]*Spider Sense Arduino[^\n]*\n[^\n]*project 4 for/, 'the fourth of the list is the fourth line');
    assert.match(r, /project 4 for[^\n]*\n… \+1 row\n[^\n]*project 6 /, 'a row without the word is counted');
    assert.equal(whole(shown(r.replace('Spider Sense Arduino', 'project 3 '), /project (\d+) /)), 60);
  });
  it('find() resumes a budget-limited list at each advertised match number', async () => {
    const a = await visit('/projects', 'wire');
    const found: number[] = [];
    let from = 1;
    for (let calls = 0; calls < 10; calls++) {
      const r = await a.go(from === 1 ? "find('Arduino')" : "find('Arduino', from=" + from + ")", 400);
      const text = r.text.replace('Spider Sense Arduino', 'project 3 ');
      found.push(...Array.from(text.matchAll(/project (\d+) /g), m => Number(m[1])));
      const next = /next: from=(\d+)/.exec(text);
      if (!next) break;
      from = Number(next[1]);
      assert.equal(from, found.length + 1);
    }
    assert.deepEqual(found, PROJECTS.flatMap((p, i) => p.t.includes('Arduino') ? [i] : []));
  });
  it('find() refuses invalid offsets and incompatible passage settings', async () => {
    const a = await visit('/projects', 'wire');
    for (const value of ['0', '-1', '1.5', 'true', "'oops'"]) {
      assert.match((await a.go("find('Arduino', from=" + value + ")")).text, /positive integer/);
    }
    assert.match((await a.go("find('Arduino', from=55)")).text, /only 54/);
    assert.match((await a.go("find('Arduino', from=2, around=300)")).text, /from=.*around=/);
    const title = await visit('/uneven', 'wire');
    assert.match((await title.go("find('uneven', from=2)")).text, /only 1/);
    assert.match((await a.go("find('owl', from=2)")).text, /only 0/);
  });
  it('records(words) counts the rows without them and names the first', async () => {
    const a = await visit('/projects', 'wire');
    const r = (await a.go("records('clay')")).text;
    assert.match(r, /^6 records matching 'clay':/, r);
    assert.match(r, /\(54 without 'clay' left out, the first: \[Arduino project 0 for Arduino\]\d+ · \[Arduino project 1 for Arduino\]\d+ · \[Arduino project 2 for Arduino\]\d+; records\(\) shows them all\)/);
    assert.match(r, /Clay pot 5\][^\n]*\n… \+9 rows\n[^\n]*Clay pot 15\]/);
    const cut = (await a.go("records('arduino')", 500)).text;
    whole(shown(cut.replace('Spider Sense Arduino', 'project 3 '), /project (\d+) /));
    assert.doesNotMatch((await a.go('records()')).text, /left out/);
  });
  it('the overview cuts a list at one place', async () => {
    const a = await visit('/uneven', 'wire');
    for (let budget = 500; budget <= 1500; budget += 50) {
      const v = (await a.go('view()', budget)).text;
      assert.equal(whole(shown(v, /Pan number (\d+)\]/)), 70, `budget ${budget}\n${v}`);
    }
  });
});

// ── 7. sofascore ──
const asked: string[] = [];
/** what a site sends to a browser, and to everything else */
const guarded = (status: number, headers: Record<string, string>, forBrowser?: string): Answer => (q, s) => {
  const browser = !!q.headers['sec-ch-ua'];
  asked.push(`${new URL(q.url!, 'http://x').pathname} ${browser ? 'browser' : 'plain'}`);
  if (browser && forBrowser) return void s.writeHead(200, { 'content-type': 'text/html' }).end(forBrowser);
  s.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify({ error: { code: status, reason: 'Forbidden' } }));
};
const SCORES = page('Scores', '<main><h1>Live scores</h1><p>Compare players and teams of every league.</p></main>');

describe('a refusal over plain HTTP', () => {
  for (const status of [401, 403, 429]) {
    it(`${status} with a JSON body: the browser asks once, and gets the page`, async () => {
      pages[`/only-browsers-${status}`] = guarded(status, { 'retry-after': '0' }, SCORES);
      const a = await visit(`/only-browsers-${status}`, '');
      assert.match(a.first, /Live scores/, a.first);
      assert.doesNotMatch(a.first, /blocked/);
    });
  }
  it('a check for humans is reported as blocked', async () => {
    pages['/then-check'] = guarded(403, {}, page('Just a moment...', '<h1>x.example</h1><p>Verify you are human by completing the action below.</p>'));
    assert.match((await visit('/then-check', '')).first, /^blocked: this site shows a bot check/);
  });
  it('a refusal of both is final: said as before, and the browser does not ask again', async () => {
    pages['/nobody'] = guarded(403, {});
    asked.length = 0;
    const a = await visit('/nobody', '');
    assert.match(a.first, /^blocked: this site refused the page \(HTTP 403\)\nnext: search\(/, a.first);
    assert.match(a.first, /reason=Forbidden/, 'what the site said, as plain HTTP read it');
    await a.go(`open('${base}/nobody?2')`);
    assert.deepEqual(asked, ['/nobody plain', '/nobody browser', '/nobody plain']);
    rt.refusedBoth.clear();
  });
  it('one that names a wait or asks for a password is the same for a browser', async () => {
    pages['/later'] = guarded(429, { 'retry-after': '120' });
    pages['/password'] = guarded(401, { 'www-authenticate': 'Basic realm="x"' });
    asked.length = 0;
    for (const p of ['/later', '/password']) await visit(p, '');
    assert.deepEqual(asked.filter((x) => /browser/.test(x)), []);
  });
});

// ── 8. after a miss, the next thing to try ──
const RESULTS = Array.from({ length: 12 }, (_, i) => `<li><a href="/item/${i}">Copper kettle ${i}</a> <p>In stock, sent today.</p></li>`).join('');
pages['/results'] = page('Results', `<main><h1>Results</h1><ul>${RESULTS}</ul></main>`);
pages['/catalogue'] = page('Catalogue', `<main><h1>Catalogue</h1><ul>${RESULTS}</ul><a href="/catalogue?page=2">Next</a></main>`);
pages['/plain'] = page('Plain', '<main><h1>About us</h1><p>We sell kettles.</p></main>');
pages['/with-search'] = page('Shop', '<header><form action="/results"><input type=search name=q placeholder="Search products"><button>Go</button></form></header><main><h1>About us</h1><p>We sell kettles.</p></main>');

describe('after a miss', () => {
  const last = async (path: string, step: string) => (await (await visit(path, 'wire')).go(step)).text;
  it('results that were not opened, further pages, the site\'s own search', async () => {
    assert.match(await last('/results?q=copper+kettle', "find('warranty')"), /\nnext: these are only the results; click\(\d+\) opens the first, "Copper kettle 0"$/);
    assert.match(await last('/catalogue', "find('teapot')"), /\nnext: records\('teapot', pages=5\) also reads the further pages of this list$/);
    assert.match(await last('/catalogue', "records('teapot')"), /\nnext: records\('teapot', pages=5\)/);
    assert.match(await last('/with-search', "find('teapot')"), /\nnext: search\('teapot'\) asks this site's own search$/);
  });
  it('says nothing when nothing stands out, and nothing after a hit', async () => {
    assert.doesNotMatch(await last('/plain', "find('teapot')"), /next:/);
    assert.doesNotMatch(await last('/catalogue', "find('kettle')"), /next:/);
    assert.doesNotMatch(await last('/catalogue', "records('teapot', pages=2)"), /pages=5/);
  });
  it('another country\'s version of the site', () => {
    const e = (a: string, b: string) => elsewhere(a, b);
    assert.deepEqual(e('https://www.shop.com/us/men', 'https://www.shop.com/ca/men'), { from: 'shop.com/us', country: 'Canada' });
    assert.deepEqual(e('https://www.shop.com', 'https://www.shop.ca/'), { from: 'shop.com', country: 'Canada' });
    assert.deepEqual(e('https://shop.com/', 'https://shop.com/en-ca/'), { from: 'shop.com', country: 'Canada' });
    assert.equal(e('https://shop.com/', 'https://shop.com/de/'), undefined, 'a language');
    assert.equal(e('https://www.shop.org/', 'https://de.shop.org/'), undefined, 'a language as well');
    assert.deepEqual(e('https://www.shop.com/', 'https://ca.shop.com/'), { from: 'shop.com', country: 'Canada' });
    assert.equal(e('https://shop.com/', 'https://www.shop.com/en-us/'), undefined, 'the front page of a .com');
    assert.equal(e('https://shop.co.uk/', 'https://shop.co.uk/men'), undefined);
    assert.equal(e('https://shop.com/', 'https://other.ca/'), undefined);
  });
});

// ── more of the same kind, found on 59 sites drawn at random (docs/research/SEE-IT.md) ──
const HEADLINE = 'Council approves the long delayed harbour tunnel after a night of debate, and the first diggers are expected at the eastern shore before the end of March';
pages['/names'] = page('Names', `<main><h1>News</h1><a href="/tunnel">${HEADLINE}</a>
<a href="/card" style="display:block"><h3>${HEADLINE.replace('Council', 'Parliament')}</h3><p>Harbour, 24 December</p></a><a href="/para" style="display:block"><p>${LOREM} ${LOREM.replace('Two', 'Three')}</p><p>Ends here</p></a>
<a href="/learn" style="display:block"><h3>Learn the language</h3><p>${LOREM}</p></a><button><b>Ask why a number moved</b><span style="display:block">${LOREM.slice(0, 160)}</span></button>
<button style="display:inline-flex"><span>1</span><span>2.27</span></button><button><span>H</span><sub>2</sub><span>O</span></button><div tabindex=0 aria-label="Exchange rates" style="cursor:pointer"><span>USD</span> <span>5.64</span></div></main>`);
pages['/ink'] = page('Ink', `<main><hero-box></hero-box><card-box><p id=slotted style="color:#fff">Slotted on a dark card</p></card-box><div style="position:relative;height:60px"><div class=bg style="position:absolute;inset:0"></div><p style="position:relative;color:#fff">Beside its dark box</p></div>
<div><p style="color:#fff">Invisible white on white</p></div></main><style>.bg{background:#013}</style><script>
customElements.define('hero-box',class extends HTMLElement{constructor(){super();this.attachShadow({mode:'open'}).innerHTML='<style>.h{position:relative;height:80px}.h::before{content:"";position:absolute;inset:0;background:#024}h1{position:relative;color:#fff;margin:0}</style><div class=h><h1>A guide for your journey</h1></div>'}});
customElements.define('card-box',class extends HTMLElement{constructor(){super();this.attachShadow({mode:'open'}).innerHTML='<style>div{background:#203}</style><div><slot></slot></div>'}});</script>`);

describe('gaps found by comparing with what is visible', () => {
  it('a headline and the text of a small card are not cut off', async () => {
    for (const engine of ['wire', 'chrome']) {
      const a = await visit('/names', engine);
      assert.ok(a.first.includes(`[${HEADLINE}]`), a.first);
      assert.ok(a.first.includes(`[${HEADLINE.replace('Council', 'Parliament')}]`), a.first);
      assert.match(a.first, /of March\]\d+ \| Harbour, 24 December/);
      assert.ok(a.first.replace(/…\]\d+ \| …/g, ' ').includes(`[${LOREM} ${LOREM.replace('Two', 'Three')} | Ends here`), a.first);
      assert.match(a.first, /\[Learn the language\]\d+ \| Two rooms and a kitchen.*or longer\./);
      // one run of text: the name ends at a word, the rest stands after it, and no word is lost
      assert.ok(a.first.replace(/…\]\d+ \| …/g, ' ').includes(`[Ask why a number moved ${LOREM.slice(0, 160)}`), a.first);
    }
  });
  it('two boxes side by side are two words, a chemical formula is one', async () => {
    const a = await visit('/names');
    assert.match(a.first, /\[1 2\.27\]/, a.first);
    assert.match(a.first, /\[H2O\]/);
    assert.match(a.first, /\[Exchange rates\]\d+ USD 5\.64/, 'what a named box shows is read');
  });
  it('white text on a dark box is read, inside a web component too; white on white is not', async () => {
    const a = await visit('/ink');
    for (const t of ['A guide for your journey', 'Slotted on a dark card', 'Beside its dark box']) assert.ok(a.first.includes(t), t + '\n' + a.first);
    assert.doesNotMatch(a.first, /Invisible/);
  });
});

it('the bare label over an ad is left out; a heading, a link or a sentence about advertising is not', () => {
  const page = compile(parseHtml('<title>News</title><main><p>First story, told at some length.</p><div>Advertisement</div><p>ADVERTISEMENT - Continue Reading Below</p><h2>Advertisement</h2><p>The advertisement was banned in May.</p><a href="/ads">Advertisement</a></main>'), 'https://x.test/', { tier: 'wire' });
  assert.deepEqual(page.blocks.map(blockText), ['First story, told at some length.', 'Advertisement', 'The advertisement was banned in May.', 'Advertisement']);
});
