// The sites of bench/sitesearch/run.ts: drawn at random, with a fixed seed, from the first 10,000 of the Tranco ranking
// (tranco-list.eu), in the order the shuffle gives. Nobody picks one. A domain is passed over only by these rules:
//   - a public family filter (Cloudflare's 1.1.1.3) refuses it, or its name says adult: adult or malware;
//   - neither https://domain/ nor https://www.domain/ answers with a page of its own: a CDN, a name server, an API, an
//     alias that leads to another domain.
// A site that answers but refuses us (401, 403, 429, a bot check) stays in, marked, because it is part of the picture.
// The two words are the site's own: the commonest words in the texts of the front page's links (where there are none to
// read: 'music' and 'video').
//
//   node bench/sitesearch/draw.ts <top-1m.csv> <list id> [how many, 60] > bench/sitesearch/sites.json

import { readFileSync } from 'node:fs';
import { createWireEngine, createJar } from '../../src/net/index.ts';
import { createGuard, defaultPolicy } from '../../src/guard/index.ts';
import { registrable } from '../../src/net/psl.ts';
import { compile } from '../../src/index.ts';
import { allActs } from '../../src/session.ts';
import type { SessionCtx } from '../../src/types.ts';

export interface Site {
  site: string;
  url: string;
  words: [string, string];
  /** searches of three to six words, as agents write them */
  phrases: [string, string];
  /** place in the ranking; none for the sites of the benchmark report */
  rank?: number;
  refuses?: number;
}

const SEED = 20261224;
const REPORT = ['timeout.com', 'webmd.com', 'thesun.co.uk', 'history.com', 'wordreference.com', 'worldbank.org', 'utah.edu', 'tiktok.com', 'aliexpress.us', 'nyc.gov', 'shein.com', 'gamerant.com', 'ny.gov'];

function shuffled<T>(a: T[], seed: number): T[] {
  let s = seed >>> 0;
  const rnd = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...a];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const MENU = new Set('about account accept actualites aktuelles alles android apple asked brand business careers cookie cookies center company contact contacts continue copyright create default details discover download english enter events every explore facebook first follow footer forgot forum frequently global google header help helpful images inicio instagram italiano jobs language learn legal lesen linkedin login logout magazine management media mehr member menu mobile navigation newsletter online other overview pages partner partners password pinterest platform policy polski portal portugues press privacy products questions register resources search security service services settings share sitemap skip solutions start store submit subscribe support terms their there these tiktok today twitter update upload username website welcome where which while whatsapp youtube your'.split(' '));
/** Latin letters without their accents; other scripts as they are written */
const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize('NFC');

/** (the site's own name is on every page of it, and says nothing) */
function words(texts: string[], domain: string): [string, string] {
  const n = new Map<string, number>();
  for (const t of new Set(texts)) for (const w of new Set(fold(t).match(/(?<![\p{L}\p{M}\p{N}])[\p{L}\p{M}]{5,12}(?![\p{L}\p{M}\p{N}])/gu) ?? [])) if (!MENU.has(w) && !domain.includes(w)) n.set(w, (n.get(w) ?? 0) + 1);
  const best = [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([w]) => w);
  const first = best[0] ?? 'music';
  return [first, best.find((w) => w.slice(0, 4) !== first.slice(0, 4)) ?? 'video'];
}

