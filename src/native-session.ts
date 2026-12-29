import { createAgentsurf } from './index.ts';
import { liveAssertion } from './checks/expectloc.ts';
import { parseProfile, type Profile } from './profiles.ts';
import { SESSION_NS } from './session.ts';
import type { Surf, SurfOptions, SurfSession } from './native.mjs';

function budget(n?: number) {
  if (n !== undefined && (!Number.isInteger(n) || n < 200 || n > 30000)) throw new RangeError('Use a budget from 200 to 30000 tokens');
  return n;
}

export async function createSurf(options: SurfOptions): Promise<Surf> {
  const engine = options.engine === 'auto' ? undefined : options.engine;
  const preferred = engine ?? (options.viewport ? 'chrome' : undefined);
  const rt = await createAgentsurf({
    store: 'memory:', cache: false, atlas: false, firefox: false, webkit: false,
    requireSandbox: true,
    chrome: !engine || engine === 'chrome',
    ghost: !engine || engine === 'ghost',
    lightpanda: !engine || engine === 'lightpanda',
    viewport: options.viewport, budget: budget(options.budget),
    env: { AGENTSURF_ALLOW_PRIVATE: options.allowPrivate ? '1' : '0', AGENTSURF_SETTLE: 'test',
      AGENTSURF_LIGHTPANDA: process.env.AGENTSURF_LIGHTPANDA, PATH: process.env.PATH },
  });
  if (preferred && !(await rt.available(preferred))) {
    await rt.close();
    if (preferred === 'ghost') throw new Error('Ghost requires jsdom. Install the optional dependencies.');
    if (preferred === 'lightpanda') throw new Error('Install Lightpanda or set AGENTSURF_LIGHTPANDA to its executable');
    throw new Error('Install Chrome or set AGENTSURF_CHROME to a Chromium executable');
  }

  const initial = new Map<string, Profile>();
  rt.deps.compactAssertions = true;
  rt.deps.beforeProgram = async (rc, steps) => {
    if (preferred && rc.rec.view.seq === 1) rc.rec.engine = preferred;
    const profile = initial.get(rc.rec.id);
    if (profile) {
      rc.applyProfile('storageState', profile);
      initial.delete(rc.rec.id);
    }
    if (rc.rec.page?.tier === 'chrome' && steps.every(liveAssertion)) return;
    // A script can change text or navigate between calls without an AgentSurf action.
    if (rc.isLive() && (steps[0]?.verb === 'expect' || steps[0]?.verb === 'view')) await rc.reread();
  };
  const sessions = new Set<SurfSession>();
  let next = 0;
  let closing: Promise<void> | undefined;
  return {
    newSession({ storageState } = {}) {
      if (closing) throw new Error('AgentSurf is closed');
      const id = 'session-' + ++next;
      if (storageState) initial.set(id, parseProfile(JSON.stringify(storageState)));
      let drained = Promise.resolve();
      let closed: Promise<void> | undefined;
      const session: SurfSession = {
        async run(program, call = {}) {
          if (closing || closed) throw new Error('Session is closed');
          // Runtime serializes calls per session. Waiting for the last one drains the queue.
          const result = rt.run(id, program.toString(), { signal: call.signal, budget: budget(call.budget) });
          drained = result.then(() => {}, () => {});
          const { ok, text, stats, images } = await result;
          const { tier, steps, ms, tokens, fetches } = stats;
          if (tier === 'firefox' || tier === 'webkit') throw new Error('Unexpected browser in native session');
          return { ok, text, stats: { tier, steps, ms, tokens, fetches }, ...(images ? { images } : {}) };
        },
        async surf(program, call) {
          const { ok, text } = await session.run(program, call);
          if (!ok) throw new Error(text);
          return text;
        },
        close() {
          return closed ??= drained.then(async () => {
            initial.delete(id);
            await rt.letGo(id);
            await rt.deps.store.del(SESSION_NS, id);
            sessions.delete(session);
          });
        },
      };
      sessions.add(session);
      return session;
    },
    close() {
      return closing ??= Promise.all([...sessions].map(s => s.close())).then(() => {}).finally(() => rt.close());
    },
  };
}
