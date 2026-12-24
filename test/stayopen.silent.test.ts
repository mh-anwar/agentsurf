// A helper that has been handed a program and then says nothing may have run it, or may still: the caller is told, and
// does not run it a second time by itself (src/helper/client.ts).
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPolicy } from '../src/guard/policy.ts';
import { ask } from '../src/helper/client.ts';
import { listen, nonce, proof, say } from '../src/helper/line.ts';
import { fileOf, placeFor } from '../src/helper/place.ts';

test('silent after it was handed the program, and nothing says which process it is', { skip: process.platform === 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aw-quiet-'));
  const was = { ...process.env };
  Object.assign(process.env, { AGENTSURF_HOME: dir, AGENTSURF_STAY_OPEN: '1' });
  delete process.env.AGENTSURF_STORE;
  delete process.env.AGENTSURF_CDP;
  const place = placeFor({}, loadPolicy());
  const took: string[] = [];
  const srv = createServer((s) => {
    const hi = nonce();
    s.on('error', () => {});
    listen(s, (m) => (m.op ? took.push(m.program) : say(s, { mac: proof(place.token, 'helper', m.n, hi) })));
    say(s, { hi });
  });
  try {
    await new Promise<void>((ok) => srv.listen(fileOf(place, 'sock'), ok));
    mock.timers.enable({ apis: ['setTimeout'] });
    let r: Awaited<ReturnType<typeof ask>> | undefined;
    void ask({}, { session: 's', program: "click('Pay')", options: {}, onResult() {}, onStderr() {} }).then((x) => (r = x));
    while (r === undefined) {
      mock.timers.tick(5);
      await new Promise((ok) => setImmediate(ok));
    }
    assert.deepEqual(took, ["click('Pay')"]);
    assert.deepEqual(r, { why: 'it did not answer' });
  } finally {
    mock.timers.reset();
    srv.close();
    for (const k of ['AGENTSURF_HOME', 'AGENTSURF_STAY_OPEN', 'AGENTSURF_STORE', 'AGENTSURF_CDP']) if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k];
    rmSync(dir, { recursive: true, force: true });
  }
});
