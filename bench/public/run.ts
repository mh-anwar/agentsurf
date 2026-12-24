// Public-benchmark runner: a frozen sample of WebVoyager or WebBench on the live web, every tool, one agent model.
//
//   node bench/public/run.ts --builds old=/path/dist/agentsurf.mjs,new=dist/agentsurf.mjs --split dev-v2 --repeats 3 --out dir
//   node bench/public/run.ts --tools agentsurf,playwright-mcp [--split dev|sealed|all|dev-v2|sealed-v2|dev-v3|sealed-v3]
//        [--limit N] [--sites Allrecipes,ArXiv] [--tasks ESPN--6,ArXiv--9] [--model haiku] [--turns 25]
//        [--repeats 1] [--timeout 300] [--out dir] [--shards N | --shard i/N] [--merge]
//        [--rejudge [--unjudged-only]] [--summary-only]
//
// Order is task-major: for each task, every tool runs back to back (tool order rotated per task and repeat),
// so live-site drift hits all tools alike. Tasks are interleaved across sites so --limit N covers many sites.
// One runner is sequential; --shards runs several side by side, each with its own sites. Not under `heavy` (README.md).
//
// Results append to <out>/results.jsonl and are never rewritten (store.ts); finished (tool, task, repeat)
// triples are skipped on resume. A task's runs are saved together once every tool has one, then judged
// (bench/public/judge.ts).

import { existsSync, linkSync, mkdirSync, readFileSync, writeFileSync, renameSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { VERSIONS, CHROME, BROWSER_USE, MCP_VARIANTS } from '../baselines/tools.ts';
import { runAgentTask, type ToolId } from '../baselines/run-agent.ts';
import { sampleHash, sampleTasks, type PublicTask } from './sample.ts';
import { blind, judge, JUDGE_MODEL, judgeRules, type Picture } from './judge.ts';
import { summarize, type Row } from './summary.ts';
import { buildVariant, depDifference, hashBuild, inspectBuild, parseBuilds, type Build } from './builds.ts';
import { cellKey, infraReason, readJsonl, readResults, ResultsStore, shardDirs } from './store.ts';
import { assignShards, siteGroup } from './shards.ts';
import { checkTools } from './preflight.ts';

const argv = process.argv.slice(2);
const { values } = parseArgs({
  args: argv,
  options: {
    tools: { type: 'string' },
    builds: { type: 'string' },
    split: { type: 'string' },
    limit: { type: 'string' },
    sites: { type: 'string' },
    tasks: { type: 'string' },
    model: { type: 'string', default: 'haiku' },
    turns: { type: 'string', default: '25' },
    repeats: { type: 'string', default: '1' },
    timeout: { type: 'string', default: '300' },
    out: { type: 'string', default: join(import.meta.dirname, '..', 'out', 'public') },
    shard: { type: 'string' },
    shards: { type: 'string' },
    merge: { type: 'boolean', default: false },
    rejudge: { type: 'boolean', default: false },
    'unjudged-only': { type: 'boolean', default: false },
    'summary-only': { type: 'boolean', default: false },
  },
});

const SPLITS = ['dev', 'sealed', 'all', 'dev-v2', 'sealed-v2', 'dev-v3', 'sealed-v3'];
const split = values.split ?? 'dev';
if (!SPLITS.includes(split)) throw new Error(`--split must be one of ${SPLITS.join(', ')}`);
const integer = (name: string, v: string, max: number) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`--${name} must be an integer from 1 to ${max}`);
  return n;
};
const repeats = integer('repeats', values.repeats!, 20);
const turns = Number(values.turns);
const timeoutMs = Number(values.timeout) * 1000;
const outDir = values.out!;
const today = new Date().toISOString().slice(0, 10);
const builds = values.builds ? parseBuilds(values.builds) : undefined;
if (builds && values.tools) throw new Error('give --builds or --tools, not both');
const named = builds?.map((b) => b.name) ?? values.tools?.split(',').map((s) => s.trim()).filter(Boolean);
const tools: string[] = named ?? ['agentsurf', 'playwright-mcp'];

