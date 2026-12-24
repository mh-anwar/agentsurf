// `agentsurf status` and `agentsurf stop`: the helpers of this AGENTSURF_HOME, whatever their settings.

import { existsSync } from 'node:fs';
import { gone, kill } from './client.ts';
import { meet, say, type Message } from './line.ts';
import { checkDir, names, readInfo, readToken, runDir, whyNot, type Place } from './place.ts';

interface Found {
  p: Place;
  /** its own words; undefined when it does not answer */
  st?: Message;
}

async function each(op: Message): Promise<Found[]> {
  const dir = runDir();
  if (!existsSync(dir)) return [];
  checkDir(dir);
  const token = readToken(dir);
  const all = await Promise.all(
    names(dir).map(async (name): Promise<Found | undefined> => {
      const p = { dir, name, token };
      const line = await meet(p, 3000).catch(() => 'closed' as const);
      if (line === 'hung') return { p };
      if (typeof line === 'string') return undefined;
      say(line.s, op);
      const m = await line.next(5000);
      line.s.destroy();
      return { p, st: m && m !== 'silent' ? m : undefined };
    }),
  );
  return all.filter((x) => x !== undefined);
}

const ago = (ms: number) => (ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

export async function statusText(json: boolean): Promise<string> {
  const all = await each({ op: 'status' });
  if (json) return JSON.stringify(all.map((x) => x.st ?? { pid: readInfo(x.p)?.pid, answers: false }), null, 2);
  if (!all.length) {
    const off = whyNot({});
    return `no helper is running${off ? `; pages do not stay open between runs here: ${off}` : ''}`;
  }
  return all
    .map(({ p, st }) => {
      if (!st) return `helper ${readInfo(p)?.pid ?? '?'}: does not answer (agentsurf stop ends it)`;
      const open = st.pages.length ? `${plural(st.pages.length, 'session')} with an open page: ${st.pages.join(', ')}` : 'no open pages';
      const when = st.running ? `${plural(st.running, 'call')} running` : `idle for ${ago(st.idleMs)}, ends in ${ago(Math.max(0, st.idleLimitMs - st.idleMs))}`;
      return `helper ${st.pid} (${st.build}): ${when}; ${open}; ${st.mb} MB; up ${ago(Date.now() - st.started)}, ${plural(st.calls, 'call')}; folder ${st.cwd}`;
    })
    .join('\n');
}

export async function stopText(json: boolean): Promise<string> {
  const all = await each({ op: 'stop' });
  const ended = await Promise.all(all.map(async ({ p, st }) => (st && (await gone(p))) || kill(p)));
  const n = ended.filter(Boolean).length;
  if (n < all.length) process.exitCode = 1;
  if (json) return JSON.stringify({ stopped: n, left: all.length - n });
  if (!all.length) return 'no helper is running';
  return n === all.length ? `stopped ${plural(n, 'helper')}` : `stopped ${n} of ${plural(all.length, 'helper')}; the rest did not end: ${all.filter((_, i) => !ended[i]).map((x) => readInfo(x.p)?.pid).join(', ')}`;
}
