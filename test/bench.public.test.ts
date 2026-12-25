// The public benchmark's harness: time split, paired statistics, append-only results, shards, samples,
// and the runner end to end with a fake claude and two fake builds (no model, no network).
import { toolProblem } from '../bench/public/preflight.ts';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashBuild } from '../bench/public/builds.ts';
import { timeSplit, unionMs } from '../bench/baselines/timing.ts';
import { bootstrapCI, paired, signFlipP } from '../bench/public/stats.ts';
import { cellKey, infraReason, lockDir, readResults, ResultsStore } from '../bench/public/store.ts';
import { assignShards, inParallel, siteGroup } from '../bench/public/shards.ts';
import { build, buildV2, loadSample, staleReason } from '../bench/public/sample.ts';
import { summarize, type Row } from '../bench/public/summary.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'aw-bench-test-'));

function row(over: Partial<Row> = {}): Row {
  return {
    tool: 'a', task: 't1', site: 'S', split: 'dev', repeat: 1, ques: 'q', web: 'https://example.com/', ref: 'r', refType: 'golden', date: '2026-01-01',
    answer: 'x', rawAnswer: 'x', hasAnswerLine: true, lastPage: '', turns: 2, toolCalls: 3, totalInputTokens: 1000, outputTokens: 10,
    toolResultTokens: 10, costUsd: 0.01, durationMs: 20_000, toolMs: 5_000, modelMs: 15_000, callMs: [2000, 3000], permissionDenials: 0,
    judge: { verdict: 'SUCCESS', reason: '', model: 'm', costUsd: 0 }, at: '2026-01-01T00:00:00Z', ...over,
  };
}

/** `tasks` tasks of two tools, `b` differing from `a` by what `change` says. */
function pairRows(tasks: number, change: (i: number) => Partial<Row>, repeats = 1): Row[] {
  const out: Row[] = [];
  for (let i = 0; i < tasks; i++)
    for (let r = 1; r <= repeats; r++) {
      const a = row({ task: `t${i}`, repeat: r, totalInputTokens: 1000 + i * 10 });
      out.push(a, { ...a, tool: 'b', ...change(i) });
    }
  return out;
}

describe('time split', () => {
  const at = (ms: number) => new Date(Date.UTC(2026, 0, 1) + ms).toISOString();
  const use = (id: string, ms: number) => JSON.stringify({ type: 'assistant', timestamp: at(ms), message: { content: [{ type: 'tool_use', id }] } });
  const result = (id: string, ms: number) => JSON.stringify({ type: 'user', timestamp: at(ms), message: { content: [{ type: 'tool_result', tool_use_id: id }] } });

  test('overlapping calls count once', () => {
    assert.equal(unionMs([[0, 10], [5, 20], [30, 40], [31, 32]]), 30);
    const t = timeSplit([use('1', 1000), use('2', 1500), result('1', 3000), result('2', 4000), use('3', 6000), result('3', 7000)], 10_000)!;
    assert.deepEqual(t, { toolMs: 4000, modelMs: 6000, callMs: [2000, 2500, 1000] });
  });

  test('a call without a result lasts until the run ends; no timestamps, no split', () => {
    const end = Date.parse(at(9000));
    assert.deepEqual(timeSplit([use('1', 4000), 'not json "tool_use"'], 10_000, end), { toolMs: 5000, modelMs: 5000, callMs: [5000] });
    assert.equal(timeSplit([JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: '1' }] } })], 10_000), undefined);
    assert.deepEqual(timeSplit([], 10_000), { toolMs: 0, modelMs: 10_000, callMs: [] });
  });
});

