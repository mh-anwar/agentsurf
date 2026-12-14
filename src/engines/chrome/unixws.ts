// A minimal RFC 6455 WebSocket client over a unix domain socket, for CDP servers that listen on one
// (Lightpanda `serve --unix-socket`). Node's global WebSocket only speaks TCP, and a TCP debugging port
// can be reached by every local user (and with it the session's cookies); a socket file created 0600
// cannot. Text frames only on the way out; fragmentation, ping/pong and the closing handshake are
// handled; frames from the server are expected unmasked but a masked one is accepted.

import { createHash, randomBytes } from 'node:crypto';
import { connect as netConnect, type Socket } from 'node:net';
import { AwError } from '../../types.ts';
import type { Transport } from './cdp.ts';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
/** a single message larger than this means something is wrong: drop the connection instead of the memory */
const MAX_MESSAGE = 512 * 1024 * 1024;

/** One frame from the client: FIN set, masked as RFC 6455 requires of clients. Exported for tests. */
export function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  const head = len < 126 ? 2 : len < 65_536 ? 4 : 10;
  const out = Buffer.allocUnsafe(head + 4 + len);
  out[0] = 0x80 | opcode;
  if (len < 126) out[1] = 0x80 | len;
  else if (len < 65_536) {
    out[1] = 0x80 | 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = 0x80 | 127;
    out.writeBigUInt64BE(BigInt(len), 2);
  }
  const mask = randomBytes(4);
  mask.copy(out, head);
  for (let i = 0; i < len; i++) out[head + 4 + i] = payload[i] ^ mask[i & 3];
  return out;
}

export interface Frame {
  fin: boolean;
  opcode: number;
  payload: Buffer;
}

/** Incremental frame reader: feed bytes, get whole frames (unmasked). Exported for tests. */
export class FrameReader {
  private buf: Buffer = Buffer.alloc(0);
  /** chunks of a frame that is not whole yet: joined once, when enough bytes are there (not on every chunk) */
  private chunks: Buffer[] = [];
  private have = 0;
  private need = 2;

  push(chunk: Buffer): Frame[] {
    this.chunks.push(chunk);
    this.have += chunk.length;
    if (this.have < this.need) return [];
    this.buf = this.chunks.length > 1 ? Buffer.concat(this.chunks, this.have) : chunk;
    this.chunks = [];
    this.need = 2;
    const out: Frame[] = [];
    for (;;) {
      const b = this.buf;
      if (b.length < 2) break;
      const fin = (b[0] & 0x80) !== 0;
      const opcode = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (b.length < 4) {
          this.need = 4;
          break;
        }
        len = b.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (b.length < 10) {
          this.need = 10;
          break;
        }
        const big = b.readBigUInt64BE(2);
        if (big > BigInt(MAX_MESSAGE)) throw new Error(`frame of ${big} bytes is too large`);
        len = Number(big);
        off = 10;
      }
      const maskAt = off;
      if (masked) off += 4;
      if (b.length < off + len) {
        this.need = off + len;
        break;
      }
      let payload = b.subarray(off, off + len);
      if (masked) {
        payload = Buffer.from(payload);
        for (let i = 0; i < len; i++) payload[i] ^= b[maskAt + (i & 3)];
      }
      out.push({ fin, opcode, payload });
      this.buf = b.subarray(off + len);
    }
    // what is left over waits for more bytes
    if (this.buf.length) {
      this.chunks = [this.buf];
      this.have = this.buf.length;
      this.need = Math.max(this.need, this.have + 1);
    } else this.have = 0;
    return out;
  }
}

