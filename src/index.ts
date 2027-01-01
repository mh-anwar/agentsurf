// Composition root: wires the modules into one Runtime. Everything else in src/ depends on
// interfaces only; this is the single place that knows the concrete pieces.

import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { accessSync, constants, mkdirSync, statSync } from 'node:fs';
import { BROWSERS, createRuntime, type RuntimeImpl, type RuntimeOptions } from './runtime.ts';
import { deferredEngine } from './engines/deferred.ts';
import { findDevice } from './devices.ts';
import { createJar, createWireEngine, encodeForm } from './net/index.ts';
import { createGuard, isPublicAddress, loadPolicy, scoreInjection, type Policy } from './guard/index.ts';
import { openStore } from './store/index.ts';
import { mineEmbedded, readBody } from './readers/index.ts';
import { search, toBlocks } from './search/index.ts';
import { AwError, type Atlas, type Engine, type Store, type Tier } from './types.ts';

import { register as registerExtract } from './extract/index.ts';
import { register as registerChecks } from './checks/index.ts';
import { register as registerPrograms } from './programs/index.ts';
import { register as registerSchedule } from './schedule/index.ts';
import { register as registerSitemap } from './sitemap/index.ts';
import { register as registerExtractPages } from './extract/pages.ts';
import { register as registerPictures } from './pictures/index.ts';
import { register as registerDocs } from './docs/index.ts';
import { register as registerLooks } from './looks.ts';
import { register as registerPagedata } from './pagedata/index.ts';
import { register as registerNextstep } from './nextstep.ts';
import { register as registerArchive } from './archive.ts';
import { register as registerSitemem } from './sitemem/index.ts';

export interface AgentsurfConfig extends RuntimeOptions {
  /** store URL (memory:, file:/path, sqlite:/path, redis://…, tiered+…) or a Store. Default: sqlite in ~/.agentsurf */
  store?: string | Store;
  policy?: Policy;
  /** which script engines to use: 'auto' = when available on this machine (default) */
  ghost?: boolean | 'auto';
  /** Never retry a failed Chrome launch without its sandbox. */
  requireSandbox?: boolean;
  chrome?: boolean | 'auto';
  /** the Lightpanda browser (a separate binary, AGENTSURF_LIGHTPANDA); 'auto' = when its binary is found */
  lightpanda?: boolean | 'auto';
  /** Firefox and WebKit through Playwright (needs playwright-core and its browser builds); 'auto' = when installed */
  firefox?: boolean | 'auto';
  webkit?: boolean | 'auto';
  /** the real browser automatic escalation uses: chrome (default), firefox, or webkit / safari (AGENTSURF_BROWSER) */
  browser?: 'chrome' | 'firefox' | 'webkit';
  /** share fetched public pages between sessions (default true) */
  cache?: boolean;
  /** learn per-site facts and reuse them across sessions (default true) */
  atlas?: boolean;
  /** profile() may load a sign-in from a file path (agentsurf test sets it) */
  profileFiles?: boolean;
  /** remote Chromium DevTools endpoint instead of launching one (ws://… or http://host:port) */
  cdp?: string;
  /**
   * With `cdp`: open pages in that browser's default context, the user's own profile and logins
   * (AGENTSURF_CDP_SHARED=1). Off by default: each session otherwise gets an isolated context.
   */
  cdpShared?: boolean;
  /**
   * Use the user's own Chrome through the agentsurf browser extension (AGENTSURF_EXTENSION=1): pages
   * open as tabs in their profile, with their sign-ins. Needs the extension from extension/.
   */
  extension?: boolean;
  /** proxy for all traffic: http://[user:pass@]host:port (all engines) or socks5://host:port (chrome only) */
  proxy?: string;
  /** browser window size, default 1280x800 */
  viewport?: { width: number; height: number };
  /** accept invalid TLS certificates in the browser */
  ignoreHttpsErrors?: boolean;
  env?: Record<string, string | undefined>;
}

