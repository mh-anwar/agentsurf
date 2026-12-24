// Does a memory of what worked on a site help the next agent? (docs/research/TRAILS.md)
//
//   node bench/trails/run.ts teach --out bench/out/trails            --rounds agents per teach task fill a store
//   node bench/trails/run.ts run --out bench/out/trails --arms empty,trails --repeats 3 [--tasks a,b] [--shards 3]
//   node bench/trails/run.ts report --out bench/out/trails --base empty --other trails
//
// Both can be stopped and started again with the same command: what is done is not done twice.
//
// Every run of `learn` gets a private copy of the taught store, so runs never teach each other. The arms differ in one
// thing, the trails: `empty` has none; `repair` is told after a failed step, `ahead` on arriving at a page, `trails` both;
// `stale` is `trails` with names the site no longer uses. What else was learned (the engine a page needs) is the same in all of them.

import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { loadavg, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { runAgentTask } from '../baselines/run-agent.ts';
import type { McpVariant } from '../baselines/tools.ts';
import { paired, type Metric } from '../public/stats.ts';
import type { Row } from '../public/summary.ts';
import { startFarm } from '../sites/farm.ts';
import { learn, teach } from './tasks.ts';
import { prepare } from './spoil.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string', default: join(import.meta.dirname, '..', 'out', 'trails') },
    build: { type: 'string', default: join(import.meta.dirname, '..', '..', 'dist', 'agentsurf.mjs') },
    arms: { type: 'string', default: 'empty,trails' },
    tasks: { type: 'string', default: '' },
    repeats: { type: 'string', default: '3' },
    seed: { type: 'string', default: '7' },
    model: { type: 'string', default: 'haiku' },
    shards: { type: 'string', default: '3' },
    rounds: { type: 'string', default: '1' },
    base: { type: 'string', default: 'empty' },
    other: { type: 'string', default: 'trails' },
    local: { type: 'boolean', default: false },
    env: { type: 'string', default: '' },
  },
});
const out = resolve(values.out!);
mkdirSync(join(out, 'transcripts'), { recursive: true });
const taught = join(out, 'taught.db');
const taughtTrails = join(out, 'taught-trails');
const results = join(out, 'results.jsonl');
/** the farm's port is part of a site's name, so it must be the same when teaching and when learning */
const PORT = 4710;

export interface TrailRow extends Row {
  /** calls whose program stopped at a failed step */
  failed: number;
  /** calls that were answered with a remembered trail */
  shown: number;
  why: string;
}

const extra = Object.fromEntries(values.env!.split(',').filter(Boolean).map((s) => [s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)]));
/** what each arm is told. `empty` neither learns nor tells: an agent must not be told its own steps and count as untaught */
const MODE: Record<string, string> = { empty: '0', teach: '1', repair: 'repair', ahead: 'ahead', trails: '1', stale: '1' };
const variant = (home: string, name: string): McpVariant => ({
  id: name,
  server: 'agentsurf',
  label: name,
  spec: { command: process.execPath, args: [resolve(values.build!), 'mcp'], env: { AGENTSURF_STORE: `sqlite:${join(home, 'state.db')}`, AGENTSURF_HOME: home, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_TRAILS: MODE[name] ?? '1', ...extra } },
});

/** Only what is learned of sites may pass from one agent to the next. */
function keepLearned(db: string): void {
  if (!existsSync(db)) return;
  const d = new DatabaseSync(db);
  d.exec("DELETE FROM aw_kv WHERE ns <> 'atlas'");
  d.close();
}

/** What the tool answered, call by call. */
export function answers(transcript: string): string[] {
  const texts: string[] = [];
  for (const l of readFileSync(transcript, 'utf8').split('\n')) {
    if (!l.includes('"tool_result"')) continue;
    try {
      for (const b of JSON.parse(l).message?.content ?? []) if (b.type === 'tool_result') texts.push(typeof b.content === 'string' ? b.content : (b.content ?? []).map((p: { text?: string }) => p.text ?? '').join('\n'));
    } catch {}
  }
  return texts;
}

class Limit extends Error {}
let refused = 0;
/** A run the API refused is no result: noted apart, tried again on the next start; after three in a row the whole job stops. */
function refusedRun(label: string, r: { error?: string; toolCalls: number; answer: string }): boolean {
  // a run that ran out of time or turns is a result, and a bad one
  const own = /^timeout|max_turns/.test(r.error ?? '');
  if (own || !/limit|overloaded|\b(?:429|5\d\d|401|403)\b|no result message|spawn/i.test(`${r.error ?? ''} ${r.toolCalls ? '' : r.answer}`) || (!r.error && r.toolCalls)) return (refused = 0), false;
  appendFileSync(join(out, 'failures.jsonl'), JSON.stringify({ label, error: r.error, answer: r.answer.slice(0, 200), at: new Date().toISOString() }) + '\n');
  if (++refused >= 3) throw new Limit(`stopped: three runs in a row were refused (${r.error ?? r.answer.slice(0, 80)}). Start the same command again to go on`);
  return true;
}

