// Every figure on the site and in the README comes from site/data/figures.json, which this writes.
//
//   node site/data.mjs        read the raw results named in site/data/sources.json, write figures.json
//   node site/build.mjs       then rebuild the site, and the README's figures
//
// After a new benchmark run: point sources.json at the new report directory and run both.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { paired } from '../bench/public/stats.ts';
import { openSites } from '../bench/public/webbench.ts';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const json = (p) => JSON.parse(readFileSync(join(REPO, p), 'utf8'));
const jsonl = (p) => readFileSync(join(REPO, p), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
/** 95% Wilson interval, in percent */
const wilson = (k, n) => {
  const z = 1.96, p = k / n, d = 1 + (z * z) / n, c = p + (z * z) / (2 * n), w = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [(c - w) / d, (c + w) / d].map((x) => Math.round(x * 100));
};

const sources = json('site/data/sources.json');
const PACKAGE = { 'playwright-mcp': '@playwright/mcp', 'chrome-devtools-mcp': 'chrome-devtools-mcp', 'agent-browser': 'agent-browser', 'browser-use': 'browser-use', 'lightpanda-mcp': 'lightpanda' };

// ---- whole tasks on live websites
const manifest = json(`${sources.tasks}/manifest.json`);
const rows = jsonl(`${sources.tasks}/results.jsonl`).filter((r) => r.judge && !r.judge.error);
const tools = {};
for (const id of new Set(rows.map((r) => r.tool))) {
  const mine = rows.filter((r) => r.tool === id);
  const passed = mine.filter((r) => r.judge.verdict === 'SUCCESS').length;
  const [low, high] = wilson(passed, mine.length);
  tools[id] = {
    version: id === 'agentsurf' ? sources.agentsurfCommit : manifest.run.versions[PACKAGE[id]],
    passed, of: mine.length, low, high,
    tokens: median(mine.map((r) => r.totalInputTokens)),
    tokensAll: sum(mine.map((r) => r.totalInputTokens)),
    calls: median(mine.map((r) => r.toolCalls)),
    seconds: median(mine.map((r) => r.durationMs)) / 1000,
    secondsMean: sum(mine.map((r) => r.durationMs)) / mine.length / 1000,
    toolSeconds: median(mine.map((r) => r.toolMs)) / 1000,
    cost: median(mine.map((r) => r.costUsd)),
  };
}
// each tool against agentsurf, task by task: mean difference in percent (points for pass), p, and the verdict of bench/public/stats.ts
const KEY = { pass: 'passed', 'input tokens': 'tokens', calls: 'calls', 'total seconds': 'seconds', 'tool seconds': 'toolSeconds' };
for (const id of Object.keys(tools)) {
  if (id === 'agentsurf') continue;
  tools[id].against = Object.fromEntries(paired(rows, 'agentsurf', id).map((m) => [KEY[m.name], { change: Math.round(m.name === 'pass' ? 100 * m.diff : (100 * m.diff) / m.baseMean), p: Number(m.p.toFixed(4)), verdict: m.verdict }]));
}
// passes per site, for the sentences about a site that lets some tools in and not others
const sites = {};
for (const r of rows) {
  const s = (sites[r.site] ??= { of: new Set(), passed: {} });
  s.of.add(r.task);
  s.passed[r.tool] = (s.passed[r.tool] ?? 0) + (r.judge.verdict === 'SUCCESS' ? 1 : 0);
}
for (const s of Object.values(sites)) s.of = s.of.size;
const beatenOn = {}; // tasks where a tool read fewer tokens than agentsurf
const ours = new Map(rows.filter((r) => r.tool === 'agentsurf').map((r) => [`${r.task}/${r.repeat}`, r.totalInputTokens]));
for (const r of rows) if (r.tool !== 'agentsurf' && r.totalInputTokens < ours.get(`${r.task}/${r.repeat}`)) beatenOn[r.tool] = (beatenOn[r.tool] ?? 0) + 1;
const ids = [...new Set(rows.map((r) => r.task))];
const tasks = {
  source: sources.tasks, date: manifest.run.at.slice(0, 10), model: rows[0].model, of: ids.length, sites: new Set(rows.map((r) => r.site)).size,
  repeats: manifest.run.repeats, nobody: ids.filter((t) => !rows.some((r) => r.task === t && r.judge.verdict === 'SUCCESS')).length, beatenOn, bySite: sites, tools,
};

// ---- the harder tasks: on all sites, and on those that let everybody in (its plan names these two results)
const hardRows = jsonl(`${sources.hard}/results.jsonl`);
const hardRun = json(`${sources.hard}/manifest.json`).run;
const { open } = openSites([...new Set(hardRows.map((r) => r.site))]);
const part = (set) => {
  const out = { of: new Set(set.map((r) => r.task)).size, sites: new Set(set.map((r) => r.site)).size, tools: {} };
  for (const id of hardRun.tools) {
    const mine = set.filter((r) => r.tool === id);
    const passed = mine.filter((r) => r.judge.verdict === 'SUCCESS').length;
    const [low, high] = wilson(passed, mine.length);
    const med = (f) => median(mine.map(f));
    out.tools[id] = { version: id === 'agentsurf' ? sources.hardCommit : hardRun.versions[PACKAGE[id]], passed, of: mine.length, low, high, tokens: med((r) => r.totalInputTokens), calls: med((r) => r.toolCalls), seconds: med((r) => r.durationMs) / 1000, cost: med((r) => r.costUsd) };
    if (id !== 'agentsurf') out.tools[id].against = Object.fromEntries(paired(set, 'agentsurf', id, undefined, 'site').map((m) => [KEY[m.name], { change: Math.round(m.name === 'pass' ? 100 * m.diff : (100 * m.diff) / m.baseMean), p: Number(m.p.toFixed(4)), verdict: m.verdict }]));
  }
  return out;
};
const hard = { source: sources.hard, date: hardRun.at.slice(0, 10), model: hardRows[0].model, all: part(hardRows), open: part(hardRows.filter((r) => open.has(r.site))), closed: part(hardRows.filter((r) => !open.has(r.site))) };

// ---- one page view, and the tool definitions sent with every turn
const snaps = json(`${sources.pages}/snapshots.json`);
const schemas = json(`${sources.pages}/tool-schemas.json`);
const pageTools = {};
for (const mode of snaps.modes.map((m) => m.id)) {
  const ok = snaps.captures.filter((c) => c.mode === mode && c.ok);
  pageTools[mode] = { tokens: median(ok.map((c) => c.tokens)), pages: ok.length };
}
const definitions = Object.fromEntries(schemas.entries.filter((e) => e.kind === 'mcp' && !e.error).map((e) => [e.id, { tokens: e.tokens, tools: e.toolCount }]));
const pages = { source: sources.pages, date: snaps.started.slice(0, 10), of: new Set(snaps.captures.map((c) => c.url)).size, tokenizer: snaps.tokenizer, versions: snaps.versions, tools: pageTools, definitions };

// ---- the demonstration
const demoManifest = json(`${sources.demo}/manifest.json`);
const demoRows = jsonl(`${sources.demo}/runs.jsonl`);
const demo = { source: sources.demo, date: demoManifest.at, task: demoManifest.task, model: demoManifest.model, repeats: demoManifest.repeats, versions: demoManifest.versions, tools: {} };
for (const id of new Set(demoRows.map((r) => r.tool))) {
  const mine = demoRows.filter((r) => r.tool === id);
  const shown = json(`${sources.demo}/${id}.json`);
  demo.tools[id] = {
    run: shown.repeat, tokens: shown.totalInputTokens, calls: shown.toolCalls, turns: shown.turnLog.length, seconds: shown.durationMs / 1000, cost: shown.costUsd,
    low: Math.min(...mine.map((r) => r.totalInputTokens)), high: Math.max(...mine.map((r) => r.totalInputTokens)), medianSeconds: median(mine.map((r) => r.durationMs)) / 1000,
  };
}

const version = json('package.json').version;
writeFileSync(join(REPO, 'site/data/figures.json'), JSON.stringify({ version, tasks, hard, pages, demo }, null, 2) + '\n');
console.log(`figures.json: ${tasks.of} tasks (${tasks.date}), ${hard.all.of} harder ones (${hard.date}), ${pages.of} pages (${pages.date}), demo of ${demo.date}`);
