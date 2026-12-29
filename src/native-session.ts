import { createAgentsurf } from './index.ts';
import { liveAssertion } from './checks/expectloc.ts';
import { parseProfile, type Profile } from './profiles.ts';
import { SESSION_NS } from './session.ts';
import type { Surf, SurfOptions, SurfSession } from './native.mjs';

export async function createSurf(options: SurfOptions): Promise<Surf> {
  const chrome = options.engine === 'chrome';
  const rt = await createAgentsurf({
    store: 'memory:', cache: false, atlas: false, firefox: false, webkit: false,
    requireSandbox: true,
    viewport: options.viewport, budget: options.budget,
    env: { AGENTSURF_ALLOW_PRIVATE: options.allowPrivate ? '1' : '0', AGENTSURF_SETTLE: 'test' },
  });
  if (chrome && !(await rt.available('chrome'))) {
    await rt.close();
    throw new Error('Install Chrome or set AGENTSURF_CHROME to a Chromium executable');
  }

  const initial = new Map<string, Profile>();
  rt.deps.compactAssertions = true;
  rt.deps.beforeProgram = async (rc, steps) => {
    if (chrome && rc.rec.view.seq === 1) rc.rec.engine = 'chrome';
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
        async surf(program) {
          if (closing || closed) throw new Error('Session is closed');
          // Runtime serializes calls per session. Waiting for the last one drains the queue.
          const result = rt.run(id, program.toString());
          drained = result.then(() => {}, () => {});
          const { ok, text } = await result;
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
