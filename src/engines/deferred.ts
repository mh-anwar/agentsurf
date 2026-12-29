import type { ChromeEngine } from './chrome/engine.ts';
import type { Engine, Tier } from '../types.ts';
import { LIGHTPANDA_CAPS } from './lightpanda/caps.ts';

/** Keep driver modules out of HTTP-only programs. Concurrent first uses share one
 * initialization. Synchronous bookkeeping and closing unused engines stay free. */
export function deferredEngine(tier: Exclude<Tier, 'wire'>, factory: () => Promise<Engine>): Engine {
  let started: Promise<Engine> | undefined;
  let engine: Engine | undefined;
  let closing: Promise<void> | undefined;
  function get(): Promise<Engine> {
    if (closing) return Promise.reject(new Error(tier + ' engine closed'));
    return started ??= factory().then(value => engine = value, err => {
      started = undefined;
      throw err;
    });
  }
  const proxy: Engine = {
    tier,
    caps: tier === 'lightpanda' ? LIGHTPANDA_CAPS : undefined,
    available: async () => (await get()).available(),
    open: async (ctx, req) => (await get()).open(ctx, req),
    act: async (ctx, action, opts) => (await get()).act!(ctx, action, opts),
    snapshot: async (ctx, opts) => (await get()).snapshot!(ctx, opts),
    live: id => !!engine?.live?.(id),
    stats: () => engine?.stats?.() ?? { opens: 0, acts: 0, snapshots: 0 },
    release: async id => { await (await started)?.release(id); },
    close() {
      return closing ??= Promise.resolve(started).then(value => value?.close(), () => {});
    },
  };
  if (tier === 'ghost' || tier === 'chrome' || tier === 'lightpanda') {
    proxy.pageData = async (ctx, again) => (await get()).pageData!(ctx, again);
    proxy.prewarm = async (pages, ms) => (await get()).prewarm!(pages, ms);
  }
  if (tier === 'chrome' || tier === 'lightpanda') {
    proxy.crowded = () => !!engine?.crowded?.();
    proxy.problems = id => engine?.problems?.(id);
    proxy.takeGone = id => engine?.takeGone?.(id) ?? [];
    proxy.targets = async ctx => (await get()).targets!(ctx);
    proxy.adopt = async (ctx, targetId) => (await get()).adopt!(ctx, targetId);
  }
  // Diagnostic access to the Lightpanda server must not start it.
  if (tier === 'lightpanda') Object.assign(proxy, { browser: () => (engine as ChromeEngine | undefined)?.browser() });
  return proxy;
}
