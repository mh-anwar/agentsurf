// Counting installs. The first use of a packaged agentsurf, and the first use of each later day, sends one small
// anonymous message to our server: see docs/TELEMETRY.md for every field. It holds no id, no address of a page, no
// program and no text, so two messages cannot be tied to one person or to each other. A line on stderr says so
// before the first one is sent.
//
// Off with `agentsurf telemetry off`, AGENTSURF_TELEMETRY=0 or DO_NOT_TRACK=1; never on in CI, in tests or from a
// source checkout. AGENTSURF_TELEMETRY_DEBUG=1 prints the message instead of sending it.
//
// `agentsurf run` loads this with its small client (src/run.ts): keep the imports to Node's own.

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { VERSION } from './version.ts';

const ENDPOINT = 'https://agentsurf.mohammadanwar.dev/v1/ping';
const DAY = 86_400_000;

type Env = Record<string, string | undefined>;
export type Via = 'mcp' | 'cli';

/** everything that is sent */
export interface Ping {
  /** `install`: the first message of this home folder; `active`: a later day it is used on */
  kind: 'install' | 'active';
  version: string;
  os: string;
  /** major version of Node */
  node: number;
  via: Via;
  /** the first message of this home folder in this calendar week (from Monday) and month, in UTC: what weekly and monthly totals add up */
  week: boolean;
  month: boolean;
  /** whole weeks since the first use, 13 for anything longer */
  age: number;
}

interface State {
  off?: boolean;
  /** when the line about it was shown */
  told?: string;
  /** day of the first use, and the last day a message was started, YYYY-MM-DD */
  since?: string;
  last?: string;
  /** the install message arrived */
  counted?: boolean;
}

export const NOTICE = `agentsurf counts installs: the first use of a day sends a few facts such as its version and your operating system, with no id and nothing about what you do.
Turn it off: agentsurf telemetry off   (or DO_NOT_TRACK=1)   Details: https://github.com/mh-anwar/agentsurf/blob/main/docs/TELEMETRY.md`;

const file = (env: Env) => join(env.AGENTSURF_HOME ?? join(homedir(), '.agentsurf'), 'telemetry.json');
const read = (env: Env): State => {
  try {
    const s = JSON.parse(readFileSync(file(env), 'utf8'));
    return s && typeof s === 'object' ? s : {};
  } catch {
    return {};
  }
};
function write(env: Env, s: State): boolean {
  try {
    const f = file(env);
    mkdirSync(join(f, '..'), { recursive: true, mode: 0o700 });
    const tmp = `${f}.${process.pid}`;
    writeFileSync(tmp, JSON.stringify(s) + '\n', { mode: 0o600 });
    renameSync(tmp, f);
    return true;
  } catch {
    return false;
  }
}

const on = (v: string | undefined) => !!v && !/^(?:0|false|off|no)$/i.test(v.trim());

/** why nothing is sent, or undefined when it is on */
export function whyOff(env: Env = process.env, source = import.meta.url.endsWith('.ts')): string | undefined {
  if (env.AGENTSURF_TELEMETRY !== undefined && env.AGENTSURF_TELEMETRY.trim() && !on(env.AGENTSURF_TELEMETRY)) return 'AGENTSURF_TELEMETRY';
  if (on(env.DO_NOT_TRACK)) return 'DO_NOT_TRACK';
  if (on(env.CI)) return 'CI';
  if (env.AGENTSURF_USAGE_TEST || env.NODE_TEST_CONTEXT) return 'a test run';
  if (source) return 'a source checkout';
  return read(env).off ? 'agentsurf telemetry off' : undefined;
}

const day = (t: number) => new Date(t).toISOString().slice(0, 10);
/** the Monday of a day */
const monday = (d: string) => day(Date.parse(d) - ((new Date(d).getUTCDay() + 6) % 7) * DAY);

/** The message for a use at `now`, and what to remember; undefined when today has been counted. */
export function next(s: State, via: Via, now: number): { ping: Ping; state: State } | undefined {
  const today = day(now);
  if (s.last === today) return undefined;
  const since = s.since ?? today;
  const last = s.last;
  return {
    ping: {
      kind: s.counted ? 'active' : 'install',
      version: VERSION,
      os: process.platform,
      node: Number(process.versions.node.split('.')[0]),
      via,
      week: !s.counted || !last || monday(last) !== monday(today),
      month: !s.counted || !last || last.slice(0, 7) !== today.slice(0, 7),
      age: Math.max(0, Math.min(13, Math.floor((Date.parse(today) - Date.parse(since)) / (7 * DAY)))),
    },
    state: { ...s, since, last: today, told: s.told ?? new Date(now).toISOString() },
  };
}

/** Count a use of agentsurf. Never throws and never waits: a process of its own does the sending. */
export function countUse(via: Via, env: Env = process.env): void {
  try {
    if (whyOff(env)) return;
    const s = read(env);
    const n = next(s, via, Date.now());
    if (!n) return;
    if (on(env.AGENTSURF_TELEMETRY_DEBUG)) return void console.error('[telemetry] ' + JSON.stringify(n.ping));
    // where nothing can be remembered, every call would be a first one
    if (!write(env, n.state)) return;
    if (!s.told) console.error(NOTICE);
    spawn(process.execPath, [process.argv[1], 'telemetry', 'send', JSON.stringify(n.ping)], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...env, NODE_OPTIONS: '' } as NodeJS.ProcessEnv }).on('error', () => {}).unref();
  } catch {}
}

async function send(json: string, env: Env): Promise<void> {
  try {
    const r = await fetch(env.AGENTSURF_TELEMETRY_URL ?? ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'agentsurf' }, body: json, redirect: 'error', signal: AbortSignal.timeout(5000) });
    // an install that was not counted is sent again as one on the next day
    if (r.ok) write(env, { ...read(env), counted: true });
  } catch {}
}

/** `agentsurf telemetry [status|on|off]` */
export async function telemetryCommand(args: string[], env: Env = process.env): Promise<number> {
  const [what = 'status', json] = args;
  if (what === 'send') {
    if (json && !whyOff(env)) await send(json, env);
    return 0;
  }
  if (what === 'on' || what === 'off') {
    const { off: _, ...s } = read(env);
    if (!write(env, what === 'off' ? { ...s, off: true } : s)) {
      console.error(`agentsurf: cannot write ${file(env)}; AGENTSURF_TELEMETRY=0 turns it off as well`);
      return 1;
    }
  } else if (what !== 'status') {
    console.error('usage: agentsurf telemetry [status|on|off]');
    return 2;
  }
  const why = whyOff(env);
  console.log(why ? `telemetry is off (${why})` : 'telemetry is on: the first use of a day is counted, without an id (agentsurf telemetry off)');
  return 0;
}
