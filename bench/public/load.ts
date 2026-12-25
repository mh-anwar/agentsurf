// How many shards a machine takes before timings move.
//
//   node bench/public/load.ts --build dist/agentsurf.mjs --from <results dir> [--levels 1,2,4,6,8] [--rounds 2]
//        [--calm 2]
//
// Replays the tool calls that agents really made (from the transcripts of --from) with no model, so the
// same work is timed every time: what is left is the browser, the site and this machine. Each level runs
// that many programs side by side, never two on one site, and each program's time is compared with its
// own time at the first level. Levels are interleaved over the rounds so a site's slow hour hits them all.
//
// --calm waits before each level until the 1-minute load is below that number, so neither the level before
// nor somebody else's job is timed with it. Use a machine nothing else is measuring on.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { McpClient } from '../baselines/mcp-client.ts';
import { buildVariant } from './builds.ts';
import { readResults } from './store.ts';
import { siteGroup } from './shards.ts';
import { med, p90 } from './summary.ts';

const { values } = parseArgs({
  options: { build: { type: 'string', default: 'dist/agentsurf.mjs' }, from: { type: 'string' }, levels: { type: 'string', default: '1,2,4,6,8' }, rounds: { type: 'string', default: '2' }, calm: { type: 'string', default: '2' } },
});
if (!values.from) throw new Error('--from <results directory> is required');
const build = { name: 'load', path: resolve(values.build!) };
const levels = values.levels!.split(',').map(Number);
const rounds = Number(values.rounds);
const calm = Number(values.calm);
const failures = new Map<string, number>();

/** Wait for a quiet machine, up to 30 minutes; returns the load it started at. */
async function quiet(): Promise<number> {
  for (let i = 0; i < 180 && loadavg()[0]! >= calm; i++) await new Promise((r) => setTimeout(r, 10_000));
  return loadavg()[0]!;
}

interface Program {
  task: string;
  site: string;
  calls: { name: string; input: Record<string, unknown> }[];
}

const programs = new Map<string, Program>();
for (const r of readResults(values.from).rows.values()) {
  if (programs.has(r.task) || !r.transcript) continue;
  const calls: Program['calls'] = [];
  const seen = new Set<string>();
  for (const l of readFileSync(r.transcript, 'utf8').split('\n')) {
    if (!l.includes('"tool_use"')) continue;
    const d = JSON.parse(l);
    if (d.type !== 'assistant') continue;
    for (const b of d.message.content) {
      if (b.type !== 'tool_use' || seen.has(b.id) || !b.name.startsWith('mcp__agentsurf__')) continue;
      seen.add(b.id);
      calls.push({ name: b.name.slice('mcp__agentsurf__'.length), input: b.input });
    }
  }
  if (calls.length) programs.set(r.task, { task: r.task, site: siteGroup(r.web), calls });
}
if (!programs.size) throw new Error(`no agentsurf tool calls under ${values.from}`);

async function replay(p: Program): Promise<{ ms: number; errors: number }> {
  const home = mkdtempSync(join(tmpdir(), 'aw-load-'));
  const client = new McpClient(buildVariant(build, home).spec, { requestTimeoutMs: 60_000 });
  let ms = 0, errors = 0;
  try {
    await client.start();
    for (const c of p.calls) {
      const t0 = performance.now();
      const failed = (why: string) => {
        errors++;
        const key = why.split('\n')[0]!.slice(0, 110);
        failures.set(key, (failures.get(key) ?? 0) + 1);
      };
      try {
        const r = await client.callTool(c.name, c.input);
        if (r.isError) failed(r.content.map((x) => x.text ?? '').join(' '));
      } catch (e) {
        failed((e as Error).message);
      }
      ms += performance.now() - t0;
    }
  } finally {
    await client.close();
    rmSync(home, { recursive: true, force: true });
  }
  return { ms, errors };
}

/** Run every program twice with `level` at a time, no two on one site. */
async function atLevel(level: number, out: Map<string, number[]>): Promise<{ errors: number; load: number; peakLanes: number }> {
  const queue = [...programs.values(), ...programs.values()];
  const busy = new Set<string>();
  const running = new Set<Promise<void>>();
  let errors = 0, load = 0, peakLanes = 0;
  while (queue.length || running.size) {
    while (running.size < level) {
      const i = queue.findIndex((p) => !busy.has(p.site));
      if (i < 0) break;
      const [p] = queue.splice(i, 1) as [Program];
      busy.add(p.site);
      const job: Promise<void> = replay(p).then((r) => {
        out.set(p.task, [...(out.get(p.task) ?? []), r.ms]);
        errors += r.errors;
      }).finally(() => {
        busy.delete(p.site);
        running.delete(job);
      });
      running.add(job);
      peakLanes = Math.max(peakLanes, running.size);
    }
    await Promise.race(running);
    load = Math.max(load, loadavg()[0]!);
  }
  return { errors, load, peakLanes };
}

const times = new Map(levels.map((l) => [l, new Map<string, number[]>()]));
const notes = new Map(levels.map((l) => [l, { errors: 0, load: 0, peakLanes: 0, start: 0 }]));
console.error(`${programs.size} programs on ${new Set([...programs.values()].map((p) => p.site)).size} sites, ${cpus().length} cpus, load before ${loadavg()[0]!.toFixed(1)}`);
for (let round = 1; round <= rounds; round++) {
  for (const level of levels) {
    const start = await quiet();
    const r = await atLevel(level, times.get(level)!);
    const n = notes.get(level)!;
    n.start = Math.max(n.start, start);
    n.errors += r.errors;
    n.load = Math.max(n.load, r.load);
    n.peakLanes = Math.max(n.peakLanes, r.peakLanes);
    console.error(`round ${round}, ${level} at a time: done (load ${start.toFixed(1)} at start, peak ${r.load.toFixed(1)})`);
  }
}

const first = times.get(levels[0]!)!;
console.log('| At a time | Programs run | Time per program / at ' + levels[0] + ' (median) | (p90) | Total tool seconds | Failed calls | 1-min load at start (highest) / peak |');
console.log('|--:|--:|--:|--:|--:|--:|--:|');
for (const level of levels) {
  const t = times.get(level)!;
  const ratios = [...t].map(([task, ms]) => med(ms) / med(first.get(task)!));
  const all = [...t.values()].flat();
  console.log(`| ${notes.get(level)!.peakLanes} | ${all.length} | ${med(ratios).toFixed(2)} | ${p90(ratios).toFixed(2)} | ${(all.reduce((a, b) => a + b, 0) / 1000).toFixed(0)} | ${notes.get(level)!.errors} | ${notes.get(level)!.start.toFixed(1)} / ${notes.get(level)!.load.toFixed(1)} |`);
}
console.error('failed calls, commonest first:');
for (const [why, n] of [...failures].sort((a, b) => b[1] - a[1]).slice(0, 8)) console.error(`  ${n}x ${why}`);
