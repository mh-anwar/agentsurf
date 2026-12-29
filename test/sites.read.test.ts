// Found by reading varied public sites against what a browser shows (2026-12-22): tables whose columns or groups got lost,
// widgets built of divs that were not controls, pages answered for before their scripts had run.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { compile, createAgentsurf, parseHtml, renderFind, renderView, type Runtime } from '../src/index.ts';
import { SessionRefs } from '../src/session.ts';

const html = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
const page = (body: string) => compile(parseHtml(html('T', body)), 'https://x.example/', { tier: 'chrome' });
const find = (body: string, q: string) => renderFind(page(body), { seq: 1, seen: {} }, new SessionRefs([]), q, 800).text;
const view = (body: string) => renderView(page(body), { seq: 1, seen: {} }, new SessionRefs([]), { budget: 2000, full: true }).text;

it('find distinguishes an exact title from a partial body match and prefers a full body match', () => {
  const lookup = (body: string) => renderFind({ ...page(body), title: 'River Museum' }, { seq: 1, seen: {} }, new SessionRefs([]), 'river museum', 800);
  const title = lookup('<p>Visit the river.</p>');
  assert.equal(title.match, 'title');
  assert.equal(title.text, '1 match in the page title: River Museum');
  assert.match(lookup('<p>River Museum opens at nine.</p>').text, /opens at nine/);
});

describe('tables', () => {
  it('two header rows under spanning cells are one header, and a row comes with the name of its group', () => {
    const t = find(`<main><table><thead><tr><th rowspan=2>Status</th><th colspan=2>Not adjusted</th><th colspan=2>Adjusted</th></tr><tr><th>Oct</th><th>Nov</th><th>Oct</th><th>Nov</th></tr></thead>
      <tbody><tr><th>Men</th><td></td><td></td><td></td><td></td></tr><tr><th>Jobless rate</th><td>3.9</td><td>3.8</td><td>4.1</td><td>4.0</td></tr>
      <tr><th>Women</th><td></td><td></td><td></td><td></td></tr><tr><th>Jobless rate</th><td>3.6</td><td>3.5</td><td>3.7</td><td>3.4</td></tr></tbody></table></main>`, 'Jobless rate');
    assert.match(t, /Status \| Not adjusted Oct \| Not adjusted Nov \| Adjusted Oct \| Adjusted Nov/);
    assert.match(t, /Men\nJobless rate \| 3\.9 \| 3\.8/);
    assert.match(t, /Women\nJobless rate \| 3\.6 \| 3\.5/);
  });

  it('a cell that spans rows or columns shifts nothing', () => {
    const t = view('<main><table><tr><th>Year</th><th>Name</th><th>Medal</th><th>Time</th></tr><tr><td rowspan=2>2019</td><td>Ann</td><td>Gold</td><td>9.8</td></tr><tr><td>Bob</td><td>Silver</td><td>9.9</td></tr><tr><td>2020</td><td colspan=2>Cancelled</td><td>none</td></tr></table></main>');
    assert.match(t, /2019 \| Ann \| Gold \| 9\.8/);
    assert.match(t, /2019 \| Bob \| Silver \| 9\.9/);
    assert.match(t, /2020 \| Cancelled \| \| none/);
  });

  it('a table without <th> keeps its empty cells, not its empty columns', () => {
    const row = (a: string, b: string, c: string) => `<tr><td>${a}</td><td></td><td>${b}</td><td>${c}</td></tr>`;
    const t = view(`<main><table>${row('Name', 'Won', 'Lost')}${row('Ann', '', '3')}${row('Bob', '2', '')}</table></main>`);
    assert.match(t, /Name \| Won \| Lost/);
    assert.match(t, /Ann \| \| 3/);
  });

  it('a grid of divs is read as the table it is, its pictures by their names', () => {
    const t = view(`<main><div role=grid><div><div role=row><div role=columnheader>Name</div><div role=columnheader>Price</div><div role=columnheader>Rating</div></div></div>
      <div><div role=row><div><span role=gridcell>Chess</span></div><div role=gridcell>$24</div><div role=gridcell><img alt="3 stars"><img alt="3 stars"></div></div></div></div></main>`);
    assert.match(t, /Name \| Price \| Rating\nChess \| \$24 \| 3 stars/);
  });

  it('a native frozen column joins a grid after its rows are converted', () => {
    const t = view(`<main><section><div><table><tr><th>Team</th></tr><tr><td>Owls</td></tr></table></div>
      <div role=grid><div role=row><span role=columnheader>Won</span><span role=columnheader>Lost</span></div>
      <div role=row><span role=gridcell>12</span><span role=gridcell>8</span></div></div></section></main>`);
    assert.match(t, /Team \| Won \| Lost\nOwls \| 12 \| 8/);
  });

  it('a tick that only assistive technology reads is said', () => {
    assert.match(view('<main><table><tr><th>Plan</th><th>Backups</th><th>Seats</th></tr><tr><td>Free</td><td><img alt="No"></td><td>1</td></tr><tr><td>Pro</td><td><svg><title>Yes</title></svg></td><td>5</td></tr></table></main>'), /Free \| No \| 1\nPro \| Yes \| 5/);
  });

  it('a row name that only assistive technology reads names its figures; a picture says the weather', () => {
    const t = view('<main><table><tr><th class="sr-only">Time</th><td role=columnheader>5am</td><td role=columnheader>6am</td></tr><tr><th><span class="sr-only">Weather</span></th><td><img alt="Clear night"> 6°</td><td><img alt="Sunny"> 5°</td></tr><tr><th><span class="sr-only">Chance of rain</span></th><td>10%</td><td>20%</td></tr></table></main>');
    assert.match(t, /Time \| 5am \| 6am\nWeather \| Clear night 6° \| Sunny 5°\nChance of rain \| 10% \| 20%/);
  });

  it('a cell that is a little table of its own does not take its row apart', () => {
    const row = (n: string, name: string, v: string) => `<tr><td>${n}</td><td><table><tr><td rowspan=2><img alt=""></td><td>${name}</td></tr><tr><td>Forward</td></tr></table></td><td>26</td><td>${v}</td></tr>`;
    assert.match(view(`<main><table><tr><th>#</th><th>Player</th><th>Age</th><th>Value</th></tr>${row('1', 'Haaland', '€220m')}${row('2', 'Saka', '€150m')}</table></main>`), /1 \| Haaland Forward \| 26 \| €220m/);
  });
});

