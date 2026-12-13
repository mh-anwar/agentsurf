// Sweep of the server and store layers: regressions for bugs found in review.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { McpCore } from '../src/server/index.ts';
import type { CallContext } from '../src/server/index.ts';
import { createFakeRuntime } from '../src/server/testing.ts';

const ctx = (over: Partial<CallContext> = {}): CallContext => ({ conn: 'c', sessionId: (n) => `T/${n}`, forkId: (r) => `T/${r}`, tenant: 'T', ...over });
const callMsg = (id: number, run: string, session?: string) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name: 'web', arguments: session === undefined ? { run } : { run, session } },
});

test('a busy session is copied under a name the agent is not using: it never replaces a session the agent continued in', async () => {
  const rt = createFakeRuntime();
  const core = new McpCore(rt);
  const c = ctx();
  const call = (id: number, run: string, session?: string) => core.handle(callMsg(id, run, session), c) as Promise<any>;

  // two calls at once on "default": the second runs in a copy, "default-2"
  const [, b] = await Promise.all([call(1, 'sleep 30'), call(2, 'echo b')]);
  assert.match(b.result.content[0].text, /session='default-2'/);
  // the agent does as the note says and keeps working there
  const mine = await call(3, 'echo mine', 'default-2');
  assert.equal(mine.result.isError, undefined);

  // later, two calls at once on "default" again: the copy must not take "default-2", which holds the agent's work
  const [, d] = await Promise.all([call(4, 'sleep 30'), call(5, 'echo d')]);
  assert.match(d.result.content[0].text, /session='default-3'/);
  const replaced = rt.calls.filter((x) => x.session === 'T/default-2' && x.opts.refork);
  assert.equal(replaced.length, 1, 'only the first copy may (re)create default-2');

  // a copy the agent never used is reused, so names stay short
  await Promise.all([call(6, 'sleep 30', 'x'), call(7, 'echo', 'x')]);
  const [, f] = await Promise.all([call(8, 'sleep 30', 'x'), call(9, 'echo', 'x')]);
  assert.match(f.result.content[0].text, /session='x-2'/);
});
