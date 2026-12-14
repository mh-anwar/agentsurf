// Tool-definition cost of chosen MCP arms, without touching mcp-configs/ (schemas.ts rewrites those).
//
//   node bench/baselines/tool-cost.ts lightpanda-mcp,agentsurf [out.json]
//
// Per arm: tool count, bytes and o200k proxy tokens of the definitions as a client sends them, and the real
// Claude input-token delta (`claude -p` one-word reply, haiku, with the tool loaded minus no tools).

import { writeFileSync } from 'node:fs';
import { variant, VERSIONS } from './tools.ts';
import { withMcp } from './mcp-client.ts';
import { sizeTools } from './schemas.ts';
import { measureContextTokens } from './run-agent.ts';
import type { ToolId } from './run-agent.ts';

const ids = (process.argv[2] ?? 'lightpanda-mcp,agentsurf').split(',');
const out = process.argv[3];
const base = await measureContextTokens('none');
const res: Record<string, unknown> = { baselineNoTools: base.total, versions: VERSIONS, arms: {} };
for (const id of ids) {
  const v = variant(id);
  const tools = await withMcp(v.spec, (c) => c.listTools());
  const s = sizeTools(tools);
  const m = await measureContextTokens(id as ToolId);
  (res.arms as Record<string, unknown>)[id] = {
    toolCount: tools.length, bytes: s.bytes, proxyTokens: s.tokens, claudeInputTokens: m.total, claudeDeltaTokens: m.total - base.total,
    error: m.error, largest: [...s.perTool].sort((a, b) => b.tokens - a.tokens).slice(0, 5),
  };
  console.error(id, tools.length, 'tools', s.tokens, 'proxy tokens, claude delta', m.total - base.total);
}
if (out) writeFileSync(out, JSON.stringify(res, null, 2) + '\n');
console.log(JSON.stringify(res, null, 2));