describe('what a line says', () => {
  it('a link around a whole card is named by its first words, and the rest of the card is read whole', () => {
    const t = view(`<main><div><a href="/h/1"><div>14 Shrewsbury Road, Cambridge</div><div>Detached</div><div>4 bedrooms</div><div>${'A long line about the garden. '.repeat(4)}</div><div>£567,000</div></a></div></main>`);
    assert.match(t, /\[14 Shrewsbury Road, Cambridge\]1 \| Detached \| 4 bedrooms \| .* \| £567,000/);
  });
  it('items of a list that are pressed themselves are controls; an address in the fragment is a link', () => {
    assert.match(view('<main><ul role=listbox><li role=option>Curium</li><li role=option aria-selected=true>Fermium</li></ul><a href="#/active">Active</a> <a href="#notes">Notes</a></main>'), /\[Curium\]1.*\[Fermium ✓\]2/);
    assert.match(view('<main><p><a href="#/active">Active</a> or <a href="#notes">Notes</a></p></main>'), /\[Active\]1 or Notes/);
  });
  it('the copies a carousel makes of its slides are not read again', () => {
    const slide = '<div><a href="/n">Capacity limit for power banks from January</a></div>';
    assert.equal(view(`<main>${slide}<p>Between</p>${slide}</main>`).match(/Capacity limit/g)?.length, 1);
  });
  it('a figure after a control is not part of its number', () => {
    assert.match(view('<main><p><button>Previous</button>1 / 5</p></main>'), /\[Previous\]1 1 \/ 5/);
  });
  it("an editor's line numbers are dropped and its lines are one piece of code", () => {
    const t = view(`<main><div>${[1, 2, 3, 4].map((i) => `<div>${i}</div><pre>line ${i}</pre>`).join('')}</div></main>`);
    assert.match(t, /```\nline 1\nline 2\nline 3\nline 4\n```/);
  });
});

