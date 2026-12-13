// Review tests for the WebSocket client over a unix socket (src/engines/chrome/unixws.ts): the edges the first test
// file (chrome.unixws.test.ts) does not reach. A server that speaks before it is spoken to, large frames that arrive
// in small pieces, text split inside a character, a peer that dies or never answers, and what the CDP client above
// sees of each. No browser is needed: the server is a few lines of RFC 6455 written here.

import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Cdp } from '../src/engines/chrome/cdp.ts';
import { encodeFrame, FrameReader, unixWsTransport } from '../src/engines/chrome/unixws.ts';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const dir = mkdtempSync(join(tmpdir(), 'aw-rv-uws-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 2000): Promise<boolean> {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await sleep(5);
  return cond();
}

/** a frame as a server sends it: not masked unless a key is given */
function serverFrame(opcode: number, payload: Buffer, fin = true, mask?: Buffer): Buffer {
  const len = payload.length;
  const head = len < 126 ? 2 : len < 65_536 ? 4 : 10;
  const out = Buffer.alloc(head + (mask ? 4 : 0) + len);
  out[0] = (fin ? 0x80 : 0) | opcode;
  const m = mask ? 0x80 : 0;
  if (len < 126) out[1] = m | len;
  else if (len < 65_536) {
    out[1] = m | 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = m | 127;
    out.writeBigUInt64BE(BigInt(len), 2);
  }
  if (mask) {
    mask.copy(out, head);
    for (let i = 0; i < len; i++) out[head + 4 + i] = payload[i] ^ mask[i & 3];
  } else payload.copy(out, head);
  return out;
}

interface Peer {
  sock: Socket;
  /** frames the client sent, unmasked */
  got: { opcode: number; payload: Buffer }[];
  ended: boolean;
  closed: boolean;
}

let seq = 0;
/**
 * A WebSocket server on a unix socket. `first` is written in the same write as the handshake answer; `silent` never
 * answers the upgrade at all; `halfOpen` keeps the server's side of a socket open after the client has ended its own
 * (a server that does not finish the closing handshake).
 */
async function wsServer(o: { first?: Buffer; silent?: boolean; halfOpen?: boolean } = {}): Promise<{ path: string; peers: Peer[] }> {
  const path = join(dir, `s${++seq}.sock`);
  const peers: Peer[] = [];
  const server = createServer({ allowHalfOpen: !!o.halfOpen }, (sock) => {
    const peer: Peer = { sock, got: [], ended: false, closed: false };
    peers.push(peer);
    sock.on('error', () => {});
    sock.on('end', () => (peer.ended = true));
    sock.on('close', () => (peer.closed = true));
    let buf = Buffer.alloc(0);
    let upgraded = false;
    const reader = new FrameReader();
    sock.on('data', (d: Buffer) => {
      if (upgraded) {
        for (const f of reader.push(d)) peer.got.push({ opcode: f.opcode, payload: Buffer.from(f.payload) });
        return;
      }
      buf = Buffer.concat([buf, d]);
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0 || o.silent) return;
      upgraded = true;
      const key = /sec-websocket-key:\s*(\S+)/i.exec(buf.subarray(0, end).toString('latin1'))![1];
      const accept = createHash('sha1').update(key + GUID).digest('base64');
      const answer = Buffer.from(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      sock.write(o.first ? Buffer.concat([answer, o.first]) : answer);
      const rest = buf.subarray(end + 4);
      if (rest.length) for (const f of reader.push(rest)) peer.got.push({ opcode: f.opcode, payload: Buffer.from(f.payload) });
    });
  });
  await new Promise<void>((r) => server.listen(path, r));
  after(() => {
    for (const p of peers) p.sock.destroy();
    server.close();
  });
  return { path, peers };
}

describe('review: FrameReader', () => {
  it(
    'a large frame that arrives in small chunks is copied once, not once per chunk',
    () => {
      const size = 4 * 1024 * 1024;
      const frame = serverFrame(1, Buffer.alloc(size, 0x61));
      const orig = Buffer.concat;
      let copied = 0;
      (Buffer as any).concat = function (list: Uint8Array[], total?: number) {
        const out = orig.call(Buffer, list, total);
        copied += out.length;
        return out;
      };
      let frames = 0;
      try {
        const r = new FrameReader();
        for (let i = 0; i < frame.length; i += 8192) frames += r.push(frame.subarray(i, i + 8192)).length;
      } finally {
        (Buffer as any).concat = orig;
      }
      assert.equal(frames, 1);
      assert.ok(copied <= 3 * size, `copied ${Math.round(copied / size)} times the size of the frame`);
    },
  );

  it('unmasks a masked frame from the server and keeps the bytes of the frames around it', () => {
    const all = Buffer.concat([serverFrame(1, Buffer.from('plain')), serverFrame(1, Buffer.from('masked ✓'), true, Buffer.from([1, 2, 3, 4])), serverFrame(1, Buffer.from('after'))]);
    assert.deepEqual(new FrameReader().push(all).map((f) => f.payload.toString('utf8')), ['plain', 'masked ✓', 'after']);
  });

  it('refuses a frame that claims more than the message limit instead of waiting for it', () => {
    const head = Buffer.alloc(10);
    head[0] = 0x81;
    head[1] = 127;
    head.writeBigUInt64BE(2n ** 40n, 2);
    assert.throws(() => new FrameReader().push(head), /too large/);
  });

  it('encodeFrame writes the three length forms and a fresh mask per frame', () => {
    for (const [len, lenByte, headLen] of [[125, 125, 2], [126, 126, 4], [65_535, 126, 4], [65_536, 127, 10]] as const) {
      const f = encodeFrame(1, Buffer.alloc(len, 7));
      assert.equal(f[1] & 0x7f, lenByte);
      assert.equal(f.length, headLen + 4 + len);
    }
    const a = encodeFrame(1, Buffer.alloc(64, 0));
    const b = encodeFrame(1, Buffer.alloc(64, 0));
    assert.ok(!a.subarray(2, 6).equals(b.subarray(2, 6)), 'two frames used the same masking key');
  });
});

describe('review: unixWsTransport', () => {
  it('delivers a small frame that came in the same packet as the handshake answer', async () => {
    const srv = await wsServer({ first: serverFrame(1, Buffer.from('early')) });
    const t = await unixWsTransport(srv.path);
    const msgs: string[] = [];
    t.onMessage = (m) => msgs.push(m);
    assert.ok(await until(() => msgs.length === 1), 'the early frame never arrived');
    assert.deepEqual(msgs, ['early']);
    t.close();
  });

  it(
    'keeps the order when a large frame follows the handshake answer at once',
    async () => {
      // 300 KB behind the 101: the first read is full (64 KB), so the rest is read before the event loop turns
      const big = 'x'.repeat(300_000);
      const srv = await wsServer({ first: Buffer.concat([serverFrame(1, Buffer.from(big)), serverFrame(1, Buffer.from('tail'))]) });
      const t = await unixWsTransport(srv.path);
      const msgs: string[] = [];
      t.onMessage = (m) => msgs.push(m);
      await until(() => msgs.length >= 2, 1500);
      t.close();
      assert.deepEqual(msgs.map((m) => (m.length > 20 ? `${m.length} bytes` : m)), ['300000 bytes', 'tail']);
      assert.equal(msgs[0], big);
    },
  );

  it('joins fragments that split a character, fed a few bytes at a time', async () => {
    const srv = await wsServer();
    const t = await unixWsTransport(srv.path);
    const msgs: string[] = [];
    t.onMessage = (m) => msgs.push(m);
    const text = '€uro ✓ 日本語 😀 end';
    const bytes = Buffer.from(text, 'utf8');
    // cut inside the euro sign (3 bytes) and inside the emoji (4 bytes)
    const cut1 = 2;
    const cut2 = bytes.indexOf(Buffer.from('😀')) + 1;
    const wire = Buffer.concat([serverFrame(1, bytes.subarray(0, cut1), false), serverFrame(0, bytes.subarray(cut1, cut2), false), serverFrame(9, Buffer.from('p')), serverFrame(0, bytes.subarray(cut2), true), serverFrame(1, Buffer.from('next'))]);
    await until(() => srv.peers.length === 1);
    for (let i = 0; i < wire.length; i += 3) {
      srv.peers[0].sock.write(wire.subarray(i, i + 3));
      if (i % 12 === 0) await sleep(1);
    }
    assert.ok(await until(() => msgs.length === 2), `got ${JSON.stringify(msgs)}`);
    assert.deepEqual(msgs, [text, 'next']);
    t.close();
  });

  it('sends a 3 MB message as one masked frame the server can read back', async () => {
    const srv = await wsServer();
    const t = await unixWsTransport(srv.path);
    const text = 'é✓'.repeat(600_000); // 3 MB of two- and three-byte characters
    t.send(text);
    t.send('small');
    await until(() => srv.peers[0]?.got.length === 2, 5000);
    const got = srv.peers[0].got;
    assert.equal(got.length, 2);
    assert.equal(got[0].payload.toString('utf8'), text);
    assert.equal(got[1].payload.toString('utf8'), 'small');
    t.close();
  });

  it('a peer that dies mid-call fails the call with gone, once, and later calls at once', async () => {
    const srv = await wsServer();
    const cdp = new Cdp(await unixWsTransport(srv.path));
    let closes = 0;
    cdp.onClose(() => closes++);
    const call = cdp.send('Runtime.evaluate', { expression: '1' }, { timeoutMs: 5000 });
    await until(() => srv.peers[0]?.got.length === 1);
    srv.peers[0].sock.destroy(); // no close frame: the process was killed
    await assert.rejects(call, (e: any) => e.code === 'gone' && /Runtime\.evaluate/.test(e.message));
    await assert.rejects(cdp.send('Page.enable'), (e: any) => e.code === 'gone');
    await sleep(30);
    assert.equal(closes, 1);
    assert.equal(cdp.inFlight, 0);
  });

  it('a frame over the limit drops the connection and fails the calls in flight', async () => {
    const srv = await wsServer();
    const cdp = new Cdp(await unixWsTransport(srv.path));
    const call = cdp.send('Page.enable', undefined, { timeoutMs: 5000 });
    await until(() => srv.peers[0]?.got.length === 1);
    const head = Buffer.alloc(10);
    head[0] = 0x81;
    head[1] = 127;
    head.writeBigUInt64BE(2n ** 40n, 2);
    srv.peers[0].sock.write(head);
    await assert.rejects(call, (e: any) => e.code === 'gone' && /too large|protocol error/.test(e.message));
    assert.ok(await until(() => srv.peers[0].closed), 'the socket was left open');
  });

  it('a server that never answers the upgrade is given up on, and its socket closed', async () => {
    const srv = await wsServer({ silent: true });
    const t0 = Date.now();
    await assert.rejects(unixWsTransport(srv.path, '/', 250), (e: any) => e.code === 'timeout');
    assert.ok(Date.now() - t0 < 1500);
    assert.ok(await until(() => srv.peers[0]?.closed === true), 'the socket was left open after the timeout');
  });

  it('close(): the socket is gone within about a second even when the server ignores the close frame', async () => {
    const srv = await wsServer({ halfOpen: true });
    const t = await unixWsTransport(srv.path);
    let reason = '';
    t.onClose = (r) => (reason = r);
    t.close();
    t.close(); // twice is fine
    assert.equal(reason, 'closed by client');
    assert.throws(() => t.send('late'), /closed/);
    await until(() => srv.peers[0]?.got.length === 1);
    assert.equal(srv.peers[0].got[0].opcode, 8);
    // the server holds its side open: writing to the client fails once the client has really closed its socket
    let broken = false;
    srv.peers[0].sock.on('error', () => (broken = true));
    await sleep(1300);
    srv.peers[0].sock.write(serverFrame(1, Buffer.from('anyone there?')));
    srv.peers[0].sock.write(serverFrame(1, Buffer.from('anyone?')));
    assert.ok(await until(() => broken || srv.peers[0].closed, 1500), 'the client socket was still open 1.3 s after close()');
  });

  it(
    'a close frame from a server that then keeps the socket open does not leave the client socket open for good',
    async () => {
      const srv = await wsServer({ halfOpen: true });
      const t = await unixWsTransport(srv.path);
      let reason = '';
      t.onClose = (r) => (reason = r);
      await until(() => srv.peers.length === 1);
      const peer = srv.peers[0];
      peer.sock.write(serverFrame(8, Buffer.from([0x03, 0xe9])));
      assert.ok(await until(() => reason !== ''), 'the close frame was not reported');
      assert.ok(await until(() => peer.got.some((f) => f.opcode === 8)), 'the close frame was not answered');
      assert.deepEqual([...peer.got.find((f) => f.opcode === 8)!.payload], [0x03, 0xe9], 'the status code is echoed');
      let broken = false;
      peer.sock.on('error', () => (broken = true));
      await sleep(1300);
      peer.sock.write(serverFrame(1, Buffer.from('still here')));
      peer.sock.write(serverFrame(1, Buffer.from('still here?')));
      assert.ok(await until(() => broken || peer.closed, 1000), 'the client socket was still open 1.3 s after the close handshake');
    },
  );
});