const sampleVersion = split.endsWith('-v3') ? 3 : split.endsWith('-v2') ? 2 : 1;
const sampleSha = sampleHash(sampleVersion);
const sealed = split.startsWith('sealed') || split === 'all';

// ── task selection: filter, then interleave across sites so --limit spreads out ──
function selectTasks(): PublicTask[] {
  let pick: PublicTask[] = sampleTasks(sampleVersion).filter((t) => split === 'all' || t.split === split.replace(/-v\d$/, ''));
  if (values.sites) {
    const want = values.sites.split(',').map((s) => s.trim().toLowerCase());
    pick = pick.filter((t) => want.includes(t.site.toLowerCase()));
  }
  // named tasks come from the chosen split only: naming a sealed task does not run it
  if (values.tasks) {
    const want = values.tasks.split(',').map((s) => s.trim());
    pick = pick.filter((t) => want.includes(t.id));
  }
  const bySite = new Map<string, PublicTask[]>();
  for (const t of pick) bySite.set(t.site, [...(bySite.get(t.site) ?? []), t]);
  const lists = [...bySite.values()];
  pick = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) pick.push(l[i]!);
  if (values.limit) pick = pick.slice(0, Number(values.limit));
  if (!pick.length) throw new Error('no tasks matched');
  return pick;
}

// ── helpers ──
function extractAnswer(text: string): { answer: string; hasLine: boolean } {
  const ms = [...text.matchAll(/^\s*\**ANSWER:\**\s*([\s\S]*)$/gm)];
  const last = ms[ms.length - 1];
  return last ? { answer: last[1]!.trim(), hasLine: true } : { answer: text.trim(), hasLine: false };
}

/**
 * What the agent saw, for the judge: every tool result of the transcript, oldest first, within `maxChars`. The newest
 * result keeps up to 15k characters and earlier ones up to 8k each, newest first while they fit. A picture is only
 * marked: the judge cannot see it. (Before 2026-12-22 the judge got the last three results within 12k characters, and
 * failed right answers whose evidence was on an earlier page; `--rejudge` rebuilds this from the transcripts.)
 */
function evidence(path: string, limits = { all: 70_000, last: 15_000, earlier: 8_000 }): string {
  const texts = toolResults(path).map((parts) => parts.map((p) => (p.type === 'text' && typeof p.text === 'string' ? p.text : p.type === 'image' ? '[a screenshot the agent saw; not available to you]' : '')).filter(Boolean).join('\n')).filter((t) => t.trim());
  const out: string[] = [];
  let left = limits.all;
  for (let k = texts.length - 1; k >= 0 && left > 200; k--) {
    const cap = Math.min(left, k === texts.length - 1 ? limits.last : limits.earlier);
    const t = texts[k]!;
    out.unshift(t.length > cap ? t.slice(0, cap) + `\n… [${t.length - cap} more characters]` : t);
    left -= Math.min(t.length, cap);
  }
  return out.join('\n--- next tool result ---\n');
}

type ResultPart = { type: string; text?: string; source?: { type?: string; media_type?: string; data?: string } };

/** The content of every tool result in a transcript, oldest first. */
function toolResults(path: string): ResultPart[][] {
  const out: ResultPart[][] = [];
  try {
    for (const l of readFileSync(path, 'utf8').split('\n')) {
      if (!l.includes('"tool_result"')) continue;
      const d = JSON.parse(l);
      if (d.type !== 'user' || !Array.isArray(d.message?.content)) continue;
      for (const b of d.message.content) {
        if (b.type !== 'tool_result') continue;
        out.push(typeof b.content === 'string' ? [{ type: 'text', text: b.content }] : Array.isArray(b.content) ? b.content : []);
      }
    }
  } catch {}
  return out;
}

/** v3: whole pages fit, so a tool that prints much is not judged on the first tenth of it; and nothing in it names the tool. */
const evidenceV3 = (path: string) => blind(evidence(path, { all: 240_000, last: 80_000, earlier: 40_000 })).replaceAll('[a screenshot the agent saw; not available to you]', '[a picture]');

