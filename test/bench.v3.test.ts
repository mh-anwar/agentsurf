// The third public sample: how it was drawn, its judge, and the question where a tool ended up. No model, no network.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ASK, readFinalPage } from '../bench/baselines/final-page.ts';
import { missingTool } from '../bench/baselines/run-agent.ts';
import { blind, judgePrompt, type JudgeInput } from '../bench/public/judge.ts';
import { loadSample, sampleTasks } from '../bench/public/sample.ts';
import { differences, parts, SECONDS, simulatedPower, tasksNeeded, varianceWith } from '../bench/public/power.ts';
import { METRICS, paired } from '../bench/public/stats.ts';
import { summarize, type Row } from '../bench/public/summary.ts';
import { agreement } from '../bench/public/agreement.ts';
import { siteGroup } from '../bench/public/shards.ts';
import { appendLines, infraReason, readJsonl } from '../bench/public/store.ts';
import { allSealed, draw, eligible, filterResult, openSites, parseCsv, SAMPLE_V3_ALL_PATH, SAMPLE_V3_PATH, siteCode, siteDrops, splitSites, webBenchTasks, type Look, type SampleV3, type WebBenchTask } from '../bench/public/webbench.ts';

const data = (name: string) => new URL(`../bench/public/data/${name}`, import.meta.url).pathname;

describe('drawing', () => {
  test('quoted cells keep their commas, quotes and line breaks', () => {
    assert.deepEqual(parseCsv('a,b\r\n1,"x, ""y""\nz"\n2,w'), [['a', 'b'], ['1', 'x, "y"\nz'], ['2', 'w']]);
  });

  test('a drop in either pass counts, and a task needs both passes to stay', () => {
    const r = filterResult([{ id: 'a', pass: 1, code: 'keep' }, { id: 'a', pass: 2, code: 'keep' }, { id: 'b', pass: 1, code: 'keep' }, { id: 'b', pass: 2, code: 'easy' }, { id: 'c', pass: 1, code: 'keep' }, { id: 'd', pass: 1, code: 'account' }]);
    assert.deepEqual([[...r.drops], [...r.kept]], [[['b', 'easy'], ['d', 'account']], ['a']]);
  });

  test('a site goes only when both looks are refused, twice', () => {
    const ok: Look = { status: 200, chars: 5000, challenge: false, landed: 'shop.com' };
    const wall: Look = { status: 403, chars: 300, challenge: true, landed: 'shop.com' };
    const none: Look = { status: 0, chars: 0, challenge: false };
    assert.equal(siteCode('shop.com', ok, ok), undefined);
    assert.equal(siteCode('shop.com', wall, ok), undefined);
    assert.equal(siteCode('shop.com', ok, wall), undefined);
    assert.equal(siteCode('shop.com', wall, wall), 'refused');
    assert.equal(siteCode('shop.com', none, wall), 'refused');
    assert.equal(siteCode('shop.com', none, none), 'dead');
    assert.equal(siteCode('shop.com', { ...ok, landed: 'other.net' }, { ...ok, landed: 'other.net' }), 'dead');
    assert.equal(siteCode('shop.com', { ...ok, landed: 'shop.ca' }, { ...ok, landed: 'shop.ca' }), undefined);
    assert.equal(siteCode('espn.com', ok, ok), 'known');
    const looks = [{ site: 'a.com', round: 1, code: 'refused' }, { site: 'a.com', round: 2, code: 'stays' }, { site: 'b.com', round: 1, code: 'refused' }, { site: 'b.com', round: 2, code: 'refused' }, { site: 'c.com', round: 1, code: 'refused' }];
    assert.deepEqual([...siteDrops(looks, ['a.com', 'b.com', 'c.com', 'espn.com'])], [['b.com', 'refused'], ['espn.com', 'known']]);
  });

  test('a site is in one part only, and gives a second task only when a part is short', () => {
    const tasks: WebBenchTask[] = Array.from({ length: 28 }, (_, i) => ({ id: `WB-${i}`, site: `s${i % 14}.com`, web: `https://s${i % 14}.com`, category: 'READ', ques: 'q' }));
    const one = draw(tasks, new Map(), new Map(), { dev: 4, sealed: 6 });
    assert.equal(new Set(one.tasks.map((t) => t.site)).size, 10);
    const more = draw(tasks, new Map([['WB-0', 'easy']]), new Map(), { dev: 9, sealed: 11 });
    const part = splitSites(tasks.map((t) => t.site)).part;
    assert.ok(more.tasks.every((t) => part.get(t.site) === t.split && t.id !== 'WB-0'));
    assert.deepEqual(draw([...tasks].reverse(), new Map(), new Map(), { dev: 4, sealed: 6 }).tasks, one.tasks);
  });

  // ids only in every assertion: a failure must not print a sealed task
  test('the frozen sample is what the rules draw: 60 and 80 tasks, no site in both, none of WebVoyager\'s', () => {
    const v3 = JSON.parse(readFileSync(SAMPLE_V3_PATH, 'utf8')) as SampleV3;
    const tasks = webBenchTasks();
    const { drops } = filterResult(readJsonl<{ id: string; pass: number; code: string }>(data('webbench-filter.jsonl')).rows);
    const sites = siteDrops(readJsonl<{ site: string; round: number; code: string }>(data('webbench-sites.jsonl')).rows, tasks.map((t) => t.site));
    assert.deepEqual(draw(tasks, drops, sites, { dev: 60, sealed: 80 }).tasks.map((t) => t.id), v3.tasks.map((t) => t.id));
    const of = (split: string) => v3.tasks.filter((t) => t.split === split);
    assert.deepEqual([of('dev').length, of('sealed').length], [60, 80]);
    const sealed = new Set(of('sealed').map((t) => t.site));
    assert.deepEqual(of('dev').filter((t) => sealed.has(t.site)).map((t) => t.id), []);
    const old = new Set([...loadSample(1).tasks, ...loadSample(2).tasks].map((t) => siteGroup(t.web)));
    assert.deepEqual(v3.tasks.filter((t) => old.has(t.site)).map((t) => t.id), []);
    assert.ok(v3.tasks.every((t) => !('ques' in t)), 'the sample file holds no task text');
    assert.equal(sampleTasks(3).length, 140);
  });
});

