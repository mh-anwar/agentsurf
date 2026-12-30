// Builds the website into site/_site and the figure blocks of README.md.
//
//   node site/build.mjs            build everything
//   node site/build.mjs --check    change nothing; fail if README.md no longer matches figures.json
//   node site/build.mjs --fill DIR  only fill the {{names}} in DIR/src/* and write the results to DIR (texts kept outside the repo)
//
// No dependencies. Pages are plain HTML in site/src/pages with {{names}} for figures; every name is defined below.
// CLAIMS holds each sentence that a new benchmark run could make false: the build stops when one no longer holds.

import { STARTER as trial } from '../src/tooldoc.ts';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = join(HERE, '..');
const OUT = join(HERE, '_site');
const check = process.argv.includes('--check');
const read = (p) => readFileSync(join(REPO, p), 'utf8');
const F = JSON.parse(read('site/data/figures.json'));
const T = F.tasks.tools, P = F.pages.tools, D = F.pages.definitions, DEMO = F.demo.tools;
const demoRun = { agentsurf: JSON.parse(read(`${F.demo.source}/agentsurf.json`)), 'playwright-mcp': JSON.parse(read(`${F.demo.source}/playwright-mcp.json`)) };

const repo = 'https://github.com/mh-anwar/agentsurf';
const site = 'https://agentsurf.mohammadanwar.dev/';
const raw = (p) => `${repo}/tree/main/${p}`;
const NAMES = { agentsurf: 'agentsurf', 'browser-use': 'browser-use', 'playwright-mcp': 'Playwright MCP', 'agent-browser': 'agent-browser', 'lightpanda-mcp': 'Lightpanda MCP', 'chrome-devtools-mcp': 'Chrome DevTools MCP' };
const MODELS = { 'claude-haiku-5-5': 'Claude Haiku 5.5' };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const k = (n) => `${Math.round(n / 1000)}k`;
const k1 = (n) => `${(n / 1000).toFixed(1)}k`;
const m1 = (n) => `${(n / 1e6).toFixed(1)}M`;
const s1 = (n) => n.toFixed(1);
const pv = (p) => (p < 0.001 ? 'p < 0.001' : `p = ${p.toFixed(3)}`);
const x = (a, b) => (a / b).toFixed(1);
const usd = (n) => `$${n.toFixed(4)}`;
const day = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const byTokens = Object.keys(T).sort((a, b) => T[a].tokens - T[b].tokens);
const others = byTokens.filter((t) => t !== 'agentsurf');
const passes = byTokens.map((t) => T[t].passed);

// ---- sentences that must stay true
// Sentences about differences rest on the paired test (bench/public/stats.ts, run by data.mjs), not on medians alone.
const verdict = (measure, v) => others.filter((t) => T[t].against[measure].verdict === v).sort().join();
const clear = (measure) => others.every((t) => T[t].against[measure].verdict === 'worse' && T[t].against[measure].p < 0.001);
const near = (t) => T[t].against.seconds.verdict === 'no difference shown' && Math.abs(T[t].seconds - T.agentsurf.seconds) < 1;
const quick = ['agentsurf', 'playwright-mcp', 'chrome-devtools-mcp', 'lightpanda-mcp'];
const allrecipes = F.tasks.bySite.Allrecipes;
const CLAIMS = {
  'agentsurf read the fewest tokens per task, against every tool with p < 0.001': byTokens[0] === 'agentsurf' && clear('tokens'),
  'agentsurf made the fewest calls per task, against every tool with p < 0.001': others.every((t) => T[t].calls > T.agentsurf.calls) && clear('calls'),
  'accuracy is a tie (every interval contains every pass rate, no paired difference shown)': byTokens.every((t) => passes.every((p) => (100 * p) / T[t].of >= T[t].low && (100 * p) / T[t].of <= T[t].high)) && verdict('passed', 'no difference shown') === [...others].sort().join(),
  'no tool was shown to be faster than agentsurf': verdict('seconds', 'better') === '',
  'agentsurf is about as fast as Playwright MCP and Chrome DevTools MCP (medians within a second, no paired difference shown)': near('playwright-mcp') && near('chrome-devtools-mcp'),
  'agent-browser, browser-use and Lightpanda, and only they, were slower on average': verdict('seconds', 'worse') === 'agent-browser,browser-use,lightpanda-mcp',
  'the medians of agentsurf, Playwright MCP, Chrome DevTools MCP and Lightpanda lie within a second': Math.max(...quick.map((t) => T[t].seconds)) - Math.min(...quick.map((t) => T[t].seconds)) < 1,
  'Playwright MCP has the lowest median time': others.every((t) => T['playwright-mcp'].seconds <= T[t].seconds),
  'the median tool time of agentsurf is higher than that of Playwright MCP, Chrome DevTools MCP and Lightpanda': quick.slice(1).every((t) => T[t].toolSeconds < T.agentsurf.toolSeconds),
  'agentsurf passed no Allrecipes task, Lightpanda all': (allrecipes?.passed.agentsurf ?? 1) === 0 && allrecipes.passed['lightpanda-mcp'] === allrecipes.of,
  'agentsurf cost least per task': others.every((t) => T[t].cost > T.agentsurf.cost),
  'the gap in cost is smaller than the gap in tokens (Playwright MCP)': T['playwright-mcp'].cost / T.agentsurf.cost < T['playwright-mcp'].tokens / T.agentsurf.tokens,
  'agentsurf shows the shortest page view': Object.keys(P).every((t) => t === 'agentsurf' || P[t].tokens > P.agentsurf.tokens),
  'agentsurf has one tool': D.agentsurf.tools === 1,
  'in the demonstration agentsurf read less': DEMO.agentsurf.high < DEMO['playwright-mcp'].low,
  'both demonstration runs gave the same answer': Object.values(demoRun).every((r) => /Poems That Make Grown Women Cry/.test(r.answer) && /14\.19/.test(r.answer) && /\b15\b/.test(r.answer)),
};
const broken = Object.entries(CLAIMS).filter(([, ok]) => !ok).map(([s]) => s);
if (broken.length) {
  console.error(`These sentences are no longer true with the figures in site/data/figures.json. Rewrite them where they appear, then change CLAIMS:\n- ${broken.join('\n- ')}`);
  process.exit(1);
}

