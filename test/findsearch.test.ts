// search() where the page shows no search box: each way of finding the site's search, on a small site of its own; what
// must not pass for results; and web results that stay on the site.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { compile, createAgentsurf, parseHtml, type Runtime } from '../src/index.ts';
import { createRuntime } from '../src/runtime.ts';
import { createJar, createWireEngine, encodeForm } from '../src/net/index.ts';
import { createGuard, defaultPolicy } from '../src/guard/index.ts';
import { MemoryStore } from '../src/store/index.ts';
import { search, SearchState, toBlocks } from '../src/search/index.ts';
import { answerFor, fewerWords, respell, saysSearch, spells } from '../src/sitesearch.ts';
import { refuseButton, searchBox, searchLinks, searchOpeners } from '../src/findsearch.ts';
import type { Atlas, Engine, SearchResult } from '../src/types.ts';

const at = 'https://shop.example/';
const page = (body: string, url = at) => compile(parseHtml(`<!doctype html><title>t</title>${body}`), url, { tier: 'wire' });
const filler = Array.from({ length: 12 }, (_, i) => `<p>Offer ${i} of the week</p>`).join('');
const results = (q: string) => `<title>Results</title><main><h1>Results for ${q}</h1><ul><li><a href="/a">${q} one</a></li><li><a href="/b">${q} two</a></li></ul></main>`;

