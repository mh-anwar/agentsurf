import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAgentsurf } from '../src/index.ts';
import { config, parseArgs } from '../src/args.ts';

test('no-browser leaves no full engine to launch even when explicitly requested', async () => {
  for (const byFlag of [true, false]) {
    const flags = parseArgs(['run', '--no-browser', 'help()']);
    assert.deepEqual(flags._, ['run', 'help()']);
    const rt = await createAgentsurf({
      store: 'memory:', browser: 'firefox', chrome: true, webkit: true, firefox: true,
      ...(byFlag ? config(flags) : {}),
      env: { AGENTSURF_NO_BROWSER: byFlag ? undefined : '1', AGENTSURF_EXTENSION: '1' },
    });
    try {
      assert.ok(rt.deps.engines.wire);
      assert.ok(rt.deps.engines.lightpanda);
      for (const name of ['chrome', 'firefox', 'webkit'] as const) {
        assert.equal(rt.deps.engines[name], undefined);
        const result = await rt.run(name, `engine('${name}'); open('about:blank'); shot()`);
        assert.equal(result.ok, false);
        assert.equal(result.images, undefined);
      }
    } finally {
      await rt.close();
    }
  }
});