/** The last pictures a tool returned, for the v3 judge. */
function pictures(path: string, n = 3): Picture[] {
  return toolResults(path).flat().filter((p) => p.type === 'image' && p.source?.type === 'base64' && p.source.data).slice(-n).map((p) => ({ media_type: p.source!.media_type!, data: p.source!.data! }));
}

function prompt(t: PublicTask): string {
  return `${t.ques}\n\nStart URL: ${t.web}\nToday's date: ${today}\nThis browser connects from Canada, so a site may show a regional store, currency or units; treat those as acceptable and complete the task as closely as you can.${sampleVersion === 3 ? ' Do not sign in, create an account, buy, book, post or send anything.' : ''}\n\nWhen done, give your final answer on a line starting with ANSWER:`;
}

async function judgeRow(r: Row): Promise<void> {
  if (!r.answer.trim()) {
    r.judge = { verdict: 'FAIL', reason: `no answer produced${r.error ? ` (${r.error.slice(0, 80)})` : ''}`, model: 'none', costUsd: 0 };
    return;
  }
  r.judge = await judge({ ques: r.ques, site: r.site, web: r.web, ref: r.ref, refType: r.refType, answer: r.refType === 'none' ? blind(r.answer) : r.answer, lastPage: r.lastPage, today: r.date,
    ...(r.refType === 'none' ? { finalPage: r.finalPage ? { url: r.finalPage.url, title: blind(r.finalPage.title) } : null, pictures: r.transcript ? pictures(r.transcript) : [] } : {}) });
}

/** Written whole or not at all: a reader never sees half a file. */
function writeAtomic(path: string, text: string): void {
  writeFileSync(`${path}.${process.pid}.tmp`, text);
  renameSync(`${path}.${process.pid}.tmp`, path);
}

/** What an output directory was last run with, for the modes that only read it. */
function recorded(): { tools?: string[]; split?: string; model?: string } {
  for (const f of ['shards.json', 'manifest.json']) {
    const p = join(outDir, f);
    if (!existsSync(p)) continue;
    const m = JSON.parse(readFileSync(p, 'utf8'));
    const last = m.invocations?.at(-1) ?? m;
    return { tools: last.tools, split: last.split, model: m.fixed?.model };
  }
  return {};
}

function writeSummary(): string {
  const was = recorded();
  const list = named ?? was.tools ?? tools;
  // filters given on this command line narrow the summary; otherwise it covers the whole directory
  const only = values.sites || values.tasks || values.limit || values.split ? new Set(selectTasks().map((t) => t.id)) : undefined;
  const res = readResults(outDir);
  const rows = [...res.rows.values()].filter((r) => list.includes(r.tool) && (!only || only.has(r.task)));
  const md = summarize(rows, list, { model: was.model ?? values.model!, split: values.split ?? was.split ?? split, repeats: Math.max(0, ...rows.map((r) => r.repeat)) }, { failures: res.failures, torn: res.torn });
  writeAtomic(join(outDir, 'summary.md'), md);
  return md;
}

/** Bring the shards' rows into <out>/results.jsonl. Appends what is missing; never replaces. */
function merge(store: ResultsStore): void {
  readResults(outDir); // throws when two places disagree about a cell
  let added = 0;
  for (const dir of shardDirs(outDir)) {
    for (const r of readJsonl<Row>(join(dir, 'results.jsonl')).rows) {
      if (store.has(cellKey(r))) continue;
      store.append(r);
      added++;
    }
  }
  console.error(`merged ${added} rows from ${shardDirs(outDir).length} shards into ${store.path}`);
}

