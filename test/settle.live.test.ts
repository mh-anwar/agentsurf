// Found by reading what agents got wrong on live sites (WebVoyager, 2026-12-22): pages that were read before, or without,
// what a person would have seen on them.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { compile, createAgentsurf, parseHtml, renderFind, renderRead, type Runtime } from '../src/index.ts';
import { pendingMain } from '../src/runtime.ts';
import { SessionRefs } from '../src/session.ts';

const html = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
const at = 'https://x.example/';
const find = (body: string, q: string) => renderFind(compile(parseHtml(html('T', body)), at, { tier: 'chrome' }), { seq: 1, seen: {} }, new SessionRefs([]), q, 800).text;

const PAGES: Record<string, string> = {
  '/picture': html('Place', `<main><h1>Results</h1><button id=b>Boston Sail Loft</button><div id=o></div></main><script>
    b.onclick=()=>{document.title='Boston Sail Loft';const i=new Image();i.onload=()=>{o.innerHTML='<h2>Boston Sail Loft</h2><p>Seafood on the waterfront</p><p>4.6 stars</p>'};i.src='/photo.jpg'}</script>`),
  '/late': html('Contributors', `<main><h1>Contributors</h1><p id=o>Crunching the latest data, just for you. Hang tight…</p></main><script>setTimeout(()=>{o.textContent='yeasy made 874 commits'},1500)</script>`),
  '/catalog': html('Catalog', `<main><h1>Catalog</h1><form action="/catalog" id=f role=search><input name=query aria-label="Search catalog"></form>${'One Two Three Four Five Six Seven Eight Nine Ten'.split(' ').map((x) => `<p>Topic ${x}</p>`).join('')}<div id=o></div></main><script>
    f.onsubmit=(e)=>{e.preventDefault();history.pushState(0,'','/results?q='+f.query.value);o.innerHTML='<h2>Results for '+f.query.value+'</h2><p>Course A</p><p>Course B</p><p>Course C</p>'}</script>`),
  '/ask': html('Ask', `<main><h1>Ask</h1><form id=f><textarea aria-label="Question" style="color:transparent;background:transparent"></textarea></form><div id=o></div></main><script>
    document.querySelector('textarea').onkeydown=(e)=>{if(e.key==='Enter'){e.preventDefault();o.textContent='Answer to '+e.target.value}}</script>`),
  '/fade': html('Phones', `<style>body{opacity:0}</style><main><h1>Phones</h1><p>From $999</p></main><script>setTimeout(()=>{document.body.style.opacity=1},2500)</script>`),
  '/route': html('List', `<main><h1>Places</h1><p>One</p><p>Two</p><button id=b>Open Two</button><div id=o></div></main><script>
    b.onclick=()=>{document.title='Two';setTimeout(()=>{o.innerHTML='<h2>Two</h2><p>Closes at nine</p><p>12 reviews</p>'},1800)}</script>`),
  '/titles': html('Inbox', `<main><h1>Mail</h1><p>One</p><p>Two</p><p>Three</p><button id=c>Count</button><button id=p>Pause</button><button id=g>Go</button><div id=o></div></main><script>
    let n=0;c.onclick=()=>{document.title='('+(++n)+') Inbox'};p.onclick=()=>{document.title=document.title==='Paused'?'Playing':'Paused'}
    g.onclick=()=>{history.pushState(0,'','/titles/two');document.title='Two';setTimeout(()=>{o.innerHTML='<h2>Two</h2><p>Closes at nine</p><p>12 reviews</p>'},1500)}</script>`),
};

