// The README's terminal recording: runs a program with agentsurf and draws what it printed as an animated SVG.
//   node scripts/recording.mjs            writes assets/recording.svg
// The output is real and complete lines only: long lines are cut at the window's edge, and lines left out are counted.

import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const PROGRAM = "open('https://books.toscrape.com'); click('Poetry'); find('£'); click('Poems That Make Grown Women Cry'); find('available')";
const COLS = 98, MAX = 17, LINE = 21, PAD = 20, CHAR = 8.43;
const t0 = Date.now();
const r = spawnSync(process.execPath, ['dist/agentsurf.mjs', 'run', '--session', `rec-${process.pid}`, PROGRAM], { encoding: 'utf8', env: { ...process.env, AGENTSURF_USAGE_TEST: '1', AGENTSURF_STORE: 'memory:' } });
if (r.status !== 0) throw new Error(r.stdout + r.stderr);
const seconds = (Date.now() - t0) / 1000;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cut = (s) => (s.length > COLS ? `${s.slice(0, COLS - 1)}…` : s);

let out = r.stdout.trimEnd().split('\n');
if (out.length > MAX) out = [...out.slice(0, MAX - 8), `… ${out.length - MAX + 1} lines left out here`, ...out.slice(-7)];
const steps = PROGRAM.split('; ');
const typed = ['$ agentsurf run "', ...steps.map((s, i) => `    ${s}${i < steps.length - 1 ? ';' : '"'}`)];
const TYPE = 0.45;
const start = typed.length * TYPE + 0.4;
const lines = [
  ...typed.map((s, i) => ({ s, at: i * TYPE, c: i ? 'p' : 'c' })),
  { s: '', at: start, c: 'o' },
  ...out.map((s, i) => ({ s: cut(s), at: start + i * 0.05, c: /^(ok|note)/.test(s) ? 'd' : 'o' })),
  { s: '', at: start, c: 'o' },
  { s: `finished in ${seconds.toFixed(1)} s (waiting time shortened here)`, at: start + out.length * 0.05 + 0.2, c: 'd' },
];
const W = Math.round(COLS * CHAR + 2 * PAD), H = lines.length * LINE + 2 * PAD;
writeFileSync(
  new URL('../assets/recording.svg', import.meta.url),
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Terminal recording: one agentsurf call opens a book shop, picks the Poetry category, lists the books, opens the cheapest and finds its stock.">
<style>
text{font:14px ui-monospace,SFMono-Regular,Menlo,Consolas,'DejaVu Sans Mono',monospace;white-space:pre;fill:#e7ecf5}
.c{fill:#fff}.p{fill:#f2d9a8}.d{fill:#9fb0cf}
@media (prefers-reduced-motion:no-preference){text{opacity:0;animation:s .01s linear forwards}}
@keyframes s{to{opacity:1}}
</style>
<rect width="${W}" height="${H}" rx="10" fill="#1b1a38"/>
${lines.map((l, i) => (l.s ? `<text class="${l.c}" x="${PAD}" y="${PAD + 15 + i * LINE}" style="animation-delay:${l.at.toFixed(2)}s">${esc(l.s)}</text>` : '')).filter(Boolean).join('\n')}
</svg>
`,
);
console.log(r.stdout, `\n${seconds.toFixed(1)} s, assets/recording.svg ${W}x${H}`);
