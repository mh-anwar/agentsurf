// How many receipts does ordinary browsing on real public sites print? 40 flows: open, search, follow a link, open a
// filter, play, turn a page, scroll. No account, nothing bought, sent or typed but search words: every receipt is noise.
// Half the flows ("dev") may be looked at while the rule is written; the others ("held") are run once it is final.
//
//   node bench/writes/live.ts --set dev|held [--old DIR] [--only new|old] [--out file.json]
//
// Each flow is three calls, as agents make them, in Chrome; both builds visit a site right after one another.

import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { set: { type: 'string', default: 'dev' }, old: { type: 'string' }, only: { type: 'string' }, out: { type: 'string' } } });
type Flow = [string, string, string, string];
const DEV: Flow[] = [
  ['youtube', `open('https://www.youtube.com/watch?v=aqz-KE-bpKQ')`, `press('k'); wait(2)`, `scroll('bottom')`],
  ['trip', `open('https://www.trip.com/hotels/')`, `scroll('bottom')`, `click('Hotels'); wait(2)`],
  ['autodesk', `open('https://www.autodesk.com/products')`, `scroll('bottom')`, `click('Support'); wait(2)`],
  ['web search', `search('usb hub review', site='web')`, `click(1); wait(1)`, `search('standing desk', site='web')`],
  ['wikipedia', `open('https://en.wikipedia.org/wiki/Bandcamp')`, `search('vinyl record')`, `scroll('bottom')`],
  ['bbc', `open('https://www.bbc.com/news')`, `click('Business'); wait(2)`, `scroll('bottom')`],
  ['ikea', `open('https://www.ikea.com/us/en/')`, `search('desk lamp')`, `scroll('bottom'); wait(1)`],
  ['ebay', `open('https://www.ebay.com/')`, `search('usb hub')`, `click('Next page'); wait(1)`],
  ['airbnb', `open('https://www.airbnb.com/')`, `scroll('bottom')`, `click('Help Center'); wait(1)`],
  ['imdb', `open('https://www.imdb.com/chart/top/')`, `scroll('bottom')`, `click('The Godfather'); wait(1)`],
  ['stackoverflow', `open('https://stackoverflow.com/questions')`, `click('Newest'); wait(1)`, `scroll('bottom')`],
  ['reuters', `open('https://www.reuters.com/')`, `click('World'); wait(1)`, `scroll('bottom')`],
  ['bestbuy', `open('https://www.bestbuy.com/')`, `search('usb hub')`, `scroll('bottom')`],
  ['soundcloud', `open('https://soundcloud.com/discover')`, `scroll('bottom')`, `press('Space'); wait(2)`],
  ['bandcamp', `open('https://bandcamp.com/discover')`, `click('electronic'); wait(2)`, `scroll('bottom')`],
  ['steam', `open('https://store.steampowered.com/')`, `search('portal')`, `click('Portal 2'); wait(1)`],
  ['tripadvisor', `open('https://www.tripadvisor.com/')`, `click('Hotels'); wait(1)`, `scroll('bottom')`],
  ['zalando', `open('https://www.zalando.co.uk/')`, `search('sneakers')`, `scroll('bottom')`],
  ['twitch', `open('https://www.twitch.tv/directory')`, `scroll('bottom')`, `click('Browse'); wait(2)`],
  ['weather', `open('https://weather.com/')`, `click('10 Day'); wait(2)`, `scroll('bottom')`],
];
const HELD: Flow[] = [
  ['vimeo', `open('https://vimeo.com/76979871')`, `press('Space'); wait(3)`, `scroll('bottom')`],
  ['booking', `open('https://www.booking.com/')`, `scroll('bottom')`, `click('Car rentals'); wait(2)`],
  ['adobe', `open('https://www.adobe.com/products/catalog.html')`, `scroll('bottom')`, `click('Support'); wait(2)`],
  ['web search 2', `search('best hiking boots 2026', site='web')`, `click(1); wait(1)`, `search('trail running shoes', site='web')`],
  ['cnn', `open('https://edition.cnn.com/')`, `click('World'); wait(2)`, `scroll('bottom')`],
  ['guardian', `open('https://www.theguardian.com/international')`, `click('Sport'); wait(2)`, `scroll('bottom')`],
  ['etsy', `open('https://www.etsy.com/')`, `search('ceramic mug')`, `scroll('bottom')`],
  ['target', `open('https://www.target.com/')`, `search('desk lamp')`, `scroll('bottom')`],
  ['walmart', `open('https://www.walmart.com/')`, `search('desk lamp')`, `scroll('bottom')`],
  ['espn', `open('https://www.espn.com/')`, `click('NBA'); wait(2)`, `scroll('bottom')`],
  ['reddit', `open('https://www.reddit.com/r/programming/')`, `scroll('bottom')`, `search('typescript')`],
  ['spotify', `open('https://open.spotify.com/')`, `click('Browse'); wait(2)`, `scroll('bottom')`],
  ['coursera', `open('https://www.coursera.org/')`, `search('statistics')`, `scroll('bottom')`],
  ['goodreads', `open('https://www.goodreads.com/list/popular_lists')`, `scroll('bottom')`, `click('next'); wait(1)`],
  ['kayak', `open('https://www.kayak.com/')`, `click('Cars'); wait(2)`, `scroll('bottom')`],
  ['nike', `open('https://www.nike.com/w/mens-shoes-nik1zy7ok')`, `click('Hide Filters'); wait(1)`, `scroll('bottom')`],
  ['microsoft', `open('https://www.microsoft.com/en-us/')`, `search('keyboard')`, `scroll('bottom')`],
  ['dailymotion', `open('https://www.dailymotion.com/us')`, `scroll('bottom')`, `press('Space'); wait(2)`],
  ['allrecipes', `open('https://www.allrecipes.com/')`, `search('pancakes')`, `scroll('bottom')`],
  ['github', `open('https://github.com/search?q=browser+agent&type=repositories')`, `click('Next'); wait(1)`, `scroll('bottom')`],
];
const flows = values.set === 'held' ? HELD : DEV;
const env = { ...process.env, AGENTSURF_NO_SANDBOX: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0' };
const make = async (dir: string) => ((await import(join(resolve(dir), 'src', 'index.ts'))) as typeof import('../../src/index.ts')).createAgentsurf({ store: 'memory:', atlas: false, env });
const names = (['old', 'new'] as const).filter((b) => (!values.only || values.only === b) && (b === 'new' || values.old));
const rts = Object.fromEntries(await Promise.all(names.map(async (b) => [b, await make(b === 'old' ? values.old! : join(import.meta.dirname, '..', '..'))] as const)));

interface Row { flow: string; build: string; lines: number; items: number; later: number; stops: number; leaks: number; failed: number; tokens: number; text: string[] }
const rows: Row[] = [];
async function one([name, ...calls]: Flow, b: string): Promise<void> {
  const row: Row = { flow: name, build: b, lines: 0, items: 0, later: 0, stops: 0, leaks: 0, failed: 0, tokens: 0, text: [] };
  for (const [i, c] of calls.entries()) {
    const r = await rts[b].run(name, i ? c : `${c.startsWith('open') ? `engine('chrome'); ` : ''}${c}`, { interactive: true });
    if (!r.ok) row.failed++;
    for (const l of r.text.split('\n')) {
      if (l.startsWith('sent: ')) {
        const parts = l.slice(6).split('; ');
        row.lines++;
        row.items += parts.length;
        row.later += parts.filter((p) => p.startsWith('earlier')).length;
        row.tokens += Math.ceil(l.length / 3.6);
        row.text.push(l.slice(0, 300));
      }
      if (/not sent again|needs the user's approval/.test(l)) { row.stops++; row.text.push(l.slice(0, 260)); }
      if (/^note: data going to/.test(l)) { row.leaks++; row.text.push(l.slice(0, 260)); }
    }
  }
  rows.push(row);
}
const jobs = flows.map((f, i) => async () => { for (const b of i % 2 ? [...names].reverse() : names) await one(f, b); });
await Promise.all(Array.from({ length: 4 }, async () => { for (let j; (j = jobs.shift()); ) await j(); }));
for (const b of names) {
  const x = rows.filter((r) => r.build === b);
  const sum = (k: 'lines' | 'items' | 'later' | 'stops' | 'leaks' | 'tokens' | 'failed') => x.reduce((n, r) => n + r[k], 0);
  console.log(`${b}: flows with a receipt ${x.filter((r) => r.lines).length}/${x.length}; receipt lines per flow ${(sum('lines') / x.length).toFixed(2)}, requests named per flow ${(sum('items') / x.length).toFixed(2)} (of them "earlier" ${sum('later')}); ~${Math.round(sum('tokens') / x.length)} tokens per flow; stops ${sum('stops')}, leak notes ${sum('leaks')}; failed calls ${sum('failed')}/${x.length * 3}`);
}
for (const r of rows) for (const t of r.text) console.log(`  ${r.build} ${r.flow}: ${t}`);
if (values.out) writeFileSync(values.out, JSON.stringify(rows, null, 1) + '\n');
process.exit(0);
