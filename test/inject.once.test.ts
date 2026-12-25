// The check for text that reads like instructions looks at every line of a page: once per page, not once more for the
// question whether hidden text needs a browser to settle it (RunCtx.navigate).
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createRuntime } from '../src/runtime.ts';
import { parseHtml } from '../src/index.ts';
import { createJar, encodeForm } from '../src/net/index.ts';
import { createGuard, defaultPolicy } from '../src/guard/index.ts';
import { MemoryStore } from '../src/store/index.ts';
import type { Engine } from '../src/types.ts';

it('a page without doubtful text is scored once', async () => {
  const seen: string[] = [];
  const engine = (tier: string) =>
    ({
      tier, available: async () => true, close: async () => {}, release: async () => {}, live: () => false,
      open: async (_: unknown, req: { url: string }) => ({ url: req.url, status: 200, method: 'GET', contentType: 'text/html', bytes: 1, ms: 1, headers: {}, doc: parseHtml('<!doctype html><title>t</title><main><p>A line of text that is long enough to be scored</p></main>') }),
    }) as unknown as Engine;
  const rt = createRuntime({
    store: new MemoryStore(), engines: { wire: engine('wire') as never, chrome: engine('chrome') }, createJar, createGuard: (st) => createGuard(defaultPolicy('local'), st), encodeForm,
    scoreInjection: (t) => (seen.push(t), 0),
  });
  const r = await rt.run('s', "open('https://a.example/')", { interactive: true });
  assert.equal(r.stats.tier, 'wire', r.text);
  assert.equal(seen.filter((t) => t.startsWith('A line of text')).length, 1);
  await rt.close();
});
