// The count of installs: when a message is made, what is in it, what turns it off, and what the server makes of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { next, telemetryCommand, whyOff } from '../src/telemetry.ts';
// @ts-expect-error plain JavaScript, no types
import worker, { rowOf } from '../site/worker.mjs';

const at = (d: string) => Date.parse(d + 'T12:00:00Z');

test('one message a day, marked for the first of a week and a month, with nothing else in it', () => {
  // 2026-12-29 is a Tuesday
  const a = next({}, 'mcp', at('2026-12-29'))!;
  assert.deepEqual(Object.keys(a.ping).sort(), ['age', 'kind', 'month', 'node', 'os', 'version', 'via', 'week']);
  assert.deepEqual([a.ping.kind, a.ping.week, a.ping.month, a.ping.age, a.ping.via], ['install', true, true, 0, 'mcp']);
  assert.equal(next(a.state, 'cli', at('2026-12-29')), undefined, 'the same day is not counted twice');
  const seen = { ...a.state, counted: true };
  const flags = (s: typeof seen, d: string) => {
    const n = next(s, 'cli', at(d))!;
    return [n.ping.kind, n.ping.week, n.ping.month, n.ping.age];
  };
  assert.deepEqual(flags(seen, '2026-12-30'), ['active', false, false, 0]);
  assert.deepEqual(flags(seen, '2027-01-01'), ['active', false, true, 0], 'a new month in the same week');
  assert.deepEqual(flags(seen, '2027-01-04'), ['active', true, true, 0], 'a Monday starts a week');
  assert.deepEqual(flags(seen, '2027-01-12'), ['active', true, true, 2]);
  assert.deepEqual(flags(seen, '2028-01-12'), ['active', true, true, 13]);
  assert.equal(next(a.state, 'cli', at('2026-12-30'))!.ping.kind, 'install', 'an install that never arrived is sent again');
});

test('the usual switches turn it off, and `agentsurf telemetry off` stays off', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'agentsurf-count-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { AGENTSURF_HOME: home };
  assert.equal(whyOff(env, false), undefined);
  for (const [k, v] of [['AGENTSURF_TELEMETRY', '0'], ['AGENTSURF_TELEMETRY', 'off'], ['DO_NOT_TRACK', '1'], ['CI', 'true'], ['AGENTSURF_USAGE_TEST', '1'], ['NODE_TEST_CONTEXT', 'child']]) assert.ok(whyOff({ ...env, [k]: v }, false), k);
  for (const [k, v] of [['AGENTSURF_TELEMETRY', '1'], ['DO_NOT_TRACK', '0'], ['CI', ''], ['CI', 'false']]) assert.equal(whyOff({ ...env, [k]: v }, false), undefined, `${k}=${v}`);
  assert.ok(whyOff(env, true), 'a source checkout');
  assert.equal(await telemetryCommand(['off'], env), 0);
  assert.match(whyOff(env, false)!, /telemetry off/);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'telemetry.json'), 'utf8')), { off: true });
  assert.equal(await telemetryCommand(['on'], env), 0);
  assert.equal(whyOff(env, false), undefined);
});

test('the server adds a valid message to a total and refuses the rest', async () => {
  const { ping } = next({}, 'cli', at('2026-12-29'))!;
  assert.equal(rowOf(ping)!.length, 8);
  assert.equal(rowOf({ ...ping, os: 'plan9' })![2], 'other');
  for (const bad of [null, [], { ...ping, version: '1.0.0; DROP' }, { ...ping, via: 'web' }, { ...ping, age: 99 }, { ...ping, week: 1 }, { ...ping, kind: 'x' }]) assert.equal(rowOf(bad), null);

  const rows: unknown[][] = [];
  let open = true;
  const env = {
    ASSETS: { fetch: async () => new Response('page') },
    FLOOD: { limit: async () => ({ success: open }) },
    COUNTS: { prepare: () => ({ bind: (...r: unknown[]) => ({ run: async () => void rows.push(r) }) }) },
  };
  const ask = async (path: string, init?: RequestInit) => (await worker.fetch(new Request('https://x.test' + path, init), env)).status;
  const post = (body: string) => ask('/v1/ping', { method: 'POST', body });
  assert.equal(await ask('/'), 200);
  assert.equal(await ask('/v1/ping'), 405);
  assert.equal(await post(JSON.stringify(ping)), 204);
  assert.equal(await post('{'), 400);
  assert.equal(await post(JSON.stringify({ ...ping, pad: 'x'.repeat(2000) })), 400);
  open = false;
  assert.equal(await post(JSON.stringify(ping)), 429);
  assert.equal(rows.length, 1);
});
