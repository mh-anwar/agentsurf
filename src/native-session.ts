import { createAgentsurf } from './index.ts';
import { liveAssertion } from './checks/expectloc.ts';
import { profileFromState, type Profile } from './profiles.ts';
import { SESSION_NS, type SessionRecord } from './session.ts';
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
    env: {
      AGENTSURF_ALLOW_PRIVATE: options.allowPrivate ? '1' : '0', AGENTSURF_SETTLE: 'test',
      AGENTSURF_LIGHTPANDA: process.env.AGENTSURF_LIGHTPANDA, PATH: process.env.PATH,
    },
  });
  if (preferred && !(await rt.available(preferred))) {
    await rt.close();
    if (preferred === 'ghost') throw new Error('The ghost engine is not in this installation. Install agentsurf again.');
    if (preferred === 'lightpanda') throw new Error('Install Lightpanda or set AGENTSURF_LIGHTPANDA to its executable');
    throw new Error('Install Chrome or set AGENTSURF_CHROME to a Chromium executable');
  }

  const initial = new Map<string, Profile>();
  rt.deps.compactAssertions = true;
  rt.hooks.push({
    end(rc) {
      // Native calls don't print receipts. Append the changes before marking them
      // seen. The runtime's final finish() then has no duplicate writes to append.
      const ledger = rc.ctx.writes;
      if (!ledger) return;
      rc.evidence?.finish(ledger);
      ledger.receipt();
    },
  });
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
  function start(profile?: Profile): SurfSession {
    if (closing) throw new Error('AgentSurf is closed');
    const id = 'session-' + ++next;
    if (profile) initial.set(id, profile);
    let drained = Promise.resolve();
    let closed: Promise<void> | undefined;

    // Snapshots belong in the same queue as navigation and logout. A rejected
    // operation does not poison the next call or prevent cleanup.
    function enqueue<T>(task: () => Promise<T>): Promise<T> {
      if (closing || closed) return Promise.reject(new Error('Session is closed'));
      const result = drained.then(task);
      drained = result.then(() => {}, () => {});
      return result;
    }

    const session: SurfSession = {
      async run(program, call = {}) {
        const source = program.toString();
        const options = { signal: call.signal, budget: budget(call.budget), textScripts: true, evidence: call.evidence };
        if (options.evidence !== undefined && typeof options.evidence !== 'boolean') throw new TypeError('evidence must be a boolean');
        const { ok, text, stats, images, evidence } = await enqueue(() => rt.run(id, source, options));
        const { tier, steps, ms, tokens, fetches } = stats;
        if (tier === 'firefox' || tier === 'webkit') throw new Error('Unexpected browser in native session');
        return {
          ok, text, stats: { tier, steps, ms, tokens, fetches },
          ...(images ? { images } : {}),
          ...(evidence ? { evidence } : {}),
        };
      },
      async surf(program, call) {
        const { ok, text } = await session.run(program, call);
        if (!ok) throw new Error(text);
        return text;
      },
      fork() {
        return enqueue(async () => {
          const seed = initial.get(id);
          if (seed) return start(structuredClone(seed));
          const rec = await rt.deps.store.get<SessionRecord>(SESSION_NS, id);
          // Select only the two profile fields. Never inherit approvals, pending
          // writes, tabs, page contents, routes or any other session history.
          if (!rec || (!rec.cookies.length && !Object.keys(rec.storage).length)) return start();
          return start(structuredClone({ cookies: rec.cookies, storage: rec.storage }));
        });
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
  }
  return {
    newSession({ storageState } = {}) {
      return start(storageState === undefined ? undefined : profileFromState(storageState, 'sdk'));
    },
    close() {
      return closing ??= Promise.all([...sessions].map(s => s.close())).then(() => {}).finally(() => rt.close());
    },
  };
}