describe('paired statistics', () => {
  test('the same results show no difference', () => {
    for (const m of paired(pairRows(12, () => ({}), 2), 'a', 'b')) {
      assert.deepEqual([m.diff, m.lo, m.hi, m.p, m.verdict, m.tasks, m.cells], [0, 0, 0, 1, 'no difference shown', 12, 24], m.name);
    }
  });

  test('a consistent saving is better, a consistent cost worse, and passing runs the other way', () => {
    const saving = paired(pairRows(12, (i) => ({ totalInputTokens: 700 + i * 10, toolCalls: 4 })), 'a', 'b');
    const by = Object.fromEntries(saving.map((m) => [m.name, m]));
    assert.equal(by['input tokens']!.verdict, 'better');
    assert.equal(by['input tokens']!.diff, -300);
    assert.equal(by['input tokens']!.lower, 12);
    assert.equal(by['calls']!.verdict, 'worse');
    const failing = paired(pairRows(12, () => ({ judge: { verdict: 'FAIL', reason: '', model: 'm', costUsd: 0 } })), 'a', 'b');
    assert.equal(failing[0]!.verdict, 'worse');
  });

  test('noise around zero shows no difference', () => {
    const m = paired(pairRows(20, (i) => ({ durationMs: 20_000 + (i % 2 ? 1 : -1) * (1000 + i * 50) })), 'a', 'b').find((x) => x.name === 'total seconds')!;
    assert.ok(m.lo < 0 && m.hi > 0, `${m.lo} ${m.hi}`);
    assert.equal(m.verdict, 'no difference shown');
  });

  test('four tasks that all lean one way are not yet a difference', () => {
    const m = paired(pairRows(4, () => ({ durationMs: 30_000 })), 'a', 'b').find((x) => x.name === 'total seconds')!;
    assert.ok(m.lo > 0, 'the bootstrap alone would call it');
    assert.equal(m.p, 0.125);
    assert.equal(m.verdict, 'no difference shown');
  });

  test('repeats are averaged within a task, unmatched and unjudged runs left out', () => {
    const rows = [
      row({ repeat: 1, totalInputTokens: 100 }), row({ repeat: 2, totalInputTokens: 300 }), row({ tool: 'b', repeat: 1, totalInputTokens: 200 }),
      row({ tool: 'b', repeat: 2, totalInputTokens: 600, judge: { verdict: 'FAIL', reason: '', model: 'm', costUsd: 0, error: 'judge down' } }),
      row({ task: 'only-a' }), row({ task: 'untimed', toolMs: undefined }), row({ tool: 'b', task: 'untimed' }),
    ];
    const by = Object.fromEntries(paired(rows, 'a', 'b').map((m) => [m.name, m]));
    assert.equal(by['input tokens']!.tasks, 2);
    assert.equal(by['input tokens']!.baseMean, (200 + 1000) / 2);
    assert.equal(by['input tokens']!.otherMean, (400 + 1000) / 2);
    assert.equal(by['pass']!.cells, 2);
    assert.equal(by['tool seconds']!.tasks, 1);
  });

  test('interval and test are reproducible and sane above the exact limit', () => {
    const diffs = Array.from({ length: 30 }, (_, i) => 1 + (i % 3));
    assert.deepEqual(bootstrapCI(diffs), bootstrapCI(diffs));
    assert.ok(signFlipP(diffs) < 0.001);
    assert.equal(signFlipP(diffs.map((d, i) => (i % 2 ? d : -d))) > 0.5, true);
  });

  test('the summary shows the time table and the verdicts', () => {
    const md = summarize(pairRows(8, () => ({ totalInputTokens: 100 })), ['a', 'b'], { model: 'haiku', split: 'dev', repeats: 1 });
    assert.match(md, /## Time, in seconds[\s\S]*\| a \| 8 \| 20\.0 \/ 20\.0 \| 5\.0 \/ 5\.0 \| 15\.0 \/ 15\.0 \| 2\.5 \/ 3\.0 \|/);
    assert.match(md, /### b against a[\s\S]*\| input tokens \| 8 \| 8 \|[^\n]*\*\*better\*\*/);
    assert.match(md, /\| calls \| 8 \| 8 \|[^\n]*\*\*no difference shown\*\*/);
  });
});

describe('results store', () => {
  test('a finished row is never overwritten, and an empty one is never a result', () => {
    const dir = temp();
    const store = new ResultsStore(dir);
    store.append(row());
    const before = readFileSync(store.path, 'utf8');
    assert.throws(() => store.append(row({ answer: 'other' })), /never overwritten/);
    const empty = { answer: '', rawAnswer: '', toolCalls: 0, totalInputTokens: 0 };
    assert.throws(() => store.append(row(empty)), /never overwritten/);
    assert.throws(() => store.append(row({ ...empty, task: 't2' })), /empty row/);
    // a pair with one refused row saves neither
    assert.throws(() => store.append(row({ task: 't4' }), row()), /never overwritten/);
    assert.throws(() => store.append(row({ task: 't4' }), row({ task: 't4' })), /never overwritten/);
    assert.equal(readFileSync(store.path, 'utf8'), before);
    // written behind the store's back still counts
    appendFileSync(store.path, JSON.stringify(row({ task: 't3' })) + '\n');
    assert.equal(store.has(cellKey(row({ task: 't3' }))), true);
    store.close();
    rmSync(dir, { recursive: true });
  });

  test('a line cut off by a crash is skipped and the next row starts its own line', () => {
    const dir = temp();
    writeFileSync(join(dir, 'results.jsonl'), JSON.stringify(row()) + '\n{"tool":"a","task":"t2","rep');
    const store = new ResultsStore(dir);
    assert.equal(store.has('a/t2/1'), false);
    store.append(row({ task: 't2' }));
    store.close();
    const res = readResults(dir);
    assert.deepEqual([[...res.rows.keys()], res.torn], [['a/t1/1', 'a/t2/1'], 1]);
    rmSync(dir, { recursive: true });
  });

  test('a second runner is refused, in this process and in another; a dead one\'s lock is taken over', () => {
    const dir = temp();
    const release = lockDir(dir);
    assert.throws(() => lockDir(dir), /second runner .* refused/);
    const other = spawnSync(process.execPath, ['--input-type=module', '-e', `import { lockDir } from ${JSON.stringify(new URL('../bench/public/store.ts', import.meta.url).href)}; lockDir(${JSON.stringify(dir)});`], { encoding: 'utf8' });
    assert.notEqual(other.status, 0);
    assert.match(other.stderr, /second runner .* refused/);
    release();
    assert.equal(existsSync(join(dir, 'runner.lock')), false);
    const dead = spawnSync(process.execPath, ['-e', '']).pid!;
    writeFileSync(join(dir, 'runner.lock'), JSON.stringify({ pid: dead, host: hostname() }));
    lockDir(dir)();
    writeFileSync(join(dir, 'runner.lock'), JSON.stringify({ pid: dead, host: `not-${hostname()}` }));
    assert.throws(() => lockDir(dir), /refused/, 'a lock from another machine cannot be checked');
    rmSync(dir, { recursive: true });
  });

  test('a later verdict is laid over the row; results.jsonl keeps its bytes', () => {
    const dir = temp();
    const store = new ResultsStore(dir);
    store.append(row({ judge: { verdict: 'FAIL', reason: 'first', model: 'm', costUsd: 0 } }));
    const before = readFileSync(store.path, 'utf8');
    store.rejudge('a/t1/1', { verdict: 'SUCCESS', reason: 'second', model: 'm', costUsd: 0 });
    store.close();
    const r = readResults(dir).rows.get('a/t1/1')!;
    assert.deepEqual([r.judge!.reason, r.judges!.map((j) => j.reason)], ['second', ['first']]);
    assert.equal(readFileSync(join(dir, 'results.jsonl'), 'utf8'), before);
    rmSync(dir, { recursive: true });
  });

  test('shards are read as one, and two different results for a cell are an error', () => {
    const dir = temp();
    for (const [name, r] of [['shard-1-of-2', row()], ['shard-2-of-2', row({ task: 't2' })]] as const) {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, 'results.jsonl'), JSON.stringify(r) + '\n');
    }
    assert.equal(readResults(dir).rows.size, 2);
    writeFileSync(join(dir, 'results.jsonl'), JSON.stringify(row({ answer: '', at: 'later' })) + '\n');
    assert.throws(() => readResults(dir), /two different results for a\/t1\/1/);
    rmSync(dir, { recursive: true });
  });

  test('API and harness failures are not outcomes; timeouts and running out of turns are', () => {
    const base = { answer: '', toolCalls: 2, totalInputTokens: 500 };
    for (const error of ['timeout after 300000 ms (no result message in stream)', 'error_max_turns', 'success 400', undefined]) assert.equal(infraReason({ ...base, error }), undefined, error);
    for (const error of ['success 429', 'success 529', 'error_during_execution 401', 'no result message in stream', 'claude exited 1']) assert.ok(infraReason({ ...base, error }), error);
    assert.ok(infraReason({ ...base, error: 'success', answer: "You've hit your session limit · resets 3pm" }));
    assert.equal(infraReason({ ...base, error: undefined, answer: 'the page says it has a rate limit' }), undefined);
    assert.match(infraReason({ answer: '', toolCalls: 0, totalInputTokens: 0, error: 'timeout after 1 ms' })!, /never ran/);
  });
});

