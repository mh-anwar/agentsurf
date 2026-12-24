// Placement evidence: the same pages through ghost, lightpanda and chrome, one engine at a time (never in parallel).
//
//   node bench/lightpanda/placement.ts                      # farm + live pages, all three engines
//   node bench/lightpanda/placement.ts --set farm|live --engines chrome,lightpanda,ghost
//
// Per page and engine: ok?, which tier answered, shell/hollow (the light engine's text is under 30% of chrome's, or the
// run says it needed a browser), wall ms for a first open (cold) and an immediate re-open (warm), node CPU ms, engine
// CPU ms and RSS (lightpanda: the server process; ghost and chrome: the processes under this node), text tokens
// (src/tokens.ts) and the line-set similarity of the text to chrome's.
//
// Timings mean nothing on a busy machine: run it on an idle one, one heavy process at a time
// (`flock /tmp/agentsurf-heavy.lock node bench/lightpanda/placement.ts`). The load before and after is kept with each row.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFarm } from '../sites/farm.ts';
import { createAgentsurf } from '../../src/index.ts';
import { estimateTokens } from '../../src/tokens.ts';
import { descendants, startLightpanda, usage, type Running } from './cdp.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (k: string) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);
const SET = arg('--set') ?? 'all';
const ENGINES = (arg('--engines') ?? 'chrome,lightpanda,ghost').split(',');

const FARM_PATHS = [
  '/shop', '/shop/products', '/shop/search?q=lamp', '/shop/cart', '/spa', '/spa-vue', '/spa-preact', '/spa-vanilla',
  '/news', '/news/newest', '/docs', '/docs/cli-reference', '/docs/api-overview', '/forms/controls', '/forms/wizard/1',
  '/bank/login', '/hard/shadow', '/hard/frames', '/hard/tabs', '/hard/infinite', '/hard/chart', '/misc',
];

const LIVE = [
  ['HN', 'https://news.ycombinator.com/'],
  ['Wikipedia', 'https://en.wikipedia.org/wiki/Zig_(programming_language)'],
  ['GitHub repo', 'https://github.com/lightpanda-io/browser'],
  ['MDN', 'https://developer.mozilla.org/en-US/docs/Web/API/Document/querySelector'],
  ['react.dev (Next SPA)', 'https://react.dev/learn'],
  ['BBC News', 'https://www.bbc.com/news'],
  ['eBay listing', 'https://www.ebay.com/sch/i.html?_nkw=desk+lamp'],
  ['arXiv', 'https://arxiv.org/abs/2310.06825'],
  ['Python docs', 'https://docs.python.org/3/library/asyncio.html'],
  ['Google Flights', 'https://www.google.com/travel/flights?q=flights%20from%20NYC%20to%20LAX'],
  ['old Reddit', 'https://old.reddit.com/r/programming/'],
  ['new Reddit', 'https://www.reddit.com/r/programming/'],
  ['G2 (Cloudflare)', 'https://www.g2.com/categories/crm'],
];

const load1 = () => Number(readFileSync('/proc/loadavg', 'utf8').split(' ')[0]);

/** load1 now: kept with each row so a timing taken on a busy machine can be spotted (no waiting: the machine rules forbid load-polling loops) */
const quiet = async (): Promise<number> => load1();

const strip = (t: string) =>
  t
    .replace(/\[(chrome|ghost|wire|lightpanda)\]/g, '[tier]')
    .replace(/https?:\/\/127\.0\.0\.1:\d+/g, '{F}')
    .replace(/\d+(\.\d+)? ?(ms|s)\b/g, 'N ms')
    .replace(/([\]}])\d+/g, '$1');