describe('the extended sealed set', () => {
  // ids only in every assertion
  test('all 232 eligible tasks, the frozen 80 first and unchanged, no text, no dev site', () => {
    const all = JSON.parse(readFileSync(SAMPLE_V3_ALL_PATH, 'utf8')) as Pick<SampleV3, 'tasks'>;
    const v3 = JSON.parse(readFileSync(SAMPLE_V3_PATH, 'utf8')) as SampleV3;
    const { tasks, drops, sites } = eligible();
    assert.deepEqual(allSealed(tasks, drops, sites).map((t) => t.id), all.tasks.map((t) => t.id));
    assert.equal(new Set(all.tasks.map((t) => t.id)).size, 232);
    assert.deepEqual(all.tasks.slice(0, 80).map((t) => t.id), v3.tasks.filter((t) => t.split === 'sealed').map((t) => t.id));
    const dev = new Set(v3.tasks.filter((t) => t.split === 'dev').map((t) => t.site));
    assert.deepEqual(all.tasks.filter((t) => t.split !== 'sealed' || dev.has(t.site) || 'ques' in t).map((t) => t.id), []);
    assert.equal(sampleTasks('3-all').length, 232);
  });

  test('by site, ten tasks of one site are one piece of evidence', () => {
    const rows = (site: (i: number) => string) => Array.from({ length: 20 }, (_, i) => ['a', 'b'].map((tool) => ({ tool, task: `t${i}`, site: site(i), repeat: 1, totalInputTokens: 1, toolCalls: 1, durationMs: 1, costUsd: 0, permissionDenials: 0, judge: { verdict: tool === 'a' || i >= 10 ? 'SUCCESS' : 'FAIL' } }) as unknown as Row)).flat();
    const pass = (r: Row[], by: 'task' | 'site') => paired(r, 'a', 'b', METRICS.slice(0, 1), by)[0]!;
    const one = rows((i) => (i < 10 ? 'same' : `s${i}`));
    assert.equal(pass(one, 'task').verdict, 'worse');
    assert.equal(pass(one, 'site').verdict, 'no difference shown');
    assert.equal(pass(one, 'site').diff, -0.5);
    assert.equal(pass(rows((i) => `s${i}`), 'site').verdict, 'worse');
    const md = summarize(one, ['a', 'b'], { model: 'haiku', split: 'sealed-v3-all', repeats: 1 }, { bySite: { open: new Set(['s10', 's11']) } });
    assert.match(md, /\| All sites \| 20 \| 11 \|[^\n]*-50 pts[^\n]*no difference shown/);
    assert.match(md, /\| Open sites \| 2 \| 2 \|/);
  });
});