describe('tables, lines and labels', () => {
  const two = (left: string[], right: string[][]) =>
    `<main><div class=flex><table>${left.map((x) => `<tr><td>${x}</td></tr>`).join('')}</table><div class=scroll><div><table>${right.map((r) => `<tr>${r.map((x) => `<td>${x}</td>`).join('')}</tr>`).join('')}</table></div></div></div></main>`;

  it('a frozen name column in a table of its own goes back on its rows', () => {
    const t = find(two(['starters', 'Powell', 'Giddey'], [['MIN', 'PTS'], ['36', '40'], ['35', '14']]), 'Powell');
    assert.match(t, /Powell \| 36 \| 40/);
    assert.match(t, /starters \| MIN \| PTS/);
  });

  it("a shop's long cards are one line each, with the price and the button kept", () => {
    const card = (n: number) => `<div class="item"><a href="/p${n}">Fast SSD ${n}</a><ul><li>${'Reads very fast in most machines of the last ten years. '.repeat(9)}</li><li>Model X${n}</li></ul><b>$${n}9.99</b><button>Add to cart</button></div>`;
    const t = find(`<main><div>${[1, 2, 3, 4].map(card).join('')}</div></main>`, 'Fast SSD 3');
    assert.match(t, /Fast SSD 3\]\d* \| .*… \| Model X3 \| \$39\.99(?: \| )?\[Add to cart\]/);
    // long siblings without prices are sections of text, and stay so
    const sec = (n: number) => `<div class="s"><h3>Part ${n}</h3><p>${'Some words of an essay here. '.repeat(25)}</p><a href="/x">more</a></div>`;
    assert.doesNotMatch(find(`<main><div>${[1, 2, 3].map(sec).join('')}</div></main>`, 'Part 2'), /Part 2 \|/);
  });

  it('two tables that do not line up stay two tables', () => {
    assert.doesNotMatch(find(two(['Powell', 'Giddey'], [['36', '40'], ['35', '14'], ['1', '2']]), 'Powell'), /Powell \| /);
    // two real tables beside each other: the left one has columns of its own
    const wide = '<tr><td>a</td><td>b</td><td>c</td></tr>';
    assert.doesNotMatch(find(`<main><div><table>${wide}${wide}</table><table>${wide}${wide}</table></div></main>`, 'a'), /c \| a/);
  });

  it('a hit that is only the words asked for comes with the lines beside it', () => {
    const t = find('<main><p>PHI 96 CHA 107</p><p>Final</p><p>NY 100 CLE 107</p><p>Final</p></main>', 'Final');
    assert.match(t, /PHI 96 CHA 107\nFinal\nNY 100 CLE 107\nFinal/);
    assert.match(find('<main><h2>Duration</h2><p>Three weeks</p><h2>Cost</h2><p>Free</p></main>', 'Duration'), /Duration\nThree weeks$/);
  });

  it('a bar of a chart made as a table reads as its name', () => {
    assert.match(find('<main><table><tr aria-label="1 stars, 113 reviews"><td>1</td><td><div></div></td></tr><tr aria-label="2 stars, 60 reviews"><td>2</td><td></td></tr></table></main>', '1 stars'), /1 stars, 113 reviews/);
  });

  it('read() spends its budget on a long paragraph behind a short title', () => {
    const page = compile(parseHtml(html('T', `<main><h1>A short title</h1><p>${'A sentence of the long article. '.repeat(400)}</p></main>`)), at, { tier: 'chrome' });
    const st = { seq: 1, seen: {} };
    const first = renderRead(page, st, new SessionRefs([]), { budget: 1500 });
    assert.ok(first.tokens > 1000, `${first.tokens} tokens`);
    assert.match(renderRead(page, st, new SessionRefs([]), { budget: 1500 }).text, /^… /);
  });

  it("an icon font's glyph is not a name", () => {
    const t = find('<main><button aria-label="Close"><span>\uE5CD</span></button><p>Saved \uE866</p></main>', 'Close');
    assert.match(t, /\[Close\]/);
    assert.doesNotMatch(t, /[\uE000-\uF8FF]/);
  });

  it('"Loading…" is a page still loading only when it is most of the page', () => {
    const p = (body: string) => pendingMain(compile(parseHtml(html('T', `<main>${body}</main><script>1</script>`)), at, { tier: 'wire' }));
    assert.equal(p('<h1>Contributors</h1><p>Crunching the latest data, just for you. Hang tight…</p>'), true);
    assert.equal(p('<p>Loading...</p>'), true);
    assert.equal(p(`<p>Loading comments…</p><p>${'The article is all here. '.repeat(20)}</p>`), false);
    assert.equal(p('<p>Loading docks are open from nine to five on weekdays and closed on public holidays.</p>'), false);
  });
});

describe('a page in Chrome, as an agent reads it', () => {
  let server: Server;
  let base = '';
  let rt: Runtime;
  let photos = 0;
  before(async () => {
    server = createServer((req, res) => {
      const body = PAGES[(req.url ?? '').split('?')[0]];
      if (req.url === '/photo.jpg') photos++;
      if (!body) return void res.writeHead(404).end('no');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    rt = await createAgentsurf({ store: 'memory:', ghost: false, env: { AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_NO_SANDBOX: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0', AGENTSURF_IMAGES: '0' /* a page on this machine gets its pictures otherwise */ } });
  });
  after(async () => {
    await rt?.close();
    await new Promise<void>((r) => server.close(() => r()));
  });
  const agent = (id: string, program: string) => rt.run(id, program, { interactive: true } as any);

  it('content that waits for a picture appears, and the picture is not downloaded', async () => {
    const r = await agent('p', `engine('chrome'); open('${base}/picture'); click('Boston Sail Loft'); find('stars')`);
    assert.match(r.text, /4\.6 stars/);
    assert.equal(photos, 0);
  });

  it('a page still loading is read once it has loaded (from the HTTP tier too)', async () => {
    const r = await agent('l', `open('${base}/late'); read()`);
    assert.match(r.text, /874 commits/);
  });

  it('a page faded in by its scripts is read once it can be seen', async () => {
    const r = await agent('f', `engine('chrome'); open('${base}/fade'); find('$999')`);
    assert.match(r.text, /From \$999/);
  });

  it('a new title is waited on for new content only while that may come', async () => {
    const took = async (program: string) => {
      const t0 = Date.now();
      const r = await agent('t', program);
      assert.ok(r.ok, r.text);
      return { ms: Date.now() - t0, text: r.text };
    };
    await took(`engine('chrome'); open('${base}/titles')`);
    const count = await took("click('Count')");
    assert.ok(count.ms < 2500, `a counter in the title took ${count.ms} ms`);
    const first = await took("click('Pause')");
    const second = await took("click('Pause')");
    assert.ok(second.ms < first.ms - 1500, `the second time took ${second.ms} ms, the first ${first.ms}`);
    // a new address is still waited on
    assert.match((await took("click('Go')")).text, /Closes at nine/);
  });

  it("a search form whose URL only brings the page back is typed into instead", async () => {
    const r = await agent('c', `open('${base}/catalog'); search('python'); find('Course')`);
    assert.match(r.text, /typed into this site's search box/);
    assert.match(r.text, /Course B/);
  });

  it('a field without a name, in transparent ink over a highlighted copy, is filled and sent by the page', async () => {
    const r = await agent('q', `open('${base}/ask'); fill('Question', 'primes to 20'); press('Enter'); find('Answer')`);
    assert.match(r.text, /Answer to primes to 20/);
  });

  it('a click that changed the title waits for the view that goes with it', async () => {
    const r = await agent('r', `engine('chrome'); open('${base}/route'); click('Open Two'); find('Closes')`);
    assert.match(r.text, /Closes at nine/);
  });
});