const FILL = new Set('the a an and or of to in on at for with by from is are was were be as it its this that how what why who when where your our you we der die das und in im mit von zu den ein eine el la los las de del y en un una le les des du et au aux il lo di da do dos o os e um uma'.split(' '));
/** Two searches of the site's own things: of its longest link texts, the first three to six words that say something. */
function phrases(texts: string[], domain: string): [string, string] {
  const out: string[] = [];
  for (const t of [...new Set(texts)].filter((x) => /^[\p{Script=Latin}\p{M}\p{N}\p{P}\s]+$/u.test(x)).sort((a, b) => b.length - a.length || (a < b ? -1 : 1))) {
    const w = (t.match(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}'’-]*/gu) ?? []).filter((x) => !FILL.has(x.toLowerCase()) && !domain.includes(x.toLowerCase()));
    if (w.length < 5 || t.length > 160) continue;
    const q = w.slice(0, 3 + (out.length ? 0 : 2)).join(' ').replace(/['’]\p{L}*/gu, '');
    if (!out.some((x) => x.split(' ')[0] === q.split(' ')[0])) out.push(q);
    if (out.length === 2) break;
  }
  return [out[0] ?? 'how to contact customer service', out[1] ?? 'music videos for children'];
}

const wire = createWireEngine({});
const policy = defaultPolicy('hosted');

async function clean(domain: string): Promise<boolean> {
  if (/porn|sex|xxx|hentai|nude|girls|dating|escort/.test(domain)) return false;
  const r = await fetch(`https://family.cloudflare-dns.com/dns-query?name=${domain}&type=A`, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(8000) });
  const a = ((await r.json()) as { Answer?: { data: string }[] }).Answer ?? [];
  return a.length > 0 && !a.some((x) => x.data === '0.0.0.0');
}

async function look(domain: string): Promise<Site | undefined> {
  for (const host of [domain, 'www.' + domain]) {
    try {
      const ctx = { id: domain, jar: createJar([]), storage: {}, guard: createGuard(policy), timeoutMs: 8_000 } as unknown as SessionCtx;
      const got = await wire.open(ctx, { url: `https://${host}/` });
      if (registrable(new URL(got.url).hostname) !== registrable(domain)) return undefined;
      if ([401, 403, 429].includes(got.status) || got.escalate?.startsWith('bot wall')) return { site: domain, url: `https://${host}/`, words: ['music', 'video'], phrases: phrases([], domain), refuses: got.status };
      if (got.status !== 200 || !got.doc) continue;
      const page = compile(got.doc, got.url, { tier: 'wire' });
      const links = allActs(page).filter((r) => r.act.k === 'link');
      // a page of its own: links to go on to, or scripts that will draw them
      if (links.length < 10 && page.stats.scripts < 3) continue;
      return { site: domain, url: `https://${host}/`, words: words(links.map((r) => r.act.l), domain), phrases: phrases(links.map((r) => r.act.l), domain) };
    } catch {
      // no answer under this name
    }
  }
  return undefined;
}

const [csv, list, many = '60'] = process.argv.slice(2);
const ranked = readFileSync(csv, 'utf8').split(/\r?\n/).slice(0, 10_000).map((l) => l.split(',')).filter((x) => x.length === 2);
const drawn: Site[] = [];
const passed: string[] = [];
const queue = shuffled(ranked, SEED).filter(([, d]) => !REPORT.includes(d));
// thirty at a time, taken in the shuffle's order whichever answers first
for (let at = 0; drawn.length < Number(many) && at < queue.length; at += 30) {
  const batch = queue.slice(at, at + 30);
  const got = await Promise.all(batch.map(async ([, d]) => ((await clean(d).catch(() => false)) ? look(d) : undefined)));
  got.forEach((s, i) => {
    if (drawn.length >= Number(many)) return;
    if (s) drawn.push({ ...s, rank: Number(batch[i][0]) });
    else passed.push(batch[i][1]);
  });
}
/** what agents asked these sites in the practice tasks */
const ASKED: Record<string, [string, string]> = {
  'timeout.com': ['pop-up events in Los Angeles', 'best new restaurants in London'],
  'thesun.co.uk': ['housing crisis opinion', 'first-time buyers'],
  'gamerant.com': ['PS5 review', 'God of War Sons of Sparta Review'],
  'ny.gov': ['governor signs education bill', 'signs legislation schools'],
  'eventbrite.com': ['San Francisco, CA', 'free music festival this weekend'],
  'instructables.com': ['Arduino', 'Arduino weather station project'],
  'menshealth.com': ['HIIT workout', 'full body workout at home'],
  'bandcamp.com': ['Tame Impala', 'ambient music from Japan'],
};
const agents = Object.keys(ASKED).filter((d) => !REPORT.includes(d));
const report: Site[] = (
  await Promise.all([...REPORT, ...agents].map(async (d) => (await look(d)) ?? { site: d, url: `https://www.${d}/`, words: ['music', 'video'] as [string, string], phrases: phrases([], d) }))
).map((s) => ({ ...s, phrases: ASKED[s.site] ?? s.phrases }));
console.log(JSON.stringify({ list, seed: SEED, from: 'the first 10,000', passedOver: passed.length, drawn, report }, null, 1));
process.exit(0);
