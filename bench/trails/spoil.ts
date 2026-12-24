// Prepare what was taught for one run: move it to another port of the farm, or make its trails outdated.

import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileTrails, type LegStep, type Site } from '../../src/trails/index.ts';

/**
 * `dir`: the trails folder of a run. `stale`: the site has changed what lies behind its pages, and what stood in for a
 * failed step: every name there is another one. The first page of each trail is as it was, or nothing would be told.
 */
export function prepare(dir: string, o: { from: string; to: string; stale: boolean }): void {
  const own = join(dir, 'own');
  if (!existsSync(own)) return;
  const sites = readdirSync(own).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(own, f), 'utf8')) as Site & { origin: string });
  rmSync(own, { recursive: true });
  const trails = fileTrails(dir);
  const old = (s: LegStep): LegStep => (s.n ? { ...s, n: `Old ${s.n.split(' ').slice(0, 3).join(' ')} ${s.v === 'click' ? 'link' : 'field'}`.slice(0, 40) } : s);
  for (const { origin, legs, fixes } of sites) {
    const behind = new Set(legs.map((l) => l.next));
    const site: Site = o.stale ? { legs: legs.map((l) => (behind.has(l.id) ? { ...l, steps: l.steps.map(old) } : l)), fixes: fixes.map((f) => ({ ...f, to: f.to.n ? old(f.to) : f.to })) } : { legs, fixes };
    trails.save(undefined, origin.replace(o.from, o.to), site);
  }
}
