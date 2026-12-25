// summary.md for a public-benchmark results.jsonl.

import type { Verdict } from './judge.ts';
import { paired } from './stats.ts';

export interface Row {
  tool: string;
  task: string;
  site: string;
  split: string;
  repeat: number;
  ques: string;
  web: string;
  ref: string;
  refType: 'golden' | 'possible' | 'none';
  date: string;
  model?: string;
  answer: string; // final answer text (after "ANSWER:" if present)
  rawAnswer: string;
  hasAnswerLine: boolean;
  /** what the judge saw: the tool results of the run (see evidence() in run.ts) */
  lastPage: string;
  /** v3: the page the tool was on when the agent finished; null when it could not say */
  finalPage?: { url: string; title: string } | null;
  turns: number;
  toolCalls: number;
  totalInputTokens: number;
  outputTokens: number;
  toolResultTokens: number;
  costUsd: number;
  durationMs: number;
  /** tool time (union of the tool_use to tool_result spans), the rest, and each call's span: baselines/timing.ts */
  toolMs?: number;
  modelMs?: number;
  callMs?: number[];
  /** the machine's 1-minute load average when the run started */
  load?: number;
  permissionDenials: number;
  error?: string;
  transcript?: string;
  judge?: Verdict;
  /** earlier verdicts, oldest first, when the row was judged again (--rejudge) */
  judges?: Verdict[];
  at: string;
}

export const med = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length ? (s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2) : 0;
};
export const p90 = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil(0.9 * s.length) - 1)]! : 0;
};
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const n0 = (x: number) => Math.round(x).toLocaleString('en');

/** 95% Wilson score interval. */
export function wilson(k: number, n: number): [number, number] {
  if (!n) return [0, 0];
  const z = 1.96, p = k / n, d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}
const pct = (x: number) => `${(100 * x).toFixed(0)}%`;
export const passed = (r: Row) => r.judge?.verdict === 'SUCCESS';
const judged = (r: Row) => !!r.judge && !r.judge.error;

function rate(rs: Row[]): string {
  const j = rs.filter(judged);
  if (!j.length) return '-';
  const k = j.filter(passed).length;
  const [lo, hi] = wilson(k, j.length);
  return `${k}/${j.length} = ${pct(k / j.length)} [${pct(lo)}-${pct(hi)}]`;
}

const mp = (xs: number[]) => (xs.length ? `${med(xs).toFixed(1)} / ${p90(xs).toFixed(1)}` : '-');

/** Where the time went, per tool: median and p90. */
function timeTable(rows: Row[], tools: string[]): string[] {
  const L = ['## Time, in seconds (median / p90)', '', '| Tool | Runs timed | Total | Tool | Model (the rest) | Per call | Load at start |', '|:--|--:|--:|--:|--:|--:|--:|'];
  for (const t of tools) {
    const rs = rows.filter((r) => r.tool === t && r.toolMs !== undefined);
    const s = (f: (r: Row) => number) => mp(rs.map((r) => f(r) / 1000));
    L.push(`| ${t} | ${rs.length} | ${s((r) => r.durationMs)} | ${s((r) => r.toolMs!)} | ${s((r) => r.modelMs!)} | ${mp(rs.flatMap((r) => r.callMs ?? []).map((ms) => ms / 1000))} | ${mp(rs.flatMap((r) => (r.load === undefined ? [] : [r.load])))} |`);
  }
  L.push('', 'Tool time is the union of the spans from each tool call to its result; model time is all the rest, claude\'s start-up included. "Per call" pools every call.', '');
  return L;
}

