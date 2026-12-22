// The evidence suite: small local pages where the answer is easy to misread, and actions that quietly do nothing.
//
//   node bench/evidence/run.ts --tools agentsurf-ref,agentsurf [--tasks id,id] [--repeats 5] [--out dir]
//
// Repeat k uses data seed k, the same for every tool, so tools are compared on matched pages. `agentsurf-ref` is another
// checkout of this repo (AW_AGENTSURF_REF=/path; -ref2, -ref3 likewise): the version before a change, or a variant of it.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { runAgentTask, type ToolId } from '../baselines/run-agent.ts';
import { startSite } from './site.ts';
import { TASKS } from './tasks.ts';

const { values: o } = parseArgs({
  options: {
    tools: { type: 'string', default: 'agentsurf' },
    tasks: { type: 'string' },
    repeats: { type: 'string', default: '3' },
    model: { type: 'string', default: 'haiku' },
    turns: { type: 'string', default: '20' },
    out: { type: 'string', default: join(import.meta.dirname, '..', 'out', 'evidence') },
  },
});
interface Row { tool: string; task: string; repeat: number; pass: boolean; answer: string; toolCalls: number; totalInputTokens: number; costUsd: number; durationMs: number; claims: number; notes: string[]; error?: string }

const tools = o.tools!.split(',') as ToolId[];
const pick = TASKS.filter((t) => !o.tasks || o.tasks.split(',').includes(t.id));
const path = join(o.out!, 'results.jsonl');
mkdirSync(join(o.out!, 'transcripts'), { recursive: true });
const rows: Row[] = existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];

for (let repeat = 1; repeat <= Number(o.repeats); repeat++) {
  for (const [i, task] of pick.entries()) {
    const at = (i + repeat) % tools.length;
    for (const tool of [...tools.slice(at), ...tools.slice(0, at)]) {
      if (rows.some((r) => r.tool === tool && r.task === task.id && r.repeat === repeat)) continue;
      const site = await startSite(repeat);
      try {
        const r = await runAgentTask({
          tool, model: o.model, maxTurns: Number(o.turns), timeoutMs: 240_000, outDir: join(o.out!, 'transcripts'), label: `${task.id}--${tool}--r${repeat}`,
          prompt: `${task.ask}\n\nStart URL: ${site.url}${task.path}\n\nWhen done, give your final answer on a line starting with ANSWER:`,
        });
        const answer = r.answer.match(/ANSWER:\**\s*([\s\S]*)$/)?.[1]?.trim() ?? r.answer.trim();
        const row: Row = {
          tool, task: task.id, repeat, pass: !!answer && task.check(answer, site.truth, site.saved), answer: answer.slice(0, 500), toolCalls: r.toolCalls, totalInputTokens: r.totalInputTokens, costUsd: r.costUsd, durationMs: r.durationMs,
          claims: r.calls.filter((c) => /\bclaim\(/.test(JSON.stringify(c.input))).length,
          notes: [...new Set([...readFileSync(r.transcriptPath, 'utf8').matchAll(/note: ([^\\"]{0,160})/g)].map((m) => m[1]!))], error: r.error,
        };
        rows.push(row);
        appendFileSync(path, JSON.stringify(row) + '\n');
        console.error(`${row.pass ? 'PASS' : 'FAIL'} ${tool.padEnd(15)} ${task.id.padEnd(22)} r${repeat} calls=${row.toolCalls} in=${row.totalInputTokens} claims=${row.claims}${row.pass ? '' : ' | ' + answer.slice(0, 130).replace(/\n/g, ' ')}`);
      } finally {
        await site.close();
      }
    }
  }
}

const mine = rows.filter((r) => pick.some((t) => t.id === r.task) && r.repeat <= Number(o.repeats));
const of = (tool: string, task?: string) => mine.filter((r) => r.tool === tool && (!task || r.task === task));
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const line = (cells: unknown[]) => `| ${cells.join(' | ')} |`;
const md = [
  line(['Task', ...tools]), line(['---', ...tools.map(() => '--:')]),
  ...pick.map((t) => line([t.id, ...tools.map((x) => `${of(x, t.id).filter((r) => r.pass).length}/${of(x, t.id).length}`)])),
  line(['**passed**', ...tools.map((x) => `${of(x).filter((r) => r.pass).length}/${of(x).length}`)]),
  line(['mean calls', ...tools.map((x) => mean(of(x).map((r) => r.toolCalls)).toFixed(2))]),
  line(['mean input tokens', ...tools.map((x) => Math.round(mean(of(x).map((r) => r.totalInputTokens))).toLocaleString('en'))]),
  line(['runs that used claim()', ...tools.map((x) => of(x).filter((r) => r.claims).length)]),
].join('\n');
writeFileSync(join(o.out!, 'summary.md'), md + '\n');
console.log(md);
