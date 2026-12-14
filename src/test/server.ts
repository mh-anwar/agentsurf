// --server 'cmd' --wait-url URL: like Playwright's webServer. Start the app, wait until it answers, stop it after.

import { spawn, type ChildProcess } from 'node:child_process';

export interface ServerOptions {
  cmd: string;
  waitUrl: string;
  /** how long to wait for the URL to answer (ms) */
  timeoutMs?: number;
  /** a URL that already answers is used as it is and nothing is started (default true) */
  reuse?: boolean;
  cwd?: string;
  env?: Record<string, string | undefined>;
  /** poll interval (ms) */
  intervalMs?: number;
  /** called as soon as the command is running (before it answers), with the function that stops it */
  onSpawn?: (stop: (graceMs?: number) => Promise<void>) => void;
}

export interface RunningServer {
  reused: boolean;
  /** stop the whole process group (SIGTERM, then SIGKILL after graceMs) */
  stop: (graceMs?: number) => Promise<void>;
}

/** Does the URL answer with anything below 500? */
export async function answers(url: string, perTryMs = 2000): Promise<boolean> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(perTryMs), redirect: 'manual' });
    await r.body?.cancel();
    return r.status < 500;
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function signalGroup(pid: number, sig: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, sig);
    return true;
  } catch {
    return false;
  }
}

export async function startServer(o: ServerOptions): Promise<RunningServer> {
  const timeoutMs = o.timeoutMs ?? 60_000;
  const interval = o.intervalMs ?? 200;
  if (await answers(o.waitUrl)) {
    if (o.reuse === false) throw new Error(`${o.waitUrl} already answers and --no-reuse-server is set: something else is using it`);
    return { reused: true, stop: async () => {} };
  }

  // its own process group, so stopping it also stops what the shell started (npm -> node -> ...)
  const child: ChildProcess = spawn(o.cmd, { shell: true, detached: true, cwd: o.cwd, env: { ...process.env, ...o.env } as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  const pid = child.pid!;
  let tail = '';
  const keep = (b: Buffer) => (tail = (tail + b.toString()).slice(-1500));
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  let exited: string | undefined;
  child.on('exit', (code, sig) => (exited = sig ? `signal ${sig}` : `code ${code}`));
  child.on('error', (e) => (exited = e.message));

  // a crash of the runner must not leave the server behind
  const onExit = () => void signalGroup(pid, 'SIGKILL');
  process.on('exit', onExit);
  let stopped = false;
  const stop = async (graceMs = 3000) => {
    if (stopped) return;
    stopped = true;
    process.off('exit', onExit);
    signalGroup(pid, 'SIGTERM');
    const end = Date.now() + graceMs;
    while (Date.now() < end && signalGroup(pid, 0)) await sleep(50);
    signalGroup(pid, 'SIGKILL');
    child.stdout?.destroy();
    child.stderr?.destroy();
  };

  o.onSpawn?.(stop);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (exited) {
      await stop(0);
      throw new Error(`--server command exited (${exited}) before ${o.waitUrl} answered${tail.trim() ? `:\n${tail.trim()}` : ''}`);
    }
    if (await answers(o.waitUrl)) return { reused: false, stop };
    await sleep(interval);
  }
  await stop();
  throw new Error(`${o.waitUrl} did not answer within ${Math.round(timeoutMs / 1000)}s of starting the --server command${tail.trim() ? `; its last output:\n${tail.trim()}` : ''}`);
}
