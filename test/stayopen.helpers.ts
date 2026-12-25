// What the tests of the helper that keeps pages open share (stayopen.test.ts, stayopen.rules.test.ts).

import { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser } from '../src/engines/chrome/launch.ts';

export const root = join(import.meta.dirname, '..');
export const cli = join(root, 'src', 'cli.ts');
const chrome = !!findBrowser() && process.platform !== 'win32';
export const skip = chrome ? false : 'needs a browser and unix sockets';

let site: Server;
export let base = '';
export let dir = '';
const homes: string[] = [];
export const count = { posts: 0 };

/** a site with a counter, and a folder for homes; every helper started in one is stopped at the end */
export const setUp = (): void => {
  before(async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'aw-stay-')));
    site = createServer((q, r) => {
      if (q.method === 'POST') count.posts++;
      const html = () =>
        r.setHeader('content-type', 'text/html').end(
          `<title>Counter</title><main><h1>Counter</h1><p id=n>count 0</p><button onclick="n.textContent='count '+(++window.c)">Add</button>
           <form method=post action=/buy><button>Pay now</button></form><script>window.c=0</script></main>`,
        );
      if (q.url?.startsWith('/slow')) setTimeout(html, 4000);
      else html();
    });
    await new Promise<void>((ok) => site.listen(0, '127.0.0.1', ok));
    base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  });
  after(async () => {
    await Promise.all(homes.map((h) => run(h, ['stop'])));
    site.closeAllConnections();
    site.close();
    rmSync(dir, { recursive: true, force: true });
  });
};

export const home = (): string => {
  const h = mkdtempSync(join(dir, 'h-'));
  homes.push(h);
  return h;
};
export interface Opts {
  env?: Record<string, string>;
  cwd?: string;
  script?: string;
}
export const start = (h: string, args: string[], o: Opts = {}): ChildProcess =>
  spawn(process.execPath, [o.script ?? cli, ...args], { cwd: o.cwd ?? dir, env: { ...process.env, AGENTSURF_USAGE_LOG: '', AGENTSURF_HOME: h, AGENTSURF_STAY_OPEN: '1', ...o.env }, stdio: ['ignore', 'pipe', 'pipe'] });
export interface Out {
  code: number | null;
  signal: string | null;
  out: string;
  err: string;
  ms: number;
}
/** ends when the call's pipes have closed: a helper that held on to them would hang it */
export const finish = (c: ChildProcess): Promise<Out> => {
  const t0 = Date.now();
  let out = '';
  let err = '';
  c.stdout!.on('data', (d) => (out += d));
  c.stderr!.on('data', (d) => (err += d));
  return new Promise((ok) => c.once('close', (code, signal) => ok({ code, signal, out, err, ms: Date.now() - t0 })));
};
export const run = (h: string, args: string[], o?: Opts) => finish(start(h, args, o));
export const go = (h: string, program: string, o?: Opts, ...more: string[]) => run(h, ['run', '-s', 's', program, ...more], o);
export const status = async (h: string, o?: Opts): Promise<{ pid: number; pages: string[]; calls: number; cwd: string }[]> => JSON.parse((await run(h, ['status', '--json'], o)).out);
export const only = async (h: string) => {
  const all = await status(h);
  assert.equal(all.length, 1, JSON.stringify(all));
  return all[0];
};
export const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
export const until = async (what: string, f: () => boolean | Promise<boolean>, ms = 20_000) => {
  for (const end = Date.now() + ms; !(await f()); await new Promise((r) => setTimeout(r, 50))) assert.ok(Date.now() < end, what);
};
export const kids = (pid: number): number[] =>
  readdirSync('/proc')
    .filter((x) => /^\d+$/.test(x))
    .filter((x) => {
      try {
        const s = readFileSync(`/proc/${x}/stat`, 'latin1');
        return Number(s.slice(s.lastIndexOf(')') + 2).split(' ')[1]) === pid;
      } catch {
        return false;
      }
    })
    .map(Number);
