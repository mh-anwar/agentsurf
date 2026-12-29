import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPlaywrightEngine } from '../src/engines/playwright/index.ts';
import { makeCtx } from './chrome.helpers.ts';

for (const browser of ['firefox', 'webkit'] as const) {
  test(`${browser} launches the same custom executable that availability detected`, async t => {
    const key = 'AGENTSURF_' + browser.toUpperCase();
    const previous = process.env[key];
    // An existing path for discovery. The stub never starts a process.
    process.env[key] = process.execPath;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    let launched: string | undefined;
    const engine = createPlaywrightEngine({
      browser,
      loader: async () => ({ [browser]: {
        launch: async (options: { executablePath?: string }) => {
          launched = options.executablePath;
          throw new Error('stopped after launch options');
        },
      } }),
    });
    t.after(() => engine.close());
    assert.equal(await engine.available(), true);
    await assert.rejects(engine.open(makeCtx('custom-path'), { url: 'https://example.test/' }), /stopped after launch options/);
    assert.equal(launched, process.execPath);
  });
}