describe('power', () => {
  const rows = (diffs: number[][]): Row[] => diffs.flatMap((ds, i) => ds.flatMap((d, r) => [0, d].map((x, k) => ({ tool: 'ab'[k], task: `t${i}`, repeat: r + 1, durationMs: (100 + x) * 1000 }) as Row)));

  test('luck is what differs between repeats, and only that shrinks with more of them', () => {
    const same = differences(rows([[1, 1, 1], [5, 5, 5], [9, 9, 9]]), 'a', 'b', SECONDS);
    assert.deepEqual(same, [[1, 1, 1], [5, 5, 5], [9, 9, 9]]);
    assert.deepEqual(parts(same), { between: 16, within: 0 });
    assert.deepEqual(parts(differences(rows([[-3, 0, 3], [-3, 0, 3], [3, 0, -3]]), 'a', 'b', SECONDS)), { between: 0, within: 9 });
    assert.equal(varianceWith(8, 4, 2), 6);
    assert.equal(varianceWith(8, 99, 4), 2);
    assert.equal(varianceWith(8, 0, 5), 8);
  });

  test('the formula agrees with the test it is for', () => {
    // tools that disagree on 20% of tasks: variance 0.2 - 0.1^2
    const n = tasksNeeded(0.2 - 0.01, 0.1);
    assert.equal(n, 150);
    assert.ok(Math.abs(simulatedPower(n, 0.2, 0.1) - 0.8) < 0.08);
  });
});

test('agreement and kappa', () => {
  const pairs = (n: number, a: boolean, b: boolean) => Array.from({ length: n }, () => [a, b] as [boolean, boolean]);
  // the textbook table: 20 and 15 agreed, 5 and 10 not, of 50: kappa 0.4
  const r = agreement([...pairs(20, true, true), ...pairs(5, true, false), ...pairs(10, false, true), ...pairs(15, false, false)]);
  assert.deepEqual([r.n, r.agree, r.tooKind, r.tooStrict, r.kappa.toFixed(2)], [50, 35, 10, 5, '0.40']);
  assert.equal(agreement(pairs(3, true, true)).kappa, 1);
});