/** Every later tool against the first, task by task. */
function pairedTables(rows: Row[], tools: string[], by: 'task' | 'site'): string[] {
  if (tools.length < 2) return [];
  const [base, ...others] = tools as [string, ...string[]];
  const L = [`## Paired, task by task, against ${base}`, ''];
  L.push('A task counts once (the mean of its repeats), over the repeats both tools ran. The difference is the other tool minus ' + base + '; the interval is a 95% bootstrap over ' + by + 's. "better" or "worse" needs the interval to leave out zero and a sign-flip test to give p < 0.05, which takes at least 6 tasks that differ. Five measures are tested, so expect a false verdict in one comparison now and then.', '');
  for (const other of others) {
    L.push(`### ${other} against ${base}`, '', `| Measure | Tasks | Runs each | ${base} | ${other} | Difference [95% interval] | p | Tasks higher / lower / same | ${other} is |`, '|:--|--:|--:|--:|--:|:--|--:|:--|:--|');
    for (const m of paired(rows, base, other, undefined, by)) {
      if (!m.tasks) {
        L.push(`| ${m.name} | 0 | 0 | - | - | - | - | - | no difference shown |`);
        continue;
      }
      const f = (x: number) => (m.name === 'pass' ? `${(100 * x).toFixed(0)}%` : m.name === 'input tokens' ? n0(x) : x.toFixed(1));
      const d = (x: number) => (x > 0 ? '+' : '') + (m.name === 'pass' ? `${(100 * x).toFixed(0)} pts` : f(x));
      const rel = m.name !== 'pass' && m.baseMean ? ` (${m.diff > 0 ? '+' : ''}${((100 * m.diff) / m.baseMean).toFixed(0)}%)` : '';
      L.push(`| ${m.name} | ${m.tasks} | ${m.cells} | ${f(m.baseMean)} | ${f(m.otherMean)} | ${d(m.diff)}${rel} [${d(m.lo)}, ${d(m.hi)}] | ${m.p.toFixed(3)} | ${m.higher} / ${m.lower} / ${m.same} | **${m.verdict}** |`);
    }
    L.push('');
  }
  return L;
}

/** The two results named before the sealed run of v3 (bench/reports/webbench-sealed-v3/PLAN.md), resampled by site. */
function namedResults(rows: Row[], tools: string[], open: Set<string>): string[] {
  const [base, ...others] = tools as [string, ...string[]];
  const L = ['## The two results named in advance', '', `Tasks passed, on all sites and on the sites open to both probes. Differences are against ${base}; sites are resampled, not tasks, because the tasks of one site rise and fall together.`, '',
    `| | Tasks | Sites | ${tools.join(' | ')} |`, `|:--|--:|--:|${tools.map(() => ':--').join('|')}|`];
  for (const [name, set] of [['All sites', rows], ['Open sites', rows.filter((r) => open.has(r.site))]] as const) {
    const cells = tools.map((t) => {
      const own = rate(set.filter((r) => r.tool === t));
      if (t === base) return own;
      const m = paired(set, base, t, undefined, 'site').find((x) => x.name === 'pass')!;
      const pts = (x: number) => `${x > 0 ? '+' : ''}${(100 * x).toFixed(0)}`;
      return m.tasks ? `${own}; ${pts(m.diff)} pts [${pts(m.lo)}, ${pts(m.hi)}], p = ${m.p.toFixed(3)}, **${m.verdict}**` : own;
    });
    L.push(`| ${name} | ${new Set(set.map((r) => r.task)).size} | ${new Set(set.map((r) => r.site)).size} | ${cells.join(' | ')} |`);
  }
  return others.length ? [...L, ''] : [];
}

