// Summarize V8 .cpuprofile files (node --cpu-prof): self time by function and by package/file, top N.
//
//   node bench/fleet/cpuprof.ts prof/*.cpuprofile [--top 25]
//
// Used to answer "where does a fleet process spend its CPU" (the generator, a serve worker). Self time is the
// time sampled with that function on top of the stack; "(idle)" is the event loop waiting, "(garbage collector)" GC.
import { readFileSync } from 'node:fs';

interface Node { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }
interface Profile { nodes: Node[]; samples: number[]; timeDeltas: number[]; startTime: number; endTime: number }

const args = process.argv.slice(2);
const ti = args.indexOf('--top');
const TOP = ti >= 0 ? Number(args[ti + 1]) : 25;
const files = args.filter((a, i) => !a.startsWith('--') && (ti < 0 || i !== ti + 1));

const short = (url: string) => {
  if (!url) return '(native)';
  const nm = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(url);
  if (nm) return 'npm:' + nm[1];
  if (url.startsWith('node:')) return url;
  const src = /\/(src|bench|test)\/(.*)$/.exec(url);
  return src ? `${src[1]}/${src[2]}` : url.replace(/^file:\/\//, '');
};

for (const f of files) {
  const p = JSON.parse(readFileSync(f, 'utf8')) as Profile;
  const byId = new Map(p.nodes.map((n) => [n.id, n]));
  const self = new Map<number, number>();
  for (let i = 0; i < p.samples.length; i++) self.set(p.samples[i], (self.get(p.samples[i]) ?? 0) + (p.timeDeltas[i] ?? 0));
  const total = [...self.values()].reduce((a, b) => a + b, 0);
  const fn = new Map<string, number>();
  const file = new Map<string, number>();
  for (const [id, us] of self) {
    const n = byId.get(id)!;
    const name = n.callFrame.functionName || '(anonymous)';
    const where = short(n.callFrame.url);
    const key = n.callFrame.url ? `${name}  ${where}:${n.callFrame.lineNumber + 1}` : name;
    fn.set(key, (fn.get(key) ?? 0) + us);
    file.set(n.callFrame.url ? where : name, (file.get(n.callFrame.url ? where : name) ?? 0) + us);
  }
  const idle = fn.get('(idle)') ?? 0;
  const pct = (us: number) => ((100 * us) / total).toFixed(1).padStart(5) + '%';
  const top = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]).slice(0, TOP);
  console.log(`\n# ${f}\nwall ${((p.endTime - p.startTime) / 1e6).toFixed(1)} s, sampled ${(total / 1e6).toFixed(1)} s, idle ${pct(idle)}, busy ${((total - idle) / 1e6).toFixed(1)} s`);
  console.log('\n## by file / package (self)');
  for (const [k, v] of top(file)) console.log(`${pct(v)}  ${k}`);
  console.log('\n## by function (self)');
  for (const [k, v] of top(fn)) console.log(`${pct(v)}  ${k}`);
}