describe('judge', () => {
  const input = (over: Partial<JudgeInput>): JudgeInput => ({ ques: 'q', site: 's', web: 'w', ref: 'r', refType: 'golden', answer: 'a', lastPage: 'p', today: '2026-01-01', ...over });
  const sha = (refType: JudgeInput['refType']) => createHash('sha256').update(judgePrompt(input({ refType }))).digest('hex');

  test('v1 and v2 are judged by the same words as before', () => {
    assert.equal(sha('golden'), '01d0becf5509deab16e58cbf104f85594e57bc84055a60a1b417fb24d9a73e35');
    assert.equal(sha('possible'), '306b567b2c6a96259b85fc6f2086e34776d17a9c1ab04c80d000bd0c5432f4ef');
  });

  test('v3 shows the page at the end, or says it is not known', () => {
    assert.match(judgePrompt(input({ refType: 'none', finalPage: { url: 'https://x.com/list?sort=price', title: 'List' } })), /PAGE AT THE END:\nhttps:\/\/x\.com\/list\?sort=price\nList\n/);
    assert.match(judgePrompt(input({ refType: 'none', finalPage: null })), /PAGE AT THE END:\n\(not known\)/);
  });

  test('a tool\'s own name and habits are taken out, page text stays', () => {
    const out = blind("### Ran Playwright code\n```js\nawait page.goto('x');\n```\n### Page\n- [Snapshot](.playwright-mcp/a.yml)\nthe playwright Anton Chekhov\n'title': '🐴 News'\nmcp__agentsurf__web agentsurf BU_CDP_URL Lightpanda chrome-devtools-mcp");
    assert.doesNotMatch(out, /agentsurf|playwright-mcp|Ran Playwright|page\.goto|🐴|BU_|lightpanda|devtools/i);
    assert.match(out, /the playwright Anton Chekhov/);
  });
});

test('a run whose tool was not there says nothing about the tool, whichever tool it is', () => {
  const init = (status: string | undefined, tools: string[]) => ({ toolsOffered: tools, mcpServers: status ? [{ name: 'other', status: 'connected' }, { name: 'playwright', status }] : [] });
  assert.equal(missingTool(init('connected', ['mcp__playwright__browser_click']), 'playwright'), undefined);
  assert.match(missingTool(init('pending', ['mcp__playwright__browser_click']), 'playwright')!, /was pending/);
  assert.match(missingTool(init('failed', []), 'playwright')!, /was failed/);
  assert.match(missingTool(init(undefined, []), 'playwright')!, /not listed/);
  assert.match(missingTool(init('connected', ['mcp__other__x']), 'playwright')!, /offered no tools/);
  assert.equal(missingTool({ toolsOffered: ['Bash', 'Read'], mcpServers: [] }, undefined), undefined);
  assert.match(missingTool({ toolsOffered: [], mcpServers: [] }, undefined)!, /shell/);
  const run = { answer: 'from memory', toolCalls: 0, totalInputTokens: 900 };
  assert.equal(infraReason({ ...run, error: 'timeout after 300000 ms', missingTool: 'no browser' }), 'no browser');
  assert.equal(infraReason({ ...run, error: 'timeout after 300000 ms' }), undefined);
});

