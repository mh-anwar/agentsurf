// open(site); search('word') by two source trees in turn, without a model: was the site's own search found, are the
// results right, how long did it take? Sites: sites.json (draw.ts). Each tree gets its own process per site with nothing
// learned; the first word is asked cold, the second in a new session of that process (what was learned counts).
//
//   node bench/sitesearch/run.ts --old ../agentsurf-old --new . --out results.jsonl [--only a.com,b.com] [--jobs 6] [--side new]
//   … --web 1   ask the web's search engines where a site has no search (else that answer is empty and costs no time)
//   node bench/sitesearch/run.ts --summary results.jsonl
//
// "Right" is judged here, not by the code under test (right()): the page is the site's, it is not the page the search
// was made from, and it either links to things that carry the word or says that there are none.
// Live sites, a few requests each. A site that refuses us is left at that and counted apart.

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Page } from '../../src/types.ts';
import type { Site } from './draw.ts';

interface Row {
  site: string;
  set: 'drawn' | 'report';
  ver: string;
  word: string;
  nth: number;
  ms: number;
  /** the reply says the site's own search was used */
  found: boolean;
  right: boolean;
  /** the reply claims the site's search, and the page is not its results */
  wrongClaim: boolean;
  refused: boolean;
  /** results of other sites were shown */
  strangers: number;
  why: string;
  url: string;
  text: string;
}

const arg = (k: string) => {
  const i = process.argv.indexOf('--' + k);
  return i < 0 ? undefined : process.argv[i + 1];
};
const here = dirname(fileURLToPath(import.meta.url));
const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize('NFC');
const NONE = /\b(?:no|0|zero) (?:\w+ ){0,3}(?:results?|matche?s|items|articles|products|posts|stories|records|hits)\b|nothing (?:was )?found|(?:did ?n[o']t|could ?n[o']t|not) (?:match|find)|not found|keine (?:\w+ )?(?:ergebnisse|treffer)|aucun (?:\w+ )?resultat|(?:sin|ningun|no se (?:han )?encontr\w+) ?(?:resultados?)?|nessun risultato|geen (?:\w+ )?resultaten|nenhum (?:\w+ )?resultado|brak wynikow|ничего не|не найдено|sonuc bulunamadi|見つかりません|没有找到|未找到|검색 ?결과가 없/iu;

const lines = (p: Page) => p.blocks.map((b) => ({ r: b.r, text: fold(b.i.map((x) => (typeof x === 'string' ? x : x.l)).join(' ')), links: b.i.flatMap((x) => (typeof x !== 'string' && x.href ? [x.href] : [])), field: b.i.some((x) => typeof x !== 'string' && x.k === 'input') }));

/** Judged from the page itself: '' when it holds the site's results for the word, else what is wrong with it. */
function right(p: Page | undefined, home: Page | undefined, site: Site, word: string, registrable: (h: string) => string): string {
  if (!p) return 'no page';
  if (p.url.startsWith('search:')) return 'web results';
  if (p.status >= 400) return `HTTP ${p.status}`;
  const name = (h: string) => registrable(h).split('.')[0];
  if (name(new URL(p.url).hostname) !== name(new URL(site.url).hostname)) return 'another site';
  const w = fold(word).slice(0, Math.max(5, word.length - 2));
  const was = new Set(home ? lines(home).map((l) => l.text) : []);
  const now = lines(p);
  const body = now.filter((l) => l.r !== 'nav' && l.r !== 'footer' && l.r !== 'cookie' && l.r !== 'header' && !l.field);
  // a form that is not the search brings the front page back with the words in its address: only new lines count there
  const again = !!home && now.filter((l) => was.has(l.text)).length >= now.length * 0.7;
  const at = new URL(p.url);
  const asks = !again && fold(decodeURIComponent((at.pathname + at.search + at.hash).replace(/%(?![0-9a-f]{2})/gi, ''))).includes(fold(word));
  if (body.some((l) => NONE.test(l.text)) && (asks || body.some((l) => l.text.includes(w)))) return '';
  const hits = body.filter((l) => l.text.includes(w) && (asks || !was.has(l.text)));
  const links = new Set(body.flatMap((l) => (l.text.includes(w) && (asks || !was.has(l.text)) ? l.links : l.links.filter((h) => fold(h).includes(w) && (asks || !was.has(l.text))))));
  if (links.size >= 2 || (hits.length >= 3 && asks)) return '';
  if (again) return 'the page it was on';
  return hits.length ? 'names the word, no results seen' : 'not a word about it';
}

/** The address asked for a word that does not exist: a page that shows as much of the real word then was no answer to it. */
const NONSENSE = 'qzvxkjw';
function control(p: Page, q: Page | undefined, word: string): boolean {
  const w = fold(word).slice(0, Math.max(5, word.length - 2));
  const n = (x: Page) => new Set(lines(x).filter((l) => (l.r === 'main' || l.r === 'other' || l.r === 'dialog') && l.text.includes(w)).flatMap((l) => l.links)).size;
  return !!q && q.status === 200 && n(p) >= 2 && n(q) >= n(p) * 0.7;
}