export function summarize(
  rows: Row[],
  tools: string[],
  meta: { model: string; split: string; repeats: number },
  extra: { failures?: { tool: string; reason: string }[]; torn?: number; bySite?: { open: Set<string> } } = {},
): string {
  const L: string[] = [];
  const tasks = [...new Set(rows.map((r) => r.task))];
  L.push(`# Public benchmark: ${/-v3(-all)?$/.test(meta.split) ? 'WebBench' : 'WebVoyager'} sample (${new Date().toISOString().slice(0, 10)}, agent model ${meta.model}, split ${meta.split}, ${tasks.length} tasks, repeats ${meta.repeats})`, '');
  if (extra.bySite) L.push(...namedResults(rows, tools, extra.bySite.open));
  L.push('Pass rate = judge SUCCESS / judged runs, with a 95% Wilson interval. Live sites drift; read small differences as noise.', '');
  L.push('| Tool | Runs | Pass rate [95% CI] | Median input tok | p90 input tok | Total input tok | Cost | Median wall | Median calls | Errors | Timeouts | Perm. denials | Unjudged |');
  L.push('|:--|--:|:--|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|');
  for (const t of tools) {
    const rs = rows.filter((r) => r.tool === t);
    L.push(`| ${t} | ${rs.length} | ${rate(rs)} | ${n0(med(rs.map((r) => r.totalInputTokens)))} | ${n0(p90(rs.map((r) => r.totalInputTokens)))} | ${n0(sum(rs.map((r) => r.totalInputTokens)))} | $${sum(rs.map((r) => r.costUsd)).toFixed(2)} | ${(med(rs.map((r) => r.durationMs)) / 1000).toFixed(0)}s | ${med(rs.map((r) => r.toolCalls))} | ${rs.filter((r) => r.error && !r.error.startsWith('timeout')).length} | ${rs.filter((r) => r.error?.startsWith('timeout')).length} | ${sum(rs.map((r) => r.permissionDenials))} | ${rs.filter((r) => !judged(r)).length} |`);
  }
  const judgeCost = sum(rows.map((r) => r.judge?.costUsd ?? 0));
  L.push('', `Agent cost is claude's total_cost_usd at list prices. Judge cost (not included above): $${judgeCost.toFixed(2)}. "Errors" are runs where claude reported a non-success result (max turns, API error, harness error) excluding timeouts; such runs are still judged on whatever answer exists.`, '');
  if (extra.failures?.length) L.push(`Attempts not saved because the API or the harness failed (the cell runs again on resume): ${tools.map((t) => `${t} ${extra.failures!.filter((f) => f.tool === t).length}`).join(', ')}.`, '');
  if (extra.torn) L.push(`${extra.torn} cut-off line(s) in results.jsonl were skipped.`, '');
  L.push(...timeTable(rows, tools), ...pairedTables(rows, tools, extra.bySite ? 'site' : 'task'));

  const sites = [...new Set(rows.map((r) => r.site))].sort();
  L.push('## Pass by site', '', `| Site | ${tools.join(' | ')} |`, `|:--|${tools.map(() => '--:').join('|')}|`);
  for (const s of sites) {
    L.push(`| ${s} | ${tools.map((t) => {
      const j = rows.filter((r) => r.tool === t && r.site === s && judged(r));
      return j.length ? `${j.filter(passed).length}/${j.length}` : '-';
    }).join(' | ')} |`);
  }

  // Matched cells: (task, repeat) pairs that every tool ran.
  const cells = new Map<string, Row[]>();
  for (const r of rows) {
    const k = `${r.task}/${r.repeat}`;
    cells.set(k, [...(cells.get(k) ?? []), r]);
  }
  const matched = [...cells.values()].filter((rs) => tools.every((t) => rs.some((r) => r.tool === t && judged(r))));
  L.push('', `## Matched cells (only task x repeat pairs that all ${tools.length} tools ran and were judged: ${matched.length})`, '');
  if (matched.length) {
    L.push('| Tool | Pass rate [95% CI] | Median input tok | Total input tok | Cost | Median wall | Median calls |', '|:--|:--|--:|--:|--:|--:|--:|');
    for (const t of tools) {
      const rs = matched.map((c) => c.find((r) => r.tool === t)!);
      L.push(`| ${t} | ${rate(rs)} | ${n0(med(rs.map((r) => r.totalInputTokens)))} | ${n0(sum(rs.map((r) => r.totalInputTokens)))} | $${sum(rs.map((r) => r.costUsd)).toFixed(2)} | ${(med(rs.map((r) => r.durationMs)) / 1000).toFixed(0)}s | ${med(rs.map((r) => r.toolCalls))} |`);
    }
  } else L.push('(none yet)');

  L.push('', '## Every run', '', `| Task | ${tools.map((t) => `${t} (verdict · calls · input)`).join(' | ')} |`, `|:--|${tools.map(() => ':--').join('|')}|`);
  for (const task of tasks) {
    L.push(`| ${task} | ${tools.map((t) => rows.filter((r) => r.tool === t && r.task === task).sort((a, b) => a.repeat - b.repeat).map((r) => `${!r.judge ? '?' : r.judge.error ? 'J!' : passed(r) ? '✓' : '✗'} · ${r.toolCalls} · ${n0(r.totalInputTokens)}`).join(' / ') || '-').join(' | ')} |`);
  }
  return L.join('\n') + '\n';
}