describe('the page at the end', () => {
  test('every tool\'s own way of saying it is read', () => {
    const read = (how: string, text: string) => ASK[how]!.read(text);
    const moon = { url: 'https://a.org/Moon_(x)', title: 'Moon - A (b)' };
    assert.deepEqual(read('agentsurf', '  tab 1: Old - https://old.com/\n* tab 2: Moon - A (b) - https://a.org/Moon_(x)\n(tab(N) goes to one)'), moon);
    assert.equal(read('agentsurf', '* tab 1: (empty)\n'), undefined);
    assert.deepEqual(read('playwright', '### Result\n- 0: [Old](https://old.com/)\n- 1: (current) [Moon - A (b)](https://a.org/Moon_(x))'), moon);
    assert.equal(read('playwright', '- 0: (current) [](about:blank)'), undefined);
    assert.deepEqual(read('chrome-devtools', '## Pages\n1: Old (https://old.com/)\n2: Moon - A (b) (https://a.org/Moon_(x)) [selected]'), moon);
    assert.deepEqual(read('chrome-devtools', '## Pages\n1: https://a.org/x [selected]'), { url: 'https://a.org/x', title: '' });
    assert.deepEqual(read('lightpanda', 'https://a.org/x'), { url: 'https://a.org/x', title: '' });
    assert.deepEqual(read('browser-use', "{'url': 'https://a.org/x', 'title': \"🐴 It's\", 'w': 780}"), { url: 'https://a.org/x', title: "🐴 It's" });
  });

  /** Every process below `pid`, as a client finds them that cleans up its whole tree. */
  const below = (pid: number): number[] => {
    const kids = spawnSync('ps', ['-o', 'pid=', '--ppid', String(pid)], { encoding: 'utf8' }).stdout.split('\n').map(Number).filter(Boolean);
    return kids.flatMap((k) => [k, ...below(k)]);
  };

  test('the wrapper passes messages through, asks after the client has gone, however the client ends it, and leaves nothing running', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aw-final-page-'));
    const server = join(dir, 'server.mjs');
    // slow to answer, dies of an interrupt, does not leave by itself
    writeFileSync(server, `import { createInterface } from 'node:readline'; import { writeFileSync } from 'node:fs';
writeFileSync(process.argv[2], String(process.pid)); let calls = 0;
createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); calls++; const text = m.id === 7 ? 'echo ' + m.id : m.params._meta?.version === 'new' && !m.params._meta.progressToken ? '* tab 1: T - https://x.org/' + calls : 'the fields every request needs are missing';
  setTimeout(() => console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text }] } })), 300); });
setInterval(() => {}, 1000);`);
    const endings: Record<string, (pid: number) => void> = {
      closes: () => {},
      kills: (pid) => process.kill(pid, 'SIGKILL'),
      'interrupts the tree': (pid) => { for (const p of [pid, ...below(pid)]) try { process.kill(p, 'SIGINT'); } catch {} },
    };
    await Promise.all(Object.entries(endings).map(async ([name, end], i) => {
      const pidFile = join(dir, `pid-${i}`), out = join(dir, `out-${i}.json`);
      const child = spawn(process.execPath, [new URL('../bench/baselines/final-page.ts', import.meta.url).pathname, out, 'agentsurf', '--', process.execPath, server, pidFile], { stdio: ['pipe', 'pipe', 'inherit'] });
      let said = '';
      const reply = new Promise<void>((resolve) => child.stdout.on('data', (c) => { said += c; if (said.includes('\n')) resolve(); }));
      child.stdin.write('{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"web","_meta":{"version":"new","progressToken":3}}}\n');
      await reply;
      child.stdin.end();
      end(child.pid!);
      assert.deepEqual(await readFinalPage(out), { url: 'https://x.org/2', title: 'T' }, `client ${name}`);
      assert.equal(said.trim(), '{"jsonrpc":"2.0","id":7,"result":{"content":[{"type":"text","text":"echo 7"}]}}');
      const pid = Number(readFileSync(pidFile, 'utf8'));
      for (let k = 0; k < 160 && existsSync(`/proc/${pid}`); k++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(existsSync(`/proc/${pid}`), false, `client ${name}: the server is still running`);
    }));
    rmSync(dir, { recursive: true });
  });
});

const good: Look = { status: 200, chars: 900, challenge: false };
const addLook = (path: string, site: string, round: number, http = good, chromium = good) => appendLines(path, { site, round, at: '', http, chromium });

describe('runner on v3', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aw-v3-run-'));
  const fake = join(dir, 'claude.mjs');
  const seen = join(dir, 'judged.txt');
  writeFileSync(fake, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('0.0 (fake)'); process.exit(0); }
if (args.includes('--input-format') || args[args.indexOf('--output-format') + 1] === 'json') {
  let all = ''; process.stdin.on('data', (c) => (all += c)).on('end', () => { appendFileSync(${JSON.stringify(seen)}, all + '\\n=====\\n');
    console.log(JSON.stringify({ type: 'result', result: '{"reason":"THE-REASON","verdict":"SUCCESS"}', total_cost_usd: 0 })); });
} else {
  const say = (o) => console.log(JSON.stringify({ timestamp: new Date().toISOString(), ...o }));
  say({ type: 'system', subtype: 'init', tools: ['mcp__agentsurf__web'], mcp_servers: [{ name: 'agentsurf', status: 'connected' }] });
  say({ type: 'assistant', message: { id: 'm', usage: { input_tokens: 5 }, content: [{ type: 'tool_use', id: 'u', name: 'mcp__agentsurf__web' }] } });
  say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'u', content: [{ type: 'text', text: 'agentsurf page' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'UElD' } }] }] } });
  say({ type: 'result', subtype: 'success', result: 'ANSWER: 42', num_turns: 2, usage: { input_tokens: 5 }, total_cost_usd: 0 });
}
`, { mode: 0o755 });
  mkdirSync(join(dir, 'b'));
  writeFileSync(join(dir, 'b/ghost-child.mjs'), '');
  writeFileSync(join(dir, 'b/agentsurf.mjs'), `import { createInterface } from 'node:readline';