describe('shards', () => {
  test('no site is in two shards, one company\'s services count as one site, and the split repeats', () => {
    assert.equal(siteGroup('https://www.google.com/maps/'), siteGroup('https://google.com/'));
    assert.equal(siteGroup('https://www.bbc.co.uk/news'), 'bbc.co.uk');
    const tasks = loadSample(2).tasks;
    for (const n of [1, 4, 8, 20]) {
      const sites = assignShards(tasks, n);
      const flat = sites.flat();
      assert.equal(new Set(flat).size, flat.length);
      assert.deepEqual(new Set(flat), new Set(tasks.map((t) => siteGroup(t.web))));
      assert.deepEqual(assignShards(tasks, n), sites);
    }
  });

  test('--jobs: side by side, in order, never two of one site; an error stops new tasks and lets those under way finish', async () => {
    const items = ['a1', 'a2', 'b1', 'c1', 'c2', 'd1'];
    const began: string[] = [];
    const now = new Set<string>();
    let most = 0;
    const work = (bad?: string) => async (x: string) => {
      assert.ok(!now.has(x[0]!), `two of ${x[0]} at once`);
      began.push(x);
      now.add(x[0]!);
      most = Math.max(most, now.size);
      await new Promise((r) => setTimeout(r, x === 'a1' ? 30 : 10));
      now.delete(x[0]!);
      if (x === bad) throw new Error(x);
    };
    await inParallel(items, 3, (x) => x[0]!, work());
    assert.deepEqual(began.slice(0, 3), ['a1', 'b1', 'c1']);
    assert.deepEqual([...began].sort(), items);
    assert.equal(most, 3);
    began.length = 0;
    await assert.rejects(inParallel(items, 3, (x) => x[0]!, work('b1')), /b1/);
    assert.deepEqual(began, ['a1', 'b1', 'c1']);
    assert.equal(now.size, 0);
  });
});

