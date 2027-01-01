// `agentsurf setup`: one command that makes agentsurf available to every coding agent on the machine.
//
// It finds the agents that are installed (by their config directories), adds an `agentsurf` MCP
// server entry to each one's config, and writes a small launcher at ~/.agentsurf/bin/agentsurf for
// agents without MCP. When it was started from a throw-away place (the npx cache), it first copies
// itself to ~/.agentsurf/app so the registered path keeps working.
//
// Config files belong to the user: a file is only touched when it parses, every other key is kept,
// a backup is written before the first change, and running setup twice changes nothing.

import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, sep } from 'node:path';
import { findBrowser } from './engines/chrome/launch.ts';
import { STARTER, STARTER_ARGS } from './tooldoc.ts';
import { lightpandaAsset } from './engines/lightpanda/binary.ts';

export interface SetupOptions {
  home?: string;
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  /** the script that is running (dist/agentsurf.mjs or src/cli.ts) */
  entry?: string;
  /** the node binary to register */
  node?: string;
  /** only these agents (ids or 'all'); default: every agent found on the machine */
  agents?: string[];
  dryRun?: boolean;
  remove?: boolean;
  /** use an agent's own command line to register when it has one (off in tests) */
  useCli?: boolean;
  /** extra environment variables to put into the server entry */
  serverEnv?: Record<string, string>;
  /** also download the optional Lightpanda engine (`agentsurf lightpanda install`); never without this */
  withLightpanda?: boolean;
  /** the machine's CPU architecture (default: this one); only used to say whether Lightpanda has a binary */
  arch?: string;
  /** runs `agentsurf lightpanda install` (tests replace it); returns whether it worked and what to tell the user */
  lightpandaInstall?: (command: string[], env: Record<string, string | undefined>) => { ok: boolean; line: string };
  /** where Chrome is, or undefined (tests replace it) */
  findChrome?: () => string | undefined;
}

export interface SetupChange {
  agent: string;
  name: string;
  file: string;
  action: 'added' | 'updated' | 'unchanged' | 'removed' | 'absent' | 'skipped';
  note?: string;
}

export interface SetupResult {
  entry: string;
  command: string[];
  launcher: string;
  changes: SetupChange[];
  text: string;
}

interface Target {
  id: string;
  name: string;
  /** directory whose presence means the agent is installed */
  detect: string[];
  file: string;
  kind: 'json' | 'toml';
  /** path of the object that holds servers, e.g. ['mcpServers'] */
  key?: string[];
  entry?: (cmd: string[], env?: Record<string, string>) => unknown;
  cli?: (cmd: string[], remove: boolean) => string[] | undefined;
  /** what the user has to do for the change to take effect */
  reload: string;
}

const SERVER = 'agentsurf';

