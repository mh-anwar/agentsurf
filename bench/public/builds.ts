// Builds of agentsurf to compare: each is a path to a dist/agentsurf.mjs, run as its own tool.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { McpClient } from '../baselines/mcp-client.ts';
import type { McpVariant } from '../baselines/tools.ts';

/** What a build loads from node_modules next to it. Two builds must find the same, or one has less to work with. */
const OPTIONAL = ['jsdom', 'unpdf', 'playwright-core'];

export interface Build {
  name: string;
  path: string;
  /** every program file of the build together */
  sha256: string;
  version: string;
  deps: Record<string, string | null>;
}

/** "old=/path/dist/agentsurf.mjs,new=/other/dist/agentsurf.mjs" */
export function parseBuilds(spec: string): { name: string; path: string }[] {
  const out = spec.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = s.match(/^([A-Za-z0-9][\w.-]*)=(.+)$/);
    if (!m) throw new Error(`--builds takes name=path pairs, got "${s}"`);
    return { name: m[1]!, path: resolve(m[2]!) };
  });
  if (!out.length) throw new Error('--builds needs at least one name=path');
  if (new Set(out.map((b) => b.name)).size !== out.length) throw new Error('--builds names must differ');
  return out;
}

/** agentsurf.mjs only starts main.mjs, so every .mjs beside it counts. A build from before the split has two files and keeps the hash it had. */
export function hashBuild(path: string): string {
  const dir = dirname(path);
  const required = [path, join(dir, 'ghost-child.mjs')];
  for (const f of required) if (!existsSync(f)) throw new Error(`not a built agentsurf: ${f} is missing (npm run build)`);
  const others = readdirSync(dir).filter((f) => f.endsWith('.mjs')).map((f) => join(dir, f)).filter((f) => !required.includes(f)).sort();
  const h = createHash('sha256');
  for (const f of [...required, ...others]) h.update(readFileSync(f));
  return h.digest('hex');
}

/** The version of `name` that code at `from` would load, looking up node_modules as Node does. */
function depVersion(from: string, name: string): string | null {
  for (let dir = dirname(from); ; dir = dirname(dir)) {
    try {
      return JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json'), 'utf8')).version as string;
    } catch {}
    if (dirname(dir) === dir) return null;
  }
}

/** The MCP server of a build. `home` is a fresh directory per run, so nothing carries between runs or builds. */
export function buildVariant(b: { name: string; path: string }, home: string): McpVariant {
  return {
    id: b.name,
    server: 'agentsurf', // the agent sees the same tool names whichever build it has
    label: b.name,
    spec: { command: process.execPath, args: [b.path, 'mcp'], env: { AGENTSURF_USAGE_TEST: '1', AGENTSURF_STORE: 'memory:', AGENTSURF_HOME: home, AGENTSURF_ALLOW_PRIVATE: '1' } },
  };
}

/** Check a build starts and offers a tool, before any model is paid to find out. */
export async function inspectBuild(name: string, path: string, home: string): Promise<Build> {
  const sha256 = hashBuild(path);
  const version = execFileSync(process.execPath, [path, '--version'], { encoding: 'utf8', timeout: 30_000 }).trim();
  const client = new McpClient(buildVariant({ name, path }, home).spec, { requestTimeoutMs: 30_000 });
  try {
    await client.start();
    if (!(await client.listTools()).length) throw new Error('it offers no tools');
  } catch (e) {
    throw new Error(`build ${name} does not work as an MCP server: ${(e as Error).message}`);
  } finally {
    await client.close();
  }
  return { name, path, sha256, version, deps: Object.fromEntries(OPTIONAL.map((d) => [d, depVersion(path, d)])) };
}

/** Which optional packages differ between builds, as text; empty when they all match. */
export function depDifference(builds: Build[]): string {
  return OPTIONAL.flatMap((d) => {
    const seen = builds.map((b) => b.deps[d] ?? null);
    return new Set(seen).size > 1 ? [`${d}: ${builds.map((b) => `${b.name}=${b.deps[d] ?? 'missing'}`).join(' ')}`] : [];
  }).join('; ');
}
