// Trails on disk: one small file per tenant and site under AGENTSURF_HOME/trails, on this machine only, whatever store the
// sessions use. Written whole and renamed into place; of two writers at once the later one wins, which loses a count.
// Without a folder (an in-memory store) they live as long as the process.

import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { sane, type Site } from './leg.ts';

const MAX_SITES = 200;

export interface Trails {
  load(tenant: string | undefined, origin: string): Site;
  save(tenant: string | undefined, origin: string, site: Site): void;
  sites(tenant: string | undefined): string[];
}

const empty = (s: Site) => !s.legs.length && !s.fixes.length;
const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 24);

export function memoryTrails(): Trails {
  const all = new Map<string, Site>();
  const key = (t: string | undefined, o: string) => `${t ?? ''}\n${o}`;
  return {
    load: (t, o) => sane(structuredClone(all.get(key(t, o)))),
    save(t, o, site) {
      all.delete(key(t, o));
      if (!empty(site)) all.set(key(t, o), structuredClone(site));
      while (all.size > MAX_SITES) all.delete(all.keys().next().value!);
    },
    sites: (t) => [...all.keys()].filter((k) => k.startsWith(`${t ?? ''}\n`)).map((k) => k.slice(k.indexOf('\n') + 1)),
  };
}

export function fileTrails(dir: string): Trails {
  // a tenant's name is hashed too, so it can be anything
  const folder = (t: string | undefined) => join(dir, t === undefined || t === '' ? 'own' : sha(t));
  const file = (t: string | undefined, o: string) => join(folder(t), `${sha(o)}.json`);
  const read = (path: string): ({ origin: string } & Site) | undefined => {
    try {
      const v = JSON.parse(readFileSync(path, 'utf8'));
      return typeof v?.origin === 'string' ? v : undefined;
    } catch {
      return undefined;
    }
  };
  const names = (t: string | undefined) => {
    try {
      return readdirSync(folder(t)).filter((f) => f.endsWith('.json'));
    } catch {
      return [];
    }
  };
  return {
    load(t, o) {
      const v = read(file(t, o));
      return sane(v?.origin === o ? v : undefined);
    },
    save(t, o, site) {
      const path = file(t, o);
      if (empty(site)) return rmSync(path, { force: true });
      mkdirSync(folder(t), { recursive: true, mode: 0o700 });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ origin: o, ...site }), { mode: 0o600 });
      renameSync(tmp, path);
      const all = names(t);
      if (all.length <= MAX_SITES) return;
      const aged = all.map((f) => ({ f, at: statSync(join(folder(t), f), { throwIfNoEntry: false })?.mtimeMs ?? 0 })).sort((a, b) => a.at - b.at);
      for (const { f } of aged.slice(0, all.length - MAX_SITES)) rmSync(join(folder(t), f), { force: true });
    },
    sites: (t) => names(t).flatMap((f) => read(join(folder(t), f))?.origin ?? []),
  };
}