function targets(home: string, platform: NodeJS.Platform, env: Record<string, string | undefined>): Target[] {
  const appData = platform === 'darwin' ? join(home, 'Library', 'Application Support') : platform === 'win32' ? env.APPDATA ?? join(home, 'AppData', 'Roaming') : env.XDG_CONFIG_HOME ?? join(home, '.config');
  const xdg = platform === 'win32' ? join(home, '.config') : env.XDG_CONFIG_HOME ?? join(home, '.config');
  const claudeDir = env.CLAUDE_CONFIG_DIR || undefined;
  const std = (cmd: string[], e?: Record<string, string>) => ({ command: cmd[0], args: cmd.slice(1), ...(e && Object.keys(e).length ? { env: e } : {}) });
  return [
    {
      id: 'claude-code',
      name: 'Claude Code',
      detect: [claudeDir ?? join(home, '.claude'), join(claudeDir ?? home, '.claude.json')],
      file: join(claudeDir ?? home, '.claude.json'),
      kind: 'json',
      key: ['mcpServers'],
      entry: (c, e) => ({ type: 'stdio', ...std(c, e) }),
      cli: (c, remove) => (remove ? ['claude', 'mcp', 'remove', '--scope', 'user', SERVER] : ['claude', 'mcp', 'add', '--scope', 'user', SERVER, '--', ...c]),
      reload: 'start a new Claude Code session (or run /mcp)',
    },
    {
      id: 'claude-desktop',
      name: 'Claude Desktop',
      detect: [join(appData, 'Claude')],
      file: join(appData, 'Claude', 'claude_desktop_config.json'),
      kind: 'json',
      key: ['mcpServers'],
      entry: std,
      reload: 'quit and reopen Claude Desktop',
    },
    {
      id: 'cursor',
      name: 'Cursor',
      detect: [join(home, '.cursor')],
      file: join(home, '.cursor', 'mcp.json'),
      kind: 'json',
      key: ['mcpServers'],
      entry: std,
      reload: 'Cursor picks it up on its own; check Settings > MCP',
    },
    {
      id: 'codex',
      name: 'Codex',
      detect: [join(env.CODEX_HOME ?? join(home, '.codex'))],
      file: join(env.CODEX_HOME ?? join(home, '.codex'), 'config.toml'),
      kind: 'toml',
      reload: 'start a new Codex session',
    },
    {
      id: 'vscode',
      name: 'VS Code (Copilot)',
      detect: [join(appData, 'Code', 'User')],
      file: join(appData, 'Code', 'User', 'mcp.json'),
      kind: 'json',
      key: ['servers'],
      entry: (c, e) => ({ type: 'stdio', ...std(c, e) }),
      reload: 'run "MCP: List Servers" in VS Code and start agentsurf',
    },
    {
      id: 'windsurf',
      name: 'Windsurf',
      detect: [join(home, '.codeium', 'windsurf')],
      file: join(home, '.codeium', 'windsurf', 'mcp_config.json'),
      kind: 'json',
      key: ['mcpServers'],
      entry: std,
      reload: 'press refresh in the Windsurf MCP panel',
    },
    {
      id: 'gemini',
      name: 'Gemini CLI',
      detect: [join(home, '.gemini')],
      file: join(home, '.gemini', 'settings.json'),
      kind: 'json',
      key: ['mcpServers'],
      entry: std,
      reload: 'start a new Gemini CLI session',
    },
    {
      id: 'opencode',
      name: 'opencode',
      detect: [join(xdg, 'opencode')],
      file: join(xdg, 'opencode', 'opencode.json'),
      kind: 'json',
      key: ['mcp'],
      entry: (c, e) => ({ type: 'local', command: c, enabled: true, ...(e && Object.keys(e).length ? { environment: e } : {}) }),
      reload: 'start a new opencode session',
    },
    {
      id: 'copilot-cli',
      name: 'GitHub Copilot CLI',
      detect: [join(home, '.copilot')],
      file: join(home, '.copilot', 'mcp-config.json'),
      kind: 'json',
      key: ['mcpServers'],
      entry: (c, e) => ({ type: 'local', ...std(c, e), tools: ['*'] }),
      reload: 'start a new Copilot CLI session',
    },
  ];
}

