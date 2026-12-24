// How long agentsurf itself takes per call on live pages: two checkouts, the same programs, one after the other.
//
//   node bench/tooltime/run.ts --old ../agentsurf-base --new . --rounds 5 [--only maps,coursera] [--jobs 2] [--fresh] [--out out.jsonl]
//
// What a side learned of a site in one round it knows in the next; with --fresh every run starts knowing nothing.
// Each checkout runs in a process and browser of its own that stays up for the whole run. Every round runs each program in
// both, back to back, in alternating order, in a new session. Round 0 warms up (browser start, what the atlas learns) and is
// not counted. For each run: wall time, the phases (src/trace.ts), CPU of the agentsurf process and of the browser under it,
// the answers, and the page as the session last read it. Text is compared as words: how many of the old page's words the new
// one has, next to how many two runs of the old one share (a live page differs from itself).

import { fork, type ChildProcess } from 'node:child_process';
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROGRAMS, type Program } from './programs.ts';

const THINK_MS = 1500;

interface Sample {
  ok: boolean;
  ms: number;
  phases: Record<string, number>;
  tags: Record<string, number>;
  cpuNode: number;
  cpuBrowser: number;
  tier?: string;
  out: string;
  page: string;
  /** where the links of the page's content lead (without their queries) */
  links?: string[];
  url?: string;
}

// ── one checkout ──

/** CPU ms used so far by every process below this one (browser, page processes) */
function cpuBelow(root: number): number {
  const kids = new Map<number, number[]>();
  const used = new Map<number, number>();
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const f = readFileSync(`/proc/${d}/stat`, 'utf8');
      const a = f.slice(f.lastIndexOf(')') + 2).split(' ');
      const pid = Number(d);
      kids.set(Number(a[1]), [...(kids.get(Number(a[1])) ?? []), pid]);
      used.set(pid, (Number(a[11]) + Number(a[12])) * 10);
    } catch {}
  }
  let sum = 0;
  const visit = (p: number): void => {
    for (const k of kids.get(p) ?? []) {
      sum += used.get(k) ?? 0;
      visit(k);
    }
  };
  visit(root);
  return sum;
}

