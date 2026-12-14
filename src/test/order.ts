// --order longest|file: which test starts first. Longest-first keeps the slowest tests from starting last (the
// tail of a parallel run is one long test on one worker). A pure ordering function plus a small duration store.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { TestCase } from './parse.ts';

export type OrderMode = 'longest' | 'file';
type Orderable = Pick<TestCase, 'file' | 'name' | 'setup' | 'teardown' | 'fileSetup' | 'fileTeardown' | 'skip'>;

export const durationKey = (file: string, name: string) => `${file}::${name}`;

/**
 * --order / AGENTSURF_TEST_ORDER decide; otherwise longest when the memory is on, file when it is off
 * (AGENTSURF_TEST_MEMORY=0). Anything unknown counts as unset.
 */
export function resolveOrder(flag: string | undefined, env: Record<string, string | undefined> = process.env): { mode: OrderMode; explicit: boolean } {
  const v = (flag || env.AGENTSURF_TEST_ORDER || '').trim().toLowerCase();
  if (v === 'longest' || v === 'file') return { mode: v, explicit: true };
  return { mode: env.AGENTSURF_TEST_MEMORY === '0' ? 'file' : 'longest', explicit: false };
}

/**
 * Next to engines.json (AGENTSURF_TEST_MEMORY's folder, else node_modules/.cache/agentsurf, else ./.agentsurf). With the
 * memory off (=0) there is no file, unless `explicit` (an explicit --order longest): then the default folder is used.
 */
export function durationsPath(cwd: string, env: Record<string, string | undefined> = process.env, explicit = false): string | undefined {
  const mem = env.AGENTSURF_TEST_MEMORY;
  if (mem === '0' && !explicit) return undefined;
  if (mem && mem !== '0' && mem !== '1') return join(dirname(resolve(cwd, mem)), 'durations.json');
  return existsSync(join(cwd, 'node_modules')) ? join(cwd, 'node_modules', '.cache', 'agentsurf', 'durations.json') : join(cwd, '.agentsurf', 'durations.json');
}

const KEEP_MS = 30 * 86400_000;

export function readDurations(path: string): Map<string, number> {
  const out = new Map<string, number>();
  try {
    const j = JSON.parse(readFileSync(path, 'utf8')) as { ms?: Record<string, number> };
    for (const [k, v] of Object.entries(j.ms ?? {})) if (typeof v === 'number' && v >= 0 && Number.isFinite(v)) out.set(k, v);
  } catch {}
  return out;
}

/** Tests that ran now replace their entry; others keep theirs (filtered, other shard). Entries not refreshed for 30 days go. */
export function writeDurations(path: string, ran: Array<{ key: string; ms: number }>, now = Date.now()): void {
  let old: { ms?: Record<string, number>; at?: Record<string, number> } = {};
  try {
    old = JSON.parse(readFileSync(path, 'utf8'));
  } catch {}
  const ms: Record<string, number> = {};
  const at: Record<string, number> = {};
  for (const [k, v] of Object.entries(old.ms ?? {})) {
    const t = old.at?.[k] ?? now;
    if (typeof v === 'number' && now - t < KEEP_MS) {
      ms[k] = v;
      at[k] = t;
    }
  }
  for (const r of ran) {
    ms[r.key] = Math.round(r.ms);
    at[r.key] = now;
  }
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ms, at }, null, 1));
  renameSync(tmp, path);
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};

/**
 * Longest known test first. Pure: returns a new array, same elements. Unknown tests count as the median of the
 * known ones; ties keep the given (file) order; with nothing known the order is unchanged. A file that has file-level
 * setup/teardown is one block (its tests stay adjacent and in file order) ordered by its total. A test's own
 * setup/teardown runs inside that test, so it does not tie the test to its neighbours. Every other test is placed on its own.
 * `keyOf` maps a case to its durations key.
 */
export function orderLongestFirst<T extends Orderable>(cases: T[], durations: Map<string, number>, keyOf: (c: T) => string): T[] {
  const known = cases.filter((c) => !c.skip).map((c) => durations.get(keyOf(c))).filter((v): v is number => v !== undefined);
  if (!known.length) return [...cases];
  const med = median(known);
  const cost = (c: T) => (c.skip ? 0 : durations.get(keyOf(c)) ?? med);
  const hooked = new Set(cases.filter((c) => c.fileSetup?.length || c.fileTeardown?.length).map((c) => c.file));
  const units: Array<{ items: T[]; total: number; at: number }> = [];
  const blocks = new Map<string, { items: T[]; total: number; at: number }>();
  cases.forEach((c, i) => {
    if (hooked.has(c.file)) {
      let b = blocks.get(c.file);
      if (!b) {
        b = { items: [], total: 0, at: i };
        units.push(b);
        blocks.set(c.file, b);
      }
      b.items.push(c);
      b.total += cost(c);
    } else units.push({ items: [c], total: cost(c), at: i });
  });
  units.sort((a, b) => b.total - a.total || a.at - b.at);
  return units.flatMap((u) => u.items);
}

/**
 * The run's results back in `fileOrder`: `ran` is the order the tests ran in (a permutation of `fileOrder`, each case
 * object once) and `results` is index-aligned with `ran`, a hole for a test that never ran (--bail). Holes are dropped.
 */
export function inFileOrder<T extends object, R>(fileOrder: T[], ran: T[], results: Array<R | undefined>): R[] {
  const at = new Map(ran.map((c, i) => [c, i] as const));
  const out: R[] = [];
  for (const c of fileOrder) {
    const i = at.get(c);
    const r = i === undefined ? undefined : results[i];
    if (r !== undefined) out.push(r);
  }
  return out;
}
