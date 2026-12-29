// The caller owns the browser. One fixture owns one isolated context and one agentsurf runtime.
import type { Browser } from 'playwright-core';
import type { SurfTest, SurfTestOptions } from './public.mjs';
export type { SurfTest, SurfTestOptions } from './public.mjs';
import type { Step } from '../dsl.ts';
import { wantsLocator } from '../checks/expectloc.ts';
import { CHECK_KEYS } from '../checks/keys.ts';
import { createAgentsurf } from '../index.ts';
import { createTestEngine } from '../engines/playwright/engine.ts';

function liveAssertion({ verb, opts }: Step): boolean {
  if (verb !== 'expect' || opts.url !== undefined || opts.url_regex !== undefined || opts.title !== undefined) return false;
  return !CHECK_KEYS.some((k) => opts[k] !== undefined) && wantsLocator(opts, {});
}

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
    // Calls for one fixture are serialized by the runtime. Always query the live DOM,
    // even if an input property changed without firing a DOM mutation.
    let locatorOnly = false;
    let checks = 0;
    rt.deps.beforeProgram = async (rc, steps) => {
      checks = steps.every((step) => step.verb === 'expect') ? steps.length : 0;
      const limited = checks > 0 && steps.every(liveAssertion);
      locatorOnly = false;
      rc.rec.engine = tier;
      const loaded = await engine.snapshot(rc.ctx, { locatorOnly: limited });
      rc.setPage(await rc.toPage(loaded, tier), { push: false });
      locatorOnly = limited;
    };
    rt.hooks.push({
      async end(rc, ok) {
        // Successful assertions need no implicit page dump. Keep the full context
        // when a check fails, and for every program that actually asks to read it.
        if (ok && checks === 1) rc.emit('ok');
        if (ok && checks > 1) rc.stale = false; // runtime prints the sequence of passed steps
        if (!ok && locatorOnly && rc.rec.page) await rc.reread();
      },
    });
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