// ---- pieces of pages
const table = (head, body, { cls = '', caption = '' } = {}) => `<div class="scroll" tabindex="0" role="region" aria-label="${esc(caption)}"><table class="${cls}"><caption>${caption}</caption><thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${body.map(([us, ...cells]) => `<tr${us ? ' class="us"' : ''}><th scope="row">${cells[0]}</th>${cells.slice(1).map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const bars = (label, ids, value, text) => {
  const most = Math.max(...ids.map(value));
  return `<dl class="bars" aria-label="${esc(label)}">${ids.map((t) => `<dt${t === 'agentsurf' ? ' class="us"' : ''}>${NAMES[t]}</dt><dd${t === 'agentsurf' ? ' class="us"' : ''}><i style="--w:${(value(t) / most).toFixed(4)}"></i>${text(t)}</dd>`).join('')}</dl>`;
};
// the harder tasks: on all sites, on the open ones, on the rest
const H = F.hard, HT = ['agentsurf', 'playwright-mcp', 'chrome-devtools-mcp'], rivals = HT.slice(1);
Object.assign(CLAIMS, {
  'harder tasks: agentsurf passed more than both on all sites, shown': rivals.every((t) => H.all.tools[t].against.passed.verdict === 'worse'),
  'harder tasks: about a third of the tokens of Playwright MCP': Math.abs(H.all.tools.agentsurf.tokens / H.all.tools['playwright-mcp'].tokens - 1 / 3) < 0.04,
  'harder tasks: most of the lead over both is on the sites that are not open': rivals.every((t) => H.closed.tools.agentsurf.passed - H.closed.tools[t].passed > (H.all.tools.agentsurf.passed - H.all.tools[t].passed) / 2),
  'harder tasks: on open sites its lead is not shown': rivals.every((t) => H.open.tools[t].against.passed.verdict === 'no difference shown' && H.open.tools[t].passed < H.open.tools.agentsurf.passed),
  'harder tasks: both others needed more tokens and calls, p < 0.001': rivals.every((t) => ['tokens', 'calls'].every((m) => H.all.tools[t].against[m].verdict === 'worse' && H.all.tools[t].against[m].p < 0.001)),
  'harder tasks: agentsurf costs less per task than both, on the sites that block basic tools it finishes several times as many, and on open sites it reads the least': rivals.every((t) => H.all.tools[t].cost > H.all.tools.agentsurf.cost && H.closed.tools.agentsurf.passed > 3 * H.closed.tools[t].passed && H.open.tools[t].against.tokens.verdict === 'worse'),
  'harder tasks: no difference in time shown': rivals.every((t) => H.all.tools[t].against.seconds.verdict === 'no difference shown'),
});
const share = (t, set) => `${H[set].tools[t].passed}/${H[set].of} (${Math.round((100 * H[set].tools[t].passed) / H[set].of)}%)`;
const hardHead = ['', `Passed, all ${H.all.sites} sites`, `Passed, ${H.open.sites} open sites`, 'Tokens', 'Calls', 'Seconds', 'Cost'];
const hardRow = (t) => { const h = H.all.tools[t]; return [t === 'agentsurf', `${NAMES[t]}${t === 'agentsurf' ? '' : ` ${h.version}`}`, share(t, 'all'), share(t, 'open'), k(h.tokens), h.calls, s1(h.seconds), usd(h.cost)]; };
const taskHead = ['', 'Passed', 'Tokens', 'Calls', 'Seconds', 'Cost'];
const taskRow = (t) => [t === 'agentsurf', `${NAMES[t]}${t === 'agentsurf' ? '' : ` ${T[t].version}`}`, `${T[t].passed}/${T[t].of}`, k(T[t].tokens), T[t].calls, s1(T[t].seconds), usd(T[t].cost)];
const taskCaption = `${F.tasks.of} tasks on ${F.tasks.sites} live sites, ${day(F.tasks.date)}. Tokens, calls, seconds and cost are medians per task.`;
const pageRow = (t) => [t === 'agentsurf', NAMES[t], k1(P[t].tokens), `${k1(D[t === 'agent-browser' ? 'agent-browser-mcp' : t].tokens)} (${D[t === 'agent-browser' ? 'agent-browser-mcp' : t].tools} ${D[t === 'agent-browser' ? 'agent-browser-mcp' : t].tools === 1 ? 'tool' : 'tools'})`];
const pageIds = ['agentsurf', 'playwright-mcp', 'chrome-devtools-mcp', 'agent-browser'].sort((a, b) => P[a].tokens - P[b].tokens);

/** What a call was, as one readable line. */
const callText = (c) => (c.tool === 'web' ? c.input.run : `${c.tool}(${Object.values(c.input).map((v) => String(v).replace(/\s+/g, ' ')).join(', ')})`).trim();
const firstSentence = (s) => s.replace(/\*\*/g, '').split('\n')[0].match(/^.*?[a-z\d)]\.(?=\s|$)/)?.[0] ?? s;
// The recording as a depth chart: a turn is as tall as what the model read in it, so a tool that reads more goes deeper.
const lane = (id) => {
  const r = demoRun[id];
  const turns = r.turnLog.map((t, i) => {
    const said = i === r.turnLog.length - 1 ? `<span class="said">${esc(firstSentence(t.text))}</span>` : '';
    return `<li style="--read:${(t.inputTokens / 1000).toFixed(3)};--lines:${t.calls.length > 1 ? 2 : 3}"><span class="n">reads ${k1(t.inputTokens)}</span>${said}${t.calls.map((c) => `<code>${esc(callText(c))}</code>`).join('')}</li>`;
  }).join('\n');
  return `<div class="lane"><h3>${NAMES[id]}</h3><ol>${turns}</ol><p class="sum"><b>${k(r.totalInputTokens)} tokens</b> ${r.toolCalls} calls, ${s1(r.durationMs / 1000)} s</p></div>`;
};
const deepest = Math.max(...Object.values(demoRun).map((r) => r.totalInputTokens)) / 1000;
const marks = Array.from({ length: Math.floor(deepest / 10) }, (_, i) => `<span style="--at:${(i + 1) * 10}">${(i + 1) * 10}k</span>`).join('');
const demoLog = (id) => demoRun[id].turnLog.map((t, i) => `<div class="log stack"><h3>Turn ${i + 1}: read ${t.inputTokens.toLocaleString('en-US')} tokens, ${t.cachedTokens.toLocaleString('en-US')} of them from the cache</h3>${t.text ? `<p>${esc(t.text.replace(/\*\*/g, '')).replace(/\n+/g, '<br>')}</p>` : ''}${t.calls.map((c) => `<pre class="sample" tabindex="0"><b>${esc(c.tool === 'web' ? c.input.run : `${c.tool} ${JSON.stringify(c.input, null, 1)}`)}</b>\n\n${esc(c.reply)}</pre>`).join('')}</div>`).join('\n');