// ── modes that run no agent ──
async function reread(): Promise<void> {
  if (values['summary-only']) return void console.log(writeSummary());
  const store = new ResultsStore(outDir);
  try {
    if (values.merge) merge(store);
    if (values.rejudge) {
      const all = [...readResults(outDir).rows.values()].filter((r) => !values['unjudged-only'] || !r.judge || r.judge.error);
      console.error(`rejudging ${all.length} saved rows`);
      for (const r of all) {
        if (r.transcript && existsSync(r.transcript)) r.lastPage = r.refType === 'none' ? evidenceV3(r.transcript) : evidence(r.transcript);
        await judgeRow(r);
        // laid over the row when read; the earlier verdicts stay, so a change of judge can be compared
        store.rejudge(cellKey(r), r.judge!, r.lastPage);
        console.error(`${r.judge!.verdict} ${r.tool.padEnd(18)} ${r.task}${r.split === 'sealed' ? '' : ' ' + r.judge!.reason.slice(0, 90)}`);
      }
    }
    console.log(writeSummary());
  } finally {
    store.close();
  }
}

// ── --shards: one child per shard, then merge ──
async function runShards(n: number): Promise<void> {
  if (values.shard) throw new Error('give --shards or --shard, not both');
  if (!builds) await checkTools(tools);
  const top = new ResultsStore(outDir); // a second runner on this directory is refused
  const rest = argv.filter((a, i) => a !== '--shards' && argv[i - 1] !== '--shards' && !a.startsWith('--shards='));
  const children = Array.from({ length: n }, (_, i) => spawn(process.execPath, [import.meta.filename, ...rest, '--shard', `${i + 1}/${n}`], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, AW_TOOLS_CHECKED: '1' } }));
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { for (const c of children) c.kill(sig); });
  const codes = await Promise.all(children.map((c, i) => {
    for (const s of [c.stdout!, c.stderr!]) createInterface({ input: s }).on('line', (l) => console.error(`[${i + 1}/${n}] ${l}`));
    return new Promise<number>((resolve) => c.on('close', (code) => resolve(code ?? 1)));
  }));
  try {
    merge(top);
    console.log(writeSummary());
  } finally {
    top.close();
  }
  const failed = codes.flatMap((c, i) => (c ? [`${i + 1}/${n} exited ${c}`] : []));
  if (failed.length) {
    console.error(`unfinished: shard ${failed.join(', ')}. Run the same command again to finish.`);
    process.exitCode = 1;
  }
}

// ── running ──
/** Every shard of a directory must split the same tasks the same way. */
function joinShards(n: number, tasks: PublicTask[], fixed: unknown): string[][] {
  if (existsSync(join(outDir, 'manifest.json'))) throw new Error(`${outDir} holds an unsharded run; choose a new --out directory`);
  const mine = { n, fixed, tools, split, repeats, tasks: tasks.map((t) => t.id), sites: assignShards(tasks, n) };
  mkdirSync(outDir, { recursive: true });
  const path = join(outDir, 'shards.json');
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(mine, null, 2) + '\n');
  try {
    linkSync(tmp, path); // the first shard to arrive writes it
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  } finally {
    unlinkSync(tmp);
  }
  const have = JSON.parse(readFileSync(path, 'utf8'));
  for (const k of ['n', 'fixed', 'tools', 'split', 'tasks'] as const)
    if (JSON.stringify(have[k]) !== JSON.stringify(mine[k])) throw new Error(`${path} was made with a different ${k}; use the same command for every shard, or a new --out`);
  return have.sites;
}

