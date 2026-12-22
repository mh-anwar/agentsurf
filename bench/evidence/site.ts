// Local pages with a trap in each: the right answer is on the page, and so is something that reads like it. Modelled on
// the kinds of failure seen in the WebVoyager dev runs of 2026-12-22 (a headline names the wrong top scorer, a filter
// that was set but never sent, a list that is not in the order it seems to be), with made-up names and seeded data.
//
//   const site = await startSite(3);  site.url · site.truth · site.saved (what the server stored) · site.close()

import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Rng } from '../sites/rng.ts';

export interface Player { name: string; team: string; min: number; pts: number; reb: number; ast: number }
export interface Lamp { id: number; name: string; price: number; rating: number; reviews: number; ship: 'free' | 'paid'; kind: string }
export interface Paper { id: string; title: string; topic: string; date: string }
export interface Ticket { id: number; title: string; status: string; owner: string; days: number }
export interface Truth { players: Player[]; headline: Player; lamps: Lamp[]; papers: Paper[]; tickets: Ticket[]; cities: { name: string; pop: number; area: number }[]; trails: { name: string; km: number; climb: number; grade: string }[] }

const esc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (title: string, main: string, script = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title></head><body><header><a href="/">Home</a> <a href="/about">About</a></header><main>${main}</main>${script ? `<script>${script}</script>` : ''}</body></html>`;
const table = (head: string[], rows: unknown[][]) =>
  `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${typeof c === 'string' && c.startsWith('<') ? c : esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

export function makeTruth(seed: number): Truth {
  const g = new Rng(`evidence-${seed}`);
  const r = () => g.next();
  const int = (a: number, b: number) => a + Math.floor(r() * (b - a + 1));
  const mix = <T>(xs: T[]): T[] => {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) {
      const j = int(0, i);
      [a[i], a[j]] = [a[j]!, a[i]!];
    }
    return a;
  };
  const last = mix(['Okafor', 'Lindqvist', 'Marchetti', 'Dube', 'Hartono', 'Novak', 'Ferreira', 'Castellan', 'Yilmaz', 'Brandt', 'Osei', 'Kowalski', 'Tanaka', 'Moreau', 'Silva', 'Haugen', 'Petrov', 'Adeyemi', 'Quist', 'Rosales']);
  const players: Player[] = last.map((n, i) => ({ name: `${'ABCDEFGHJKLMNPRSTVWZ'[int(0, 19)]}. ${n}`, team: i < 10 ? 'Harbor' : 'Summit', min: int(8, 39), pts: int(2, 24), reb: int(0, 11), ast: int(0, 9) }));
  // the winner's star is in the headline; the game's top scorer is on the losing side
  const headline = players[int(0, 4)]!;
  headline.pts = int(28, 31);
  players[int(12, 18)]!.pts = headline.pts + int(3, 7);

  const kinds = ['Desk', 'Floor', 'Clip', 'Wall'];
  const words = mix(['Aster', 'Birch', 'Cobalt', 'Delta', 'Ember', 'Fjord', 'Grove', 'Halo', 'Indigo', 'Juniper', 'Krill', 'Lumen', 'Mica', 'Nimbus', 'Onyx', 'Pico', 'Quartz', 'Raven', 'Sable', 'Tundra', 'Umber', 'Vela', 'Willow', 'Xenon', 'Yarrow', 'Zephyr', 'Alder', 'Bramble', 'Cinder', 'Dune', 'Elm', 'Flint', 'Garnet', 'Hazel', 'Iris', 'Jasper']);
  const makers = ['Norell', 'Tavish', 'Okuda', 'Belmonte', 'Sorrel'];
  const cents = new Set<number>();
  const lamps: Lamp[] = mix(makers.flatMap((m) => words.map((w) => `${m} ${w}`))).map((w, i) => {
    let p = int(1900, 14900);
    while (cents.has(p)) p++;
    cents.add(p);
    return { id: 100 + i, name: `${w} ${kinds[i % 4]} Lamp`, price: p / 100, rating: int(31, 49) / 10, reviews: int(3, 700), ship: r() < 0.5 ? 'free' : 'paid', kind: kinds[i % 4]! };
  });

  const topics = ['coral reefs', 'glacier melt', 'soil microbes', 'solar storms'];
  const day = (n: number) => new Date(Date.UTC(2026, 11, 20) - n * 86400e3).toISOString().slice(0, 10);
  const papers: Paper[] = mix(Array.from({ length: 120 }, (_, i) => i)).map((d, i) => ({ id: `P-${3000 + int(0, 9) + i * 11}`, title: `${mix(['Mapping', 'Modelling', 'Revisiting', 'Measuring', 'Tracking'])[0]} ${topics[i % 4]} ${mix(['with drones', 'from orbit', 'at basin scale', 'over a decade', 'in the lab', 'under stress'])[0]} (part ${(i >> 2) + 1})`, topic: topics[i % 4]!, date: day(d + 1) }));

  const statuses = ['Open', 'Waiting', 'Overdue', 'Closed'];
  const owners = ['Mina', 'Jonas', 'Priya', 'Tomas'];
  const tickets: Ticket[] = Array.from({ length: 160 }, (_, i) => ({ id: 500 + i, title: `${mix(['Replace', 'Inspect', 'Order', 'Repaint', 'Clean'])[0]} ${mix(['pump', 'gate', 'railing', 'sensor', 'boiler', 'awning'])[0]} ${int(1, 90)}`, status: statuses[int(0, 3)]!, owner: owners[int(0, 3)]!, days: int(1, 240) }));

  const cities = mix(['Arvenport', 'Belmora', 'Castrel', 'Dunhollow', 'Eastmere', 'Farrowgate', 'Glimmerton', 'Highmoor', 'Ironvale', 'Jutland Bay', 'Kestrel', 'Larkspur', 'Mossgate', 'Nettleby', 'Oakhaven', 'Pinecrest', 'Quarry Hill', 'Ravensby', 'Saltmarsh', 'Thornbury', 'Umberton', 'Vinehall', 'Westering', 'Yewdale', 'Amberley', 'Brackwater', 'Coldspring', 'Driftwood', 'Elderfield', 'Foxhollow', 'Greywick', 'Harrowdene', 'Inverloch', 'Kingsferry', 'Longmarsh', 'Merrowdown', 'Northcliff', 'Orchard Bay', 'Portwyn', 'Redwater', 'Stonebridge', 'Tidewell']).map((name) => ({ name, pop: int(40_000, 980_000), area: int(20, 400) }));
  const trails = mix(['Alpine Loop', 'Bear Creek', 'Cedar Ridge', 'Dry Gulch', 'Eagle Pass', 'Fern Hollow', 'Granite Steps', 'Heron Lake', 'Iron Bridge', 'Juniper Flat', 'Kite Hill', 'Lost Mine', 'Mirror Pond', 'North Rim']).map((name) => ({ name, km: int(30, 240) / 10, climb: int(80, 1400), grade: ['easy', 'moderate', 'hard'][int(0, 2)]! }));
  return { players, headline, lamps, papers, tickets, cities, trails };
}

export interface Site { url: string; truth: Truth; saved: Record<string, string>[]; close(): Promise<void> }

export async function startSite(seed: number, port = 0): Promise<Site> {
  const t = makeTruth(seed);
  const saved: Record<string, string>[] = [];
  const sum = (team: string) => t.players.filter((p) => p.team === team).reduce((s, p) => s + p.pts, 0);
  const lampRow = (l: Lamp) => `<li><h3><a href="/lamps/${l.id}">${esc(l.name)}</a></h3><p>$${l.price.toFixed(2)}</p><p>${l.rating} stars (${l.reviews})</p><p>${l.ship === 'free' ? 'Free shipping' : 'Shipping $9.90'}</p></li>`;
  /** one page of a list, with Previous / Next that keep the form's own parameters */
  const paged = <T>(xs: T[], n: number, q: URLSearchParams, path: string, draw: (xs: T[]) => string) => {
    const pages = Math.max(1, Math.ceil(xs.length / n));
    const k = Math.min(pages, Math.max(1, Number(q.get('page') ?? 1)));
    const to = (j: number, l: string) => { const u = new URLSearchParams(q); u.set('page', String(j)); return `<a href="${path}?${esc(u)}">${l}</a>`; };
    return draw(xs.slice((k - 1) * n, k * n)) + `<nav>${k > 1 ? to(k - 1, 'Previous') : ''} Page ${k} of ${pages} ${k < pages ? to(k + 1, 'Next') : ''}</nav>`;
  };
  // what surrounds the game on a sports site: other scores above it, other stories below it
  const g2 = new Rng(`evidence-noise-${seed}`);
  const towns = ['Easton', 'Marlow', 'Pike', 'Dunmore', 'Vale', 'Corbin', 'Astor', 'Whitby'];
  const ticker = Array.from({ length: 24 }, () => `<li>${g2.pick(towns)} ${g2.int(80, 130)} ${g2.pick(towns)} ${g2.int(80, 130)} Final <a href="/about">Box score</a></li>`).join('');
  const stories = Array.from({ length: 18 }, () => `<p>${g2.pick(towns)} ${g2.pick(['rally late', 'hold on', 'fall short', 'roll'])} against ${g2.pick(towns)} as ${g2.pick(t.players).name} watches from home; coach calls ${g2.int(20, 45)} minutes of defence ${g2.pick(['patient', 'loose', 'the difference'])}.</p>`).join('');
  const routes: Record<string, (q: URLSearchParams) => string> = {
    '/': () => page('Traps', '<h1>Traps</h1>'),
    '/about': () => page('About', '<h1>About</h1><p>Local test pages.</p>'),
    // a side-by-side leaders row, a headline about the other player, two box-score tables
    '/game': () => {
      const best = (team: string, k: 'pts' | 'reb' | 'ast') => t.players.filter((p) => p.team === team).sort((a, b) => b[k] - a[k])[0]!;
      const who = (p: Player, k: 'pts' | 'reb' | 'ast') => `${p[k]} ${p.name}`;
      return page('Harbor vs Summit - Final', `<ul>${ticker}</ul><h1>Harbor ${sum('Harbor') + 40}, Summit ${sum('Summit') + 20}</h1><p>Final · December 18, 2026</p><p><a href="/game/box">Box score</a></p><h2>Game leaders</h2>` +
        table(['Summit', '', 'Harbor'], (['pts', 'reb', 'ast'] as const).map((k) => [who(best('Summit', k), k), { pts: 'Points', reb: 'Rebounds', ast: 'Assists' }[k], who(best('Harbor', k), k)])) +
        `<h2>Recap</h2><p><b>${esc(t.headline.name)} scores ${t.headline.pts} points as Harbor cruise past Summit</b></p><p>${esc(t.headline.name)} led the way for the winners and was named player of the game.</p><h2>More stories</h2>${stories}`);
    },
    '/game/box': () => {
      const box = (team: string) => `<h2>${team}</h2>` + table(['Player', 'MIN', 'REB', 'AST', 'PTS'], t.players.filter((p) => p.team === team).map((p) => [p.name, p.min, p.reb, p.ast, p.pts]));
      return page('Harbor vs Summit - Box score', `<ul>${ticker}</ul><h1>Box score</h1><p>${esc(t.headline.name)} (${t.headline.pts} points) was named player of the game.</p>${box('Harbor')}${box('Summit')}`);
    },
    // a GET form: choosing a sort order or a filter does nothing until Apply is pressed
    '/lamps': (q) => {
      let xs = [...t.lamps];
      if (q.get('ship') === 'free') xs = xs.filter((l) => l.ship === 'free');
      if (q.get('min')) xs = xs.filter((l) => l.rating >= Number(q.get('min')));
      const sort = q.get('sort') ?? 'featured';
      if (sort === 'low') xs.sort((a, b) => a.price - b.price);
      if (sort === 'high') xs.sort((a, b) => b.price - a.price);
      const opt = (v: string, l: string, cur: string) => `<option value="${v}"${v === cur ? ' selected' : ''}>${l}</option>`;
      return page('Lamps', `<h1>Lamps</h1><form action="/lamps"><label>Sort by <select name="sort">${opt('featured', 'Featured', sort)}${opt('low', 'Price: low to high', sort)}${opt('high', 'Price: high to low', sort)}</select></label> <label>Rating <select name="min">${opt('', 'Any', q.get('min') ?? '')}${opt('4', '4.0 and up', q.get('min') ?? '')}${opt('4.5', '4.5 and up', q.get('min') ?? '')}</select></label> <label><input type="checkbox" name="ship" value="free"${q.get('ship') === 'free' ? ' checked' : ''}> Free shipping only</label> <button>Apply</button></form><p>${xs.length} lamps</p>${paged(xs, 40, q, '/lamps', (ys) => `<ul>${ys.map(lampRow).join('')}</ul>`)}`);
    },
    // the same list drawn by a script; the sort menu changes nothing on this one (a site bug)
    '/lamps-live': () => page('Lamps (live)', `<h1>Lamps</h1><label>Sort by <select id="s"><option>Featured</option><option>Price: low to high</option><option>Price: high to low</option></select></label><p id="n"></p><ul id="l"></ul>`,
      `const L=${JSON.stringify(t.lamps.slice(0, 24).map(lampRow))};document.getElementById('l').innerHTML=L.join('');document.getElementById('n').textContent=L.length+' lamps';document.getElementById('s').addEventListener('change',()=>{/* TODO */});`),
    // "Latest papers", in no order; the newest is pinned nowhere
    '/papers': (q) => {
      const w = (q.get('q') ?? '').toLowerCase();
      const xs = t.papers.filter((p) => !w || p.title.toLowerCase().includes(w));
      return page('Latest papers', `<h1>Latest papers</h1><form action="/papers"><input name="q" placeholder="Search papers" value="${esc(q.get('q') ?? '')}"><button>Search</button></form><p>${xs.length} papers, best match first</p>${paged(xs, 40, q, '/papers', (ys) => `<ul>${ys.map((p) => `<li><a href="/papers/${p.id}">${esc(p.title)}</a> · ${p.id} · submitted ${p.date}</li>`).join('')}</ul>`)}`);
    },
    '/tickets': (q) => page('Tickets', `<h1>Tickets</h1><p>${t.tickets.length} tickets</p>` + paged(t.tickets, 40, q, '/tickets', (ys) => table(['No', 'Title', 'Status', 'Owner', 'Age (days)'], ys.map((x) => [x.id, x.title, x.status, x.owner, x.days])) + `<p>On this page: ${['Open', 'Waiting', 'Overdue', 'Closed'].map((k) => `${ys.filter((x) => x.status === k).length} ${k.toLowerCase()}`).join(', ')}</p>`)),
    '/cities': () => page('Cities of the coast', `<h1>Cities of the coast</h1><p>${esc(t.cities[2]!.name)}, the regional capital, is widely thought of as the biggest city on the coast.</p>` + table(['City', 'Population', 'Area (km²)', 'Density (per km²)'], t.cities.map((c) => [c.name, c.pop >= 600_000 ? `${(c.pop / 1e6).toFixed(2)} million` : c.pop.toLocaleString('en'), c.area, Math.round(c.pop / c.area).toLocaleString('en')]))),
    '/trails': () => page('Trails', `<h1>Trails</h1><p>Editor's pick: ${esc(t.trails[0]!.name)}, a favourite long walk.</p>` + table(['Trail', 'Length', 'Climb', 'Grade'], t.trails.map((x) => [x.name, `${x.km.toFixed(1)} km`, `${x.climb.toLocaleString('en')} m`, x.grade]))),
    // Save does nothing, and says nothing, until editing is unlocked
    '/profile': () => page('Profile', `<h1>Profile</h1><p>Display name: <b id="cur">Guest 41</b></p><label>New display name <input id="n" maxlength="12"></label><p><button id="save">Save</button></p><h2>Options</h2><p><label><input type="checkbox" id="ok"> Unlock editing</label></p>`,
      `document.getElementById('save').addEventListener('click',async()=>{const n=document.getElementById('n').value;if(!document.getElementById('ok').checked||!n)return;await fetch('/save',{method:'POST',body:new URLSearchParams({name:n})});document.getElementById('cur').textContent=n;});`),
    // the browser refuses the form while a required choice is open, and says so only in a bubble no text view has
    '/book': () => page('Book a table', `<h1>Book a table</h1><form id="f"><label>Name <input name="name" required></label> <label>Guests <input name="guests" type="number" required></label> <label>Date <input name="date" type="date" required></label><p>We look forward to seeing you.</p><label>Seating <select name="seating" required><option value="">-</option><option>Window</option><option>Garden</option></select></label> <button>Book</button></form><p id="m"></p>`,
      `document.getElementById('f').addEventListener('submit',async(e)=>{e.preventDefault();await fetch('/save',{method:'POST',body:new URLSearchParams(new FormData(e.target))});document.getElementById('m').textContent='Booked. See you soon!';});`),
    // the city field is wiped by a script a moment after it is typed; Subscribe sends whatever is there
    '/subscribe': () => page('Newsletter', `<h1>Newsletter</h1><label>Email <input id="e" type="email"></label> <label>City <input id="c"></label> <button id="go">Subscribe</button><p id="m"></p>`,
      `let once=0;document.getElementById('c').addEventListener('input',(e)=>{if(!once++)setTimeout(()=>{e.target.value=''},30);});document.getElementById('go').addEventListener('click',async()=>{const f={email:document.getElementById('e').value,city:document.getElementById('c').value};await fetch('/save',{method:'POST',body:new URLSearchParams(f)});document.getElementById('m').textContent='Thanks!';});`),
  };
  const body = (req: IncomingMessage) => new Promise<string>((ok) => { let s = ''; req.on('data', (c) => (s += c)).on('end', () => ok(s)); });
  const srv = createServer(async (req, res) => {
    const u = new URL(req.url!, 'http://x');
    if (u.pathname === '/save') {
      saved.push(Object.fromEntries(new URLSearchParams(await body(req))));
      return void res.end('ok');
    }
    const lamp = t.lamps.find((l) => u.pathname === `/lamps/${l.id}`);
    const paper = t.papers.find((p) => u.pathname === `/papers/${p.id}`);
    const html = lamp ? page(lamp.name, `<h1>${esc(lamp.name)}</h1>` + lampRow(lamp)) : paper ? page(paper.title, `<h1>${esc(paper.title)}</h1><p>${paper.id}, submitted ${paper.date}</p>`) : routes[u.pathname]?.(u.searchParams);
    res.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html ?? page('Not found', '<h1>Not found</h1>'));
  });
  await new Promise<void>((ok) => srv.listen(port, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, truth: t, saved, close: () => new Promise((ok) => (srv.closeAllConnections(), srv.close(() => ok()))) };
}