const versus = (id) => table(['', 'agentsurf', NAMES[id]], [
  ['', 'Tasks passed', `${T.agentsurf.passed}/${T.agentsurf.of}`, `${T[id].passed}/${T[id].of}`],
  ['', 'Tokens read per task', k(T.agentsurf.tokens), k(T[id].tokens)],
  ['', 'Calls per task', T.agentsurf.calls, T[id].calls],
  ['', 'Seconds per task', s1(T.agentsurf.seconds), s1(T[id].seconds)],
  ['', 'Seconds per task, mean', s1(T.agentsurf.secondsMean), s1(T[id].secondsMean)],
  ['', 'of these in the tool, median', s1(T.agentsurf.toolSeconds), s1(T[id].toolSeconds)],
  ['', 'Cost per task', usd(T.agentsurf.cost), usd(T[id].cost)],
  ...(P[id] ? [['', 'Tokens for one page view', k1(P.agentsurf.tokens), k1(P[id].tokens)]] : []),
], { caption: `${taskCaption} ${NAMES[id]} ${T[id].version}.` });

// ---- names usable in every template
// Keep the CLI trial and the MCP arguments identical everywhere a visitor can start.
const install = read('docs/INSTALL.md');
function installLink(pattern) {
  const link = install.match(pattern)?.[0];
  if (!link) throw new Error(`Missing install link in docs/INSTALL.md: ${pattern}`);
  return esc(link);
}
const V = {
  'trial.cli': `npx -y agentsurf run "${trial}"`,
  'trial.mcp': JSON.stringify({ run: trial }),
  // Copy complete, tested links only. The manual also mentions the bare cursor:// scheme in prose.
  'install.cursor': installLink(/^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?\S+$/m),
  'install.vscode': installLink(/https:\/\/vscode\.dev\/redirect\?url=[^)]+/),
  repo, site, version: F.version,
  model: MODELS[F.tasks.model] ?? F.tasks.model,
  'tasks.of': F.tasks.of, 'tasks.sites': F.tasks.sites, 'tasks.date': day(F.tasks.date), 'tasks.raw': raw(F.tasks.source), 'tasks.nobody': F.tasks.nobody,
  'tasks.lowest': Math.min(...passes), 'tasks.highest': Math.max(...passes),
  'pages.of': F.pages.of, 'pages.date': day(F.pages.date), 'pages.raw': raw(F.pages.source),
  'pages.compact': k1(P['agent-browser-i'].tokens),
  'demo.date': day(F.demo.date), 'demo.raw': raw(F.demo.source), 'demo.task': F.demo.task, 'demo.repeats': F.demo.repeats, 'demo.model': MODELS[F.demo.model] ?? F.demo.model,
  'demo.ratio': x(DEMO['playwright-mcp'].tokens, DEMO.agentsurf.tokens),
  'demo.answer': 'Poems That Make Grown Women Cry, £14.19, 15 in stock',
  'demo.pwVersion': F.demo.versions['@playwright/mcp'],
  'table.tasks': table(taskHead, byTokens.map(taskRow), { cls: 'wide', caption: taskCaption }),
  'table.time': table(['', 'Median', 'Mean', 'In the tool', 'Against agentsurf'], [...byTokens].sort((a, b) => T[a].secondsMean - T[b].secondsMean).map((t) => [t === 'agentsurf', NAMES[t], s1(T[t].seconds), s1(T[t].secondsMean), s1(T[t].toolSeconds), t === 'agentsurf' ? '' : `${T[t].against.seconds.verdict === 'worse' ? 'slower' : T[t].against.seconds.verdict === 'better' ? 'faster' : 'no difference shown'}, ${pv(T[t].against.seconds.p)}`]), { cls: 'wide', caption: 'Seconds per task. “In the tool” is the median time spent waiting for the tool; the rest is the model. The last column compares the means task by task.' }),
  'hard.of': H.all.of, 'hard.sites': H.all.sites, 'hard.date': day(H.date), 'hard.raw': raw(H.source), 'hard.open.sites': H.open.sites, 'hard.open.of': H.open.of, 'hard.closed.sites': H.closed.sites, 'hard.closed.of': H.closed.of, 'hard.commit': H.all.tools.agentsurf.version,
  ...Object.fromEntries(HT.flatMap((t) => [[`hard.${t}.passed`, H.all.tools[t].passed], [`hard.${t}.share`, `${Math.round((100 * H.all.tools[t].passed) / H.all.of)}%`], [`hard.${t}.open`, H.open.tools[t].passed], [`hard.${t}.closed`, H.closed.tools[t].passed], [`hard.${t}.cost`, usd(H.all.tools[t].cost)], [`hard.${t}.tokens`, k(H.all.tools[t].tokens)], ...(t === 'agentsurf' ? [] : [[`hard.${t}.more`, `${Math.round(100 * (H.all.tools.agentsurf.passed / H.all.tools[t].passed - 1))}%`], [`hard.${t}.p`, pv(H.all.tools[t].against.passed.p)], [`hard.${t}.open.p`, pv(H.open.tools[t].against.passed.p)]])])),
  'table.hard': table(hardHead, HT.map(hardRow), { cls: 'wide', caption: `${H.all.of} tasks on ${H.all.sites} live sites, ${day(H.date)}. Tokens, calls, seconds and cost are medians per task over all sites.` }),
  'agentsurf.commit': T.agentsurf.version, 'allrecipes.of': allrecipes.of,
  'table.pages': table(['', 'Tokens, one page view', 'Tool definitions, sent every turn'], pageIds.map(pageRow), { caption: `Median of ${F.pages.of} live pages, ${day(F.pages.date)}, one tokenizer for all.` }),
  'bars.tokens': bars('Median tokens read per task', byTokens, (t) => T[t].tokens, (t) => k(T[t].tokens)),
  'bars.passed': bars(`Tasks passed of ${F.tasks.of}`, byTokens, (t) => T[t].passed, (t) => T[t].passed),
  'bars.seconds': bars('Median seconds per task', byTokens, (t) => T[t].seconds, (t) => s1(T[t].seconds)),
  'bars.hard.passed': bars(`Tasks passed of ${H.all.of}`, HT, (t) => H.all.tools[t].passed, (t) => H.all.tools[t].passed),
  'bars.hard.tokens': bars('Median tokens read per task', HT, (t) => H.all.tools[t].tokens, (t) => k(H.all.tools[t].tokens)),
  'lane.agentsurf': lane('agentsurf'), 'lane.playwright': lane('playwright-mcp'), 'depth.marks': marks,
  'log.agentsurf': demoLog('agentsurf'), 'log.playwright': demoLog('playwright-mcp'),
  'sample.call': esc(demoRun.agentsurf.turnLog[0].calls[0].input.run),
  'sample.reply': esc(demoRun.agentsurf.turnLog[0].calls[0].reply.split('\n').slice(0, 10).join('\n')),
  mcp: `{
  "mcpServers": {
    "agentsurf": { "command": "npx", "args": ["-y", "agentsurf", "mcp"] }
  }
}`,
};
for (const [id, t] of Object.entries(T)) {
  V[`${id}.tokens`] = k(t.tokens); V[`${id}.all`] = m1(t.tokensAll); V[`${id}.calls`] = t.calls; V[`${id}.seconds`] = s1(t.seconds); V[`${id}.mean`] = s1(t.secondsMean); V[`${id}.tool`] = s1(t.toolSeconds);
  if (t.against) for (const [m, a] of Object.entries(t.against)) { V[`${id}.${m}.p`] = pv(a.p); V[`${id}.${m}.change`] = `${a.change > 0 ? '+' : ''}${a.change}%`; }
  V[`${id}.cost`] = usd(t.cost); V[`${id}.passed`] = t.passed; V[`${id}.version`] = t.version; V[`${id}.ratio`] = x(t.tokens, T.agentsurf.tokens);
  V[`${id}.costRatio`] = x(t.cost, T.agentsurf.cost); V[`${id}.interval`] = `${t.low}-${t.high}%`;
  V[`${id}.beaten`] = F.tasks.beatenOn[id] ?? 0;
  if (id !== 'agentsurf') V[`versus.${id}`] = versus(id);
}
for (const [id, t] of Object.entries(P)) V[`${id}.page`] = k1(t.tokens);
for (const [id, t] of Object.entries(D)) { V[`${id}.defs`] = k1(t.tokens); V[`${id}.tools`] = t.tools; }
for (const [id, t] of Object.entries(DEMO)) { V[`demo.${id}.tokens`] = k(t.tokens); V[`demo.${id}.calls`] = t.calls; V[`demo.${id}.turns`] = t.turns; V[`demo.${id}.seconds`] = s1(t.seconds); V[`demo.${id}.low`] = k(t.low); V[`demo.${id}.high`] = k(t.high); V[`demo.${id}.cost`] = usd(t.cost); V[`demo.${id}.first`] = k1(demoRun[id].turnLog[0].inputTokens); V[`demo.${id}.median`] = s1(t.medianSeconds); }