async function worker(tree: string): Promise<void> {
  const { createAgentsurf } = await import(join(tree, 'src/index.ts'));
  const { traced } = await import(join(tree, 'src/trace.ts'));
  const { loadSession, allActs } = await import(join(tree, 'src/session.ts'));
  const { openStore } = await import(join(tree, 'src/store/index.ts'));
  const { blockText } = await import(join(tree, 'src/blocks.ts'));
  let store = await openStore('memory:');
  let rt = await createAgentsurf({ store, cache: false });
  // --fresh: nothing learned of any site, but a browser that is up
  const fresh = async () => {
    await rt.close();
    store = await openStore('memory:');
    rt = await createAgentsurf({ store, cache: false });
    await rt.run('warm', "engine('chrome'); open('about:blank')", { interactive: true }).catch(() => {});
  };
  process.on('message', async (m: { id: number; program: Program } | 'end') => {
    if (m === 'end') {
      await rt.close();
      process.exit(0);
    }
    const s = `t${m.id}`;
    if (process.argv.includes('--fresh')) await fresh();
    const r: Sample = { ok: true, ms: 0, phases: {}, tags: {}, cpuNode: 0, cpuBrowser: 0, out: '', page: '' };
    const add = (to: Record<string, number>, from: Record<string, number>) => {
      for (const [k, v] of Object.entries(from)) to[k] = (to[k] ?? 0) + v;
    };
    try {
      for (const [i, call] of m.program.calls.entries()) {
        if (i) await new Promise((f) => setTimeout(f, THINK_MS));
        const c0 = process.cpuUsage();
        const b0 = cpuBelow(process.pid);
        const { value, bucket, ms } = await traced(() => rt.run(s, call, { interactive: true }));
        const c = process.cpuUsage(c0);
        r.ms += ms;
        r.cpuNode += (c.user + c.system) / 1000;
        r.cpuBrowser += Math.max(0, cpuBelow(process.pid) - b0);
        add(r.phases, bucket.ms);
        add(r.tags, bucket.tags);
        r.ok &&= value.ok;
        r.out += value.text + '\n';
      }
      const rec = await loadSession(store, s);
      r.tier = rec.page?.tier;
      r.url = rec.page?.url;
      const links = (rec.page ? allActs(rec.page) : []) as { act: { k: string; href?: string; l: string }; block: { r: string } }[];
      r.links = [...new Set(links.filter((x) => x.act.k === 'link' && x.act.href && (x.block.r === 'main' || x.block.r === 'other')).map((x) => x.act.href!.split(/[?#]/)[0]))];
      r.page = rec.page ? rec.page.title + '\n' + rec.page.blocks.map((b: unknown) => blockText(b)).join('\n') : '';
      await rt.deps.engines.chrome?.release(rec.id).catch(() => {});
    } catch (e) {
      r.ok = false;
      r.out += `harness: ${e instanceof Error ? e.message : String(e)}`;
    }
    process.send!({ id: m.id, sample: r });
  });
  process.send!('ready');
}

// ── comparing ──

const words = (s: string) => {
  const m = new Map<string, number>();
  for (const w of s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) m.set(w, (m.get(w) ?? 0) + 1);
  return m;
};

/** the share of a's words that b has too */
function kept(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  let n = 0;
  let all = 0;
  for (const [w, c] of x) {
    all += c;
    n += Math.min(c, y.get(w) ?? 0);
  }
  return all ? n / all : 1;
}

/** the share of a's links that b has too */
const linksKept = (a: Sample, b: Sample) => (a.links?.length ? a.links.filter((x) => b.links?.includes(x)).length / a.links.length : NaN);
const known = (xs: number[]) => xs.filter((x) => !Number.isNaN(x));

const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return NaN;
  const i = (s.length - 1) * q;
  return s[Math.floor(i)] + (s[Math.ceil(i)] - s[Math.floor(i)]) * (i % 1);
};
const median = (xs: number[]) => quantile(xs, 0.5);

// ── the run ──

interface Row {
  id: string;
  round: number;
  old: Sample;
  new: Sample;
}

interface Side {
  run: (p: Program) => Promise<Sample | undefined>;
  end: () => void;
}

/** A checkout's process, started again when it dies: the program it was on is then not counted. */
async function start(tree: string): Promise<Side> {
  let now = await startOne(tree);
  return {
    run: async (p) => {
      const s = await now.run(p);
      if (!s) now = await startOne(tree);
      return s;
    },
    end: () => now.end(),
  };
}

function startOne(tree: string): Promise<Side> {
  const home = mkdtempSync(join(tmpdir(), 'tooltime-'));
  const child: ChildProcess = fork(fileURLToPath(import.meta.url), ['--worker', resolve(tree), ...(process.argv.includes('--fresh') ? ['--fresh'] : [])], {
    env: { ...process.env, AGENTSURF_USAGE_TEST: '1', AGENTSURF_TEST_TRACE: '1', AGENTSURF_HOME: home },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  let id = 0;
  const waiting = new Map<number, (s?: Sample) => void>();
  return new Promise((ready, fail) => {
    child.on('exit', (c, signal) => {
      if (waiting.size) process.stderr.write(`the process for ${tree} ended (${signal ?? c})\n`);
      for (const done of waiting.values()) done();
      if (c) fail(new Error(`the process for ${tree} ended with ${c}`));
    });
    child.on('message', (m: 'ready' | { id: number; sample: Sample }) => {
      if (m === 'ready') return ready({ run: (program) => new Promise((r) => (waiting.set(++id, r), child.send({ id, program }))), end: () => child.send('end') });
      waiting.get(m.id)?.(m.sample);
      waiting.delete(m.id);
    });
  });
}

export function report(rows: Row[]): string {
  const L: string[] = [];
  const ids = [...new Set(rows.map((r) => r.id))];
  L.push('| Program | Pairs | Old s | New s | Saved s (paired median) | Words kept | Old against old | Links kept | Old against old | Required text old / new |', '|:--|--:|--:|--:|--:|--:|--:|--:|--:|:--|');
  const f = (ms: number) => (ms / 1000).toFixed(1);
  const pc = (x: number) => (Number.isNaN(x) ? '–' : (x * 100).toFixed(0) + '%');
  for (const id of ids) {
    const rs = rows.filter((r) => r.id === id);
    const must = PROGRAMS.find((p) => p.id === id)!.must;
    const has = (s: Sample) => must.test(s.out) || must.test(s.page);
    const self = rs.slice(1).map((r, i) => kept(rs[i].old.page, r.old.page));
    L.push(
      `| ${id} | ${rs.length} | ${f(median(rs.map((r) => r.old.ms)))} | ${f(median(rs.map((r) => r.new.ms)))} | ${f(median(rs.map((r) => r.old.ms - r.new.ms)))} | ${pc(median(rs.map((r) => kept(r.old.page, r.new.page))))} | ${pc(median(self))} | ${pc(median(known(rs.map((r) => linksKept(r.old, r.new)))))} | ${pc(median(known(rs.slice(1).map((r, i) => linksKept(rs[i].old, r.old)))))} | ${rs.filter((r) => has(r.old)).length} / ${rs.filter((r) => has(r.new)).length} |`,
    );
  }
  const side = (k: 'old' | 'new') => rows.map((r) => r[k]);
  L.push('', '| All pairs | Old | New |', '|:--|--:|--:|');
  const line = (name: string, g: (s: Sample) => number, q = 0.5) => L.push(`| ${name} | ${f(quantile(side('old').map(g), q))} | ${f(quantile(side('new').map(g), q))} |`);
  line('median s', (s) => s.ms);
  line('p90 s', (s) => s.ms, 0.9);
  const total = (k: 'old' | 'new', g: (s: Sample) => number) => side(k).reduce((a, s) => a + g(s), 0);
  L.push(`| total s | ${f(total('old', (s) => s.ms))} | ${f(total('new', (s) => s.ms))} |`);
  L.push('', `paired: median saved ${f(median(rows.map((r) => r.old.ms - r.new.ms)))} s, new faster in ${rows.filter((r) => r.new.ms < r.old.ms).length} of ${rows.length}`);
  for (const k of ['old', 'new'] as const) {
    const all = total(k, (s) => s.ms);
    const phases = new Map<string, number>();
    const tags = new Map<string, number>();
    for (const s of side(k)) {
      for (const [n, v] of Object.entries(s.phases)) phases.set(n, (phases.get(n) ?? 0) + v);
      for (const [n, v] of Object.entries(s.tags)) tags.set(n, (tags.get(n) ?? 0) + v);
    }
    const other = all - [...phases.values()].reduce((a, b) => a + b, 0);
    phases.set('other', other);
    L.push('', `${k}, share of the wall time: ` + [...phases].sort((a, b) => b[1] - a[1]).map(([n, v]) => `${n} ${((v / all) * 100).toFixed(1)}%`).join(' · '));
    L.push(`${k}, CPU against wall time: agentsurf ${((total(k, (s) => s.cpuNode) / all) * 100).toFixed(1)}%, browser ${((total(k, (s) => s.cpuBrowser) / all) * 100).toFixed(1)}%; ` + [...tags].sort((a, b) => b[1] - a[1]).map(([n, v]) => `${n} ${v}`).join(' · '));
  }
  return L.join('\n') + '\n';
}

async function main(): Promise<void> {
  const arg = (n: string, d: string) => {
    const i = process.argv.indexOf('--' + n);
    return i < 0 ? d : process.argv[i + 1];
  };
  const out = arg('out', 'tooltime.jsonl');
  if (process.argv.includes('--report')) return void process.stdout.write(report(readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l))));
  const rounds = Number(arg('rounds', '5'));
  const only = arg('only', '').split(',').filter(Boolean);
  const list = PROGRAMS.filter((p) => !only.length || only.some((o) => p.id.includes(o)));
  const jobs = Number(arg('jobs', '2'));
  writeFileSync(out, '');
  const rows: Row[] = [];
  await Promise.all(
    Array.from({ length: jobs }, async (_, j) => {
      const mine = list.filter((_, i) => i % jobs === j);
      const [a, b] = await Promise.all([start(arg('old', '')), start(arg('new', '.'))]);
      for (let round = 0; round <= rounds; round++) {
        for (const [i, p] of mine.entries()) {
          const first = (round + i) % 2 === 0;
          // (round 0 is not counted, so the two may run side by side)
          const [x, y] = !round ? await Promise.all(first ? [a.run(p), b.run(p)] : [b.run(p), a.run(p)]) : first ? [await a.run(p), await b.run(p)] : [await b.run(p), await a.run(p)];
          if (!x || !y) continue;
          const row: Row = { id: p.id, round, old: first ? x : y, new: first ? y : x };
          process.stderr.write(`${round} ${p.id}: ${Math.round(row.old.ms)} → ${Math.round(row.new.ms)} ms${row.old.ok ? '' : ' (old failed)'}${row.new.ok ? '' : ' (new failed)'}\n`);
          if (!round) continue;
          rows.push(row);
          appendFileSync(out, JSON.stringify(row) + '\n');
        }
      }
      a.end();
      b.end();
    }),
  );
  process.stdout.write(report(rows));
}

const w = process.argv.indexOf('--worker');
if (w > 0) await worker(process.argv[w + 1]);
else await main();