if (process.argv[2] === '--version') console.log('0.0');
else createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); if (m.id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'web' }], protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'agentsurf' } } })); });`);
  const run = (...args: string[]) => spawnSync(process.execPath, [new URL('../bench/public/run.ts', import.meta.url).pathname, '--builds', `b=${join(dir, 'b/agentsurf.mjs')}`, ...args], { encoding: 'utf8', env: { ...process.env, AW_BASELINE_CLAUDE: fake }, timeout: 60_000 });

  test('a site is open when one of two looks let both probes in, and nothing is decided on one look', () => {
    const path = join(dir, 'looks.jsonl');
    const wall: Look = { ...good, status: 403 };
    addLook(path, 'a.com', 1, good, wall);
    addLook(path, 'a.com', 2);
    addLook(path, 'b.com', 1, good, wall);
    addLook(path, 'b.com', 2, good, { ...good, chars: 50 });
    addLook(path, 'c.com', 1);
    assert.deepEqual([...openSites(['a.com', 'b.com'], path).open], ['a.com']);
    assert.throws(() => openSites(['a.com', 'c.com'], path), /1 sites have not been looked at twice/);
  });

  test('the extended set is refused until it is decided which sites are open; then that decision is pinned', () => {
    const out = join(dir, 'all'), open = join(dir, 'open.jsonl');
    const go = () => spawnSync(process.execPath, [new URL('../bench/public/run.ts', import.meta.url).pathname, '--builds', `b=${join(dir, 'b/agentsurf.mjs')}`, '--split', 'sealed-v3-all', '--limit', '2', '--out', out], { encoding: 'utf8', env: { ...process.env, AW_BASELINE_CLAUDE: fake, AW_OPEN_SITES: open }, timeout: 60_000 });
    assert.match(go().stderr, /have not been looked at twice/);
    for (const site of new Set(sampleTasks('3-all').map((t) => t.site))) for (const round of [1, 2]) addLook(open, site, round);
    const done = go();
    assert.equal(done.status, 0, 'the run failed');
    assert.equal((done.stdout + done.stderr).includes('THE-REASON'), false);
    assert.match(readFileSync(join(out, 'summary.md'), 'utf8'), /WebBench sample/);
    addLook(open, 'x.com', 1);
    assert.match(go().stderr, /choose a new --out directory/);
  });

  test('the judge gets the picture and no tool name; sealed runs print neither task nor reason', () => {
    const text = new Map(sampleTasks(3).map((t) => [t.id, t.ques]));
    for (const split of ['dev-v3', 'sealed-v3']) {
      const out = join(dir, split);
      const r = run('--split', split, '--limit', '1', '--out', out);
      assert.equal(r.status, 0, 'the run failed');
      const row = JSON.parse(readFileSync(join(out, 'results.jsonl'), 'utf8'));
      assert.deepEqual([row.refType, row.finalPage, row.lastPage, typeof row.judge.rules], ['none', null, 'browser tool page\n[a picture]', 'string']);
      const printed = r.stdout + r.stderr;
      assert.equal(printed.includes('THE-REASON'), split === 'dev-v3');
      assert.equal(printed.includes(text.get(row.task)!.slice(0, 40)), false);
      assert.equal(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')).fixed.judgeRules, row.judge.rules);
    }
    const judged = readFileSync(seen, 'utf8');
    assert.match(judged, /"media_type":"image\/png","data":"UElD"/);
    assert.doesNotMatch(judged, /agentsurf/);
    rmSync(dir, { recursive: true, force: true });
  });
});