async function child(): Promise<void> {
  const root = resolve(arg('root')!);
  const site = JSON.parse(arg('site')!) as Site & { set: Row['set'] };
  const at = (p: string) => import(pathToFileURL(join(root, p)).href);
  const { createAgentsurf } = await at('src/index.ts');
  const { registrable } = await at('src/net/psl.ts');
  const rt = await createAgentsurf({ store: 'memory:' });
  // the web's search engines are left alone: they soon refuse whoever asks this often, and only the site is measured
  if (!arg('web')) rt.deps.search = async () => ({ results: [], used: [], failed: [] });
  await rt.run('warm', "engine('chrome'); open('about:blank')", { interactive: true }).catch(() => {});
  const pageOf = async (s: string) => ((await rt.deps.store.get('session', s)) as { page?: Page } | undefined)?.page;
  await rt.run('home', `open('${site.url}')`, { interactive: true });
  const home = await pageOf('home');
  for (const [nth, word] of site.words.entries()) {
    const t0 = Date.now();
    const r = await rt.run('s' + nth, `open('${site.url}'); search('${word}')`, { interactive: true });
    const ms = Date.now() - t0;
    const p = await pageOf('s' + nth);
    let why = right(p, home, site, word, registrable);
    const other = p?.url.replaceAll(encodeURIComponent(word), NONSENSE).replaceAll(word, NONSENSE);
    if (!why && p && other !== p.url && p.method === 'GET') {
      await rt.run('ctl' + nth, `open('${other!.replace(/'/g, '%27')}')`, { interactive: true });
      if (control(p, await pageOf('ctl' + nth), word)) why = 'the same whatever is asked';
    }
    const web = !!p?.url.startsWith('search:');
    const refused = /refuses|robot|human check|blocked|HTTP 4(?:01|03|29)/i.test(r.text.slice(0, 400)) && (!p || web || p.status >= 400 || !!why);
    const claims = !web && r.ok && !/may not be its results/.test(r.text) && /search(?:ed)? this|this site's search|this part of the site/i.test(r.text);
    const name = (u: string) => registrable(new URL(u).hostname).split('.')[0];
    const strangers = web ? p!.blocks.flatMap((b) => b.i).filter((x) => typeof x !== 'string' && x.href && name(x.href) !== name(site.url)).length : 0;
    const row: Row = { site: site.site, set: site.set, ver: arg('ver')!, word, nth, ms, found: claims, right: !why, wrongClaim: claims && !!why, refused, strangers, why, url: p?.url ?? '', text: r.text.slice(0, 1500) };
    process.stdout.write(JSON.stringify(row) + '\n');
  }
  await rt.close();
  process.exit(0);
}

const spawnSide = (ver: string, root: string, site: Site & { set: string }): Promise<string> =>
  new Promise((done) => {
    const c = spawn(process.execPath, [fileURLToPath(import.meta.url), '--child', '1', '--ver', ver, '--root', root, '--site', JSON.stringify(site), ...(arg('web') ? ['--web', '1'] : [])], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, AGENTSURF_USAGE_TEST: '1' } });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    const t = setTimeout(() => c.kill('SIGTERM'), 150_000);
    c.on('close', () => (clearTimeout(t), done(out)));
  });

function summary(file: string): void {
  const rows = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Row);
  const med = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : 0);
  const vers = [...new Set(rows.map((r) => r.ver))];
  const key = (r: Row) => `${r.site} ${r.nth}`;
  const shut = new Set([...new Set(rows.map((r) => r.site))].filter((s) => rows.filter((r) => r.site === s).every((r) => r.refused)));
  console.log(`refuse us: ${[...shut].join(', ') || 'none'}`);
  for (const set of ['drawn', 'report']) {
    for (const v of vers) {
      const a = rows.filter((r) => r.set === set && r.ver === v && !shut.has(r.site));
      const n = a.length;
      console.log(`${set} ${v}: ${n} searches on ${new Set(a.map((r) => r.site)).size} sites: found ${a.filter((r) => r.found).length}, right ${a.filter((r) => r.right).length}, wrongly claimed ${a.filter((r) => r.wrongClaim).length}, other sites' results ${a.filter((r) => r.strangers).length}, median ${(med(a.map((r) => r.ms)) / 1000).toFixed(1)} s`);
    }
  }
  if (vers.length < 2) return;
  const old = new Map(rows.filter((r) => r.ver === 'old').map((r) => [key(r), r]));
  const both = rows.filter((r) => r.ver === 'new' && r.right && old.get(key(r))?.right);
  console.log(`right in both (${both.length}): median ${med(both.map((r) => old.get(key(r))!.ms)) / 1000} s old, ${med(both.map((r) => r.ms)) / 1000} s new`);
  for (const r of rows.filter((x) => x.ver === 'new' && old.has(key(x)) && x.right !== old.get(key(x))!.right)) console.log(`${r.right ? 'won ' : 'LOST'} ${key(r)} ${r.word}: ${r.right ? old.get(key(r))!.why : r.why} (${r.url})`);
}

async function main(): Promise<void> {
  if (arg('summary')) return summary(arg('summary')!);
  const all = JSON.parse(readFileSync(arg('sites') ?? join(here, 'sites.json'), 'utf8')) as { drawn: Site[]; report: Site[] };
  const only = arg('only')?.split(',');
  const sites = [...all.report.map((s) => ({ ...s, set: 'report' })), ...all.drawn.map((s) => ({ ...s, set: 'drawn' }))].filter((s) => !only || only.includes(s.site));
  const out = arg('out')!;
  if (!existsSync(out)) writeFileSync(out, '');
  const sides = (['old', 'new'] as const).filter((v) => arg(v) && (!arg('side') || arg('side') === v));
  const queue = sites.map((s, i) => ({ s, i }));
  await Promise.all(
    Array.from({ length: Number(arg('jobs') ?? 6) }, async () => {
      for (let x = queue.shift(); x; x = queue.shift()) {
        // back to back, the order alternating from site to site
        for (const v of x.i % 2 ? sides : [...sides].reverse()) appendFileSync(out, await spawnSide(v, arg(v)!, x.s));
        process.stderr.write('.');
      }
    }),
  );
  summary(out);
}

await (arg('child') ? child() : main());