describe('samples', () => {
  // ids only in every assertion: a failure must not print a sealed task
  const ids = (s: { tasks: { id: string }[] }) => s.tasks.map((t) => t.id);
  const text = (q: string) => q.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  test('v1 is as it was drawn', () => {
    assert.deepEqual(ids(build(10, 1)), ids(loadSample(1)));
  });

  test('v2 shares no task with v1, keeps the stale rules and holds 60 sealed tasks', () => {
    const v1 = loadSample(1), v2 = loadSample(2);
    const oldIds = new Set(ids(v1)), oldText = new Set(v1.tasks.map((t) => text(t.ques)));
    assert.deepEqual(v2.tasks.filter((t) => oldIds.has(t.id) || oldText.has(text(t.ques))).map((t) => t.id), []);
    assert.deepEqual(v2.tasks.filter((t) => staleReason(t.ques)).map((t) => t.id), []);
    assert.equal(new Set(ids(v2)).size, v2.tasks.length);
    assert.equal(v2.tasks.filter((t) => t.split === 'sealed').length, 60);
    assert.equal(v2.tasks.filter((t) => t.split === 'dev').length, 70);
    assert.deepEqual(ids(buildV2(10, 2, 60, v1)), ids(v2));
  });
});

describe('runner', () => {
  const dir = temp();
  const fake = join(dir, 'claude.mjs');
  // answers as the agent or the judge; FAKE_LIMIT makes the agent run end at the API's rate limit
  writeFileSync(fake, `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('0.0 (fake)'); process.exit(0); }
if (args[args.indexOf('--output-format') + 1] === 'json') {
  process.stdin.resume();
  process.stdin.on('end', () => console.log(JSON.stringify({ result: '{"verdict":"SUCCESS","reason":"ok"}', total_cost_usd: 0 })));
} else {
  const t = Date.now();
  const at = (ms) => new Date(t + ms).toISOString();
  const usage = { input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 3 };
  console.log(JSON.stringify({ type: 'system', subtype: 'init', tools: ['mcp__agentsurf__browse'], mcp_servers: [{ name: 'agentsurf', status: process.env.FAKE_STATUS ?? 'connected' }] }));
  console.log(JSON.stringify({ type: 'assistant', timestamp: at(0), message: { id: 'm1', usage, content: [{ type: 'tool_use', id: 'u1', name: 'mcp__agentsurf__browse' }] } }));
  console.log(JSON.stringify({ type: 'user', timestamp: at(2), message: { content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'page' }] } }));
  console.log(JSON.stringify(process.env.FAKE_LIMIT
    ? { type: 'result', subtype: 'success', is_error: true, api_error_status: 429, result: 'limit', usage }
    : { type: 'result', subtype: 'success', result: 'ANSWER: 42', num_turns: 2, usage, total_cost_usd: 0.001 }));
}
`, { mode: 0o755 });
  const builds = ['old', 'new'].map((name) => {
    const d = join(dir, name);
    mkdirSync(d);
    writeFileSync(join(d, 'ghost-child.mjs'), '');
    writeFileSync(join(d, 'agentsurf.mjs'), `import { createInterface } from 'node:readline';
if (process.argv[2] === '--version') console.log('0.0+${name}');
else createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.id === undefined) return;
  const result = m.method === 'tools/list' ? { tools: [{ name: 'browse', inputSchema: { type: 'object' } }] } : { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'agentsurf' } };
  console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
});
`);
    return `${name}=${join(d, 'agentsurf.mjs')}`;
  }).join(',');
  const runner = new URL('../bench/public/run.ts', import.meta.url).pathname;
  const run = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [runner, '--builds', builds, ...args], { encoding: 'utf8', env: { ...process.env, AW_BASELINE_CLAUDE: fake, ...env }, timeout: 60_000 });
  const lines = (path: string) => readFileSync(path, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

  test('two builds back to back, order alternating; a resume adds only what is missing', () => {
    const out = join(dir, 'out');
    const first = run(['--limit', '2', '--repeats', '2', '--out', out]);
    assert.equal(first.status, 0, first.stderr);
    const rows = lines(join(out, 'results.jsonl')) as Row[];
    const tasks = [...new Set(rows.map((r) => r.task))];
    assert.deepEqual(rows.map((r) => `${r.tool} ${tasks.indexOf(r.task)} ${r.repeat}`), [
      'old 0 1', 'new 0 1', 'new 1 1', 'old 1 1',
      'new 0 2', 'old 0 2', 'old 1 2', 'new 1 2',
    ]);
    assert.ok(rows.every((r) => r.toolMs === Math.min(2, r.durationMs) && r.callMs!.length === 1 && r.totalInputTokens === 105));
    const bytes = readFileSync(join(out, 'results.jsonl'), 'utf8');

    const again = run(['--limit', '2', '--repeats', '2', '--out', out]);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(readFileSync(join(out, 'results.jsonl'), 'utf8'), bytes);

    // a third repeat at the rate limit: nothing is saved, the attempts are recorded
    const limited = run(['--limit', '2', '--repeats', '3', '--out', out], { FAKE_LIMIT: '1' });
    assert.equal(limited.status, 1, limited.stderr);
    assert.equal(readFileSync(join(out, 'results.jsonl'), 'utf8'), bytes);
    assert.equal(lines(join(out, 'failures.jsonl')).length, 2);
    assert.match(readFileSync(join(out, 'summary.md'), 'utf8'), /### new against old/);

    // a server that is not connected when the agent starts: the answer it gave without a browser is no result
    const pending = run(['--limit', '2', '--repeats', '3', '--out', out], { FAKE_STATUS: 'pending' });
    assert.equal(pending.status, 1, pending.stderr);
    assert.equal(readFileSync(join(out, 'results.jsonl'), 'utf8'), bytes);
    assert.deepEqual(lines(join(out, 'failures.jsonl')).slice(2).map((f) => f.reason), Array(2).fill('the agentsurf server was pending when the agent started'));

    const release = lockDir(out);
    const second = run(['--limit', '2', '--repeats', '3', '--out', out]);
    release();
    assert.notEqual(second.status, 0);
    assert.match(second.stderr, /second runner on the same output directory is refused/);
    assert.equal(readFileSync(join(out, 'results.jsonl'), 'utf8'), bytes);

    assert.match(run(['--limit', '2', '--shards', '2', '--out', out]).stderr, /unsharded run/);

    const rejudged = run(['--rejudge', '--out', out]);
    assert.equal(rejudged.status, 0, rejudged.stderr);
    assert.equal(lines(join(out, 'rejudge.jsonl')).length, 8);
    assert.equal(readFileSync(join(out, 'results.jsonl'), 'utf8'), bytes);
  });

  test('shards keep their sites apart and merge into one file', () => {
    const out = join(dir, 'sharded');
    const first = run(['--limit', '5', '--shards', '3', '--out', out]);
    assert.equal(first.status, 0, first.stderr);
    const rows = lines(join(out, 'results.jsonl')) as Row[];
    assert.equal(rows.length, 10);
    const where = new Map<string, Set<number>>();
    for (const k of [1, 2, 3]) for (const r of lines(join(out, `shard-${k}-of-3`, 'results.jsonl')) as Row[]) where.set(siteGroup(r.web), (where.get(siteGroup(r.web)) ?? new Set()).add(k));
    assert.ok([...where.values()].every((s) => s.size === 1));
    const bytes = readFileSync(join(out, 'results.jsonl'), 'utf8');
    const merged = run(['--merge', '--out', out]);
    assert.equal(merged.status, 0, merged.stderr);
    assert.equal(readFileSync(join(out, 'results.jsonl'), 'utf8'), bytes);
    assert.match(run(['--limit', '5', '--out', out]).stderr, /sharded run/);
    rmSync(dir, { recursive: true, force: true });
  });
});

test('a build is pinned by all its program files', () => {
  const d = temp();
  for (const f of ['agentsurf.mjs', 'ghost-child.mjs', 'main.mjs']) writeFileSync(join(d, f), f);
  const before = hashBuild(join(d, 'agentsurf.mjs'));
  writeFileSync(join(d, 'main.mjs'), 'rebuilt');
  assert.notEqual(hashBuild(join(d, 'agentsurf.mjs')), before);
});

test('a tool that is not installed stops the run before it can be scored', async () => {
  assert.match((await toolProblem('missing', { command: '/nonexistent/tool', args: ['mcp'] })) ?? '', /ENOENT|exit|start/i);
  assert.equal(await toolProblem('no-such-tool'), 'unknown tool');
});
