// The command line's flags, shared by cli.ts and the small client that `agentsurf run` starts with (run.ts).

import type { AgentsurfConfig } from './index.ts';
import type { RunOptions } from './types.ts';

export interface Flags {
  _: string[];
  [k: string]: string | boolean | string[];
}

/** options that never take a value: `agentsurf run --stats "program"` must not read the program as the value of --stats */
const SWITCHES = new Set(['json', 'offline', 'stats', 'no-chrome', 'no-browser', 'no-ghost', 'no-cache', 'dry-run', 'with-lightpanda', 'remove', 'help', 'version', 'schedules', 'on-change', 'verbose']);

export function parseArgs(argv: string[]): Flags {
  const f: Flags = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      f._.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) f[a.slice(2, eq)] = a.slice(eq + 1);
      else if (!SWITCHES.has(a.slice(2)) && i + 1 < argv.length && (!argv[i + 1].startsWith('-') || argv[i + 1] === '-')) f[a.slice(2)] = argv[++i];
      else f[a.slice(2)] = true;
    } else if (a.length === 2 && a[0] === '-') {
      const k = { s: 'session', b: 'budget', p: 'port', f: 'file', h: 'help', v: 'version' }[a[1]] ?? a[1];
      if (i + 1 < argv.length && (!argv[i + 1].startsWith('-') || argv[i + 1] === '-') && k !== 'help' && k !== 'version') f[k] = argv[++i];
      else f[k] = true;
    } else f._.push(a);
  }
  return f;
}

export function config(f: Flags): AgentsurfConfig {
  const c: AgentsurfConfig = {};
  if (typeof f.store === 'string') c.store = f.store;
  if (f['no-browser']) c.chrome = c.firefox = c.webkit = false;
  if (f['no-chrome']) c.chrome = false;
  if (f['no-ghost']) c.ghost = false;
  if (f['no-cache']) c.cache = false;
  if (typeof f.cdp === 'string') c.cdp = f.cdp;
  if (typeof f.budget === 'string') c.budget = Number(f.budget);
  if (typeof f.browser === 'string') {
    const b = f.browser.toLowerCase() === 'safari' ? 'webkit' : f.browser.toLowerCase();
    if (b === 'chrome' || b === 'firefox' || b === 'webkit') c.browser = b;
  }
  return c;
}

/** How `agentsurf run` runs a program, with the helper or without. Plain data: it is sent to the helper as it is. */
export function runOptions(f: Flags): Omit<RunOptions, 'signal'> {
  return { budget: typeof f.budget === 'string' ? Number(f.budget) : undefined, interactive: true, evidence: !!f.json, files: f.json ? 'also' : 'only' };
}
