// The caller's side of a helper: find it, start it when it is not there, replace it when it does not answer, and
// hand it one call. Nothing here may break a call: whatever goes wrong before the helper has taken it, the answer is
// 'here' and the caller runs the program itself, as if there were no helpers.

import { execFileSync, spawn } from 'node:child_process';
import { closeSync, openSync, readdirSync, readFileSync } from 'node:fs';
import type { AgentsurfConfig } from '../index.ts';
import { loadPolicy, type Policy } from '../guard/policy.ts';
import type { RunOptions, RunResult } from '../types.ts';
import { dial, meet, say } from './line.ts';
import { fileOf, placeFor, program, readInfo, whyNot, type Place } from './place.ts';

export interface Call {
  session: string;
  program: string;
  options: Omit<RunOptions, 'signal'>;
  /** the answer; called at most once */
  onResult(r: RunResult): void;
  onStderr(text: string): void;
}

/** The helper took the call and was gone before it answered. `owner`: whose lease on the session nobody will give back. */
export interface Lost {
  why: string;
  owner?: string;
}

/** What a helper is started with, on its stdin. */
export interface Boot {
  dir: string;
  config: AgentsurfConfig;
  /** as the caller loaded it: the helper never reads the policy or the secrets by itself */
  policy: Policy;
}

/** a helper that says nothing for this long while it has our call is stuck (it gives a sign of life every 2 s) */
const STUCK_MS = 15_000;
const START_MS = 15_000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function ask(config: AgentsurfConfig, call: Call): Promise<'answered' | 'here' | Lost> {
  if (whyNot(config)) return 'here';
  let boot: Boot;
  let place: Place;
  try {
    // the budget goes with the call
    const { budget: _, ...c } = config;
    const policy = loadPolicy();
    place = placeFor(c, policy);
    boot = { dir: place.dir, config: c, policy };
  } catch {
    return 'here'; // (a policy that does not load is reported by the run itself)
  }
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const line = await meet(place);
      if (line === 'absent') {
        if (!(await start(place, boot))) return 'here';
        continue;
      }
      if (line === 'hung') {
        if (!(await kill(place))) return 'here';
        continue;
      }
      if (line === 'closed') {
        await sleep(50);
        continue;
      }
      say(line.s, { op: 'run', session: call.session, program: call.program, options: call.options });
      const first = await line.next(STUCK_MS);
      if (!first || first === 'silent' || !first.ok) {
        // ending just now, or stuck before it took the call; it says 'ok' before the first step
        line.s.destroy();
        if (first === 'silent' && !(await kill(place))) return 'here';
        // no 'ok' came, but it may have been on its way
        if (!first?.valueOf || first === 'silent') return { why: first ? 'it did not answer' : 'it went away', owner: undefined };
        await gone(place);
        continue;
      }
      let answered = false;
      for (;;) {
        const m = await line.next(answered ? 5000 : STUCK_MS);
        if (m === undefined || m === 'silent') {
          line.s.destroy();
          if (answered) return 'answered';
          if (m === 'silent') await kill(place);
          const dead = (await dial(place).catch(() => undefined)) === 'absent';
          return { why: m === 'silent' ? 'it stopped answering' : 'its process ended', owner: dead ? String(first.ok) : undefined };
        }
        if (m.err !== undefined) call.onStderr(String(m.err));
        else if (m.r) {
          answered = true;
          call.onResult(m.r as RunResult);
        } else if (m.threw !== undefined) {
          answered = true;
          console.error(String(m.threw));
          process.exitCode = 1;
        } else if (m.end) {
          line.s.destroy();
          return 'answered';
        }
      }
    }
  } catch {
    // not ours, no permission, no room: run without it
  }
  return 'here';
}

/** Wait until nobody listens there. */
export async function gone(p: Place, ms = 3000): Promise<boolean> {
  for (const end = Date.now() + ms; ; ) {
    const s = await dial(p).catch(() => undefined);
    if (s === 'absent') return true;
    s?.destroy();
    if (Date.now() > end) return false;
    await sleep(20);
  }
}

/** Is `pid` really the helper of that name (and not a process that got its number later)? */
function isHelper(pid: number, name: string): boolean {
  try {
    const cmd = process.platform === 'linux' ? readFileSync(`/proc/${pid}/cmdline`, 'utf8') : execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000 });
    return cmd.includes(name);
  } catch {
    return false;
  }
}

/** End a helper that does not answer. Its browser goes with it: it lives on a pipe to the helper. */
export async function kill(p: Place): Promise<boolean> {
  const pid = readInfo(p)?.pid;
  if (!pid || !isHelper(pid, p.name)) return false;
  try {
    process.kill(pid, 'SIGKILL');
  } catch {}
  return gone(p);
}

/** Start the helper; true once one listens (this one, or another call's that was quicker). */
async function start(p: Place, boot: Boot): Promise<boolean> {
  const nul = openSync('/dev/null', 'r+');
  const log = openSync(fileOf(p, 'log'), 'w', 0o600);
  try {
    // Files the caller's shell left open (a lock, a pipe somebody reads to its end) must not live on in the helper:
    // every number up to the highest one in use here is /dev/null there.
    const open = readdirSync(process.platform === 'linux' ? '/proc/self/fd' : '/dev/fd').map(Number).filter((n) => n < 4096);
    const rest = Array.from({ length: Math.max(0, Math.max(...open) - 2) }, () => nul);
    const child = spawn(process.execPath, [...process.execArgv.filter((a) => !a.startsWith('--inspect')), program(), 'helper', p.name], { detached: true, stdio: ['pipe', 'pipe', log, ...rest] });
    child.on('error', () => {});
    child.stdin!.on('error', () => {});
    child.stdin!.end(JSON.stringify(boot));
    let timer: NodeJS.Timeout | undefined;
    const said = await Promise.race([
      new Promise<string>((ok) => {
        let s = '';
        child.stdout!.on('data', (d: Buffer) => {
          s += d;
          if (s.includes('\n')) ok(s.trim());
        });
        child.once('close', () => ok(s.trim()));
        child.once('error', () => ok(''));
      }),
      new Promise<string>((ok) => (timer = setTimeout(() => ok('late'), START_MS))),
    ]);
    clearTimeout(timer);
    if (said === 'late') child.kill('SIGKILL');
    child.stdout!.destroy();
    child.unref();
    return said === 'ready' || said === 'other';
  } finally {
    closeSync(nul);
    closeSync(log);
  }
}