async function inspect(): Promise<Build[]> {
  const home = mkdtempSync(join(tmpdir(), 'aw-build-check-'));
  try {
    const seen: Build[] = [];
    for (const b of builds!) seen.push(await inspectBuild(b.name, b.path, home));
    const differ = depDifference(seen);
    if (differ) throw new Error(`the builds would not run on equal terms, their optional packages differ: ${differ}`);
    return seen;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

async function run(): Promise<void> {
  const all = selectTasks();
  const checked = builds ? await inspect() : undefined;
  // (the parent of the shards has checked already)
  if (!builds && !process.env.AW_TOOLS_CHECKED) await checkTools(tools);
  const fixed = {
    sampleSha256: sampleSha, model: values.model, turns, timeoutSec: Number(values.timeout), judgeModel: JUDGE_MODEL, ...(sampleVersion === 3 ? { judgeRules: judgeRules() } : {}),
    ...(checked ? { builds: Object.fromEntries(checked.map((b) => [b.name, b.sha256])) } : {}),
  };

  // a task's place in the whole list sets the tool order, so sharding does not change it
  let mine = all.map((task, i) => ({ task, i }));
  let dir = outDir;
  if (values.shard) {
    const m = values.shard.match(/^(\d+)\/(\d+)$/);
    const k = Number(m?.[1]), n = Number(m?.[2]);
    if (!m || k < 1 || k > n || n > 64) throw new Error('--shard is i/N, from 1/N to N/N');
    const sites = joinShards(n, all, fixed)[k - 1]!;
    mine = mine.filter(({ task }) => sites.includes(siteGroup(task.web)));
    dir = join(outDir, `shard-${k}-of-${n}`);
    if (!mine.length) return void console.error('no sites for this shard');
  } else if (existsSync(join(outDir, 'shards.json'))) {
    throw new Error(`${outDir} holds a sharded run; give the same --shards, or choose a new --out directory`);
  }

  const store = new ResultsStore(dir);
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => { store.close(); process.exit(130); });
  try {
    await runIn(dir, store, mine, fixed, checked);
  } finally {
    store.close();
  }
  if (!values.shard) console.log(writeSummary());
}

async function runIn(dir: string, store: ResultsStore, mine: { task: PublicTask; i: number }[], fixed: object, checked: Build[] | undefined): Promise<void> {
  mkdirSync(join(dir, 'transcripts'), { recursive: true });
  // ── manifest: fixed config is compared on resume; per-invocation provenance is appended ──
  const manifestPath = join(dir, 'manifest.json');
  const sh = (cmd: string, ...a: string[]) => {
    try {
      return execFileSync(cmd, a, { cwd: import.meta.dirname, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return 'unknown';
    }
  };
  const invocation = {
    at: new Date().toISOString(), gitHead: sh('git', 'rev-parse', 'HEAD'),
    diffSha256: createHash('sha256').update(sh('git', 'diff', 'HEAD', '--', '.', ':!bench/out')).digest('hex'),
    node: process.version, cpus: cpus().length, claude: sh(process.env.AW_BASELINE_CLAUDE ?? 'claude', '--version'),
    ...(checked
      ? { builds: checked.map((b) => ({ name: b.name, version: b.version, sha256: b.sha256, deps: b.deps })) }
      : {
          versions: { ...VERSIONS, ...(tools.includes('browser-use') ? { 'browser-use': BROWSER_USE.version } : {}) }, browser: sh(CHROME, '--version'),
          // exact launch command of every MCP arm in this run (agentsurf's env has no secrets)
          launch: Object.fromEntries(MCP_VARIANTS.filter((v) => tools.includes(v.id)).map((v) => [v.id, v.spec])),
        }),
    tools, split, sites: values.sites, named: values.tasks, limit: values.limit, shard: values.shard, repeats, tasks: mine.map((m) => m.task.id), today,
  };
  if (existsSync(manifestPath)) {
    const m = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (JSON.stringify(m.fixed) !== JSON.stringify(fixed)) throw new Error('sample, model, turns, timeout, judge or a build changed; choose a new --out directory');
    m.invocations.push(invocation);
    writeAtomic(manifestPath, JSON.stringify(m, null, 2) + '\n');
  } else {
    if (store.count) throw new Error('existing results have no manifest; choose a new --out directory');
    writeAtomic(manifestPath, JSON.stringify({ fixed, invocations: [invocation] }, null, 2) + '\n');
  }

  console.error(`${mine.length} tasks x ${tools.length} tools x ${repeats} repeats, split ${split}, model ${values.model}, out ${dir}`);
  let failedInARow = 0, unfinished = 0;
  for (let repeat = 1; repeat <= repeats; repeat++) {
    for (const { task, i } of mine) {
      // Rotate tool order per task (and per repeat) so no tool always goes first on a cold cache.
      const rot = (i + repeat - 1) % tools.length;
      const order = [...tools.slice(rot), ...tools.slice(0, rot)].filter((tool) => !store.has(cellKey({ tool, task: task.id, repeat })));
      if (!order.length) continue;
      const group: Row[] = [];
      let failed: { tool: string; reason: string } | undefined;
      for (const tool of order) {
        const base = { tool, task: task.id, site: task.site, split: task.split, repeat, ques: task.ques, web: task.web, ref: task.ref, refType: task.refType, date: today };
        const build = builds?.find((b) => b.name === tool);
        if (build && hashBuild(build.path) !== checked!.find((b) => b.name === tool)!.sha256) throw new Error(`build ${tool} changed on disk during the run`);
        const load = Math.round(loadavg()[0]! * 100) / 100;
        try {
          const r = await runAgentTask({
            tool: (build ? 'agentsurf' : tool) as ToolId, mcp: build && ((root) => buildVariant(build, join(root, 'agentsurf-home'))),
            prompt: prompt(task), model: values.model, maxTurns: turns, timeoutMs, finalPage: sampleVersion === 3,
            // a new name each attempt: an earlier attempt's transcript stays
            outDir: join(dir, 'transcripts'), label: `${task.id.replace(/\W+/g, '_')}--${tool}--r${repeat}--${Date.now().toString(36)}`,
          });
          const reason = infraReason(r);
          if (reason) {
            failed = { tool, reason };
            break;
          }
          const a = extractAnswer(r.answer ?? '');
          group.push({
            ...base, model: r.model, answer: a.answer.slice(0, 3000), rawAnswer: (r.answer ?? '').slice(0, 4000), hasAnswerLine: a.hasLine,
            lastPage: sampleVersion === 3 ? evidenceV3(r.transcriptPath) : evidence(r.transcriptPath), ...(sampleVersion === 3 ? { finalPage: r.finalPage ?? null } : {}), turns: r.turns, toolCalls: r.toolCalls, totalInputTokens: r.totalInputTokens,
            outputTokens: r.outputTokens, toolResultTokens: r.toolResultTokens, costUsd: r.costUsd, durationMs: r.durationMs,
            ...r.time, load, permissionDenials: r.permissionDenials, error: r.error, transcript: r.transcriptPath, at: new Date().toISOString(),
          });
        } catch (e) {
          failed = { tool, reason: `harness error: ${(e as Error).message.slice(0, 300)}` };
          break;
        }
      }
      if (failed) {
        // the task's other runs are dropped too, so that what is compared was always run back to back
        store.failure({ tool: failed.tool, task: task.id, repeat, reason: failed.reason, at: new Date().toISOString() });
        console.error(`NOT SAVED ${failed.tool} ${task.id} r${repeat}: ${failed.reason.slice(0, 200)}`);
        unfinished++;
        if (++failedInARow >= 5) throw new Error('five failures in a row that say nothing about the tools (usage limit? sign-in?); run the same command again later');
        continue;
      }
      failedInARow = 0;
      await Promise.all(group.map(judgeRow));
      store.append(...group);
      for (const row of group) {
        console.error(`${row.judge!.verdict.padEnd(7)} ${row.tool.padEnd(18)} ${task.id.padEnd(26)} r${repeat} calls=${row.toolCalls} in=${row.totalInputTokens} ${(row.durationMs / 1000).toFixed(0)}s tool=${row.toolMs === undefined ? '?' : (row.toolMs / 1000).toFixed(0)}s${row.error ? ' ERR ' + row.error.slice(0, 60) : ''}${sealed ? '' : ' | ' + row.judge!.reason.slice(0, 100)}`);
      }
    }
  }
  if (unfinished) {
    console.error(`${unfinished} task runs are unfinished; run the same command again`);
    process.exitCode = 1;
  }
}

if (values.merge || values.rejudge || values['summary-only']) await reread();
else if (values.shards) await runShards(integer('shards', values.shards, 64));
else await run();