function similarity(a: string, b: string): number {
  const A = new Set(strip(a).split('\n').map((x) => x.trim()).filter(Boolean));
  const B = new Set(strip(b).split('\n').map((x) => x.trim()).filter(Boolean));
  if (!A.size && !B.size) return 1;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

function wordSimilarity(a: string, b: string): number {
  const words = (t: string) => new Set(strip(t).toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []);
  const A = words(a);
  const B = words(b);
  if (!A.size && !B.size) return 1;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

interface Measure {
  ok: boolean;
  tier?: string;
  ms: number;
  nodeCpuMs: number;
  engineCpuMs: number;
  tokens: number;
  text: string;
  error?: string;
}

const farm = await startFarm({ seed: 7 });
const pages: [string, string][] = [
  ...(SET === 'live' ? [] : FARM_PATHS.map((p) => ['farm ' + p, farm.url + p] as [string, string])),
  ...(SET === 'farm' ? [] : (LIVE as [string, string][])),
];
const LIMIT = Number(arg('--limit') ?? 0);
if (LIMIT) pages.splice(LIMIT);
const home = mkdtempSync(join(tmpdir(), 'lp-place-'));
const env = { ...process.env, AGENTSURF_USAGE_TEST: '1', AGENTSURF_STORE: 'memory:', AGENTSURF_HOME: home, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0', AGENTSURF_NO_SANDBOX: '1' } as Record<string, string | undefined>;
delete env.AGENTSURF_CDP;

const results: Record<string, Record<string, any>> = {};
const engineInfo: Record<string, any> = {};

for (const eng of ENGINES) {
  console.error(`== ${eng}`);
  let lp: Running | undefined;
  const e = { ...env };
  if (eng === 'lightpanda') {
    await quiet();
    const t0 = performance.now();
    lp = await startLightpanda();
    engineInfo.lightpanda = { serverStartMs: Math.round(performance.now() - t0), idleRssKb: usage([lp.pid]).rssKb };
    e.AGENTSURF_CDP = lp.ws;
  }
  const tierWord = eng === 'ghost' ? 'ghost' : 'chrome';
  const enginePids = () => (lp ? [lp.pid] : descendants(process.pid));
  let rt = await createAgentsurf({ store: 'memory:', ghost: eng === 'ghost', env: e });
  let session = 0;
  const runOnce = async (sid: string, prog: string): Promise<Measure> => {
    const c0 = process.cpuUsage();
    const u0 = usage(enginePids()).cpuMs;
    const t0 = performance.now();
    try {
      const r = await rt.run(sid, prog);
      const ms = performance.now() - t0;
      const c = process.cpuUsage(c0);
      return { ok: r.ok, tier: r.stats.tier, ms: Math.round(ms), nodeCpuMs: Math.round((c.user + c.system) / 1000), engineCpuMs: usage(enginePids()).cpuMs - u0, tokens: estimateTokens(r.text), text: r.text };
    } catch (err: any) {
      return { ok: false, ms: Math.round(performance.now() - t0), nodeCpuMs: 0, engineCpuMs: 0, tokens: 0, text: '', error: err?.message ?? String(err) };
    }
  };
  try {
    // engine start, timed once: the first page of a fresh runtime launches chrome / spawns ghost / connects to lightpanda
    {
      const lb = await quiet();
      const m = await runOnce('warmup', `engine('${tierWord}'); open('${farm.url}/misc')`);
      engineInfo[eng] = { ...(engineInfo[eng] ?? {}), firstOpenMs: m.ms, firstOpenOk: m.ok, loadBefore: lb, loadAfter: load1() };
    }
    for (const [name, url] of pages) {
      // a fresh runtime per page with one session, started by an untimed open of a small farm page: the engine is up
      // (chrome launched, ghost child spawned, lightpanda connected) and memory is one session's, not the sum of all
      // earlier pages. Lightpanda allows one browser context per connection, so one session per runtime is also what works.
      await rt.close?.().catch(() => {});
      rt = await createAgentsurf({ store: 'memory:', ghost: eng === 'ghost', env: e });
      const sid = `p${session++}`;
      await runOnce(sid, `engine('${tierWord}'); open('${farm.url}/misc')`);
      const lb = await quiet();
      const cold = await runOnce(sid, `open('${url}')`);
      const warm = await runOnce(sid, `open('${url}')`);
      const mem = usage(enginePids());
      const la = load1();
      const text = cold.text || warm.text;
      const needed = /needs? (a real|a full) browser|empty shell|did not render|reopened in chrome|escalat/i.test(text);
      (results[name] ??= { url })[eng] = {
        ok: cold.ok && !cold.error,
        tier: cold.tier,
        error: cold.error ?? (cold.ok ? undefined : text.split('\n').find((l) => /error|fail|blocked|denied|timed out/i.test(l))?.slice(0, 200)),
        needsBrowserNote: needed,
        coldMs: cold.ms,
        warmMs: warm.ms,
        nodeCpuMs: cold.nodeCpuMs,
        engineCpuMs: cold.engineCpuMs,
        engineRssKb: mem.rssKb,
        engineProcesses: mem.processes,
        nodeRssKb: Math.round(process.memoryUsage().rss / 1024),
        tokens: cold.tokens,
        loadBefore: lb,
        loadAfter: la,
        text,
      };
      console.error(`  ${eng.padEnd(10)} ${name.padEnd(28)} ok=${cold.ok} tier=${cold.tier} cold=${cold.ms} warm=${warm.ms} tok=${cold.tokens} rss=${Math.round(mem.rssKb / 1024)}MB load=${lb}`);
    }
  } finally {
    await rt.close?.().catch(() => {});
    if (lp) await lp.stop();
  }
}
await farm.close();
rmSync(home, { recursive: true, force: true });

// similarity to chrome and the shell/hollow call
for (const r of Object.values(results)) {
  const ref = r.chrome;
  for (const eng of ENGINES) {
    const x = r[eng];
    if (!x) continue;
    if (ref && eng !== 'chrome') {
      x.similarity = Math.round(similarity(x.text, ref.text) * 100) / 100;
      x.wordSimilarity = Math.round(wordSimilarity(x.text, ref.text) * 100) / 100;
      x.tokenRatio = ref.tokens ? Math.round((x.tokens / ref.tokens) * 100) / 100 : null;
      x.hollow = x.needsBrowserNote || (ref.tokens > 200 && x.tokens < ref.tokens * 0.3);
    }
  }
  for (const eng of ENGINES) if (r[eng]) r[eng].text = strip(r[eng].text).slice(0, 3000);
}

mkdirSync(join(HERE, 'results'), { recursive: true });
const tag = SET === 'all' && ENGINES.length === 3 && !LIMIT ? '' : LIMIT ? '-smoke' : `-${SET}-${ENGINES.join('+')}`;
const file = join(HERE, 'results', `placement${tag}.json`);
writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), host: (await import('node:os')).hostname(), cores: (await import('node:os')).cpus().length, engineInfo, results }, null, 1));