/** Open `ws+unix://socketPath:path` the way a browser would, then hand back a CDP transport. */
export async function unixWsTransport(socketPath: string, path = '/', timeoutMs = 10_000): Promise<Transport> {
  const key = randomBytes(16).toString('base64');
  const expect = createHash('sha1').update(key + GUID).digest('base64');
  const sock: Socket = netConnect({ path: socketPath });
  const rest = await new Promise<Buffer>((resolve, reject) => {
    let head = Buffer.alloc(0);
    const timer = setTimeout(() => fail(new AwError('timeout', `browser socket ${socketPath} did not open in ${timeoutMs} ms`)), timeoutMs);
    function fail(e: Error) {
      clearTimeout(timer);
      sock.off('data', onData);
      sock.destroy();
      reject(e);
    }
    function onData(d: Buffer) {
      head = Buffer.concat([head, d]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) {
        if (head.length > 16_384) fail(new AwError('net', `browser socket ${socketPath}: no WebSocket handshake answer`));
        return;
      }
      const text = head.subarray(0, end).toString('latin1');
      const status = /^HTTP\/1\.[01] (\d{3})/.exec(text);
      const accept = /\r\nsec-websocket-accept:\s*(\S+)/i.exec(text);
      if (!status || status[1] !== '101') return fail(new AwError('net', `browser socket ${socketPath} refused the WebSocket upgrade (${text.split('\r\n')[0]})`));
      if (!accept || accept[1] !== expect) return fail(new AwError('net', `browser socket ${socketPath}: bad Sec-WebSocket-Accept`));
      clearTimeout(timer);
      sock.off('data', onData);
      sock.off('error', onError);
      sock.off('close', onClose);
      resolve(head.subarray(end + 4));
    }
    function onClose() {
      fail(new AwError('net', `browser socket ${socketPath} closed during the WebSocket handshake`));
    }
    function onError(e: Error) {
      const err = new AwError('net', `could not connect to the browser at ${socketPath} (${e.message})`);
      err.cause = e; // (ENOENT, ECONNREFUSED: nothing listens there)
      fail(err);
    }
    sock.on('data', onData);
    sock.once('error', onError);
    sock.once('close', onClose);
    sock.once('connect', () => {
      sock.write(
        `GET ${path} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
    });
  });
  sock.setNoDelay?.(true);

  let closed = false;
  let sentClose = false;
  const reader = new FrameReader();
  let parts: Buffer[] = [];
  let partLen = 0;
  let partOp = 0;
  const t: Transport = {
    onMessage: () => {},
    onClose: () => {},
    send(text) {
      if (closed || sentClose) throw new Error('socket closed');
      sock.write(encodeFrame(1, Buffer.from(text, 'utf8')));
    },
    close() {
      if (closed) return;
      if (!sentClose) {
        sentClose = true;
        try {
          sock.write(encodeFrame(8, Buffer.from([0x03, 0xe8]))); // 1000 normal closure
        } catch {}
      }
      // a server that does not answer the close frame is not waited for
      sock.end();
      setTimeout(() => sock.destroy(), 1000).unref();
      end('closed by client');
    },
  };
  const end = (reason: string) => {
    if (closed) return;
    closed = true;
    t.onClose(reason);
  };
  const onFrames = (chunk: Buffer) => {
    let frames: Frame[];
    try {
      frames = reader.push(chunk);
    } catch (e) {
      sock.destroy();
      end(`browser socket protocol error: ${(e as Error).message}`);
      return;
    }
    for (const f of frames) {
      if (closed) return;
      if (f.opcode === 8) {
        if (!sentClose) {
          sentClose = true;
          try {
            sock.write(encodeFrame(8, f.payload.subarray(0, 2)));
          } catch {}
        }
        sock.end();
        setTimeout(() => sock.destroy(), 1000).unref(); // a server that keeps the socket open does not hold ours
        end('browser socket closed');
        return;
      }
      if (f.opcode === 9) {
        if (!sentClose) sock.write(encodeFrame(10, f.payload));
        continue;
      }
      if (f.opcode === 10) continue;
      if (f.opcode === 1 || f.opcode === 2) {
        if (f.fin && !parts.length) {
          t.onMessage(f.payload.toString('utf8'));
          continue;
        }
        parts = [Buffer.from(f.payload)];
        partLen = f.payload.length;
        partOp = f.opcode;
        continue;
      }
      if (f.opcode === 0 && partOp) {
        parts.push(Buffer.from(f.payload));
        partLen += f.payload.length;
        if (partLen > MAX_MESSAGE) {
          sock.destroy();
          end('browser socket message too large');
          return;
        }
        if (f.fin) {
          const msg = Buffer.concat(parts, partLen).toString('utf8');
          parts = [];
          partLen = 0;
          partOp = 0;
          t.onMessage(msg);
        }
      }
    }
  };
  // bytes that came with the handshake answer are read first, before any later chunk
  if (rest.length) sock.pause();
  sock.on('data', onFrames);
  sock.on('close', () => end('browser socket closed'));
  sock.on('error', (e) => end(`browser socket error: ${e.message}`));
  // (after the caller has had the chance to set onMessage)
  if (rest.length)
    setImmediate(() => {
      onFrames(rest);
      sock.resume();
    });
  return t;
}