/**
 * AGENTSURF_FAST_SETTLE (chrome): `0` turns it off. On by default: a page whose DOM keeps changing for 1 s with the network
 * idle is read as a snapshot then, not after the 3 s cap. AGENTSURF_FAST_SETTLE_NOISY_MS sets that 1 s;
 * AGENTSURF_FAST_SETTLE_GATE_MS > 0 also ends an action's settle that long after it when it started no request or
 * navigation (off by default: measured, a 150 ms gate saved ~150 ms per click but missed a fetch started by a 250 ms
 * timer in 3 of 5 clicks, which the 300 ms network-quiet window catches).
 */
export function fastSettle(env: Record<string, string | undefined>): { noisyMs: number; gateMs: number } | undefined {
  if (/^(0|false|no|off)$/i.test(env.AGENTSURF_FAST_SETTLE ?? '')) return undefined;
  const num = (v: string | undefined, d: number) => (/^\d{1,5}$/.test(v ?? '') ? Number(v) : d);
  const noisyMs = num(env.AGENTSURF_FAST_SETTLE_NOISY_MS, 1000);
  const gateMs = num(env.AGENTSURF_FAST_SETTLE_GATE_MS, 0);
  return noisyMs || gateMs ? { noisyMs, gateMs } : undefined;
}

export function defaultStoreUrl(env: Record<string, string | undefined> = process.env): string {
  if (env.AGENTSURF_STORE) return env.AGENTSURF_STORE;
  const dir = env.AGENTSURF_HOME ?? join(homedir(), '.agentsurf');
  mkdirSync(dir, { recursive: true });
  return 'sqlite:' + join(dir, 'state.db');
}

