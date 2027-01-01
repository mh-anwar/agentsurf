// Where a helper lives and which calls it may serve.
//
// A helper is one process per set of settings: its name is a keyed hash of everything that decides what a call may do
// or how it behaves (environment, working directory, flags, the loaded policy with its secrets, user, umask, Linux
// namespaces), plus one of the program itself. A call only ever looks for the helper of its own name, so settings
// cannot leak from one call into another: a different setting is a different process.

import { createHash, createHmac, randomBytes } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentsurfConfig } from '../index.ts';
import type { Policy } from '../guard/policy.ts';
import { BUILD } from '../version.ts';

type Env = Record<string, string | undefined>;

export interface Place {
  dir: string;
  /** <settings>-<build>, both hex */
  name: string;
  /** shared by this user's helpers and callers: whoever can read it can read the folder, so it is the same user */
  token: Buffer;
}

export const fileOf = (p: Pick<Place, 'dir' | 'name'>, ext: 'sock' | 'json' | 'log') => join(p.dir, `${p.name}.${ext}`);

/** What a helper writes next to its socket. The file's time is that of its last call. */
export interface Info {
  pid: number;
  build: string;
  started: number;
  cwd: string;
}

export const readInfo = (p: Pick<Place, 'dir' | 'name'>): Info | undefined => {
  try {
    return JSON.parse(readFileSync(fileOf(p, 'json'), 'utf8')) as Info;
  } catch {
    return undefined;
  }
};

const yes = (v: string | undefined) => /^(1|true|yes|on)$/i.test(v ?? '');
const no = (v: string | undefined) => /^(0|false|no|off)$/i.test(v ?? '');

/** Why this call runs without a helper, or undefined when it may have one. */
export function whyNot(c: AgentsurfConfig, env: Env = process.env): string | undefined {
  // (a named pipe's default permissions let other users in; Node cannot set them)
  if (process.platform === 'win32' || !process.geteuid) return 'not available on Windows';
  const v = env.AGENTSURF_STAY_OPEN;
  if (no(v)) return 'switched off (AGENTSURF_STAY_OPEN)';
  if (!yes(v)) {
    if (env.CI && !no(env.CI)) return 'off by default when CI is set';
    if (env.NODE_TEST_CONTEXT) return 'off by default in test runs';
  }
  // somebody else's browser: it is let go of after every call, as it may be paid by the minute
  if (c.cdp || env.AGENTSURF_CDP) return 'the browser is a remote one (AGENTSURF_CDP)';
  if (/^(?:tiered\+)?(?:memory:|sqlite:(?:\/\/)?:memory:)/i.test(String(c.store ?? env.AGENTSURF_STORE ?? ''))) return 'the store is in memory only';
  if (env.AGENTSURF_TEST_TRACE && !no(env.AGENTSURF_TEST_TRACE)) return 'tracing is on';
  return undefined;
}

/** A unix socket's path has room for about 100 bytes. */
export function runDir(env: Env = process.env): string {
  const home = resolve(env.AGENTSURF_HOME ?? join(homedir(), '.agentsurf'));
  const dir = join(home, 'run');
  if (Buffer.byteLength(dir) <= 70) return dir;
  return `/tmp/agentsurf-${process.geteuid?.() ?? 0}-${createHash('sha256').update(home).digest('hex').slice(0, 12)}`;
}

/** The folder must be a real one, this user's, and closed to everybody else. Throws when it is not. */
export function checkDir(dir: string): void {
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.uid !== process.geteuid!() || (st.mode & 0o077) !== 0) throw new Error(`${dir} must be a folder that only you can use (chmod 700)`);
}

/** The same for a file or socket in it. */
export function mine(path: string): boolean {
  try {
    const st = lstatSync(path);
    return !st.isSymbolicLink() && st.uid === process.geteuid!();
  } catch {
    return false;
  }
}

export function readToken(dir: string): Buffer {
  const path = join(dir, 'token');
  if (!mine(path)) throw new Error('no token');
  const b = Buffer.from(readFileSync(path, 'utf8'), 'hex');
  if (b.length !== 32) throw new Error('damaged token');
  return b;
}

