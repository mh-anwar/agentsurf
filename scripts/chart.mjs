// The README's bar charts, assets/<name>-{light,dark}.svg, from a results.jsonl of bench/public.
//   node scripts/chart.mjs bench/reports/<harder run>/results.jsonl headline 'on 120 live websites'     the one at the top
//   node scripts/chart.mjs bench/reports/<easier run>/results.jsonl                                      benchmark-*.svg
// Two small bar charts side by side over the runs every tool finished: tasks passed, and tokens read per task (median).

import { readFileSync, writeFileSync } from 'node:fs';

const [, , file, out = 'benchmark', where = 'on live websites'] = process.argv;
const NAMES = { agentsurf: 'agentsurf', 'browser-use': 'browser-use', 'playwright-mcp': 'Playwright MCP', 'chrome-devtools-mcp': 'Chrome DevTools MCP', 'agent-browser': 'agent-browser', 'lightpanda-mcp': 'Lightpanda MCP' };
const rows = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => NAMES[r.tool] && r.judge && !r.judge.error);
const tools = Object.keys(NAMES).filter((t) => rows.some((r) => r.tool === t));
const cell = (r) => `${r.task}/${r.repeat}`;
const cells = new Set(rows.map(cell).filter((c) => tools.every((t) => rows.some((r) => r.tool === t && cell(r) === c))));
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const stats = tools.map((t) => {
  const mine = rows.filter((r) => r.tool === t && cells.has(cell(r)));
  return { t, passed: mine.filter((r) => r.judge.verdict === 'SUCCESS').length, tokens: median(mine.map((r) => r.totalInputTokens)) };
});
const n = cells.size;

const THEMES = {
  light: { ink: '#191919', soft: '#666666', line: '#d9d9d9', us: '#257de0', them: '#b4b4b4' },
  dark: { ink: '#efefef', soft: '#9c9c9c', line: '#3a3a3a', us: '#338ced', them: '#6b6b6b' },
};
const W = 860, TOP = 62, ROW = 34, BAR = 18, LABEL = 160, PLOT = 190, SECOND = 570;
const H = TOP + ROW * tools.length + 14;

/** square at the baseline, rounded at the data end */
const bar = (x, y, w, fill) => {
  const r = Math.min(4, w / 2);
  return `<path d="M${x} ${y}h${(w - r).toFixed(1)}a${r} ${r} 0 0 1 ${r} ${r}v${BAR - 2 * r}a${r} ${r} 0 0 1 -${r} ${r}h-${(w - r).toFixed(1)}z" fill="${fill}"/>`;
};
const label = (s, c, us) => `font-size="13" ${us ? 'font-weight="600" ' : ''}fill="${us ? c.ink : c.soft}"`;

for (const [name, c] of Object.entries(THEMES)) {
  const most = Math.max(...stats.map((s) => s.tokens));
  // the headline has the room its own numbers need; both start at zero
  const top = out === 'headline' ? Math.max(...stats.map((s) => s.passed)) : n;
  const panel = (x, title, sub, value, max, text, names) => [
    `<text x="${x}" y="22" font-size="15" font-weight="600" fill="${c.ink}">${title}</text>`,
    `<text x="${x}" y="41" font-size="12" fill="${c.soft}">${sub}</text>`,
    `<path d="M${x + names} ${TOP - 6}V${H - 8}" stroke="${c.line}"/>`,
    ...stats.map((s, i) => {
      const y = TOP + i * ROW, us = s.t === 'agentsurf', w = Math.max(4, (value(s) / max) * PLOT);
      return [
        names ? `<text x="${x + names - 10}" y="${y + 13.5}" text-anchor="end" ${label('', c, us)}>${NAMES[s.t]}</text>` : '',
        bar(x + names, y, w, us ? c.us : c.them),
        `<text x="${(x + names + w + 8).toFixed(1)}" y="${y + 13.5}" ${label('', c, us)}>${text(s)}</text>`,
      ].join('');
    }),
  ].join('\n');
  const alt = stats.map((s) => `${NAMES[s.t]} ${s.passed}/${n}, ${Math.round(s.tokens / 1000)}k tokens`).join('; ');
  writeFileSync(
    new URL(`../assets/${out}-${name}.svg`, import.meta.url),
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="system-ui,-apple-system,'Segoe UI',sans-serif" role="img" aria-label="${alt}">
${panel(0, 'Tasks passed', `of ${n} ${where}, higher is better`, (s) => s.passed, top, (s) => String(s.passed), LABEL)}
${panel(SECOND, 'Tokens read per task', 'median, lower is better', (s) => s.tokens, most, (s) => `${Math.round(s.tokens / 1000)}k`, 0.5)}
</svg>
`,
  );
}
console.log(stats.map((s) => ({ ...s, of: n })));