const fill = (text, where, extra = {}) => text.replace(/\{\{([\w.-]+)\}\}/g, (_, name) => {
  const v = extra[name] ?? V[name];
  if (v === undefined) throw new Error(`${where}: {{${name}}} is not defined in site/build.mjs`);
  return String(v);
});

// ---- README.md: the blocks between <!-- figures:name --> and <!-- /figures -->
// npm rewrites the src of a README's pictures to GitHub but not srcset: a relative one is a broken picture there in dark mode
const DARK = 'https://raw.githubusercontent.com/mh-anwar/agentsurf/HEAD/assets/';
const mdRow = (cells) => `| ${cells.join(' | ')} |`;
const README = {
  lead: fill(`<picture>
  <source media="(prefers-color-scheme: dark)" srcset="${DARK}headline-dark.svg">
  <img src="assets/headline-light.svg" width="860" alt="Two bar charts, {{hard.of}} tasks on {{hard.sites}} live websites. Tasks passed: agentsurf {{hard.agentsurf.passed}}, Playwright MCP {{hard.playwright-mcp.passed}}, Chrome DevTools MCP {{hard.chrome-devtools-mcp.passed}}. Tokens read per task: {{hard.agentsurf.tokens}}, {{hard.playwright-mcp.tokens}} and {{hard.chrome-devtools-mcp.tokens}}.">
</picture>

In our WebBench run, agents using agentsurf **finished {{hard.playwright-mcp.more}} more tasks than with Playwright MCP** and read about a third as many input tokens per task at the median. On sites open to all three tools, pass rates were too close to call.`, 'README lead'),
  why: fill(`- **Several steps share one call.** The model can ask for the price without reading each intermediate page:

  \`\`\`js
  open('shop.example'); click('Pricing'); find('per month')
  \`\`\`

- **It gets into more sites.** On the {{hard.closed.sites}} sites in our test that block basic tools, agents finished {{hard.agentsurf.closed}} tasks with agentsurf, {{hard.chrome-devtools-mcp.closed}} with Chrome DevTools MCP and {{hard.playwright-mcp.closed}} with Playwright MCP.
- **Model cost in this run.** {{hard.agentsurf.cost}} per task, against {{hard.playwright-mcp.cost}} with Playwright MCP and {{hard.chrome-devtools-mcp.cost}} with Chrome DevTools MCP.
- **Check the result.** Use \`expect()\` to check the page after a click or form submission.
- **It's light.** Static pages use plain HTTP. Pages built by JavaScript run on agentsurf's own page engine, which is part of the package. Chrome starts for screenshots and layout checks.`, 'README why'),
  demo: fill(`Both got it right. **agentsurf read {{demo.agentsurf.tokens}} tokens, Playwright MCP {{demo.playwright-mcp.tokens}}.** Each is the median of {{demo.repeats}} runs, and [every call is recorded](${F.demo.source}).`, 'README demo'),
  numbers: [
    fill('**{{hard.of}} real tasks on {{hard.sites}} live websites:**', 'README hard'), '',
    mdRow(['', 'Tasks finished', 'Tokens per task', 'Calls per task', 'Cost per task']), '|:--|--:|--:|--:|--:|',
    ...HT.map((t) => { const h = H.all.tools[t]; return [t === 'agentsurf', NAMES[t], h.passed, k(h.tokens), h.calls, usd(h.cost)]; }).map(([us, ...c]) => mdRow(us ? c.map((v) => `**${v}**`) : c)), '',
    fill('On sites that let every tool in, finish rates were too close to call, and agentsurf still read the least.', 'README hard'), '',
    fill('**Six tools on {{tasks.of}} easier tasks:** they all finished about the same number, and agentsurf did it with the fewest tokens, the fewest calls and the lowest cost.', 'README numbers'), '',
    mdRow(['', 'Tasks finished', 'Tokens per task', 'Calls per task', 'Cost per task']), '|:--|--:|--:|--:|--:|',
    ...byTokens.map((t) => { const h = T[t]; return [t === 'agentsurf', NAMES[t], `${h.passed}`, k(h.tokens), h.calls, usd(h.cost)]; }).map(([us, ...c]) => mdRow(us ? c.map((v) => `**${v}**`) : c)), '',
    `<picture>
  <source media="(prefers-color-scheme: dark)" srcset="${DARK}benchmark-dark.svg">
  <img src="assets/benchmark-light.svg" width="860" alt="Two bar charts for six tools: tasks passed, which is about the same for all, and tokens read per task, where agentsurf is lowest.">
</picture>`, '',
    fill(`We ran both tests in December 2026 with {{model}}; tokens, calls and cost are medians. [All figures and how we tested]({{site}}numbers/) · [raw results](${H.source}/README.md)`, 'README numbers'),
  ].join('\n'),
};
const wanted = new Map();
wanted.set('README.md', read('README.md').replace(/(<!-- figures:(\w+) -->\n)[\s\S]*?(\n<!-- \/figures -->)/g, (_, open, name, close) => {
  if (!README[name]) throw new Error(`README.md: no figures block called ${name}`);
  return open + README[name] + close;
}));