describe('did the search answer?', () => {
  const home = page(`<nav><a href="/sale">Kettles</a></nav><main>${filler}<p>Our kettle of the year</p></main>`);
  const judge = (body: string, url: string, strict = false) => answerFor([home], page(body, url), 'kettle', strict);
  it('results, none, only the words again, or no answer at all', () => {
    assert.equal(judge(results('kettle'), at + 's?q=kettle'), 'results');
    assert.equal(judge('<main><h1>Search</h1><p>No results for kettle</p></main>', at + 's?q=kettle'), 'none');
    assert.equal(judge('<main><h1>Suche</h1><p>Leider keine Treffer</p></main>', at + 's?q=kettle'), 'none');
    assert.equal(judge('<main><h1>Results for kettle</h1><p>Teapot, blue</p></main>', at + 's?q=kettle'), 'echo');
    assert.equal(judge('<main><h1>Our story</h1><p>Founded in 1902</p></main>', at + 's?q=kettle'), undefined);
  });
  it('the front page again is no answer, whatever its address says and whatever it happens to be about', () => {
    assert.equal(judge(`<nav><a href="/sale">Kettles</a></nav><main>${filler}<p>Our kettle of the year</p></main>`, at + '?searchButton=kettle'), undefined);
    assert.equal(judge(`<nav><a href="/sale">Kettles</a></nav><main>${filler}<p>Our kettle of the year</p></main>`, at + 'search?q=kettle'), undefined);
  });
  it('the front page drawn by its scripts, with the words in its address alone', () => {
    const drawn = page(`<main><p>How to apply for a kettle</p><p><a href="/k">Kettle permits</a></p><p><a href="/l">Kettle laws</a></p>${Array.from({ length: 12 }, (_, i) => `<p>New line ${i}</p>`).join('')}</main>`, at + '?searchButton=kettle');
    assert.equal(answerFor([home], drawn, 'kettle'), undefined);
  });
  it('results that never repeat the words: the page counts them, or its box holds the words', () => {
    assert.equal(judge('<main><h1>Search</h1><p>Found: 255 Results</p><p>Teapot</p></main>', at + 's?q=kettle'), 'echo');
    assert.equal(judge('<main><h1>Search</h1><p>0 results</p></main>', at + 's?q=kettle'), 'none');
    assert.equal(judge('<main><form><input name=q value=kettle></form><p>Teapot</p></main>', at + 's?q=kettle'), 'echo');
  });
  it('a page elsewhere that merely has the word in it is no answer', () => {
    assert.equal(judge('<main><h1>Symptom checker</h1><p>Kettle burns</p><p>A kettle is hot</p></main>', at + 'symptoms'), undefined);
    assert.equal(judge(results('kettle'), at + 'treffer'), 'results', 'it says what it was asked');
  });
  it('a search page that keeps its path, and most of its lines: the count is new, the box holds the words', () => {
    const at2 = (q: string, count: string) => page(`<main><h1>Search</h1><form><input name=q value="${q}"></form><p>${count}</p>${filler}</main>`, at + 'search' + (q ? '?q=' + encodeURIComponent(q) : ''));
    assert.equal(answerFor([at2('', 'All 9000 articles')], at2('pop-up events in Los Angeles', '2998 results'), 'pop-up events in Los Angeles'), 'echo');
    assert.equal(answerFor([at2('homes', '50 results')], at2('housing crisis', '13,291 Results'), 'housing crisis'), 'echo');
    assert.equal(answerFor([at2('', 'All 9000 articles')], at2('pop-up events in Los Angeles', 'All 9000 articles'), 'pop-up events in Los Angeles'), undefined, 'it did not search');
  });
  it('the title says what was asked, though most of a news page stays as it was', () => {
    const news = (title: string, url: string) => compile(parseHtml(`<!doctype html><title>${title}</title><main>${filler}</main>`), url, { tier: 'wire' });
    assert.equal(answerFor([news('News', at)], news('copper kettle - results | News', at + 'search?query=copper%20kettle'), 'copper kettle'), 'echo');
    assert.equal(answerFor([news('News', at)], news('News', at + '?query=copper%20kettle'), 'copper kettle'), undefined);
    assert.equal(answerFor([news('Events & Things to Do | News', at)], news('Events & Things to Do | News', at + '?query=things'), 'things'), undefined, 'it had that title before');
  });
  it('words in an address, however they are joined', () => {
    assert.equal(spells('https://x.example/d/durham/san-francisco-ca/', 'San Francisco, CA'), true);
    assert.equal(spells('https://x.example/search/housing+crisis/', 'housing crisis'), true);
    assert.equal(spells('https://x.example/search', 'housing crisis'), false);
    assert.equal(respell('https://x.example/search/housing+crisis/', 'housing crisis', 'rent'), 'https://x.example/search/rent/');
  });
  it('the two most telling parts of a long search', () => {
    assert.equal(fewerWords('pop-up events in Los Angeles'), 'pop-up Los Angeles');
    assert.equal(fewerWords('housing crisis opinion'), 'housing crisis');
    assert.equal(fewerWords('God of War Sons of Sparta Review'), 'God of War Sons of Sparta');
    assert.equal(fewerWords('HIIT workout'), undefined);
  });
  it('an address nobody called a search has to show results, not say there is nothing', () => {
    assert.equal(judge(results('kettle'), at + 'search?q=kettle', true), 'results');
    assert.equal(judge('<main><p>Page kettle was not found</p></main>', at + 'search?q=kettle', true), undefined);
  });
});

describe('what says it is the search', () => {
  const act = (l: string, o = {}) => ({ l, ...o });
  it('in several languages, and not what only has the word in it', () => {
    for (const l of ['Search', 'Suche öffnen', 'Rechercher', 'Buscar', 'search (icon)', 'Поиск', '検索', 'Zoeken', 'Pesquisar', 'Ara']) assert.ok(saysSearch(act(l)) > 0, l);
    for (const l of ['Research', 'Job search', 'Close search', 'Search engine marketing', 'Find a store', 'Sale', 'Voice search']) assert.equal(saysSearch(act(l)), 0, l);
    assert.equal(saysSearch(act('unlabeled button', { tid: 'site-search-toggle' })), 1);
  });
  it('buttons that open it, links that lead to it', () => {
    const p = page('<header><button aria-label="Open search"><svg></svg></button><a href="/suche.html">Alles</a><a href="/research">Research</a><a href="/search?q=red+mugs">red mugs</a><a href="https://other.example/search">Search</a></header>');
    assert.deepEqual(searchOpeners(p).map((a) => a.l), ['Open search']);
    assert.deepEqual(searchLinks(p), [at + 'suche.html']);
  });
  it('a box that says it is the search goes before one that is only named like it', () => {
    assert.equal(searchBox(page('<form action="/c"><input type=search name=course_find aria-label="Course name"></form><form action="/s"><input name=x aria-label="Search the site"></form>'))?.l, 'Search the site');
  });
  it('a cookie dialog is only ever refused', () => {
    const dialog = (buttons: string) => page(`<div class="cookie-consent"><p>We and our partners use cookies to show you ads.</p>${buttons}</div>`);
    assert.equal(refuseButton(dialog('<button onclick="1">Accept all</button><button onclick="1">Reject all</button>'))?.l, 'Reject all');
    assert.equal(refuseButton(dialog('<button onclick="1">Accept all</button><button onclick="1">Settings</button>')), undefined);
  });
});

