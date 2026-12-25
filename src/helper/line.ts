// The talk between a call and its helper: one JSON value per line over a unix socket.
//
//   helper  {hi: nonce}                  as soon as it is connected to
//   caller  {n: nonce, mac}              proof that it can read the folder's token
//   helper  {mac}                        the same proof back; only now does the caller send anything of its own
//   caller  {op: 'run', session, program, options} | {op: 'status'} | {op: 'stop', ifIdle}
//   helper  {ok: owner}                  the call is taken ({retire: 1}: it is not, start another helper)
//           {err: text} … {hb: 1} …      stderr as it comes; a sign of life every 2 s
//           {r: result} | {threw: text}  the answer, to be printed at once
//           {end: 1}                     recordings and site knowledge are written too: the caller may exit

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import { checkDir, fileOf, mine, type Place } from './place.ts';

export type Message = Record<string, any>;

const MAX_LINE = 512 * 1024 * 1024;

/** Call `on` with every message; anything that is not one ends the connection. */
export function listen(s: Socket, on: (m: Message) => void): void {
  let parts: Buffer[] = [];
  let size = 0;
  s.on('data', (chunk: Buffer) => {
    let from = 0;
    for (let i = chunk.indexOf(10); i >= 0; i = chunk.indexOf(10, from)) {
      parts.push(chunk.subarray(from, i));
      from = i + 1;
      const line = Buffer.concat(parts).toString('utf8');
      parts = [];
      size = 0;
      let m: Message;
      try {
        m = JSON.parse(line);
      } catch {
        return void s.destroy();
      }
      on(m);
      if (s.destroyed) return;
    }
    if (from < chunk.length) {
      parts.push(chunk.subarray(from));
      size += chunk.length - from;
      if (size > MAX_LINE) s.destroy();
    }
  });
}

export const say = (s: Socket, m: Message): void => {
  if (!s.destroyed && s.writable) s.write(JSON.stringify(m) + '\n');
};

export const nonce = (): string => randomBytes(16).toString('hex');
export const proof = (token: Buffer, who: 'caller' | 'helper', a: string, b: string): string => createHmac('sha256', token).update(`${who}|${a}|${b}`).digest('hex');
export const same = (a: unknown, b: string): boolean => typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Connect. 'absent': nobody listens there (never started, ended, or killed). */
export function dial(p: Place): Promise<Socket | 'absent'> {
  const path = fileOf(p, 'sock');
  return new Promise((ok, fail) => {
    checkDir(p.dir);
    const s = connect(path);
    s.once('connect', () => {
      s.removeAllListeners('error');
      s.on('error', () => {});
      if (mine(path)) return ok(s);
      s.destroy();
      fail(new Error(`${path} belongs to somebody else`));
    });
    s.once('error', (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? ok('absent') : fail(e)));
  });
}

export interface Line {
  s: Socket;
  /** the next message; undefined once the connection has ended; 'silent' when nothing at all came for `ms` */
  next(ms: number): Promise<Message | 'silent' | undefined>;
}

/** Connect and check each other. 'hung': something listens but does not answer. */
export async function meet(p: Place, ms = 5000): Promise<Line | 'absent' | 'hung' | 'closed'> {
  const s = await dial(p);
  if (s === 'absent') return s;
  const queue: Message[] = [];
  let wake = () => {};
  let ended = false;
  listen(s, (m) => {
    queue.push(m);
    wake();
  });
  s.on('close', () => {
    ended = true;
    wake();
  });
  const line: Line = {
    s,
    async next(limit) {
      // counted in ticks of the event loop: a caller that was itself suspended has not waited, and reads what is there first
      let ticks = 0;
      const step = Math.max(50, limit / 20);
      while (!queue.length && !ended) {
        if (ticks++ >= 20) return 'silent';
        let t: NodeJS.Timeout | undefined;
        await new Promise<void>((r) => {
          wake = r;
          t = setTimeout(r, step);
        });
        clearTimeout(t);
      }
      return queue.shift();
    },
  };
  const hi = await line.next(ms);
  const n = nonce();
  if (hi && hi !== 'silent') say(s, { n, mac: proof(p.token, 'caller', String(hi.hi), n) });
  const back = hi && hi !== 'silent' ? await line.next(ms) : hi;
  if (back && back !== 'silent') {
    if (same(back.mac, proof(p.token, 'helper', n, String((hi as Message).hi)))) return line;
    s.destroy();
    throw new Error('what listens there is not a helper of ours');
  }
  s.destroy();
  return back === 'silent' ? 'hung' : 'closed';
}