/** The folder and its token, made if they are not there. */
function openDir(dir: string): Buffer {
  mkdirSync(dirname(dir), { recursive: true });
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  checkDir(dir);
  try {
    return readToken(dir);
  } catch (e) {
    if ((e as Error).message !== 'no token') throw e;
  }
  // written aside and linked into place: of two calls at once, both end up with the first one's
  const tmp = join(dir, `.t${randomBytes(6).toString('hex')}`);
  writeFileSync(tmp, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  try {
    linkSync(tmp, join(dir, 'token'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  } finally {
    unlinkSync(tmp);
  }
  return readToken(dir);
}

/**
 * Variables that differ from one shell, terminal or agent to the next and that neither agentsurf nor the browser reads
 * (a test checks the first half of that). Everything else counts: an unknown variable costs a second helper, never a leak.
 */
const VOLATILE = new RegExp(
  '^(?:' +
    [
      '_|SHLVL|PWD|OLDPWD|COLUMNS|LINES|TERM|COLORTERM|TERM_\\w+|ITERM_\\w+|WINDOWID|TMUX|TMUX_PANE|STY|WINDOW',
      'PS\\d|PROMPT_\\w+|HIST\\w+|LS_COLORS|LSCOLORS|PAGER|LESS\\w*|EDITOR|VISUAL|GIT_\\w+|NO_COLOR|FORCE_COLOR|CLICOLOR\\w*',
      // Firefox pairing depends on the active desktop and on whether this is a remote session.
      'GPG_TTY|INVOCATION_ID|JOURNAL_STREAM|SYSTEMD_EXEC_PID|TRACEPARENT|TRACESTATE|BAGGAGE',
      'npm_\\w+|INIT_CWD|CLAUDECODE|CLAUDE_\\w+|CODEX_\\w+|CURSOR_\\w+|GEMINI_CLI\\w*|OPENCODE\\w*|T3_\\w+|AI_AGENT',
      'AGENTSURF_STAY_OPEN',
    ].join('|') +
    ')$',
);
export const isVolatile = (name: string): boolean => VOLATILE.test(name);

/** The script to start a helper with: the one this process was started from. */
export function program(): string {
  const here = fileURLToPath(import.meta.url);
  return here.endsWith('.ts') ? resolve(dirname(here), '..', 'cli.ts') : join(dirname(here), 'main.mjs');
}

/** Which program this is: a new version, another Node or an edited checkout is another one. */
function buildId(): unknown[] {
  const script = realpathSync(program());
  const id: unknown[] = [BUILD, script, process.version, process.execPath, process.execArgv];
  if (!script.endsWith('.ts')) {
    const st = statSync(script);
    return [...id, st.mtimeMs, st.size];
  }
  // run from source: the newest file decides
  let newest = 0;
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.ts')) newest = Math.max(newest, statSync(p).mtimeMs);
    }
  };
  walk(dirname(script));
  return [...id, newest];
}

/** The helper this call belongs to. Throws when there cannot be one here. */
export function placeFor(c: AgentsurfConfig, policy: Policy, env: Env = process.env): Place {
  const dir = runDir(env);
  const token = openDir(dir);
  const cwd = process.cwd();
  const at = statSync(cwd);
  const ns = ['net', 'mnt', 'pid', 'user'].map((n) => {
    try {
      return readlinkSync(`/proc/self/ns/${n}`);
    } catch {
      return '';
    }
  });
  const vars = Object.keys(env).filter((k) => env[k] !== undefined && !isVolatile(k)).sort().map((k) => [k, env[k]]);
  const settings = [c, policy, vars, cwd, at.dev, at.ino, hostname(), ns, process.getuid!(), process.geteuid!(), process.getegid!(), process.getgroups!(), process.umask()];
  // keyed: the settings hold secrets, and a name is seen in the process list
  const hash = (x: unknown, n: number) => createHmac('sha256', token).update(JSON.stringify(x)).digest('hex').slice(0, n);
  return { dir, name: `${hash(settings, 14)}-${hash(buildId(), 6)}`, token };
}

/** Every helper that left a trace in the folder. */
export function names(dir: string): string[] {
  try {
    return [...new Set(readdirSync(dir).filter((f) => /^[0-9a-f]{14}-[0-9a-f]{6}\.(?:sock|json|log)$/.test(f)).map((f) => basename(f).replace(/\.\w+$/, '')))];
  } catch {
    return [];
  }
}
