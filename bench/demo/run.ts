// The website's demonstration: one task, the same model, once with agentsurf and once with Playwright MCP.
//
//   node bench/demo/run.ts [--repeats 5] [--out bench/reports/demo-YYYY-MM-DD]
//   node bench/demo/run.ts --reexport --out bench/reports/demo-…    # read the saved transcripts again, run nothing
//
// Runs alternate between the tools. Every run is written to runs.jsonl. The run shown on the site is, for each
// tool, the one with the median number of input tokens (<tool>.json: every call and every reply in full).
// The site used is books.toscrape.com, a shop made for scraping practice, so its text can be published.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { runAgentTask } from '../baselines/run-agent.ts';
import type { ToolId } from '../baselines/run-agent.ts';
import { OUT, REPO, VERSIONS } from '../baselines/tools.ts';
import { TOKENIZER_LABEL, tokens } from '../baselines/measure.ts';

const { values } = parseArgs({ options: { repeats: { type: 'string', default: '5' }, out: { type: 'string' }, reexport: { type: 'boolean', default: false } } });
const today = new Date().toISOString().slice(0, 10);
const out = values.out ?? join(REPO, 'bench/reports', `demo-${today}`);
const TOOLS: ToolId[] = ['agentsurf', 'playwright-mcp'];
const TASK = 'On https://books.toscrape.com, which book in the Poetry category is the cheapest, what does it cost, and how many copies are in stock?';

interface Call { tool: string; input: unknown; reply: string; replyTokens: number; isError: boolean }
/** One round trip to the model: everything it had to read (cached or not), then the calls it made or the answer it gave. */
interface Turn { inputTokens: number; cachedTokens: number; calls: Call[]; text: string }

function turnsOf(path: string): Turn[] {
  const turns = new Map<string, Turn>();
  const calls = new Map<string, Call>();
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const d = JSON.parse(line);
    if (!Array.isArray(d.message?.content)) continue;
    if (d.type === 'assistant') {
      const u = d.message.usage;
      const cached = u.cache_read_input_tokens ?? 0;
      if (!turns.has(d.message.id)) turns.set(d.message.id, { inputTokens: u.input_tokens + cached + (u.cache_creation_input_tokens ?? 0), cachedTokens: cached, calls: [], text: '' });
      const turn = turns.get(d.message.id)!;
      for (const b of d.message.content) {
        if (b.type === 'text') turn.text += b.text;
        if (b.type !== 'tool_use' || calls.has(b.id)) continue;
        const call: Call = { tool: b.name.replace(/^mcp__\w+?__/, ''), input: b.input, reply: '', replyTokens: 0, isError: false };
        calls.set(b.id, call);
        turn.calls.push(call);
      }
    } else {
      for (const b of d.message.content) {
        const call = b.type === 'tool_result' ? calls.get(b.tool_use_id) : undefined;
        if (!call) continue;
        const parts = typeof b.content === 'string' ? [{ type: 'text', text: b.content }] : (b.content ?? []);
        call.reply = parts.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('\n');
        call.replyTokens = tokens(call.reply);
        call.isError = b.is_error === true;
      }
    }
  }
  return [...turns.values()];
}

mkdirSync(out, { recursive: true });
let rows: any[] = [];
const transcript = (r: { tool: string; repeat: number }) => join(OUT, 'runs', `demo-${r.tool}-${r.repeat}.jsonl`);
if (values.reexport) {
  rows = readFileSync(join(out, 'runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map(({ steps, turnLog, ...r }) => ({ ...r, turnLog: turnsOf(transcript(r)) }));
}
for (let repeat = 1; !values.reexport && repeat <= Number(values.repeats); repeat++) {
  for (const tool of repeat % 2 ? TOOLS : [...TOOLS].reverse()) {
    const r = await runAgentTask({ tool, prompt: TASK, model: 'haiku', maxTurns: 25, timeoutMs: 300_000, label: `demo-${tool}-${repeat}` });
    const row = {
      tool, repeat, at: new Date().toISOString(), model: r.model, answer: r.answer, toolCalls: r.toolCalls, turns: r.turns,
      totalInputTokens: r.totalInputTokens, outputTokens: r.outputTokens, replyTokens: r.toolResultTokens, replyChars: r.toolResultChars,
      durationMs: r.durationMs, costUsd: r.costUsd, permissionDenials: r.permissionDenials, error: r.error, turnLog: turnsOf(r.transcriptPath),
    };
    rows.push(row);
    console.log(tool, repeat, row.toolCalls, 'calls', row.totalInputTokens, 'input tokens', row.replyTokens, 'reply tokens', row.durationMs, 'ms', row.error ?? '', JSON.stringify(row.answer.slice(-160)));
  }
}
writeFileSync(join(out, 'runs.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
const git = (...a: string[]) => execFileSync('git', a, { cwd: REPO, encoding: 'utf8' }).trim();
for (const tool of TOOLS) {
  const mine = rows.filter((r) => r.tool === tool).sort((a, b) => a.totalInputTokens - b.totalInputTokens);
  writeFileSync(join(out, `${tool}.json`), JSON.stringify({ task: TASK, ...mine[Math.floor((mine.length - 1) / 2)] }, null, 2) + '\n');
}
const versions = { agentsurf: `${JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version}+${git('rev-parse', '--short', 'HEAD')}`, '@playwright/mcp': VERSIONS['@playwright/mcp'] };
writeFileSync(join(out, 'manifest.json'), JSON.stringify({ at: rows[0]?.at.slice(0, 10), task: TASK, repeats: Math.max(...rows.map((r) => r.repeat)), order: 'alternating', model: rows[0]?.model, replyTokenizer: TOKENIZER_LABEL, versions }, null, 2) + '\n');