type Answer = (u: URL, res: ServerResponse, req: IncomingMessage) => string | null | undefined;
const servers: Server[] = [];
/** A site of its own (what is learned is learned per origin). */
async function site(answer: Answer): Promise<{ base: string; hits: string[] }> {
  const hits: string[] = [];
  const srv = createServer((req, res) => {
    const u = new URL(req.url!, 'http://x');
    if (!/favicon/.test(u.pathname)) hits.push(u.pathname + u.search);
    res.setHeader('content-type', 'text/html; charset=utf-8');
    const body = answer(u, res, req);
    if (body === null) return; // (answered later)
    if (body === undefined && !res.headersSent) res.statusCode = 404;
    res.end(`<!doctype html>${body ?? '<title>Gone</title><p>There is no such page here</p>'}`);
  });
  servers.push(srv);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, hits };
}

let rt: Runtime & { deps: { atlas?: Atlas; search?: unknown } };
let n = 0;
before(async () => {
  rt = (await createAgentsurf({ store: 'memory:', cache: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1' } })) as unknown as typeof rt;
  rt.deps.search = async () => ({ results: [{ title: 'Elsewhere', url: 'https://other.example/w', snippet: 'web', source: 'bing' }], used: ['bing'], failed: [] });
});
after(async () => {
  await rt.close();
  for (const s of servers) s.close();
});
const ask = async (base: string, q: string) => (await rt.run(`f${n++}`, `open('${base}/'); search('${q}')`, { interactive: true })).text;

/** a page whose magnifier brings up a field that does not say what it is for */
const icon = (extra = '') => `<title>Laden</title><header><button id=b aria-label="Suche öffnen"><svg width=20 height=20></svg></button></header><main>${filler}</main><div id=box></div>${extra}
  <script>b.onclick=()=>setTimeout(()=>{box.innerHTML='<input id=i type=text>';i.focus();i.onkeydown=(e)=>{if(e.key==='Enter')location.href='/treffer?wort='+encodeURIComponent(i.value)}},300)</script>`;

describe("finding a site's search", () => {
  it('behind an icon, in a field that appears only then; the next time it goes straight there', async () => {
    const s = await site((u) => (u.pathname === '/' ? icon() : u.pathname === '/treffer' ? results(u.searchParams.get('wort')!) : undefined));
    const t = await ask(s.base, 'kettle');
    assert.match(t, /searched this site: its search is behind \[Suche öffnen\]/);
    assert.match(t, /Results for kettle/);
    s.hits.length = 0;
    assert.match(await ask(s.base, 'red mug'), /went straight to this site's search[\s\S]*Results for red mug/);
    assert.deepEqual(s.hits, ['/treffer?wort=red%20mug']);
  });
  it('with a cookie dialog over the page, which is not agreed to', async () => {
    const dialog = `<div id=ck class="cookie-consent" role=dialog style="position:fixed;inset:0;background:#fff"><p>We use cookies for ads.</p><button onclick="fetch('/agreed');ck.remove()">Accept all</button></div>`;
    const s = await site((u) => (u.pathname === '/' ? icon(dialog) : u.pathname === '/treffer' ? results(u.searchParams.get('wort')!) : undefined));
    assert.match(await ask(s.base, 'kettle'), /Results for kettle/);
    assert.ok(!s.hits.includes('/agreed'));
  });
  it('when the page is only drawn once the cookie dialog is refused', async () => {
    const s = await site((u) => {
      if (u.pathname === '/treffer') return results(u.searchParams.get('wort')!);
      if (u.pathname !== '/') return undefined;
      return `<title>Laden</title><div id=ck class="cookie-consent" role=dialog><p>We use cookies for ads and to know you better.</p><button id=y>Accept all</button><button id=no>Reject all</button></div><main>${filler}</main><div id=box></div>
        <script>no.onclick=()=>{ck.remove();box.innerHTML='<input id=i type=search>';i.onkeydown=(e)=>{if(e.key==='Enter')location.href='/treffer?wort='+i.value}}</script>`;
    });
    assert.match(await ask(s.base, 'kettle'), /typed into this site's search box[\s\S]*Results for kettle/);
  });
  it('while a dialog holds the keyboard, by the button: Enter would press what the dialog has in focus', async () => {
    const s = await site((u) => {
      if (u.pathname === '/treffer') return results(u.searchParams.get('wort')!);
      if (u.pathname !== '/') return undefined;
      return `<title>Laden</title><main><input id=i type=search aria-label="Suche"><button id=go>Los</button>${filler}</main><dialog id=d><p>Our partners and we store things on your device.</p><button autofocus onclick="fetch('/agreed');d.close()">Accept all</button></dialog>
        <script>d.showModal();go.onclick=()=>{location.href='/treffer?wort='+i.value}</script>`;
    });
    assert.match(await ask(s.base, 'kettle'), /Results for kettle/);
    assert.ok(!s.hits.includes('/agreed'), s.hits.join(' '));
  });
  it('on a search page that a link leads to, without a browser', async () => {
    const s = await site((u) => {
      if (u.pathname === '/') return `<title>Biblioteca</title><nav><a href="/buscar.html">Buscar</a></nav><main>${filler}</main>`;
      if (u.pathname === '/buscar.html') return '<title>Buscar</title><main><form action="/res"><input type=hidden name=l value=es><input name=texto type=search></form></main>';
      return u.pathname === '/res' ? results(u.searchParams.get('texto')!) : undefined;
    });
    const t = await ask(s.base, 'kettle');
    assert.match(t, /searched this site: its search is on its search page \/buscar\.html/);
    assert.match(t, /Results for kettle/);
  });
  it('back() leads to the page searched from, not to what was tried; a way that breaks off is one that did not work', async () => {
    const s = await site((u, res) => {
      if (u.pathname === '/') return `<title>Laden</title><nav><a href="/suche">Suche</a></nav><main>${filler}</main>`;
      if (u.pathname === '/suche') return '<title>Suche</title><form action="/kaputt"><input type=search name=q></form>';
      if (u.pathname === '/kaputt') return void res.destroy() as undefined;
      return u.pathname === '/search' ? results(u.searchParams.get('q')!) : undefined;
    });
    const t = await ask(s.base, 'kettle');
    assert.doesNotMatch(t, /✗/);
    assert.match(t, /Results for kettle|no search box found/);
    const good = await site((u) => (u.pathname === '/' ? `<title>Blog</title><main>${filler}</main>` : u.pathname === '/search' ? results(u.searchParams.get('q')!) : undefined));
    await ask(good.base, 'kettle');
    assert.match((await rt.run(`f${n - 1}`, 'back()', { interactive: true })).text, /Blog — /);
  });
  it('at the usual address, when nothing on the page tells', async () => {
    const s = await site((u) => (u.pathname === '/' ? `<title>Blog</title><main>${filler}</main>` : u.pathname === '/search' ? results(u.searchParams.get('q')!) : undefined));
    assert.match(await ask(s.base, 'kettle'), /its search is at \/search\?q=…[\s\S]*Results for kettle/);
  });
  it('at the usual address, when its page calls itself the search and draws the results by script', async () => {
    const s = await site((u) => (u.pathname === '/' ? `<title>Blog</title><main>${filler}</main><script>1</script>` : u.pathname === '/search' ? `<title>Search | Blog</title><main><p>Blog</p><div id=o></div>${'<p>About us and this site.</p>'.repeat(10)}</main><script>const q=new URLSearchParams(location.search).get('q');setTimeout(()=>{o.innerHTML='<h1>Results for '+q+'</h1><ul><li><a href=/a>'+q+' one</a></li><li><a href=/b>'+q+' two</a></li></ul>'},300)</script>` : undefined));
    assert.match(await ask(s.base, 'kettle'), /its search is at \/search\?q=…[\s\S]*kettle two/);
  });
  it('in the second box, when the first is for something else', async () => {
    const s = await site((u) => {
      if (u.pathname === '/') return `<title>Uni</title><form action="/"><input type=search name=course_find aria-label="Search courses"></form><form id=f><input name=x aria-label="Search the site"></form><main>${filler}</main><script>f.onsubmit=(e)=>{e.preventDefault();location.href='/treffer?wort='+f.x.value}</script>`;
      return u.pathname === '/treffer' ? results(u.searchParams.get('wort')!) : undefined;
    });
    assert.match(await ask(s.base, 'kettle'), /typed into this site's search box[\s\S]*Results for kettle/);
  });
  it('on a search page that knows the words by another name: it is typed into, not taken for results', async () => {
    const s = await site((u, res) => {
      if (u.pathname === '/') return `<title>National Kettle Centre</title><main>${filler}</main><script>1</script>`;
      if (u.pathname !== '/search') return undefined;
      const w = u.searchParams.get('keyword');
      if (!w && u.search) return void res.writeHead(302, { location: '/search' }) as undefined;
      return w ? results(w) : `<title>Search | National Kettle Centre</title><main><form action="/search"><input type=search name=keyword></form><p><a href="/a">Kettle one</a></p><p><a href="/b">Kettle two</a></p>${filler}</main><script>1</script>`;
    });
    assert.match(await ask(s.base, 'kettle'), /Results for kettle/);
    assert.ok(s.hits.includes('/search?keyword=kettle'), s.hits.join(' '));
  });
  it('not in a lone field that asks for something else', async () => {
    const s = await site((u) => (u.pathname === '/' ? `<title>Monitor</title><main><form action="/sign-up"><input name=url placeholder="Your website URL"><button>Start</button></form>${filler}</main><script>1</script>` : u.pathname === '/sign-up' ? '<title>Sign up</title><form><input name=url value=kettle></form>' : undefined));
    assert.match(await ask(s.base, 'kettle'), /no search box found/);
    assert.ok(!s.hits.some((h) => h.startsWith('/sign-up')), s.hits.join(' '));
  });
  it('in a box that Enter does nothing in, by the button beside it', async () => {
    const s = await site((u) => {
      if (u.pathname === '/') return `<title>Shop</title><main><div><input id=i type=search placeholder="Search products"><button id=go aria-label="Search">Go</button></div>${filler}</main><script>go.onclick=()=>{location.href='/r/'+i.value}</script>`;
      return u.pathname.startsWith('/r/') ? results(u.pathname.slice(3)) : undefined;
    });
    assert.match(await ask(s.base, 'kettle'), /typed into this site's search box[\s\S]*Results for kettle/);
  });
});

describe('what is not a search is not called one', () => {
  it('a form that brings the front page back: no claim, nothing learned', async () => {
    const front = `<title>State</title><form action="/"><input type=search name=searchButton></form><main>${filler}<p>How to apply</p></main>`;
    const s = await site((u) => (u.pathname === '/' ? front : undefined));
    const t = await ask(s.base, 'apply');
    assert.match(t, /note: no search box found on/);
    assert.doesNotMatch(t, /searched this site|typed into/);
    assert.equal((await rt.deps.atlas!.site(s.base))?.found, undefined);
  });
  it('a page for every address, that repeats the words', async () => {
    const s = await site((u) => `<title>App</title><main><p>Nothing at ${decodeURIComponent(u.search)} yet</p><p>Welcome</p></main>`);
    assert.match(await ask(s.base, 'kettle'), /note: no search box found on/);
  });
  it('nothing found, said with a 404, is an answer; a page that is gone is none', async () => {
    const front = `<title>Shop</title><form action="/s"><input type=search name=q></form><main>${filler}</main>`;
    const said = await site((u, res) => (u.pathname === '/' ? front : ((res.statusCode = 404), `<title>${u.searchParams.get('q')} | Shop</title><main><p>No results found.</p></main>`)));
    assert.match(await ask(said.base, 'kettle'), /note: searched this site;/);
    const gone = await site((u, res) => (u.pathname === '/' ? front : ((res.statusCode = 404), '<title>404 | Shop</title><main><p>Sorry, we could not find that page.</p></main>')));
    assert.match(await ask(gone.base, 'kettle'), /note: no search box found on/);
  });
  it('a box for something else goes after the button that says just "Search"', async () => {
    const s = await site((u) => (u.pathname === '/' ? `<title>Health</title><header><button id=b>Search</button></header><main><p>Check</p><p>Now</p><form action="/symptoms"><input type=search name=symptom aria-label="Search your symptoms"></form>${filler}</main><div id=box></div><script>document.forms[0].onsubmit=(e)=>{e.preventDefault();location.href='/symptoms'};b.onclick=()=>{box.innerHTML='<input id=i type=text aria-label="Ask us">';i.onkeydown=(e)=>{if(e.key==='Enter')location.href='/treffer?wort='+i.value}}</script>` : u.pathname === '/treffer' ? results(u.searchParams.get('wort')!) : undefined));
    const t = await ask(s.base, 'kettle');
    assert.match(t, /Results for kettle/);
  });
  it('results drawn by script are waited for, also when the HTML repeats the words already', async () => {
    const s = await site((u) => (u.pathname === '/' ? `<title>News</title><form action="/s"><input type=search name=q></form><main>${filler}</main><script>1</script>` : `<title>${u.searchParams.get('q')} - results | News</title><main>${filler}<div id=o></div></main><script>setTimeout(()=>{o.innerHTML='<p><a href=/a>Kettle one</a></p><p><a href=/b>Kettle two</a></p>'},200)</script>`));
    assert.match(await ask(s.base, 'kettle'), /Kettle two/);
  });
  it('no results is an answer of the site, and is shown as one', async () => {
    const s = await site((u) => (u.pathname === '/' ? `<title>Shop</title><form action="/s"><input type=search name=q></form><main>${filler}</main>` : '<title>Search</title><main><h1>Search</h1><p>No results found. Check the spelling.</p></main>'));
    const t = await ask(s.base, 'kettle');
    assert.match(t, /note: searched this site;/);
    assert.match(t, /No results found/);
  });
  it("the site's box led somewhere that has nothing about the words: shown with that said, and not learned", async () => {
    const s = await site((u) => (u.pathname === '/' ? icon() : u.pathname === '/treffer' ? '<title>Prüfung</title><main><p>Bitte warten</p></main>' : undefined));
    const t = await ask(s.base, 'kettle');
    assert.match(t, /note: this site's search led here, but nothing on the page is about 'kettle': try one other word, or its menus/);
    assert.equal((await rt.deps.atlas!.site(s.base))?.found, undefined);
  });
  it('a long search with nothing: asked once more with its two most telling words, and that is said', async () => {
    const s = await site((u) => {
      if (u.pathname === '/') return icon();
      if (u.pathname !== '/treffer') return undefined;
      const w = u.searchParams.get('wort')!;
      return w.split(' ').length > 2 ? '<title>Prüfung</title><main><p>Bitte warten</p></main>' : results(w);
    });
    assert.match(await ask(s.base, 'cheap copper kettle offers'), /note: this site's search has nothing for 'cheap copper kettle offers'; these are its results for '(?:cheap copper|copper kettle)'[\s\S]*Results for/);
  });
  it('results that do not name the words: said, with fewer words to try', async () => {
    const s = await site((u) => (u.pathname === '/' ? `<title>Shop</title><form action="/s"><input type=search name=q></form><main>${filler}</main>` : `<title>Search</title><main><h1>Search</h1><form><input name=q value="${u.searchParams.get('q')}"></form><p>2998 results</p><p><a href="/x">Teapot</a></p></main>`));
    assert.match(await ask(s.base, 'copper kettle with lid'), /note: searched this site, but no result shown names 'copper kettle with lid'; fewer words often help: search\('copper kettle'\)/);
  });
  it('a site without a search is looked through once in a session, not at every search()', async () => {
    const s = await site((u) => (u.pathname === '/' ? `<title>Club</title><main>${filler}</main><script>1</script>` : u.pathname === '/list' ? `<title>List</title><form action="/s"><input type=search name=q></form><main>${filler}</main>` : u.pathname === '/s' ? results(u.searchParams.get('q')!) : undefined));
    const id = `f${n++}`;
    const run = async (p: string) => (await rt.run(id, p, { interactive: true })).text;
    assert.match(await run(`open('${s.base}/'); search('kettle')`), /note: no search box found on/);
    s.hits.length = 0;
    assert.match(await run(`open('${s.base}/'); search('teapot')`), /note: no search box was found on \S+ earlier in this session, so it was not tried again; these are web results/);
    assert.deepEqual(s.hits, ['/'], 'only the page it was asked to open');
    assert.match(await run(`open('${s.base}/list'); search('teapot')`), /Results for teapot/, 'a page with a box is searched');
  });
  it('whose every page is slow: no further way is begun once the time is up, and the web stands in', async () => {
    const home = `<title>Shop</title><form action="/s"><input type=search name=q></form><main>${filler}</main>`;
    const s = await site((u, res) => {
      if (u.pathname !== '/s') return home;
      setTimeout(() => res.writeHead(302, { location: '/' }).end(), 8000);
      return null;
    });
    const t0 = Date.now();
    const t = await ask(s.base, 'kettle');
    assert.match(t, /note: this site's own search gave nothing in 8 s; these are web results/);
    assert.ok(Date.now() - t0 < 13_000, `took ${Date.now() - t0} ms`);
    assert.deepEqual(s.hits, ['/', '/s?q=kettle', '/'], 'the front page is not opened once more to type into');
  });
  it('says how the results are sorted, in its own line', async () => {
    const s = await site((u) => (u.pathname === '/' ? `<title>Shop</title><form action="/s"><input type=search name=q></form><main>${filler}</main>` : results(u.searchParams.get('q')!).replace('<ul>', '<p>Sort by: Relevance | <a href="?new">Newest</a></p><ul>')));
    const t = await ask(s.base, 'kettle');
    const n14 = /note: searched this site; sorted by relevance; \[Newest\](\d+) sorts by date; search\('kettle', site='web'\)/.exec(t);
    assert.ok(n14, t);
    assert.match(t, new RegExp(`\\[Newest\\]${n14[1]}`));
  });
  it('a search the site refuses is said to be refused, and not tried in other ways', async () => {
    const s = await site((u, res) => {
      if (u.pathname === '/') return `<title>Shop</title><form action="/s"><input type=search name=q></form><main>${filler}</main>`;
      res.statusCode = 403;
      return '<title>Denied</title><p>Access denied</p>';
    });
    const t = await ask(s.base, 'kettle');
    assert.doesNotMatch(t, /note: searched this site/);
    assert.ok(!s.hits.some((h) => h.startsWith('/search')), s.hits.join(' '));
  });
});

describe('web results in place of a search the site does not have', () => {
  const wire = createWireEngine({ polite: false });
  const fake = { ...wire, open: async (_: unknown, req: { url: string }) => (new URL(req.url).pathname === '/' ? { url: req.url, status: 200, doc: parseHtml(`<title>Club</title><main>${filler}</main>`), bytes: 1, ms: 1, contentType: 'text/html' } : { url: req.url, status: 404, doc: parseHtml('<title>Gone</title><p>gone</p>'), bytes: 1, ms: 1, contentType: 'text/html' }) } as unknown as Engine;
  const run = async (web: SearchResult[]) => {
    const asked: string[] = [];
    const r = createRuntime({
      store: new MemoryStore(),
      engines: { wire: fake },
      createJar,
      createGuard: (st) => createGuard(defaultPolicy('local'), st),
      encodeForm,
      search: async (q) => (asked.push(q), { results: web, used: ['bing'], failed: [] }),
      searchBlocks: (rs, q) => toBlocks(rs, q),
    });
    const text = (await r.run('w', "open('https://club.example/'); search('kettle')", { interactive: true })).text;
    await r.close();
    return { text, asked };
  };
  it('are asked for from that site only, and the first note says so', async () => {
    const { text, asked } = await run([{ title: 'Kettle night', url: 'https://club.example/k', snippet: 's', source: 'bing' }]);
    assert.deepEqual(asked, ['kettle site:club.example']);
    assert.match(text.split('\n')[1], /note: no search box found on club\.example; these are web results for that site only/);
  });
  it('stay on that site at the next search(), made from those results', async () => {
    const asked: string[] = [];
    const r = createRuntime({ store: new MemoryStore(), engines: { wire: fake }, createJar, createGuard: (st) => createGuard(defaultPolicy('local'), st), encodeForm, search: async (q) => (asked.push(q), { results: [], used: [], failed: [] }), searchBlocks: (rs, q) => toBlocks(rs, q) });
    await r.run('w', "open('https://club.example/'); search('kettle')", { interactive: true });
    const text = (await r.run('w', "search('teapot')", { interactive: true })).text;
    assert.match(text, /note: no search box was found on club\.example earlier in this session, so it was not tried again/);
    await r.run('w', "search('teapot', site='web')", { interactive: true });
    await r.run('w', "search('cups')", { interactive: true });
    assert.deepEqual(asked, ['kettle site:club.example', 'teapot site:club.example', 'teapot', 'cups'], 'the web once asked for stays the web');
    await r.close();
  });
  it('come within the same limit, whatever the site and the engines do', async () => {
    const slow = { ...fake, open: async (c: unknown, req: { url: string; signal?: AbortSignal }) => (fake.open as unknown as (c: unknown, r: unknown) => Promise<unknown>)(c, req) } as unknown as Engine;
    const r = createRuntime({ store: new MemoryStore(), engines: { wire: slow }, createJar, createGuard: (st) => createGuard(defaultPolicy('local'), st), encodeForm, search: async () => new Promise(() => {}), searchBlocks: (rs, q) => toBlocks(rs, q) });
    const t0 = Date.now();
    const text = (await r.run('w', "open('https://club.example/'); search('kettle')", { interactive: true })).text;
    assert.ok(Date.now() - t0 < 9000, `took ${Date.now() - t0} ms`);
    assert.match(text, /the web search did not answer in time/);
    await r.close();
  });
  it('are never widened to the whole web by themselves', async () => {
    const { text, asked } = await run([]);
    assert.deepEqual(asked, ['kettle site:club.example']);
    assert.match(text, /web search has nothing from that site for these words; search\('kettle', site='web'\) searches everywhere/);
  });
  it('an engine that answers from other sites is passed over for the next', async () => {
    const hit = (url: string): SearchResult => ({ title: 'kettle', url, snippet: 'kettle', source: 'x' });
    const engine = (name: string, res: SearchResult[]) => ({ name, siteOp: true, available: () => true, search: async () => res });
    const out = await search('kettle site:club.example', { fetch: async () => { throw new Error('no net'); }, width: 1, verticals: false, state: new SearchState(), providers: [engine('a', [hit('https://other.example/1')]), engine('b', [hit('https://club.example/1'), hit('https://other.example/2')])] });
    assert.deepEqual(out.results.map((r) => r.url), ['https://club.example/1']);
    assert.match(out.failed[0].why, /all 1 results were outside site:club\.example/);
  });
});