const PAGES: Record<string, string> = {
  '/widgets': html('Widgets', `<main><h1>Widgets</h1>
    <div id=l1 onclick="void 0">Fruit</div><div role=combobox aria-labelledby=l1 aria-haspopup=listbox aria-expanded=false tabindex=0 id=c1>Choose one</div><ul role=listbox id=lb hidden><li role=option>Apple</li><li role=option>Cherry</li></ul>
    <p>Volume</p><div role=slider aria-label=Volume aria-valuemin=0 aria-valuemax=100 aria-valuenow=50 tabindex=0 style="width:20px;height:20px"></div>
    <div><span role=checkbox aria-checked=false tabindex=0 id=x style="display:inline-block;width:16px;height:16px"></span><input type=checkbox id=terms tabindex=-1 aria-hidden=true style="position:absolute;opacity:0"><label for=terms>Accept terms</label></div>
    <p>Day: <input id=day></p><p id=o></p><a href="#" onclick="o.textContent='it ran';return false">Run</a>
    <div>Search a person</div><div><input role=combobox aria-haspopup=listbox></div></main><script>
    c1.onclick=()=>{lb.hidden=false;c1.setAttribute('aria-expanded',true)};lb.onclick=(e)=>{c1.textContent=e.target.textContent;lb.hidden=true;c1.setAttribute('aria-expanded',false)};
    const s=document.querySelector('[role=slider]');s.onkeydown=(e)=>{const d={ArrowRight:5,ArrowLeft:-5}[e.key];if(d)s.setAttribute('aria-valuenow',+s.getAttribute('aria-valuenow')+d)};
    x.onclick=()=>x.setAttribute('aria-checked',x.getAttribute('aria-checked')!=='true');day.onfocus=()=>{o.textContent='calendar open'}</script>`),
  '/link': html('Link', `<main><h1>Docs</h1><p>${'Words about it. '.repeat(20)}</p><a href="/widgets" role=button>Select a plan</a></main>`),
  '/board': html('Board', `<main><h1>Departures</h1><p>${'All about our trains and how to take them. '.repeat(12)}</p><div id=o></div></main><script>setTimeout(()=>{o.textContent='Edinburgh 05:45 platform 5'},300)</script>`),
  '/hollow': html('Table', `<nav>${Array.from({ length: 20 }, (_, i) => `<a href="/n${i}">Section number ${i}</a> `).join('')}</nav><main><div id=o></div></main><script>setTimeout(()=>{o.innerHTML='<h1>Table</h1><p>Arsenal 37 points</p><p>City 31 points</p>'+'<p>and the rest of the league</p>'.repeat(4)},200)</script>`),
  '/todo': html('Todo', `<main><h1>Todos</h1><ul><li><div style="position:relative"><input type=checkbox aria-label="Toggle Todo" style="opacity:0;width:40px;height:40px"><label>Buy milk</label></div></li><li><div style="position:relative"><input type=checkbox aria-label="Toggle Todo" style="opacity:0;width:40px;height:40px"><label>Walk dog</label></div></li></ul><p id=o></p></main><script>
    document.querySelectorAll('input').forEach((x)=>{x.onchange=()=>{o.textContent='done: '+x.nextSibling.textContent}})</script>`),
  '/part': html('Part', `<main><h1>Population</h1><p>${'What this table counts, and how. '.repeat(20)}</p><div id=o>Loading data ...</div></main><script>setTimeout(()=>{o.textContent='Germany 83 467 117'},2500)</script>`),
  '/editor': html('Editor', `<main><h1>Editor</h1><div id=v>old text</div><div style="position:relative"><textarea autocorrect=off autocapitalize=off spellcheck=false aria-label="Editor content" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)"></textarea></div></main><script>
    let all=false,text='old text';const t=document.querySelector('textarea');t.onkeydown=(e)=>{if(e.key==='a'&&e.ctrlKey){all=true;e.preventDefault()}};t.oninput=()=>{text=all?t.value:text+t.value;all=false;t.value='';v.textContent=text}</script>`),
};

