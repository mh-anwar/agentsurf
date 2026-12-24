// Prepare what was taught for one run: move it to another port of the farm, or make its trails outdated.

import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileTrails, type LegStep, type Site } from '../../src/trails/index.ts';

/**
 * `dir`: the trails folder of a run. `stale`: the memory is wrong. What lies behind a page has other names than the site
 * uses now (the first page stays, or nothing would be told), and what stood in for a failed step is another control of
 * the same page. A control that is gone altogether needs no test here: it is looked up first, and nothing is told.
 */
const other = (legs: Site['legs'], to: LegStep): LegStep => legs.flatMap((l) => l.steps).find((s) => s.v === to.v && s.n && s.n !== to.n) ?? to;

export function prepare(dir: string, o: { from: string; to: string; stale: boolean }): void {
  const own = join(dir, 'own');
  if (!existsSync(own)) return;
  const sites = readdirSync(own).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(own, f), 'utf8')) as Site & { origin: string });
  rmSync(own, { recursive: true });
  const trails = fileTrails(dir);
  const old = (s: LegStep): LegStep => (s.n ? { ...s, n: `Old ${s.n.split(' ').slice(0, 3).join(' ')} ${s.v === 'click' ? 'link' : 'field'}`.slice(0, 40) } : s);
  for (const { origin, legs, fixes } of sites) {
    const behind = new Set(legs.map((l) => l.next));
    const site: Site = o.stale ? { legs: legs.map((l) => (behind.has(l.id) ? { ...l, steps: l.steps.map(old) } : l)), fixes: fixes.map((f) => ({ ...f, to: other(legs, f.to) })) } : { legs, fixes };
    trails.save(undefined, origin.replace(o.from, o.to), site);
  }
}
