// How long does a lone open() take, which engine answers it, and what does it read? Paired: every page is opened by
// each source tree in turn (order alternating), cold (a new process, nothing started) and warm (the same process after
// a page that needed Chrome, new session, nothing learned).
//
//   node bench/firstopen/run.ts --old ../agentsurf-old --new . --runs 5 --out results.jsonl [--only name,name] [--mode cold,warm]
//   … --env-new AGENTSURF_GHOST=0        settings for one side only (also --env-old): try one without changing code
//   node bench/firstopen/run.ts --summary results.jsonl
//
// Live pages: the machine must be calm and online. Nothing is submitted; each page is opened 2 x runs times per mode.

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

type Kind = 'static' | 'server' | 'client' | 'walled';
export const SITES: { name: string; kind: Kind; url: string }[] = [
  { name: 'example', kind: 'static', url: 'https://example.com/' },
  { name: 'hn', kind: 'static', url: 'https://news.ycombinator.com/' },
  { name: 'pydocs', kind: 'static', url: 'https://docs.python.org/3/library/asyncio.html' },
  { name: 'rfc', kind: 'static', url: 'https://www.rfc-editor.org/rfc/rfc9110.html' },
  { name: 'books', kind: 'static', url: 'https://books.toscrape.com/' },
  { name: 'wikipedia', kind: 'server', url: 'https://en.wikipedia.org/wiki/Web_browser' },
  { name: 'github', kind: 'server', url: 'https://github.com/nodejs/node' },
  { name: 'mdn', kind: 'server', url: 'https://developer.mozilla.org/en-US/docs/Web/HTML' },
  { name: 'react', kind: 'server', url: 'https://react.dev/learn' },
  { name: 'bbc', kind: 'server', url: 'https://www.bbc.com/news' },
  { name: 'python', kind: 'server', url: 'https://www.python.org/' },
  { name: 'hf', kind: 'server', url: 'https://huggingface.co/models' },
  { name: 'quotesjs', kind: 'client', url: 'https://quotes.toscrape.com/js/' },
  { name: 'todomvc', kind: 'client', url: 'https://demo.playwright.dev/todomvc/' },
  { name: 'saucedemo', kind: 'client', url: 'https://www.saucedemo.com/' },
  { name: 'algolia', kind: 'client', url: 'https://hn.algolia.com/?q=browser' },
  { name: 'crates', kind: 'client', url: 'https://crates.io/crates/tokio' },
  { name: 'caniuse', kind: 'client', url: 'https://caniuse.com/flexbox' },
  { name: 'bsky', kind: 'client', url: 'https://bsky.app/profile/bsky.app' },
  { name: 'excalidraw', kind: 'client', url: 'https://excalidraw.com/' },
  { name: 'regex101', kind: 'client', url: 'https://regex101.com/' },
  { name: 'youtube', kind: 'client', url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' },
  { name: 'tsplay', kind: 'client', url: 'https://www.typescriptlang.org/play/' },
  { name: 'osm', kind: 'client', url: 'https://www.openstreetmap.org/' },
  { name: 'npm', kind: 'walled', url: 'https://www.npmjs.com/package/undici' },
  { name: 'stackoverflow', kind: 'walled', url: 'https://stackoverflow.com/questions' },
  { name: 'reddit', kind: 'walled', url: 'https://www.reddit.com/r/programming/' },
  { name: 'zillow', kind: 'walled', url: 'https://www.zillow.com/' },
];
/** what a warm process did before: a page process and a browser are both up */
const WARMER = ["open('https://demo.playwright.dev/todomvc/')", "engine('chrome'); open('https://example.com/')"];

export interface Row {
  site: string;
  kind: Kind;
  mode: 'cold' | 'warm';
  ver: string;
  run: number;
  ok: boolean;
  ms: number;
  tier?: string;
  phases: Record<string, number>;
  /** requests sent, by every engine */
  requests: number;
  /** times the page itself was asked for */
  docs?: number;
  /** browsers started */
  launches?: number;
  words: number;
  /** the distinct words of the text read, for the overlap between versions */
  bag: string[];
  rssMb: number;
  head: string;
}

const arg = (k: string) => {
  const i = process.argv.indexOf('--' + k);
  return i < 0 ? undefined : process.argv[i + 1];
};

/** Peak resident memory of this process and everything it started, sampled (Linux). */
function treeRss(root: number): number {
  const kids = new Map<number, number[]>();
  for (const n of readdirSync('/proc')) {
    if (!/^\d+$/.test(n)) continue;
    try {
      const s = readFileSync(`/proc/${n}/stat`, 'latin1');
      const pp = Number(s.slice(s.lastIndexOf(')') + 2).split(' ')[1]);
      kids.set(pp, [...(kids.get(pp) ?? []), Number(n)]);
    } catch {}
  }
  let kb = 0;
  const q = [root];
  while (q.length) {
    const p = q.pop()!;
    try {
      kb += Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${p}/status`, 'latin1'))?.[1] ?? 0);
    } catch {}
    q.push(...(kids.get(p) ?? []));
  }
  return Math.round(kb / 1024);
}

async function child(): Promise<void> {
  const root = resolve(arg('root')!);
  const mode = arg('mode') as Row['mode'];
  const url = arg('url')!;
  const at = (p: string) => import(pathToFileURL(join(root, p)).href);
  const { createAgentsurf } = await at('src/index.ts');
  const trace = await at('src/trace.ts');
  const rt = await createAgentsurf({ store: 'memory:' });
  // the client connects, lists tools, and the model thinks before its first call
  await new Promise((r) => setTimeout(r, 1000));
  if (mode === 'warm') for (const [i, p] of WARMER.entries()) await rt.run('warmer' + i, p, { interactive: true });
  let peak = 0;
  const poll = setInterval(() => (peak = Math.max(peak, treeRss(process.pid))), 250);
  const before = rt.metrics();
  // the browser's requests, counted from its own protocol messages so that both trees are counted the same way
  let chromeReqs = 0;
  const parse = JSON.parse;
  JSON.parse = ((t: string, f?: never) => {
    if (typeof t === 'string' && t.startsWith('{"method":"Network.requestWillBeSent"')) chromeReqs++;
    return parse(t, f);
  }) as typeof JSON.parse;
  const { value: r, bucket, ms } = await trace.traced(() => rt.run('s', `open('${url}')`, { interactive: true, budget: 8000 }));
  peak = Math.max(peak, treeRss(process.pid));
  clearInterval(poll);
  const after = rt.metrics();
  const diff: Record<string, number> = {};
  for (const k in after) if (typeof after[k] === 'number' && after[k] !== before[k]) diff[k] = after[k] - (before[k] ?? 0);
  const bag = [...new Set(String(r.text).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])];
  process.stdout.write('\n@@' + JSON.stringify({ ok: r.ok, ms: Math.round(ms), tier: r.stats.tier, phases: Object.fromEntries(Object.entries(bucket.ms as Record<string, number>).map(([k, v]) => [k, Math.round(v)])), requests: (diff.wire_originRequests ?? 0) + (diff.ghost_requests ?? 0) + chromeReqs, docs: (diff.wire_opens ?? 0) + (diff.ghost_opens ?? 0) + (diff.chrome_opens ?? 0), launches: diff.chrome_launches ?? 0, words: String(r.text).split(/\s+/).length, bag, rssMb: peak, head: String(r.text).slice(0, 300) }) + '\n');
  await rt.close();
  process.exit(0);
}

function once(root: string, mode: string, url: string, env: Record<string, string>): Promise<Partial<Row>> {
  return new Promise((res) => {
    const c = spawn(process.execPath, [fileURLToPath(import.meta.url), '--child', '--root', root, '--mode', mode, '--url', url], {
      env: { ...process.env, AGENTSURF_TEST_TRACE: '1', AGENTSURF_USAGE_TEST: '1', AGENTSURF_STORE: 'memory:', ...env },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    const t = setTimeout(() => c.kill('SIGKILL'), 120_000);
    c.on('exit', () => {
      clearTimeout(t);
      const line = out.split('\n').find((l) => l.startsWith('@@'));
      res(line ? JSON.parse(line.slice(2)) : { ok: false, ms: 120_000, head: 'no answer' });
    });
  });
}

const envOf = (ver: string) => Object.fromEntries((arg('env-' + ver) ?? '').split(',').filter(Boolean).map((x) => x.split('=') as [string, string]));

const q = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))] : NaN);
const med = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : NaN;
};

function summary(file: string): void {
  const rows: Row[] = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const vers = [...new Set(rows.map((r) => r.ver))].sort((a) => (a === 'old' ? -1 : 1));
  for (const mode of ['cold', 'warm'] as const) {
    const m = rows.filter((r) => r.mode === mode);
    if (!m.length) continue;
    console.log(`\n## ${mode}\n\n| page | kind | ${vers.map((v) => `${v} ms | ${v} engine | ${v} words | ${v} MB`).join(' | ')} | shared words |`);
    console.log(`|${'---|'.repeat(3 + vers.length * 4)}`);
    for (const s of SITES) {
      const g = vers.map((v) => m.filter((r) => r.site === s.name && r.ver === v));
      if (!g.some((x) => x.length)) continue;
      const cells = g.map((x) => `${Math.round(med(x.map((r) => r.ms)))} | ${[...new Set(x.map((r) => (r.ok ? r.tier : 'fail')))].join('/')} | ${Math.round(med(x.map((r) => r.words ?? 0)))} | ${Math.round(med(x.map((r) => r.rssMb ?? 0)))}`);
      // of the words every old run read, the share the new runs read too (median over runs)
      const [a, b] = [g[0], g[1] ?? []].map((x) => x.filter((r) => r.bag));
      const always = a.length ? a[0].bag.filter((w) => a.every((r) => r.bag.includes(w))) : [];
      const share = always.length && b.length ? med(b.map((r) => { const h = new Set(r.bag); return always.filter((w) => h.has(w)).length / always.length; })) : NaN;
      console.log(`| ${s.name} | ${s.kind} | ${cells.join(' | ')} | ${Number.isNaN(share) ? '-' : Math.round(share * 100) + '%'} |`);
    }
    for (const kind of ['static', 'server', 'client', 'walled', 'all'] as const) {
      const cells = vers.map((v) => {
        const xs = m.filter((r) => r.ver === v && (kind === 'all' || r.kind === kind)).map((r) => r.ms);
        return `${v} median ${Math.round(med(xs))} p90 ${q(xs, 0.9)} (n=${xs.length})`;
      });
      console.log(`${kind}: ${cells.join('  |  ')}`);
    }
    for (const v of vers) {
      const mine = m.filter((r) => r.ver === v && r.tier && r.tier !== 'wire');
      const total: Record<string, number> = {};
      for (const r of mine) for (const [k, x] of Object.entries(r.phases ?? {})) total[k] = (total[k] ?? 0) + x;
      console.log(`${v}, opens that left wire (n=${mine.length}), mean ms per phase: ${Object.entries(total).sort((a, b) => b[1] - a[1]).map(([k, x]) => `${k} ${Math.round(x / mine.length)}`).join(', ')}`);
    }
  }
}

if (process.argv.includes('--child')) await child();
else if (arg('summary')) summary(arg('summary')!);
else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const roots: [string, string][] = (['old', 'new'] as const).filter((k) => arg(k)).map((k) => [k, resolve(arg(k)!)]);
  for (const [, r] of roots) if (!existsSync(join(r, 'src/index.ts'))) throw new Error(`no agentsurf source in ${r}`);
  const only = arg('only')?.split(',');
  const kinds = arg('kinds')?.split(',');
  const modes = (arg('mode') ?? 'cold,warm').split(',') as Row['mode'][];
  const out = arg('out') ?? 'firstopen.jsonl';
  const sites = SITES.filter((s) => (!only || only.includes(s.name)) && (!kinds || kinds.includes(s.kind)));
  for (let run = 0; run < Number(arg('runs') ?? 5); run++)
    for (const mode of modes)
      for (const [i, s] of sites.entries())
        for (const [ver, root] of (run + i) % 2 ? [...roots].reverse() : roots) {
          const r = await once(root, mode, s.url, envOf(ver));
          appendFileSync(out, JSON.stringify({ site: s.name, kind: s.kind, mode, ver, run, ...r }) + '\n');
          console.log(`${run} ${mode} ${s.name} ${ver}: ${r.ms} ms ${r.tier ?? 'fail'} ${JSON.stringify(r.phases ?? {})}`);
        }
  summary(out);
}
