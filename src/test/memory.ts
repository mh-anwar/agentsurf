// The engine memory of `agentsurf test`: which engine each page of a site needed, kept between runs (engines.json, a week
// at most) so a suite does not re-learn it every time. Light engines (ghost, lightpanda) are remembered per engine: a page
// that passed on ghost says nothing about lightpanda and the other way round, so a run only uses the hints of the engine
// in its light slot and keeps the others in the file for a run that has them.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isLight, type RuntimeImpl } from '../runtime.ts';

export const MEMORY_WEEK = 7 * 86400_000;
const TIERS = new Set(['ghost', 'lightpanda', 'chrome', 'firefox', 'webkit']);

export interface TierMemory {
  /** when each remembered page was first seen */
  seenAt: Map<string, number>;
  /** fresh light-engine entries this run does not use (the other light engine's), written back unchanged */
  otherLight: Map<string, { tier: string; at: number }>;
}

/** Read the memory file into rt.tierHints (what this run uses) and the rest into the returned state. Never throws. */
export function loadTierMemory(file: string, rt: Pick<RuntimeImpl, 'ladder' | 'tierHints'>, now = Date.now()): TierMemory {
  const mem: TierMemory = { seenAt: new Map(), otherLight: new Map() };
  const slot = rt.ladder.find(isLight);
  try {
    for (const [origin, v] of Object.entries(JSON.parse(readFileSync(file, 'utf8')) as Record<string, { tier: string; at: number }>)) {
      mem.seenAt.set(origin, v.at);
      if (now - v.at >= MEMORY_WEEK || !TIERS.has(v.tier)) continue;
      if (isLight(v.tier as never) && v.tier !== slot) mem.otherLight.set(origin, v);
      else rt.tierHints.set(origin, v.tier as never);
    }
  } catch {}
  return mem;
}

/** Write what this run learned (plus the other light engine's entries it did not touch). Never throws. */
export function saveTierMemory(file: string, rt: Pick<RuntimeImpl, 'tierHints'>, mem: TierMemory, now = Date.now()): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const out: Record<string, { tier: string; at: number }> = {};
    for (const [origin, v] of mem.otherLight) if (!rt.tierHints.has(origin)) out[origin] = v;
    for (const [origin, tier] of rt.tierHints) out[origin] = { tier, at: mem.seenAt.get(origin) ?? now };
    writeFileSync(file, JSON.stringify(out));
  } catch {}
}
