import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scrubError, summary, usageLine, withoutFields, writeReport } from '../src/usage.ts';
import { BUILD } from '../src/version.ts';
import type { RunEvent } from '../src/types.ts';

const ev = (over: Partial<RunEvent> = {}): RunEvent => ({
  at: Date.parse('2026-11-11T10:00:00Z'),
  session: 's',
  program: "open('https://shop.example/login?token=abc'); fill('Password', 'hunter2'); submit()",
  ok: true,
  stats: { steps: 3, ms: 420, tokens: 1300, fetches: 2, tier: 'wire', url: 'https://shop.example/account?id=42' },
  preview: 'Account page for Jane Doe, card ending 4242',
  ...over,
});

test('a usage line keeps verbs and the host, never arguments, paths or page text', () => {
  const line = usageLine(ev());
  assert.deepEqual(line.verbs, ['open', 'fill', 'submit']);
  assert.equal(line.host, 'shop.example');
  const raw = JSON.stringify(line);
  for (const secret of ['hunter2', 'Password', 'token=abc', 'id=42', 'Jane', '4242', '/login', '/account']) {
    assert.ok(!raw.includes(secret), `leaked ${secret}`);
  }
});

test('a failure keeps the error wording with quoted text and numbers masked', () => {
  const line = usageLine(ev({ ok: false, preview: "page\n✗ fill('Password', 'hunter2') — no field matches \"Password\" among 12 fields" }));
  assert.equal(line.error, 'no field matches … among N fields');
  assert.equal(scrubError('all good'), undefined);
  // a request held for approval is shown with what the agent typed: that is for the agent, not for the log
  const held = "✗ click('Continue') — POST shop.example:8080/order/new (PlaceOrder): street 12 Secret Lane · name Ada. The same request went out 5 s ago and got 500, so it may have gone through already. This looks like a purchase (POST to /order on https://shop.example) and needs the user's approval";
  assert.match(scrubError(held)!, /^POST <url> \(PlaceOrder\)\. This looks like a purchase/);
  assert.match(withoutFields(held), /POST shop\.example:8080\/order\/new \(PlaceOrder\)\. This looks like a purchase/);
  assert.equal(scrubError('✗ select(3) — [Close my account] is a button, not a list'), '… is a button, not a list');
});

test('reports and the summary', () => {
  const dir = mkdtempSync(join(tmpdir(), 'awusage-'));
  try {
    const usage = join(dir, 'usage.jsonl');
    const at = Date.now();
    const lines = [usageLine(ev({ at, logId: 'a1' }), 'shell', {}), usageLine(ev({ at, logId: 'b2', ok: false, preview: '✗ x — timed out after 30 s' }), 'mcp', {}), usageLine(ev({ at }), 'mcp', { AGENTSURF_USAGE_TEST: '1' })];
    writeFileSync(usage, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    writeReport(usage, 'maps.example | find a route | the map is a canvas');
    const rep = JSON.parse(readFileSync(join(dir, 'reports.jsonl'), 'utf8'));
    assert.equal(rep.site, 'maps.example');
    assert.equal(rep.why, 'the map is a canvas');
    const s = summary(usage, 7);
    assert.match(s, /runs: 2, failed: 1 \(50%\), fallbacks reported: 1/);
    assert.match(s, /timed out after N s/);
    assert.match(s, /1 runs of tests and benchmarks left out/);
    assert.match(s, /sessions: 2, over the shell: 1, over MCP: 1/);
    assert.match(s, /maps\.example \| find a route/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a line says which version, shell or MCP, which session (at random) and whether it was a test', () => {
  const line = usageLine(ev({ logId: '0123456789ab' }), 'mcp', {});
  assert.equal(line.v, BUILD);
  assert.equal(line.via, 'mcp');
  assert.equal(line.sid, '0123456789ab');
  assert.equal('test' in line, false);
  assert.equal(usageLine(ev(), 'shell', { AGENTSURF_USAGE_TEST: '1' }).test, true);
  assert.equal(usageLine(ev(), 'shell', { NODE_TEST_CONTEXT: 'child-v8' }).test, true);
  assert.equal(usageLine(ev(), 'shell', { NODE_TEST_CONTEXT: 'child-v8', AGENTSURF_USAGE_TEST: '0' }).test, undefined);
  assert.equal(usageLine(ev({ ok: false, preview: 'blocked: this site refused the page (HTTP 403)\nnext: …' })).error, 'blocked: this site refused the page (HTTP 403)');
});

test('over the shell: the runs of one session share an id that is not its name, another session has another', () => {
  const dir = mkdtempSync(join(tmpdir(), 'awusage-'));
  try {
    const log = join(dir, 'usage.jsonl');
    const env = { ...process.env, AGENTSURF_HOME: dir, AGENTSURF_STORE: `file:${join(dir, 'store')}`, AGENTSURF_USAGE_LOG: log, AGENTSURF_USAGE_TEST: '1' };
    for (const [s, p] of [['jane-doe-tax', "help('bug')"], ['jane-doe-tax', "fill('Password', 'hunter2')"], ['other', "help('bug')"]]) spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.ts'), 'run', '-s', s, p], { env });
    const raw = readFileSync(log, 'utf8');
    const [a, b, c] = raw.trim().split('\n').map((l) => JSON.parse(l));
    assert.match(a.sid, /^[0-9a-f]{12}$/);
    assert.equal(a.sid, b.sid);
    assert.notEqual(a.sid, c.sid);
    assert.deepEqual([a.via, a.test, a.v], ['shell', true, BUILD]);
    assert.doesNotMatch(raw, /jane|other|hunter2|Password/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
