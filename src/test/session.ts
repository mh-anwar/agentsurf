// The caller owns the browser. One fixture owns one isolated context and one agentsurf runtime.
import type { Browser } from 'playwright-core';
import type { SurfTest, SurfTestOptions } from './public.mjs';
export type { SurfTest, SurfTestOptions } from './public.mjs';
import { createAgentsurf } from '../index.ts';
import { createTestEngine } from '../engines/playwright/engine.ts';

export async function createSurfTest(browser: Browser, options: SurfTestOptions = {}): Promise<SurfTest> {
  const type = browser.browserType().name();
  const tier = type === 'chromium' ? 'chrome' : type;
  if (tier !== 'chrome' && tier !== 'firefox' && tier !== 'webkit') throw new Error('Unsupported browser');
  const context = await browser.newContext({ ...options.context, serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    const engine = await createTestEngine(tier, browser, page);
    const rt = await createAgentsurf({
      browser: tier, store: 'memory:', cache: false, atlas: false,
      ghost: false, lightpanda: false, chrome: false, firefox: false, webkit: false,
      env: { AGENTSURF_ALLOW_PRIVATE: options.allowPrivate ? '1' : '0' },
    }, engine);
    // Recompile after external actions without navigating or discarding in-page state.
    rt.deps.beforeProgram = async (rc) => {
      rc.rec.engine = tier;
      const loaded = await engine.snapshot(rc.ctx);
      rc.setPage(await rc.toPage(loaded, tier), { push: false });
    };
    let closed = false;
    return {
      page, context,
      async surf(program) {
        if (closed || page.isClosed()) throw new Error('The test page is closed');
        const result = await rt.run('fixture', program);
        if (!result.ok) throw new Error(result.text);
        return result.text;
      },
      async close() {
        if (closed) return;
        closed = true;
        try { await rt.close(); } finally { await context.close(); }
      },
    };
  } catch (error) {
    await context.close().catch(() => {});
    throw error;
  }
}