function hasYgg(path = ''): boolean {
  return path.split(delimiter).some((dir) => {
    if (!dir) return false;
    const file = join(dir, process.platform === 'win32' ? 'ygg.exe' : 'ygg');
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

export async function createAgentsurf(config: AgentsurfConfig = {}, testEngine?: Engine): Promise<RuntimeImpl> {
  const env = config.env ?? process.env;
  const policy = config.policy ?? loadPolicy(env);
  let store: Store;
  if (typeof config.store === 'object') store = config.store;
  else {
    const url = config.store ?? defaultStoreUrl(env);
    try {
      store = await openStore(url);
    } catch (e) {
      if (config.store || env.AGENTSURF_STORE) throw e;
      store = await openStore('memory:'); // no sqlite in this Node: keep working, without persistence
    }
  }

  const proxy = config.proxy ?? env.AGENTSURF_PROXY ?? undefined;
  const socks = !!proxy && /^socks/i.test(proxy);
  const ignoreHttpsErrors = config.ignoreHttpsErrors || /^(1|true|yes|on)$/i.test(env.AGENTSURF_IGNORE_HTTPS_ERRORS ?? '');
  const wire = createWireEngine({
    proxy: proxy && !socks ? proxy : undefined,
    checkAddress: policy.allowPrivate ? undefined : (ip: string) => isPublicAddress(ip),
    cache: config.cache === false ? undefined : store,
    // Only suggest a configured browser. Don't start one or suggest a retry with validation disabled.
    tlsBrowser: ignoreHttpsErrors ? undefined : () => browser && engines[browser] ? browser : BROWSERS.find(b => engines[b]),
  });
  const engines: Partial<Record<Tier, Engine>> & { wire: Engine } = { wire };
  /** every session's browser pages are in the user's own browser (the extension, or a shared debugging port) */
  let userBrowser = false;

  // the browser's settle windows, window size, proxy and downloads: shared by chrome and lightpanda (both driven over CDP)
  const vp = /^(\d{3,4})\s*[x,]\s*(\d{3,4})$/.exec(env.AGENTSURF_VIEWPORT ?? '');
  const dl = env.AGENTSURF_DOWNLOADS;
  const common = {
    proxy: proxy ? proxy.replace(/\/\/[^@/]*@/, '//') : undefined,
    viewport: config.viewport ?? (vp ? { width: Number(vp[1]), height: Number(vp[2]) } : undefined),
    downloadDir: dl === 'off' || dl === '0' ? (false as const) : dl || undefined,
    // AGENTSURF_IMAGES=1 downloads every page's pictures, 0 only those a screenshot or a layout check needs; unset, local
    // pages have theirs from the start too (src/engines/pictures.ts)
    images: /^(1|true|yes|on)$/i.test(env.AGENTSURF_IMAGES ?? '') ? true : /^(0|false|no|off)$/i.test(env.AGENTSURF_IMAGES ?? '') ? false : undefined,
    // AGENTSURF_SETTLE=test (agentsurf test sets it): a short quiet window after each action, because every assertion
    // and every step target waits for what it needs; an agent reading a page gets the longer default
    ...(/^(test|fast)$/i.test(env.AGENTSURF_SETTLE ?? '') ? { netQuietMs: 80, domQuietMs: 50 } : {}),
    // AGENTSURF_SETTLE_NET_MS / AGENTSURF_SETTLE_DOM_MS: the quiet windows set directly (measuring their cost, docs/research/WALLTIME.md)
    ...(/^\d{1,4}$/.test(env.AGENTSURF_SETTLE_NET_MS ?? '') ? { netQuietMs: Number(env.AGENTSURF_SETTLE_NET_MS) } : {}),
    ...(/^\d{1,4}$/.test(env.AGENTSURF_SETTLE_DOM_MS ?? '') ? { domQuietMs: Number(env.AGENTSURF_SETTLE_DOM_MS) } : {}),
    fastSettle: fastSettle(env),
  };

  const want = (v: boolean | 'auto' | undefined, envName: string) => (v === undefined ? env[envName] !== '0' && env[envName] !== 'off' : v !== false);
  if (want(config.ghost, 'AGENTSURF_GHOST')) {
    engines.ghost = deferredEngine('ghost', async () => {
      const mod = await import('./engines/ghost/index.ts');
      // ghost page requests go through the wire engine's connection pool and its address check
      return mod.createGhostEngine({ fetch: mod.defaultFetch({ dispatcher: wire.dispatcher }) });
    });
  }
  const noBrowser = /^(1|true|yes|on)$/i.test(env.AGENTSURF_NO_BROWSER ?? '');
  if (!noBrowser && want(config.chrome, 'AGENTSURF_CHROME_ENGINE')) {
    // The user's own browser through the agentsurf extension is a shared DevTools endpoint found through
    // the bridge. AGENTSURF_EXTENSION=1 sends every session there; otherwise a session asks with engine('mine').
    const viaExtension = config.extension ?? /^(1|true|yes|on)$/i.test(env.AGENTSURF_EXTENSION ?? '');
    if (viaExtension) void import('./bridge/hub.ts').then((m) => m.bridgeEndpoint(env)).catch(() => {}); // listen now, so the extension is connected by the first call
    userBrowser = viaExtension || (!!(config.cdp ?? env.AGENTSURF_CDP) && (config.cdpShared ?? /^(1|true|yes|on)$/i.test(env.AGENTSURF_CDP_SHARED ?? '')));
    engines.chrome = deferredEngine('chrome', async (): Promise<Engine> => {
      const mod = await import('./engines/chrome/index.ts');
      const isolated = mod.createChromeEngine({
        ...common,
        localMedia: env.AGENTSURF_LOCAL_MEDIA === '1' && policy.mode === 'local' && policy.allowPrivate,
        noSandbox: config.requireSandbox ? false : undefined,
        endpoint: viaExtension ? 'extension:' : config.cdp ?? env.AGENTSURF_CDP,
        shared: viaExtension || (config.cdpShared ?? /^(1|true|yes|on)$/i.test(env.AGENTSURF_CDP_SHARED ?? '')),
        args: ignoreHttpsErrors ? ['--ignore-certificate-errors'] : undefined,
      });
      let own: Engine | undefined;
      const mine = () => (own ??= mod.createChromeEngine({ ...common, proxy: undefined, endpoint: 'extension:', shared: true }));
      const pick = (ctx: { own?: boolean }) => (ctx.own && !viaExtension ? mine() : isolated);
      return {
        tier: 'chrome',
        available: () => isolated.available(),
        open: (ctx, req) => pick(ctx).open(ctx, req),
        act: (ctx, action, o) => pick(ctx).act!(ctx, action, o),
        snapshot: (ctx, o) => pick(ctx).snapshot!(ctx, o),
        live: (id) => !!isolated.live?.(id) || !!own?.live?.(id),
        pageData: (ctx, again) => pick(ctx).pageData!(ctx, again),
        // console errors and failed requests: the isolated browser's first, then the user's own (evidence on a failure,
        // and what closed pages collected)
        problems: (id) => isolated.problems?.(id) ?? own?.problems?.(id),
        takeGone: (id) => [...(isolated.takeGone?.(id) ?? []), ...(own?.takeGone?.(id) ?? [])],
        // only the user's own browser has tabs to take over
        targets: async (ctx) => (viaExtension || ctx.own ? (await pick(ctx).targets?.(ctx)) ?? [] : []),
        adopt: (ctx, targetId) => {
          const e = pick(ctx);
          if (!e.adopt) throw new AwError('unsupported', 'this engine cannot take over a tab');
          return e.adopt(ctx, targetId);
        },
        release: async (id) => {
          await Promise.all([isolated.release(id), own?.release(id)]);
        },
        close: async () => {
          await Promise.all([isolated.close(), own?.close()]);
        },
        stats: () => isolated.stats?.() ?? {},
        crowded: () => !!isolated.crowded?.(),
        // the isolated browser only: the user's own (engine('mine')) is never started ahead of need
        prewarm: (pages, keepMs) => isolated.prewarm(pages, keepMs),
      };
    });
  }

  // Lightpanda: a separate binary (JS + DOM, no layout or pixels) driven over CDP; available() = the binary was found.
  // Interactive text reads can choose it automatically. AGENTSURF_LIGHT selects it for other eligible calls too.
  if (want(config.lightpanda, 'AGENTSURF_LIGHTPANDA')) {
    engines.lightpanda = deferredEngine('lightpanda', async () => {
      const mod = await import('./engines/lightpanda/engine.ts');
      // the proxy as configured: lightpanda cannot answer proxy auth, so it refuses one with credentials (chrome's copy has them stripped)
      return mod.createLightpandaEngine({ ...common, proxy, env, allowPrivate: !!policy.allowPrivate });
    });
  }

  // Firefox and WebKit: creating them costs nothing; playwright-core is loaded the first time one is asked for
  for (const b of ['firefox', 'webkit'] as const) {
    if (noBrowser || !want(config[b], b === 'firefox' ? 'AGENTSURF_FIREFOX_ENGINE' : 'AGENTSURF_WEBKIT_ENGINE')) continue;
    engines[b] = deferredEngine(b, async () => {
      const mod = await import('./engines/playwright/index.ts');
      return mod.createPlaywrightEngine({ browser: b, images: common.images, proxied: !!proxy });
    });
  }
  if (testEngine) engines[testEngine.tier] = testEngine;
  const asked = String(config.browser ?? env.AGENTSURF_BROWSER ?? '').toLowerCase().trim();
  const browser = asked === 'safari' ? 'webkit' : asked === 'firefox' || asked === 'webkit' || asked === 'chrome' ? asked : undefined;
  const lightAsked = String(config.light ?? env.AGENTSURF_LIGHT ?? '').toLowerCase().trim();
  const light = lightAsked === 'ghost' || lightAsked === 'lightpanda' || lightAsked === 'auto' ? lightAsked : undefined;

  let atlas: Atlas | undefined;
  if (config.atlas !== false && env.AGENTSURF_ATLAS !== '0') {
    try {
      const mod = await import('./atlas/index.ts');
      atlas = mod.createAtlas(store);
    } catch {
      // atlas module absent
    }
  }

  const rt = createRuntime({
    store,
    engines,
    createJar,
    createGuard: (state, _id, ask, signedIn, owner) => createGuard(policy, state, { ask, signedIn, owner }),
    encodeForm,
    readBody,
    mineEmbedded,
    search: (q, o) => search(q, o),
    searchBlocks: (results, q) => toBlocks(results, q),
    atlas,
    scoreInjection: (t) => scoreInjection(t).score,
    options: {
      budget: config.budget ?? (env.AGENTSURF_BUDGET ? Number(env.AGENTSURF_BUDGET) : undefined),
      timeoutMs: config.timeoutMs,
      runTimeoutMs: config.runTimeoutMs,
      userAgent: config.userAgent ?? env.AGENTSURF_USER_AGENT,
      hasYgg: hasYgg(env.PATH),
      yggAgent: config.yggAgent ?? env.AGENTSURF_YGG_AGENT,
      defaultEngine: socks || config.yggAgent || env.AGENTSURF_YGG_AGENT ? 'chrome' : undefined,
      emulate: env.AGENTSURF_DEVICE ? findDevice(env.AGENTSURF_DEVICE)?.emu : undefined,
      sessionTtlSec: config.sessionTtlSec,
      profileFiles: config.profileFiles,
      targetWaitMs: /^(test|fast)$/i.test(env.AGENTSURF_SETTLE ?? '') ? 5000 : 0,
      // AGENTSURF_GHOST_TRY_MS: what the light script engine gets before the real browser is tried (0 = the whole call);
      // AGENTSURF_GHOST_SKIP=0: always try it, however heavy the page looks
      ghostTryMs: /^\d{1,6}$/.test(env.AGENTSURF_GHOST_TRY_MS ?? '') ? Number(env.AGENTSURF_GHOST_TRY_MS) : undefined,
      ghostSkip: !/^(0|false|no|off)$/i.test(env.AGENTSURF_GHOST_SKIP ?? ''),
      // AGENTSURF_LIGHTPANDA_TRY_MS: the same for lightpanda (default: as ghost's)
      lightpandaTryMs: /^\d{1,6}$/.test(env.AGENTSURF_LIGHTPANDA_TRY_MS ?? '') ? Number(env.AGENTSURF_LIGHTPANDA_TRY_MS) : undefined,
      light,
      secretNames: policy.secrets.map((x) => x.name),
      secretOrigins: Object.fromEntries(policy.secrets.map((x) => [x.name.toLowerCase(), x.origins])),
      // AGENTSURF_REPEATS=allow: a request is sent again without a stop also when the first answer was unclear
      oneCall: config.oneCall,
      stopRepeats: !/^(?:allow|0|off|false|no)$/i.test(env.AGENTSURF_REPEATS ?? ''),
      browser,
      userBrowser,
      // drop() reads files from the downloads folder, AGENTSURF_FILES (a path list) and the working directory
      fileRoots: [
        env.AGENTSURF_DOWNLOADS && !/^(off|0)$/.test(env.AGENTSURF_DOWNLOADS) ? env.AGENTSURF_DOWNLOADS : join(env.AGENTSURF_HOME ?? join(homedir(), '.agentsurf'), 'downloads'),
        ...(env.AGENTSURF_FILES ?? '').split(delimiter).filter(Boolean),
      ],
    },
  });

  // Register in order. Several packs wrap verbs installed by earlier ones.
  registerExtract(rt);
  registerChecks(rt, env);
  registerPrograms(rt, env);
  registerSchedule(rt, env);
  registerSitemap(rt);
  registerExtractPages(rt); // after sitemap: both wrap collect
  registerPictures(rt, env);
  registerDocs(rt);
  registerLooks(rt);
  registerPagedata(rt); // after extract: wraps find and records
  registerNextstep(rt); // after pagedata: the page's own data goes first
  registerArchive(rt); // after checks and docs: wraps the steps that fill in forms
  if (atlas) registerSitemem(rt, env);
  return rt;
}

export { createRuntime, RuntimeImpl, RunCtx, normalizeUrl } from './runtime.ts';
export type { RuntimeDeps, RuntimeOptions, VerbHandler } from './runtime.ts';
export { parseProgram } from './dsl.ts';
export { compile } from './compile.ts';
export { parseHtml } from './parse.ts';
export { renderView, renderFind, renderRead } from './render.ts';
export { estimateTokens } from './tokens.ts';
export { TOOL } from './tooldoc.ts';
export * from './types.ts';
