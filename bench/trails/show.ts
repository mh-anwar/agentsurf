// Print the programs an agent ran and the first lines it got back: node bench/trails/show.ts <transcript.jsonl>…
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

for (const f of process.argv.slice(2)) {
  console.log(`\n== ${basename(f, '.jsonl')}`);
  for (const l of readFileSync(f, 'utf8').split('\n')) {
    if (!/"tool_(?:use|result)"/.test(l)) continue;
    for (const b of JSON.parse(l).message?.content ?? []) {
      if (b.type === 'tool_use') console.log(`> ${b.input?.run ?? JSON.stringify(b.input)}`);
      if (b.type === 'tool_result') {
        const t = typeof b.content === 'string' ? b.content : (b.content ?? []).map((p: { text?: string }) => p.text ?? '').join('\n');
        for (const s of t.split('\n').filter((x: string) => /^(?:✗|note:|not run)/.test(x))) console.log(`    ${s.slice(0, 260)}`);
      }
    }
  }
}