async function one(home: string, name: string, prompt: string, label: string) {
  const load = loadavg()[0]!;
  const r = await runAgentTask({ tool: 'agentsurf', prompt, model: values.model, maxTurns: 25, timeoutMs: 300_000, outDir: join(out, 'transcripts'), label, mcp: () => variant(home, name) });
  const said = answers(r.transcriptPath);
  return { r, load, failed: said.filter((s) => /^✗ /m.test(s)).length, shown: said.filter((s) => /\(from memory/.test(s)).length };
}

if (positionals[0] === 'teach') {
  const farm = await startFarm({ port: PORT, seed: Number(values.seed) });
  const picked = teach.filter((x) => (!values.tasks || values.tasks.split(',').includes(x.id)) && !(values.local && x.live));
  // the local sites are one origin and are taught in turn; the live ones have files of their own, so two lanes can go side by side
  const live = picked.filter((t) => t.live);
  const lanes = [picked.filter((t) => !t.live), live.filter((_, i) => i % 2 === 0), live.filter((_, i) => i % 2 === 1)].filter((l) => l.length);
  // resumable: a lane keeps its home until all of it is taught, and a task that was taught is not taught again
  const log = join(out, 'teach.jsonl');
  const had = new Set(existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { key: string }).key) : []);
  const homes = lanes.map((_, i) => join(out, 'homes', String(i)));
  try {
    await Promise.all(lanes.map(async (lane, i) => {
      const home = homes[i]!;
      mkdirSync(home, { recursive: true });
      for (let round = 1; round <= Number(values.rounds); round++)
        for (const t of lane) {
          const key = `${t.id}/${round}`;
          if (had.has(key)) continue;
          if (!t.live) farm.reset();
          const { r, failed } = await one(home, 'teach', t.prompt(farm.truth, farm.url), `teach-${t.id}-${round}`);
          if (refusedRun(`teach-${key}`, r)) continue;
          keepLearned(join(home, 'state.db'));
          appendFileSync(log, JSON.stringify({ key, calls: r.toolCalls, failed, answer: r.answer.slice(0, 300), error: r.error }) + '\n');
          console.error(`taught ${key.padEnd(16)} calls=${r.toolCalls} failed=${failed} ${r.answer.replace(/\s+/g, ' ').slice(0, 90)}`);
        }
    }));
    rmSync(taughtTrails, { recursive: true, force: true });
    for (const [i, home] of homes.entries()) {
      if (existsSync(join(home, 'trails'))) cpSync(join(home, 'trails'), taughtTrails, { recursive: true });
      if (!existsSync(join(home, 'state.db'))) continue;
      if (!i || !existsSync(taught)) copyFileSync(join(home, 'state.db'), taught);
      else {
        const d = new DatabaseSync(taught);
        d.prepare('ATTACH ? AS lane').run(join(home, 'state.db'));
        d.exec('INSERT OR IGNORE INTO aw_kv (ns, k, v, exp) SELECT ns, k, v, exp FROM lane.aw_kv');
        d.close();
      }
    }
  } finally {
    await farm.close();
  }
}

