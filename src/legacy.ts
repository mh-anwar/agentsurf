// agentsurf was called agentweb before its first npm release (npm refused that name as too close to "agent-web").
// Setups made under the old name keep working: AGENTWEB_* settings are read as AGENTSURF_* when those are not set,
// and an existing ~/.agentweb (state, profiles, engines, keys) becomes ~/.agentsurf the first time agentsurf runs.
// Imported first by the CLI and the library, so everything after it only ever sees the new names.

import { existsSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const LEGACY_NAME = 'agentweb';
const OLD = 'AGENTWEB_';
const NEW = 'AGENTSURF_';

/** Copy AGENTWEB_* settings to AGENTSURF_* (a value already set under the new name wins) and move the old home. */
export function adoptLegacyName(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): void {
  for (const k of Object.keys(env)) {
    if (!k.startsWith(OLD)) continue;
    const nk = NEW + k.slice(OLD.length);
    if (env[nk] === undefined) env[nk] = env[k];
  }
  if (env.AGENTSURF_HOME) return;
  const oldHome = join(home, '.' + LEGACY_NAME);
  const newHome = join(home, '.agentsurf');
  if (existsSync(newHome) || !existsSync(oldHome)) return;
  try {
    renameSync(oldHome, newHome);
  } catch {
    env.AGENTSURF_HOME = oldHome; // could not move it (another process, permissions): keep using it where it is
  }
}

adoptLegacyName();
