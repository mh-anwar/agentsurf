// Did every run have its tool? node bench/trails/connected.ts <out dir>: the server status in each transcript's first message.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(process.argv[2]!, 'transcripts');
const count: Record<string, string[]> = {};
for (const f of readdirSync(dir).filter((x) => x.endsWith('.jsonl'))) {
  const line = readFileSync(join(dir, f), 'utf8').split('\n').find((l) => l.includes('"subtype":"init"'));
  const init = line ? JSON.parse(line) : undefined;
  const state = init ? `${(init.mcp_servers ?? []).map((s: { name: string; status: string }) => `${s.name} ${s.status}`).join(', ') || 'no server'}, ${(init.tools ?? []).length} tool(s)` : 'no first message';
  (count[state] ??= []).push(f.replace('.jsonl', ''));
}
for (const [state, runs] of Object.entries(count)) console.log(`${runs.length} × ${state}${/ connected, [1-9]/.test(state) ? '' : ': ' + runs.join(' ')}`);