// summary table
const md: string[] = [];
md.push('| page | ' + ENGINES.map((e) => `${e} ok/tier · cold/warm ms · tok · sim line/word`).join(' | ') + ' |');
md.push('|---|' + ENGINES.map(() => '---').join('|') + '|');
for (const [name, r] of Object.entries(results)) {
  md.push(
    `| ${name} | ` +
      ENGINES.map((e) => {
        const x = r[e];
        if (!x) return '-';
        const okw = x.ok ? (x.hollow ? 'HOLLOW' : 'ok') : 'FAIL';
        return `${okw}${x.tier && x.tier !== (e === 'ghost' ? 'ghost' : 'chrome') ? '→' + x.tier : ''} · ${x.coldMs}/${x.warmMs} · ${x.tokens}${x.similarity !== undefined ? ' · ' + x.similarity + '/' + x.wordSimilarity : ''}`;
      }).join(' | ') +
      ' |',
  );
}
const med = (a: number[]) => {
  const s = a.filter((n) => Number.isFinite(n)).sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : NaN;
};
md.push('');
md.push('| engine | pages ok | hollow | median cold ms | median warm ms | median node CPU ms | median engine CPU ms | median engine RSS MB | median similarity line/word |');
md.push('|---|---|---|---|---|---|---|---|---|');
for (const e of ENGINES) {
  const xs = Object.values(results).map((r) => r[e]).filter(Boolean);
  md.push(
    `| ${e} | ${xs.filter((x) => x.ok).length}/${xs.length} | ${xs.filter((x) => x.hollow).length} | ${med(xs.map((x) => x.coldMs))} | ${med(xs.map((x) => x.warmMs))} | ${med(xs.map((x) => x.nodeCpuMs))} | ${med(xs.map((x) => x.engineCpuMs))} | ${Math.round(med(xs.map((x) => x.engineRssKb)) / 1024)} | ${e === 'chrome' ? '-' : med(xs.map((x) => x.similarity)) + '/' + med(xs.map((x) => x.wordSimilarity))} |`,
  );
}
md.push('');
md.push('engine start: ' + JSON.stringify(engineInfo));
writeFileSync(file.replace(/\.json$/, '.md'), md.join('\n') + '\n');
console.log(md.join('\n'));
