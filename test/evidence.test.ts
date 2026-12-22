// claim(): what a session was shown, looked up and never guessed (src/evidence.ts). Plain HTTP pages, no browser.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';
import { plainLine, remember, type Shown } from '../src/evidence.ts';
import type { RuntimeImpl } from '../src/runtime.ts';
import { loadSession } from '../src/session.ts';

const page = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
const table = (head: string[], rows: string[][]) => `<table><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>`;
const tickets = (k: number) => Array.from({ length: 8 }, (_, i) => [String(k * 100 + i), i % 2 ? 'Overdue' : 'Open', i % 3 ? 'Jonas' : 'Mina', String(k * 10 + i)]);
const PAGES: Record<string, string> = {
  '/game': page('Game', `<p>J. Brown scores 30 as Harbor win</p>${table(['Away', '', 'Home'], [['36 A. Reaves', 'Points', '30 J. Brown'], ['8 A. Reaves', 'Assists', '9 J. Brown']])}`),
  '/cities': page('Cities', table(['City', 'Population', 'Area'], [['Dunhollow', '830,000', '40'], ['Belmora', '1.2 million', '90'], ['Castrel', '97,500', '310']])),
  '/lamps': page('Lamps', `<ul><li><a href="/a">Alder Lamp</a> <span>$42.00</span> <span>4.1 stars (90)</span></li><li><a href="/b">Birch Lamp</a> <span>$19.50</span> <span>3.9 stars (12)</span></li><li><a href="/c">Cedar Lamp</a> <span>$88.25</span> <span>4.8 stars (7)</span></li></ul>`),
  '/papers': page('Papers', `<ul><li>Reefs one, submitted 2026-03-01</li><li>Reefs two, submitted 2026-11-20</li><li>Storms, submitted 2026-12-01</li></ul>`),
  '/trails': page('Trails', table(['Trail', 'Length', 'Grade'], [['Fern', '900 m', 'easy'], ['Kite', '4 km', 'hard'], ['Loop', '7 km', 'easy']])),
  '/form': page('Form', `<form action="/form"><label>Name <input name="n"></label><button>Go</button></form><p>Nothing here</p>`),
  '/tickets1': page('Tickets', table(['No', 'Status', 'Owner', 'Age'], tickets(1)) + '<a href="/tickets2">Next</a>'),
  '/tickets2': page('Tickets', table(['No', 'Status', 'Owner', 'Age'], tickets(2))),
};

describe('claim()', () => {
  let srv: Server;
  let rt: RuntimeImpl;
  let base = '';
  let n = 0;
  /** open the page, look at it, then ask */
  const ask = async (path: string, look: string, claim: string) => {
    const s = `c${++n}`;
    await rt.run(s, `open('${base}${path}'); ${look}`, { interactive: true });
    return (await rt.run(s, claim, { interactive: true })).text;
  };
  before(async () => {
    srv = createServer((q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(PAGES[q.url!.split('?')[0]!] ?? page('?', ''))).listen(0, '127.0.0.1');
    await new Promise((r) => srv.once('listening', r));
    base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    rt = await createAgentsurf({ store: 'memory:', atlas: false, chrome: false, ghost: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0' } });
  });
  after(async () => {
    await rt?.close();
    srv?.close();
  });

  it('names the line and the page, and which words the line does not have', async () => {
    const t = await ask('/game', `find('Reaves')`, `claim('A. Reaves scored 36')`);
    assert.match(t, /^seen: "36 A\. Reaves \| Points \| 30 J\. Brown" on http.*\/game; that line does not say 'scor'/);
  });

  it('says "not seen", with what was never shown; the question itself is no evidence', async () => {
    const t = await ask('/game', `find('Tatum'); find('Reaves')`, `claim('Tatum 41')`);
    assert.match(t, /^not seen: .*'Tatum 41'.*never shown: 'tatum', '41'/);
    // asking again does not make it seen
    assert.match(await ask('/game', `find('Reaves'); claim('Tatum 41')`, `claim('Tatum 41')`), /^not seen/);
  });

  it('a page that was not printed was not shown, and a value the agent typed is not evidence', async () => {
    assert.match(await ask('/game', `find('Assists')`, `claim('Harbor win')`), /^not seen/);
    assert.match(await ask('/form', `fill('Name', 'Kestrel'); view()`, `claim('Kestrel')`), /^not seen/);
  });

  it('the highest of figures side by side, of a column, beside a word, and of dates', async () => {
    assert.match(await ask('/game', `find('Brown')`, `claim('J. Brown 30', max='Points')`), /max Points: no, yours is number 2; it is "36 A\. Reaves", of 2 side by side/);
    assert.match(await ask('/cities', `find('Dunhollow')`, `claim('Dunhollow', max='Population')`), /no, yours is number 2; it is "Belmora \| 1\.2 million \| 90", of the 3 rows read/);
    assert.match(await ask('/cities', 'view()', `claim('Castrel', max='Area')`), /max Area: yes, "Castrel/);
    assert.match(await ask('/lamps', 'view()', `claim('Birch Lamp', min='price')`), /min price: yes, "Birch Lamp/);
    assert.match(await ask('/lamps', 'view()', `claim('Alder Lamp', max='stars')`), /no, yours is number 2; it is "Cedar Lamp/);
    assert.match(await ask('/papers', 'view()', `claim('Reefs one', newest='submitted', with='reefs')`), /it is "Reefs two, submitted 2026-11-20", of the 2 rows with 'reefs' read/);
  });

  it('will not compare what cannot be compared', async () => {
    assert.match(await ask('/trails', 'view()', `claim('Loop', max='Length')`), /different units \(m, km\); compare them yourself/);
    assert.match(await ask('/trails', 'view()', `claim('Loop', max='Votes')`), /no 'Votes' to compare/);
  });

  it('counts rows over the pages records() read, and compares them under the heading of their table', async () => {
    const t = await ask('/tickets1', `records('Overdue', pages=2)`, `claim('Overdue', count=9); claim('207', max='Age', with='Overdue')`);
    assert.match(t, /count: 8 of the \d+ rows read have 'Overdue', not 9/);
    assert.match(t, /max Age: "207 \| Overdue \| Jonas \| 27", of the 8 rows with 'Overdue' read/);
  });

  it('the record is kept only for an agent, bounded, and without our own numbers and values', async () => {
    await rt.run('t', `open('${base}/lamps'); view()`);
    assert.equal((await loadSession(rt.deps.store, 't')).shown, undefined);
    const rec: { page: any; shown?: Shown } = { page: { url: 'http://x/' } };
    for (let i = 0; i < 50; i++) remember(rec, Array.from({ length: 20 }, (_, k) => `line ${i} ${k} ${'x'.repeat(100)}`).join('\n'));
    assert.ok(rec.shown!.lines.length <= 400 && rec.shown!.lines.reduce((s, l) => s + l[1].length, 0) <= 40_000);
    assert.match(rec.shown!.lines.at(-1)![1], /^line 49 19 /);
    assert.equal(plainLine('- [Alder Lamp]12 | $42.00 | {Quantity: 1|*2|3}13 [Add to cart]14'), 'Alder Lamp | $42.00 | Quantity: 2 Add to cart');
    assert.equal(plainLine('{Search="usb hub"}3 [Go]4'), 'Search Go');
  });
});
