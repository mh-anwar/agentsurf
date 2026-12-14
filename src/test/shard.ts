// --shard i/n and --last-failed: choosing which of the expanded tests this run executes.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { TestCase } from './parse.ts';

export function parseShard(spec: string): { index: number; total: number } {
  const m = /^(\d+)\s*\/\s*(\d+)$/.exec(spec.trim());
  const index = m ? Number(m[1]) : 0;
  const total = m ? Number(m[2]) : 0;
  if (!m || total < 1 || index < 1 || index > total) throw new Error(`--shard wants i/n with 1 <= i <= n (got "${spec}")`);
  return { index, total };
}

type Shardable = Pick<TestCase, 'file' | 'name' | 'fileSetup' | 'fileTeardown' | 'line'>;

/** A file with file-level setup/teardown is one group (the hook runs once per file); any other test is its own. */
const groupKey = (c: Shardable) => (c.fileSetup?.length || c.fileTeardown?.length ? c.file : `${c.file}\u0000${c.line}\u0000${c.name}`);

/**
 * Deterministic partition: groups sorted by key and dealt round-robin, so shards differ in size by at most one
 * group and every test lands in exactly one shard. The same list always gives the same shards.
 */
export function shardCases<T extends Shardable>(cases: T[], index: number, total: number): T[] {
  const keys = [...new Set(cases.map(groupKey))].sort();
  const mine = new Set(keys.filter((_, i) => i % total === index - 1));
  return cases.filter((c) => mine.has(groupKey(c)));
}

// ───────────── last failed ─────────────

export const lastFailedKey = (file: string, name: string) => `${file}::${name}`;

/** Next to the engine memory: AGENTSURF_TEST_MEMORY's folder, else node_modules/.cache/agentsurf, else ./.agentsurf. AGENTSURF_TEST_MEMORY=0 turns it off. */
export function lastFailedPath(cwd: string, env: Record<string, string | undefined> = process.env): string | undefined {
  const mem = env.AGENTSURF_TEST_MEMORY;
  if (mem === '0') return undefined;
  if (mem && mem !== '0' && mem !== '1') return join(dirname(resolve(cwd, mem)), 'last-failed.json');
  return existsSync(join(cwd, 'node_modules')) ? join(cwd, 'node_modules', '.cache', 'agentsurf', 'last-failed.json') : join(cwd, '.agentsurf', 'last-failed.json');
}

export function readLastFailed(path: string): string[] {
  try {
    const j = JSON.parse(readFileSync(path, 'utf8')) as { failed?: string[] };
    return Array.isArray(j.failed) ? j.failed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Tests that ran now replace their old entry; failures of tests that did not run (filtered, other shard) are kept. */
export function writeLastFailed(path: string, ran: string[], failed: string[]): void {
  const keep = readLastFailed(path).filter((k) => !ran.includes(k));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ failed: [...new Set([...keep, ...failed])].sort() }, null, 1));
}
