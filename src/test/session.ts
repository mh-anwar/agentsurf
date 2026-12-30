// The caller owns the browser. One fixture owns one isolated context and one agentsurf runtime.
import type { Browser } from 'playwright-core';
import type { SurfTest, SurfTestOptions } from './public.mjs';
export type { SurfTest, SurfTestOptions, SurfTestForkOptions } from './public.mjs';
import { liveAssertion } from '../checks/expectloc.ts';
import { createAgentsurf } from '../index.ts';
import { createTestEngine } from '../engines/playwright/engine.ts';
import { fixtureOrigin, restrictFixture } from './origin.ts';
import { preflightPrograms } from '../programs/index.ts';
import { checkFixtureStep } from '../writes/index.ts';

export async function createSurfTest(browser: Browser, options: SurfTestOptions = {}): Promise<SurfTest> {
  const origin = fixtureOrigin(options);
  const type = browser.browserType().name();
  const tier = type === 'chromium' ? 'chrome' : type;
  if (tier !== 'chrome' && tier !== 'firefox' && tier !== 'webkit') throw new Error('Unsupported browser');
  const context = await browser.newContext({ ...options.context, serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    const engine = await createTestEngine(tier, browser, page);
    if (origin) {
      // A script button may have no declared destination. Apply this even before
      // the first surf() and fall through to the driver's existing route inside.
      await context.route(url => url.origin !== origin, route => route.abort('blockedbyclient'));
    }
    const env = { AGENTSURF_ALLOW_PRIVATE: options.allowPrivate || origin ? '1' : '0' };
    const rt = await createAgentsurf({
      browser: tier, store: 'memory:', cache: false, atlas: false,
      ghost: false, lightpanda: false, chrome: false, firefox: false, webkit: false,
      env,
    }, engine);
    if (origin) restrictFixture(rt.deps, origin, page);
    // Recompile after external actions without navigating or discarding in-page state.
    // Calls for one fixture are serialized by the runtime. Always query the live DOM,
    // even if an input property changed without firing a DOM mutation.
    let locatorOnly = false;
    rt.deps.compactAssertions = true;
    rt.deps.testFixture = true;
    rt.deps.beforeProgram = async (rc, steps) => {
      const limited = steps.every(liveAssertion);
      locatorOnly = false;
      preflightPrograms(steps, env, checkFixtureStep);
      rc.rec.engine = tier;
      const loaded = await engine.snapshot(rc.ctx, { locatorOnly: limited });
      rc.setPage(await rc.toPage(loaded, tier), { push: false });
      locatorOnly = limited;
    };
    rt.hooks.push({
      async end(rc, ok) {
        if (!ok && locatorOnly && rc.rec.page) await rc.reread();
      },
    });
    // A snapshot must run between the programs ahead of and behind it, even
    // when the caller starts all three before awaiting any of them.
    const baseURL = options.context?.baseURL;
    let drained = Promise.resolve();
    let closing: Promise<void> | undefined;
    function enqueue<T>(task: () => Promise<T>): Promise<T> {
      if (closing || page.isClosed()) return Promise.reject(new Error('The test page is closed'));
      const result = drained.then(task);
      drained = result.then(() => {}, () => {});
      return result;
    }
    return {
      page, context,
      surf(program) {
        return enqueue(async () => {
          const result = await rt.run('fixture', program);
          if (!result.ok) throw new Error(result.text);
          return result.text;
        });
      },
      fork({ indexedDB = false, context: next, ...settings } = {}) {
        return enqueue(async () => {
          // Read live browser storage, including sign-ins performed through page.
          // Start fresh for permissions, approval rules and recording files.
          const storageState = await context.storageState({ indexedDB });
          return createSurfTest(browser, { ...settings, context: { baseURL, ...next, storageState } });
        });
      },
      close() {
        return closing ??= drained.then(async () => {
          try { await rt.close(); } finally { await context.close(); }
        });
      },
    };
  } catch (error) {
    await context.close().catch(() => {});
    throw error;
  }
}