// ---- assets/demo-{light,dark}.svg: the demonstration for the README, same data and scale as the site
const demoSvg = (c) => {
  const W = 860, COL = 415, K = 7.2, TOP = 66;
  const sea = ['#3b6ea6', '#32609a', '#2a528e', '#24447f', '#20376c', '#1d2a57'];
  const cutTo = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
  const column = (id, x0) => {
    const r = demoRun[id];
    let y = TOP;
    const blocks = r.turnLog.map((t, i) => {
      const h = (t.inputTokens / 1000) * K, last = i === r.turnLog.length - 1;
      const line = last ? `“${firstSentence(t.text).match(/"(.+?)"/)?.[1] ?? 'answer'}”, ${V['demo.answer'].split(', ')[1]}` : t.calls.map(callText).join('; ');
      const g = `<rect x="${x0}" y="${y.toFixed(1)}" width="${COL}" height="${(h - 1.5).toFixed(1)}" fill="${sea[Math.min(i, 5)]}"/><text x="${x0 + 10}" y="${(y + 15).toFixed(1)}" font-size="11.5" fill="#fff">read ${k1(t.inputTokens)}</text><text x="${x0 + 10}" y="${(y + 30).toFixed(1)}" font-size="${last ? 12.5 : 11.5}" fill="#fff"${last ? ' font-weight="600"' : ` font-family="ui-monospace,Menlo,Consolas,monospace"`}>${esc(cutTo(line, 56))}</text>`;
      y += h;
      return g;
    }).join('\n');
    return { y, svg: `<text x="${x0}" y="20" font-size="15" font-weight="600" fill="${c.ink}">${NAMES[id]}: ${k(r.totalInputTokens)} tokens</text><text x="${x0}" y="42" font-size="13" fill="${c.soft}">${r.toolCalls} calls in ${r.turnLog.length} turns, ${s1(r.durationMs / 1000)} s</text>\n${blocks}` };
  };
  const a = column('agentsurf', 0), b = column('playwright-mcp', W - COL), H = Math.ceil(Math.max(a.y, b.y));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="system-ui,-apple-system,'Segoe UI',sans-serif" role="img" aria-label="agentsurf read ${k(DEMO.agentsurf.tokens)} tokens, Playwright MCP ${k(DEMO['playwright-mcp'].tokens)}, for the same answer">\n${a.svg}\n${b.svg}\n</svg>\n`;
};
wanted.set('assets/demo-light.svg', demoSvg({ ink: '#1b1a38', soft: '#4b5170' }));
wanted.set('assets/demo-dark.svg', demoSvg({ ink: '#eceff4', soft: '#b3b9d1' }));

// ---- texts kept outside the repo
if (process.argv.includes('--fill')) {
  const dir = process.argv[process.argv.indexOf('--fill') + 1];
  if (!dir) { console.error('--fill needs a folder'); process.exit(1); }
  const files = readdirSync(join(dir, 'src'));
  for (const f of files) writeFileSync(join(dir, f), fill(readFileSync(join(dir, 'src', f), 'utf8'), f));
  console.log(`filled ${files.join(', ')} in ${dir}`);
  process.exit(0);
}

// ---- every install command and link on the site is one that docs/INSTALL.md lists as checked
const unesc = (t) => t.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const installPage = fill(read('site/src/pages/install.html'), 'install.html');
for (const [, command] of installPage.matchAll(/<code class="checked">([^<]+)<\/code>/g)) {
  if (!install.includes(unesc(command))) throw new Error(`install.html: not in docs/INSTALL.md: ${command}`);
}
for (const client of ['cursor', 'vscode']) {
  if (!installPage.includes(`href="${V['install.' + client]}"`)) throw new Error(`install.html: missing or incomplete ${client} install link`);
}

const stale = [...wanted].filter(([p, text]) => !existsSync(join(REPO, p)) || read(p) !== text);
if (check) {
  if (stale.length) { console.error(`Out of date, run node site/build.mjs: ${stale.map(([p]) => p).join(', ')}`); process.exit(1); }
  console.log(`${wanted.size} files match site/data/figures.json; ${Object.keys(CLAIMS).length} claims hold.`);
  process.exit(0);
}
for (const [p, text] of stale) writeFileSync(join(REPO, p), text);

// ---- the site
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
cpSync(join(HERE, 'assets'), join(OUT, 'assets'), { recursive: true });
const layout = readFileSync(join(HERE, 'src/layout.html'), 'utf8');
const pages = [];
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : join(dir, e.name)));
for (const file of walk(join(HERE, 'src/pages'))) {
  const name = relative(join(HERE, 'src/pages'), file);
  const [head, ...body] = readFileSync(file, 'utf8').split('\n---\n');
  const meta = Object.fromEntries(head.split('\n').map((l) => [l.slice(0, l.indexOf(':')), fill(l.slice(l.indexOf(':') + 1).trim(), name)]));
  // install.html -> install/index.html; index.html and 404.html stay where they are
  const flat = name === '404.html' || name.endsWith('index.html');
  const out = flat ? name : name.replace(/\.html$/, '/index.html');
  const path = name === '404.html' ? '404.html' : out.replace(/index\.html$/, '');
  // GitHub Pages serves 404.html at any depth, so its links must be absolute
  const root = name === '404.html' ? site : '../'.repeat(path.split('/').length - 1) || './';
  const thing = { '@type': 'SoftwareApplication', name: 'agentsurf', description: 'A browser for AI agents: one MCP tool that runs several browser steps per call.', applicationCategory: 'DeveloperApplication', operatingSystem: 'Linux, macOS, Windows', softwareVersion: F.version, url: site, downloadUrl: 'https://www.npmjs.com/package/agentsurf', license: 'https://opensource.org/license/mit', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' } };
  const jsonld = path === '' ? { '@context': 'https://schema.org', ...thing, sameAs: [repo, 'https://www.npmjs.com/package/agentsurf'] } : { '@context': 'https://schema.org', '@type': 'WebPage', name: meta.title, description: meta.description, url: site + path, isPartOf: { '@type': 'WebSite', name: 'agentsurf', url: site }, about: thing };
  const extra = { root, path, title: esc(meta.title), description: esc(meta.description), jsonld: JSON.stringify(jsonld).replace(/</g, '\\u003c') };
  let html = fill(layout, 'layout.html', { ...extra, content: fill(body.join('\n---\n'), name, extra) });
  // mark the page you are on in the menu
  const top = path.split('/')[0];
  if (top) html = html.replace(`<li><a href="${root}${top}/">`, `<li><a href="${root}${top}/" aria-current="${path === `${top}/` ? 'page' : 'true'}">`);
  mkdirSync(dirname(join(OUT, out)), { recursive: true });
  writeFileSync(join(OUT, out), html);
  if (name !== '404.html') pages.push(path);
}
for (const f of ['llms.txt', 'install.md']) writeFileSync(join(OUT, f), fill(readFileSync(join(HERE, 'src', f), 'utf8'), f));
// Match PulseMCP's catalog format for installable servers. The npm manifest
// describes a local stdio process, so there is no hosted MCP endpoint.
const server = JSON.parse(read('server.json'));
const catalog = {
  specVersion: '1.0',
  host: { identifier: new URL(site).origin, displayName: server.title, documentationUrl: site + 'install/' },
  entries: [{ identifier: site + 'ai-catalog.json#agentsurf', type: 'application/mcp-server+json', data: server }],
};
writeFileSync(join(OUT, 'ai-catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
writeFileSync(join(OUT, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${site}sitemap.xml\n`);
writeFileSync(join(OUT, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.sort().map((p) => `<url><loc>${site}${p}</loc></url>`).join('\n')}\n</urlset>\n`);
writeFileSync(join(OUT, '.nojekyll'), '');
console.log(`${pages.length} pages in site/_site; updated ${stale.map(([p]) => p).join(', ') || 'no other files'}; ${Object.keys(CLAIMS).length} claims hold.`);