export function agentIds(): string[] {
  return targets('/', 'linux', {}).map((t) => t.id);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** `claude mcp add` writes an empty env; that is the same entry */
const plain = (e: any) => (e && typeof e === 'object' && e.env && !Object.keys(e.env).length ? { ...e, env: undefined } : e);

function backup(file: string): void {
  const bak = file + '.agentsurf-backup';
  if (existsSync(file) && !existsSync(bak)) copyFileSync(file, bak);
}

/** The entry as the user would paste it into this agent's own file. */
function byHand(t: Target, cmd: string[], o: SetupOptions): string {
  if (t.kind === 'toml') return `add this to the end of the file:\n      ${tomlBlock(cmd, o).join('\n      ')}`;
  return `add this inside "${t.key!.join('.')}" in the file:\n      "${SERVER}": ${JSON.stringify(t.entry!(cmd, o.serverEnv))}`;
}

/** A file system error as the one thing to do about it. */
function writeProblem(e: unknown, path: string, platform: NodeJS.Platform): string {
  const code = (e as NodeJS.ErrnoException).code;
  if (code === 'EACCES' || code === 'EPERM') return `no permission to write it. Run: ${platform === 'win32' ? `attrib -r "${path}"` : `chmod u+w "${path}"`}   then run setup again`;
  if (code === 'EBUSY') return 'another program has it open. Close that agent, then run setup again';
  if (code === 'ENOSPC') return 'the disk is full. Free some space, then run setup again';
  return (e as Error).message;
}

function editJson(t: Target, cmd: string[], o: SetupOptions): SetupChange {
  const base = { agent: t.id, name: t.name, file: t.file };
  let root: Record<string, any> = {};
  let had = false;
  if (existsSync(t.file)) {
    const raw = readFileSync(t.file, 'utf8').replace(/^\ufeff/, '');
    had = raw.trim().length > 0;
    if (had) {
      try {
        root = JSON.parse(raw);
      } catch {
        return { ...base, action: 'skipped', note: `the file has comments or is not valid JSON, so it was left alone; ${o.remove ? `delete the "${SERVER}" entry by hand` : byHand(t, cmd, o)}` };
      }
      if (!root || typeof root !== 'object' || Array.isArray(root)) return { ...base, action: 'skipped', note: 'unexpected file contents' };
    }
  }
  const keys = t.key!;
  let holder: Record<string, any> = root;
  for (const k of keys) {
    if (holder[k] === undefined) {
      if (o.remove) return { ...base, action: 'absent' };
      holder[k] = {};
    }
    if (!holder[k] || typeof holder[k] !== 'object') return { ...base, action: 'skipped', note: `"${k}" is not an object` };
    holder = holder[k];
  }
  const want = t.entry!(cmd, o.serverEnv);
  const have = holder[SERVER];
  let action: SetupChange['action'];
  if (o.remove) {
    if (have === undefined) return { ...base, action: 'absent' };
    delete holder[SERVER];
    action = 'removed';
  } else if (have !== undefined && same(plain(have), plain(want))) return { ...base, action: 'unchanged' };
  else {
    action = have === undefined ? 'added' : 'updated';
    holder[SERVER] = want;
  }
  if (!o.dryRun) {
    mkdirSync(dirname(t.file), { recursive: true });
    if (had) backup(t.file);
    writeFileSync(t.file, JSON.stringify(root, null, 2) + '\n');
  }
  return { ...base, action };
}

const tomlStr = (s: string) => JSON.stringify(s);

/** `[mcp_servers.agentsurf]` in any spelling TOML allows; group 1 is '' for the table itself and '.' for its sub-tables */
const TOML_OWN = new RegExp(`^\\[\\s*["']?mcp_servers["']?\\s*\\.\\s*["']?${SERVER}["']?\\s*(\\.|(?=\\]))`);

// Leave room for an approval, phone verification and ordinary run time.
function tomlBlock(cmd: string[], o: SetupOptions, timeout = 'tool_timeout_sec = 360'): string[] {
  const block = [`[mcp_servers.${SERVER}]`, `command = ${tomlStr(cmd[0])}`, `args = [${cmd.slice(1).map(tomlStr).join(', ')}]`, timeout];
  const envPairs = Object.entries(o.serverEnv ?? {});
  if (envPairs.length) block.push(`env = { ${envPairs.map(([k, v]) => `${k} = ${tomlStr(v)}`).join(', ')} }`);
  return block;
}

/** Codex keeps servers as [mcp_servers.<name>] tables. Only our own table is written or replaced. */
function editToml(t: Target, cmd: string[], o: SetupOptions): SetupChange {
  const base = { agent: t.id, name: t.name, file: t.file };
  const raw = existsSync(t.file) ? readFileSync(t.file, 'utf8') : '';
  const lines = raw.replace(/^\ufeff/, '').split('\n');
  // the same table can be written [mcp_servers."agentsurf"] or with spaces; a second copy would make Codex refuse the whole file
  const own = (l: string) => TOML_OWN.exec(l.trim());
  const start = lines.findIndex((l) => own(l)?.[1] === '');
  let end = start;
  if (start >= 0) {
    end = start + 1;
    // the table runs to the next table that is not one of its own sub-tables
    while (end < lines.length && !(/^\s*\[/.test(lines[end]) && !own(lines[end])?.[1])) end++;
  }
  // Keep an explicit owner limit, but never copy one from a nested table.
  const current = start < 0 ? [] : lines.slice(start + 1, end);
  const nested = current.findIndex(line => /^\s*\[/.test(line));
  const timeout = current.slice(0, nested < 0 ? current.length : nested)
    .find(line => /^\s*["']?tool_timeout_sec["']?\s*=/.test(line))?.trim();
  const block = tomlBlock(cmd, o, timeout);
  let action: SetupChange['action'];
  let next: string[];
  if (o.remove) {
    if (start < 0) return { ...base, action: 'absent' };
    next = joinToml(lines.slice(0, start), [], lines.slice(end));
    action = 'removed';
  } else if (start >= 0) {
    const cur = lines.slice(start, end).map((l) => l.trim()).filter(Boolean);
    if (same(cur, block)) return { ...base, action: 'unchanged' };
    next = joinToml(lines.slice(0, start), block, lines.slice(end));
    action = 'updated';
  } else {
    next = joinToml(lines, block, []);
    action = 'added';
  }
  if (!o.dryRun) {
    mkdirSync(dirname(t.file), { recursive: true });
    if (raw) backup(t.file);
    writeFileSync(t.file, next.join('\n').replace(/\s*$/, '\n'));
  }
  return { ...base, action };
}

/** Our table between what is before and after it, one blank line apart; nothing else in the user's file moves. */
function joinToml(before: string[], block: string[], after: string[]): string[] {
  const a = [...before];
  const b = [...after];
  while (a.length && !a[a.length - 1].trim()) a.pop();
  while (b.length && !b[0].trim()) b.shift();
  return [a, block, b].filter((x) => x.length).flatMap((x, i) => (i ? ['', ...x] : x));
}

function packageRoot(entry: string): string | undefined {
  let d = dirname(entry);
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(d, 'package.json'))) return d;
    const up = dirname(d);
    if (up === d) break;
    d = up;
  }
  return undefined;
}

/** Started from the npx cache or a temp directory: that path will not be there tomorrow. */
function ephemeral(entry: string): boolean {
  const p = entry.split(sep).join('/');
  const tmp = realSafe(tmpdir()).split(sep).join('/');
  return /\/_npx\//.test(p) || /\/npm-cache\/|\/\.npm\/_cacache\//.test(p) || p.startsWith(tmp + '/');
}

function realSafe(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** Copy the running package (and the packages installed beside it) to ~/.agentsurf/app. Returns the new entry. */
function settle(entry: string, appDir: string, dryRun: boolean): string {
  const root = packageRoot(entry);
  if (!root) return entry;
  const rel = entry.slice(root.length + 1);
  const parent = dirname(root);
  const dest = join(appDir, 'node_modules', basename(root));
  if (dryRun) return join(dest, rel);
  // copied beside it first, then swapped in: an agent that is running agentsurf right now never sees half an install
  const next = `${appDir}.new-${process.pid}`;
  const old = `${appDir}.old-${process.pid}`;
  const modules = join(next, 'node_modules');
  mkdirSync(modules, { recursive: true });
  try {
    if (basename(parent) === 'node_modules') {
      // our dependencies were installed next to us: take the whole directory
      cpSync(parent, modules, { recursive: true, dereference: true });
    } else {
      cpSync(root, join(modules, basename(root)), { recursive: true, dereference: true, filter: (src) => !/[\\/](\.git|bench|test)([\\/]|$)/.test(src.slice(root.length)) });
    }
    if (existsSync(appDir)) renameSync(appDir, old);
    renameSync(next, appDir);
  } finally {
    rmSync(next, { recursive: true, force: true });
    try {
      rmSync(old, { recursive: true, force: true });
    } catch {} // Windows keeps files of a running copy; harmless
  }
  return join(dest, rel);
}

/**
 * The node to register. A package manager's versioned path (/opt/homebrew/Cellar/node/24.1.0/bin/node, /nix/store/…)
 * is gone after its next upgrade, so take the name on PATH that leads to the same program.
 */
export function lastingNode(node: string, env: Record<string, string | undefined>): string {
  const versioned = /\/Cellar\/|^\/nix\/store\//;
  if (!versioned.test(node)) return node;
  const real = realSafe(node);
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    const p = join(dir, 'node');
    if (dir.startsWith('/') && !versioned.test(p) && !/\/node_modules\//.test(p) && existsSync(p) && realSafe(p) === real) return p;
  }
  return node;
}

function writeLauncher(home: string, platform: NodeJS.Platform, cmd: string[], dryRun: boolean): string {
  const bin = join(home, '.agentsurf', 'bin');
  const file = join(bin, platform === 'win32' ? 'agentsurf.cmd' : 'agentsurf');
  if (dryRun) return file;
  mkdirSync(bin, { recursive: true });
  if (platform === 'win32') writeFileSync(file, `@echo off\r\n"${cmd[0]}" "${cmd[1]}" %*\r\n`);
  else {
    writeFileSync(file, `#!/bin/sh\nexec "${cmd[0]}" "${cmd[1]}" "$@"\n`);
    chmodSync(file, 0o755);
  }
  return file;
}

/** The browser extension shipped with this install (next to dist/ or src/). */
export function extensionDir(entry: string = realSafe(process.argv[1] ?? '')): string | undefined {
  const root = packageRoot(entry);
  const dir = root ? join(root, 'extension') : '';
  return dir && existsSync(join(dir, 'manifest.json')) ? dir : undefined;
}

export const EXTENSION_HELP = (dir: string, pairCode?: string) =>
  [
    'Let agents use your own Chrome, with your sign-ins (optional):',
    '  1. Open chrome://extensions and switch on "Developer mode" (top right).',
    `  2. Press "Load unpacked" and choose this folder: ${dir}`,
    pairCode
      ? `  3. Open the extension's toolbar button and paste this pairing code once: ${pairCode}`
      : "  3. Open the extension's toolbar button and paste the pairing code that `agentsurf extension` shows (once).",
    "  4. The agent then starts a task with engine('mine'). It works in tabs it opens (a tab group named agentsurf)",
    '     and tabs you share from the extension\'s toolbar button. "Stop the agent" there takes every tab back.',
  ].join('\n');

/** The one line plain `setup` prints about the optional Lightpanda engine. */
export const LIGHTPANDA_HINT = 'Optional: agentsurf lightpanda install (77 MB, AGPL-3.0, separate program, telemetry off)';

function runLightpandaInstall(command: string[], env: Record<string, string | undefined>): { ok: boolean; line: string } {
  const r = spawnSync(command[0], command.slice(1), { env: env as NodeJS.ProcessEnv, encoding: 'utf8', timeout: 10 * 60_000 });
  const last = (t: string | null | undefined) => (t ?? '').trim().split('\n').filter(Boolean).pop() ?? '';
  if (!r.error && r.status === 0) return { ok: true, line: last(r.stdout) };
  return { ok: false, line: r.error ? r.error.message : last(r.stderr) || last(r.stdout) || `exit ${r.status}` };
}

/** `setup --with-lightpanda`: install the Lightpanda engine. Returns the lines to print; a failure is a line, never an error. */
function lightpandaStep(o: SetupOptions, home: string, platform: NodeJS.Platform, env: Record<string, string | undefined>, command: string[]): string[] {
  if (!lightpandaAsset(platform, o.arch ?? process.arch)) return ['Lightpanda: no release binary for this platform (Linux and macOS on x86_64 or arm64 only); skipped.'];
  if (o.dryRun) return ['Lightpanda: would be installed (agentsurf lightpanda install: 77 MB, AGPL-3.0, separate program, telemetry off).'];
  const childEnv = { ...env, AGENTSURF_HOME: env.AGENTSURF_HOME ?? join(home, '.agentsurf') };
  let r: { ok: boolean; line: string };
  try {
    r = (o.lightpandaInstall ?? runLightpandaInstall)([command[0], command[1], 'lightpanda', 'install'], childEnv);
  } catch (e) {
    r = { ok: false, line: (e as Error).message };
  }
  if (r.ok) return [`Lightpanda: ${r.line || 'installed'}`, '  Agent text reads can use it automatically. AGENTSURF_LIGHT=lightpanda prefers it for other eligible programs too.'];
  return [`Lightpanda: not installed (${r.line}). Setup is otherwise done; try again later with: agentsurf lightpanda install`];
}

/** Does the agent's file already have exactly this entry (or, for a removal, none)? */
function settled(t: Target, cmd: string[], o: SetupOptions): boolean {
  try {
    const action = editJson(t, cmd, { ...o, dryRun: true }).action;
    return action === 'unchanged' || action === 'absent';
  } catch {
    return false;
  }
}

export function setup(o: SetupOptions = {}): SetupResult {
  const home = o.home ?? homedir();
  const platform = o.platform ?? process.platform;
  const env = o.env ?? process.env;
  const node = o.node ?? lastingNode(process.execPath, env);
  let entry = realSafe(o.entry ?? process.argv[1] ?? '');
  const notes: string[] = [];
  // a TypeScript entry (a source checkout that was not built) runs as is on current Node
  let command = [node, entry, 'mcp'];
  let launcher = '';
  try {
    if (!o.remove && entry && ephemeral(entry)) {
      entry = settle(entry, join(home, '.agentsurf', 'app'), !!o.dryRun);
      notes.push(`${o.dryRun ? 'would be ' : ''}copied to ${dirname(dirname(entry))} so it stays installed`);
      command = [node, entry, 'mcp'];
    }
    if (!o.remove) launcher = writeLauncher(home, platform, command, !!o.dryRun);
  } catch (e) {
    const dir = join(home, '.agentsurf');
    throw new Error(`agentsurf setup: cannot install to ${dir}: ${writeProblem(e, existsSync(dir) ? dir : home, platform)}`);
  }

  const all = targets(home, platform, env);
  const asked = (o.agents ?? []).map((a) => a.toLowerCase()).filter(Boolean);
  const everything = asked.includes('all');
  const unknown = asked.filter((a) => a !== 'all' && !all.some((t) => t.id === a));
  const chosen = all.filter((t) => (asked.length && !everything ? asked.includes(t.id) : everything || t.detect.some((d) => existsSync(d))));
  const changes: SetupChange[] = [];
  for (const t of chosen) {
    let change: SetupChange | undefined;
    // starting an agent's own command takes a second or two: not when its file already says what we want
    const viaCli = o.useCli !== false && !o.dryRun && t.cli?.(command, !!o.remove);
    if (viaCli && !settled(t, command, o)) {
      // the agent's own command knows where its config lives and does not race with a running copy
      if (!o.remove) spawnSync(viaCli[0], ['mcp', 'remove', '--scope', 'user', SERVER], { stdio: 'ignore', timeout: 20_000 });
      const r = spawnSync(viaCli[0], viaCli.slice(1), { stdio: 'ignore', timeout: 20_000 });
      if (!r.error && r.status === 0) change = { agent: t.id, name: t.name, file: `${viaCli[0]} mcp`, action: o.remove ? 'removed' : 'added' };
    }
    try {
      change ??= t.kind === 'toml' ? editToml(t, command, o) : editJson(t, command, o);
    } catch (e) {
      change = { agent: t.id, name: t.name, file: t.file, action: 'skipped', note: writeProblem(e, t.file, platform) };
    }
    changes.push(change);
  }

  const out: string[] = [];
  const verb = o.dryRun ? 'would be ' : '';
  if (o.dryRun) out.push('Dry run: nothing was changed.');
  if (o.remove) out.push(`agentsurf: ${o.dryRun ? 'would remove' : 'removing'} the MCP server entry`);
  else {
    out.push(`agentsurf ${o.dryRun ? 'would be' : 'is'} installed: ${entry}`);
    for (const n of notes) out.push(`  ${n}`);
  }
  if (!changes.length) out.push('No coding agent was found on this machine' + (asked.length ? ` matching: ${asked.join(', ')}` : '') + `.${o.remove ? '' : ` Name yours with --agent (${all.map((t) => t.id).join(', ')}), or add the server below to its MCP settings.`}`);
  for (const c of changes) {
    const what = c.action === 'unchanged' ? 'already registered' : c.action === 'absent' ? 'was not registered' : c.action === 'skipped' ? 'NOT changed' : `${verb}${c.action}`;
    out.push(`  ${c.name.padEnd(20)} ${what}  (${c.file})${c.note ? `\n      ${c.note}` : ''}`);
  }
  if (unknown.length) out.push(`Unknown agent name(s): ${unknown.join(', ')}. Known: ${all.map((t) => t.id).join(', ')}`);
  if (!o.remove) {
    const done = changes.filter((c) => c.action === 'added' || c.action === 'updated');
    if (done.length) {
      out.push('', o.dryRun ? 'To start using it after a real setup:' : 'To start using it:');
      for (const c of done) out.push(`  ${c.name}: ${all.find((t) => t.id === c.agent)!.reload}`);
    }
    out.push(
      '',
      'Any other MCP client: add this server (stdio):',
      '  ' + JSON.stringify({ mcpServers: { [SERVER]: { command: command[0], args: command.slice(1) } } }),
      '',
      'Ask your agent to call the agentsurf web tool with these arguments. Look for “documentation” in the result.',
      `  ${STARTER_ARGS}`,
      '',
      'You can also run the same steps from a shell before restarting the agent.',
      `  "${launcher}" run "${STARTER}"`,
      '',
      `Any agentsurf problem or crash? See agentsurf help bug for anonymized GitHub reporting. Local fallback:  ${launcher} report "<site> | <what you were doing> | <what went wrong>"`,
    );
    const chrome = o.findChrome ? o.findChrome() : findBrowser(env as NodeJS.ProcessEnv, platform, home);
    if (!chrome) out.push('', 'Chrome was not found. Most pages work without it; for the rest install it from https://www.google.com/chrome (or set AGENTSURF_CHROME to a Chromium).');
    const extDir = extensionDir(entry);
    if (extDir) out.push('', EXTENSION_HELP(extDir));
    out.push('', ...(o.withLightpanda ? lightpandaStep(o, home, platform, env, command) : [LIGHTPANDA_HINT]));
  }
  if (o.remove) out.push(`To delete the program and its saved sessions too, remove ${join(home, '.agentsurf')}`);
  return { entry, command, launcher, changes, text: out.join('\n') };
}
