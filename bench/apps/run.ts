import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { loadavg, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createSurf } from '../../src/native.ts';
import type { Surf } from '../../src/native.mjs';
import { findLightpanda, lightpandaVersion } from '../../src/engines/lightpanda/binary.ts';
import { CHROME_BIN, descendants, usage } from '../lightpanda/cdp.ts';
import { run } from './flow.ts';
import { serve, type Page } from './server.ts';
import { similarity, wordSimilarity } from './similarity.ts';

const { values } = parseArgs({ options: {
  engines: { type: 'string', default: 'chrome,ghost,lightpanda' }, only: { type: 'string' },
  rounds: { type: 'string', default: '1' }, json: { type: 'boolean' },
  'ghost-dom': { type: 'string', default: 'own' }, texts: { type: 'string' },
} });
const rounds = Number(values.rounds);
if (!Number.isSafeInteger(rounds) || rounds < 1) throw Error('expected positive --rounds');
const dom = values['ghost-dom'];
if (!['own','jsdom'].includes(dom)) throw Error('invalid --ghost-dom');
process.env.AGENTSURF_GHOST_DOM = dom;
if (Object.keys(networkInterfaces()).some(n => n !== 'lo')) throw Error('run via sh bench/apps/offline.sh bench/apps/run.ts');
const lp = findLightpanda();
const engines = [...new Set(values.engines.split(','))].filter(e => {
  if (e === 'lightpanda' && !lp) { console.error('Lightpanda unavailable'); return false; }
  if (!['chrome','ghost','lightpanda'].includes(e)) throw Error('invalid engine ' + e);
  return true;
}) as ('chrome'|'ghost'|'lightpanda')[];
if (!engines.length) throw Error('no available engines');
const texts = values.texts;
if (texts) mkdirSync(texts, { recursive: true });
const start = performance.now();
const meta = { at: new Date(), node: process.version, dom, rounds, load: [loadavg()[0]],
  chrome: engines.includes('chrome') ? execFileSync(CHROME_BIN, ['--version'], { encoding: 'utf8' }).trim() : undefined,
  lightpanda: lp && engines.includes('lightpanda') ? await lightpandaVersion(lp.path) : undefined };
const site = await serve(values.only?.split(',') ?? []);
if (!site.pages.length) throw Error('no matching pages');
type Result = Awaited<ReturnType<typeof run>>;
type Sample = { ms: number, cpuMs: number, peakMiB: number, ok: boolean, error?: string };
type Row = Omit<Page, 'url'> & Omit<Result, 'text'> & {
  engine: string, samples: Sample[], line?: number, word?: number, ms?: number, cpuMs?: number, peakMiB?: number
};
const rows: Row[] = [];
const median = (xs: number[]) => {
  xs.sort((a,b) => a-b);
  const n = xs.length;
  return n ? Number(((xs[Math.floor(n/2)] + xs[Math.floor((n-1)/2)]) / 2).toFixed(3)) : undefined;
};

async function attempt(pool: Surf, page: Page, engine: string) {
  const session = pool.newSession();
  try { return await run(session, page, engine); }
  finally { await session.close(); }
}

// Track CPU deltas per pid so exiting renderers don't subtract CPU from the sample.
async function timed(pool: Surf, page: Page, engine: string): Promise<Sample> {
  const prev = new Map<number, number>();
  let peak = 0, cpuMs = 0;
  function sample(initial = false) {
    let rss = 0;
    for (const pid of descendants(process.pid)) {
      const u = usage([pid]);
      if (!initial) cpuMs += Math.max(0, u.cpuMs - (prev.get(pid) ?? 0));
      prev.set(pid, u.cpuMs);
      rss += u.rssKb;
    }
    peak = Math.max(peak, rss);
  }
  sample(true);
  const interval = setInterval(sample, 100);
  const t = performance.now();
  try {
    const r = await attempt(pool, page, engine);
    const ms = Math.round(performance.now() - t);
    sample();
    return { ms, cpuMs, peakMiB: Math.round(peak/1024), ok: r.ok, error: r.checks.find(x => x.error)?.error };
  } finally { clearInterval(interval); }
}

const poolFor = (engine: typeof engines[number]) => createSurf({ engine, allowPrivate: true, budget: 12000 });
try {
  const refs = new Map<string, string>();
  for (const engine of [...engines].sort((a,b) => Number(b === 'chrome') - Number(a === 'chrome'))) {
    const pool = await poolFor(engine);
    const queue = [...site.pages];
    console.error('correctness', engine);
    try {
      await Promise.all(Array.from({ length: 3 }, async () => {
        for (let page; (page = queue.shift());) {
          const { name, group } = page;
          const { text, ...result } = await attempt(pool, page, engine);
          const row: Row = { name, group, engine, ...result, samples: [] };
          if (texts) writeFileSync(join(texts, `${name.replace(/\W+/g, '_')}.${engine}.txt`), text);
          if (group !== 'apps') {
            if (engine === 'chrome' && result.ok) refs.set(name, text);
            const ref = refs.get(name);
            if (ref) {
              row.line = result.ok ? similarity(text, ref) : 0;
              row.word = result.ok ? wordSimilarity(text, ref) : 0;
            }
          }
          rows.push(row);
        }
      }));
    } finally { await pool.close(); }
  }
  for (const engine of engines) {
    console.error('timing', engine);
    const pool = await poolFor(engine);
    try {
      for (let i = 0; i < rounds; i++) for (const page of site.pages) {
        const row = rows.find(r => r.engine === engine && r.name === page.name)!;
        row.samples.push(await timed(pool, page, engine));
        row.ms = median(row.samples.map(x => x.ms));
        row.cpuMs = median(row.samples.map(x => x.cpuMs));
        row.peakMiB = Math.max(...row.samples.map(x => x.peakMiB));
      }
    } finally { await pool.close(); }
  }
} finally { await site.close(); }
meta.load.push(loadavg()[0]);
const seconds = Math.round((performance.now() - start)/1000);
const summary = [];
for (const engine of engines) for (const group of ['apps','farm','live']) {
  const set = rows.filter(r => r.engine === engine && r.group === group);
  if (!set.length) continue;
  const scores = set.filter(r => r.line !== undefined);
  summary.push({ engine, group, ok: set.filter(r => r.ok).length + '/' + set.length,
    clear: group === 'apps' ? set.filter(r => r.checks.some(x => x.name === 'clear' && x.ok)).length : undefined,
    ms: median(set.map(r => r.ms!)), cpuMs: median(set.map(r => r.cpuMs!)), peakMiB: Math.max(...set.map(r => r.peakMiB!)),
    compared: scores.length, line: median(scores.map(r => r.line!)), word: median(scores.map(r => r.word!)) });
}
if (values.json) console.log(JSON.stringify({ meta, seconds, summary, rows }, null, 2));
else {
  console.log(meta, seconds, 'seconds');
  console.table(summary);
  for (const row of rows.filter(x => !x.ok)) {
    const failure = row.checks.find(c => c.error)!;
    console.log(row.engine, row.name, failure.name, failure.error?.split('\n')[0]);
  }
}