describe('widgets and scripts, as an agent meets them', () => {
  let server: Server;
  let base = '';
  let rt: Runtime;
  before(async () => {
    server = createServer((req, res) => {
      const body = PAGES[(req.url ?? '').split('?')[0]];
      if (!body) return void res.writeHead(404).end('no');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    rt = await createAgentsurf({ store: 'memory:', ghost: false, env: { AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_NO_SANDBOX: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0' } });
  });
  after(async () => {
    await rt?.close();
    await new Promise<void>((r) => server.close(() => r()));
  });
  const agent = (id: string, program: string) => rt.run(id, program, { interactive: true } as any);
  const widgets = (id: string, steps: string) => agent(id, `engine('chrome'); open('${base}/widgets'); ${steps}`);

  it('a drop-down of divs has its label in its name, and select() means it rather than the label', async () => {
    const r = await widgets('a', `select('Fruit', 'Cherry'); view()`);
    assert.match(r.text, /\[Fruit: Cherry\]/);
  });

  it('a slider of divs is a field that fill() moves to the value, or as near as its steps go', async () => {
    assert.match((await widgets('b', `fill('Volume', '80'); view()`)).text, /\{slider Volume="80"\}/);
    assert.match((await widgets('b2', `fill('Volume', '33'); view()`)).text, /now stands at 35/);
  });

  it('a restyled check box is listed once, under the label of the hidden one it stands for', async () => {
    const r = await widgets('c', `check('Accept terms'); view()`);
    assert.equal(r.text.match(/Accept terms\}/g)?.length, 1, r.text);
    assert.match(r.text, /\{\[x\] Accept terms\}/);
  });

  it('click() on the words beside a field puts the cursor in it; <a href="#"> with a listener is a button', async () => {
    assert.match((await widgets('d', `click('Day'); view()`)).text, /calendar open/);
    assert.match((await widgets('e', `click('Run'); view()`)).text, /it ran/);
  });

  it('select() does not follow a link', async () => {
    const r = await agent('f', `engine('chrome'); open('${base}/link'); select('Select a plan', 'Pro'); view()`);
    assert.match(r.text, /link to another page, not a drop-down/);
    assert.doesNotMatch(r.text, /# Widgets/);
  });

  it('find() says "no match" only once the scripts of the page have run, and wait(1) runs them', async () => {
    assert.match((await agent('g', `open('${base}/board'); find('Edinburgh')`)).text, /Edinburgh 05:45 platform 5/);
    assert.match((await agent('h', `open('${base}/board'); wait(1); view()`)).text, /Edinburgh 05:45 platform 5/);
  });

  it('a page whose menus are in the HTML and whose content is not is opened in a script engine', async () => {
    assert.match((await agent('i', `open('${base}/hollow')`)).text, /Arsenal 37 points/);
  });

  it('a see-through check box over the box the page draws is ticked by the words after it', async () => {
    const r = await agent('k', `engine('chrome'); open('${base}/todo'); check('Walk dog'); view()`);
    assert.match(r.text, /done: Walk dog/);
  });

  it('find() waits for the part of the page that says it is loading', async () => {
    assert.match((await agent('l', `engine('chrome'); open('${base}/part'); find('Germany')`)).text, /Germany 83 467 117/);
  });

  it('an editor that draws its own text is a field: fill() writes over what it holds', async () => {
    const r = await agent('j', `engine('chrome'); open('${base}/editor'); fill('Editor content', 'new text'); view()`);
    assert.match(r.text, /\nnew text\n/);
  });
});