if (positionals[0] === 'run') {
  const done = new Set(existsSync(results) ? readFileSync(results, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as TrailRow).map((r) => `${r.tool}/${r.task}/${r.repeat}`) : []);
  const picked = learn.filter((x) => (!values.tasks || values.tasks.split(',').includes(x.id)) && !(values.local && x.live));
  const arms = values.arms!.split(',');
  // the arms of one cell run next to each other, so the machine's load and the live site are as alike as they get
  const cells: { task: (typeof learn)[number]; repeat: number }[] = [];
  for (let r = 1; r <= Number(values.repeats); r++) for (const task of picked) cells.push({ task, repeat: r });
  const farmOf = async (i: number) => startFarm({ port: PORT + i * 10, seed: Number(values.seed) });
  await Promise.all(
    Array.from({ length: Number(values.shards) }, async (_, shard) => {
      const farm = await farmOf(shard);
      try {
        for (let cell = cells.shift(); cell; cell = cells.shift()) {
          const { task, repeat } = cell;
          for (const arm of repeat % 2 ? arms : [...arms].reverse()) {
            if (done.has(`${arm}/${task.id}/${repeat}`)) continue;
            farm.reset();
            const home = mkdtempSync(join(tmpdir(), 'aw-trail-'));
            try {
              if (existsSync(taught)) copyFileSync(taught, join(home, 'state.db'));
              if (arm !== 'empty') {
                if (existsSync(taughtTrails)) cpSync(taughtTrails, join(home, 'trails'), { recursive: true });
                // the farm the agents learned on had another port than this shard's
                prepare(join(home, 'trails'), { from: `:${PORT}`, to: `:${PORT + shard * 10}`, stale: arm === 'stale' });
              }
              const prompt = task.prompt(farm.truth, farm.url);
              const { r, load, failed, shown } = await one(home, arm, prompt, `${task.id}--${arm}--r${repeat}`);
              if (refusedRun(`${task.id}--${arm}--r${repeat}`, r)) continue;
              const c = r.error && !r.answer ? { pass: false, why: r.error } : task.check(r.answer, farm.state(), farm.truth);
              const row: TrailRow = {
                tool: arm, task: task.id, site: task.site, split: task.live ? 'live' : 'local', repeat, ques: prompt, web: '', ref: '', refType: 'golden', date: new Date().toISOString().slice(0, 10),
                model: r.model, answer: r.answer.slice(0, 400), rawAnswer: '', hasAnswerLine: false, lastPage: '', turns: r.turns, toolCalls: r.toolCalls, totalInputTokens: r.totalInputTokens, outputTokens: r.outputTokens,
                toolResultTokens: r.toolResultTokens, costUsd: r.costUsd, durationMs: r.durationMs, toolMs: r.time?.toolMs, modelMs: r.time?.modelMs, load, permissionDenials: r.permissionDenials, error: r.error,
                judge: { verdict: c.pass ? 'SUCCESS' : 'NOT SUCCESS', reason: c.why } as Row['judge'], at: new Date().toISOString(), failed, shown, why: c.why,
              };
              appendFileSync(results, JSON.stringify(row) + '\n');
              console.error(`${c.pass ? 'PASS' : 'FAIL'} ${arm.padEnd(8)} ${task.id.padEnd(14)} r${repeat} calls=${r.toolCalls} failed=${failed} shown=${shown} in=${r.totalInputTokens} ${(r.durationMs / 1000).toFixed(0)}s load=${load.toFixed(0)} ${c.pass ? '' : c.why.slice(0, 90)}`);
            } finally {
              rmSync(home, { recursive: true, force: true });
            }
          }
        }
      } finally {
        await farm.close();
      }
    }),
  );
}

if (positionals[0] === 'report') {
  const rows = readFileSync(results, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as TrailRow);
  const metrics: Metric[] = [
    { name: 'pass', higherIsBetter: true, value: (r) => (r.judge?.verdict === 'SUCCESS' ? 1 : 0) },
    { name: 'calls', higherIsBetter: false, value: (r) => r.toolCalls },
    { name: 'failed steps', higherIsBetter: false, value: (r) => (r as TrailRow).failed },
    { name: 'input tokens', higherIsBetter: false, value: (r) => r.totalInputTokens },
    { name: 'output tokens', higherIsBetter: false, value: (r) => r.outputTokens },
    { name: 'total seconds', higherIsBetter: false, value: (r) => r.durationMs / 1000 },
    { name: 'tool seconds', higherIsBetter: false, value: (r) => (r.toolMs === undefined ? undefined : r.toolMs / 1000) },
  ];
  const groups: [string, (r: TrailRow) => boolean][] = [
    ['all tasks', () => true],
    ['local', (r) => r.split === 'local'],
    ['live', (r) => r.split === 'live'],
    ['held-out tasks', (r) => !!learn.find((t) => t.id === r.task)!.fresh],
    ['pages where a first try tends to miss', (r) => !!learn.find((t) => t.id === r.task)!.misses],
    ['something lies ahead', (r) => learn.find((t) => t.id === r.task)!.ahead],
    ['nothing lies ahead', (r) => !learn.find((t) => t.id === r.task)!.ahead],
  ];
  const f = (x: number) => (Math.abs(x) >= 1000 ? Math.round(x).toLocaleString('en') : x.toFixed(2));
  for (const [name, keep] of groups) {
    const rs = rows.filter(keep);
    const ps = paired(rs, values.base!, values.other!, metrics);
    if (!ps[0]!.tasks) continue;
    console.log(`\n**${name}** (${ps[0]!.tasks} tasks, ${ps[0]!.cells} pairs)\n\n| | ${values.base} | ${values.other} | difference (95% interval) | p | |\n|:--|--:|--:|:--|--:|:--|`);
    for (const m of ps) console.log(`| ${m.name} | ${f(m.baseMean)} | ${f(m.otherMean)} | ${m.diff > 0 ? '+' : ''}${f(m.diff)} (${f(m.lo)} to ${f(m.hi)}) | ${m.p.toFixed(3)} | ${m.verdict} |`);
  }
  for (const arm of [...new Set(rows.map((r) => r.tool))]) {
    const rs = rows.filter((r) => r.tool === arm);
    console.log(`\n${arm}: ${rs.length} runs, ${rs.filter((r) => r.judge?.verdict === 'SUCCESS').length} passed, a memory shown in ${rs.filter((r) => r.shown).length}`);
  }
  const load = rows.map((r) => r.load ?? 0).sort((a, b) => a - b);
  console.log(`\nload when a run started: ${load[0]?.toFixed(0)} to ${load.at(-1)?.toFixed(0)}, median ${load[load.length >> 1]?.toFixed(0)}`);
}
