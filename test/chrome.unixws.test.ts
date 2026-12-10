// The unix-socket WebSocket client (src/engines/chrome/unixws.ts) against a tiny RFC 6455 server written here:
// handshake, masking, short/16-bit/64-bit lengths, fragmentation, ping/pong, close in both directions, and the
// CDP client on top of it. Also: "method not found" maps to 'unsupported'.

import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Cdp, mapCdpError } from '../src/engines/chrome/cdp.ts';
import { encodeFrame, FrameReader, unixWsTransport } from '../src/engines/chrome/unixws.ts';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const dir = mkdtempSync(join(tmpdir(), 'aw-uws-'));
after(() => rmSync(dir, { recursive: true, force: true }));

/** a server frame: unmasked, optionally not final */
function serverFrame(opcode: number, payload: Buffer, fin = true): Buffer {
  const len = payload.length;
  const head = len < 126 ? 2 : len < 65_536 ? 4 : 10;
  const out = Buffer.alloc(head + len);
  out[0] = (fin ? 0x80 : 0) | opcode;
  if (len < 126) out[1] = len;
  else if (len < 65_536) {
    out[1] = 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = 127;
    out.writeBigUInt64BE(BigInt(len), 2);
  }
  payload.copy(out, head);
  return out;
}

interface Peer {
  sock: Socket;
  /** frames the client sent, unmasked, and whether each was masked */
  got: { opcode: number; text: string; masked: boolean; fin: boolean }[];
  wait(n: number): Promise<void>;
}

/** A WebSocket server on a unix socket; `onConn` drives each connection after the handshake. */
async function wsServer(name: string, onConn: (p: Peer) => void, opts: { refuse?: boolean; badAccept?: boolean } = {}): Promise<{ path: string; server: Server; upgrades: string[] }> {
  const path = join(dir, name);
  const upgrades: string[] = [];
  const server = createServer((sock) => {
    let head = Buffer.alloc(0);
    const onData = (d: Buffer) => {
      head = Buffer.concat([head, d]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) return;
      sock.off('data', onData);
      const req = head.subarray(0, end).toString('latin1');
      upgrades.push(req);
      if (opts.refuse) {
        sock.end('HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n');
        return;
      }
      const key = /sec-websocket-key:\s*(\S+)/i.exec(req)![1];
      const accept = opts.badAccept ? 'nope' : createHash('sha1').update(key + GUID).digest('base64');
      sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      const got: Peer['got'] = [];
      let waiters: (() => void)[] = [];
      let buf = head.subarray(end + 4);
      const parse = () => {
        for (;;) {
          if (buf.length < 2) return;
          const masked = (buf[1] & 0x80) !== 0;
          let len = buf[1] & 0x7f;
          let off = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            off = 4;
          } else if (len === 127) {
            if (buf.length < 10) return;
            len = Number(buf.readBigUInt64BE(2));
            off = 10;
          }
          const mask = masked ? buf.subarray(off, off + 4) : undefined;
          if (masked) off += 4;
          if (buf.length < off + len) return;
          const payload = Buffer.from(buf.subarray(off, off + len));
          if (mask) for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
          got.push({ opcode: buf[0] & 0x0f, fin: (buf[0] & 0x80) !== 0, text: payload.toString('utf8'), masked });
          buf = buf.subarray(off + len);
          for (const w of waiters.splice(0)) w();
        }
      };
      sock.on('data', (d: Buffer) => {
        buf = Buffer.concat([buf, d]);
        parse();
      });
      const wait = async (n: number) => {
        while (got.length < n) await new Promise<void>((r) => waiters.push(r));
      };
      onConn({ sock, got, wait });
    };
    sock.on('data', onData);
    sock.on('error', () => {});
  });
  await new Promise<void>((r) => server.listen(path, r));
  after(() => server.close());
  return { path, server, upgrades };
}

describe('unixws framing', () => {
  it('encodes masked client frames at all three length sizes and reads them back', () => {
    for (const len of [0, 5, 125, 126, 65_535, 65_536, 200_000]) {
      const payload = Buffer.alloc(len, 'a');
      const f = encodeFrame(1, payload);
      assert.equal(f[0], 0x81);
      assert.ok(f[1] & 0x80, 'client frames are masked');
      const frames = new FrameReader().push(f);
      assert.equal(frames.length, 1);
      assert.equal(frames[0].payload.length, len);
      assert.ok(frames[0].payload.equals(payload), `round trip of ${len} bytes`);
    }
  });

  it('reads frames split at any byte and several frames in one chunk', () => {
    const a = serverFrame(1, Buffer.from('hello'));
    for (const [size, steps] of [[300, [1, 3, 7]], [70_000, [999, 4096]]] as [number, number[]][]) {
      const all = Buffer.concat([a, serverFrame(1, Buffer.alloc(size, 'z')), a]);
      for (const step of steps) {
        const r = new FrameReader();
        const out: string[] = [];
        for (let i = 0; i < all.length; i += step) for (const f of r.push(all.subarray(i, i + step))) out.push(f.payload.toString());
        assert.deepEqual(out.map((s) => s.length), [5, size, 5]);
      }
    }
  });
});

describe('unixWsTransport', () => {
  it('handshakes, sends masked text, receives short, long and fragmented messages, answers ping, and closes', async () => {
    let peer!: Peer;
    const ready = new Promise<void>((r) => {
      void wsServer('a.sock', (p) => {
        peer = p;
        r();
      }).then((s) => (srv = s));
    });
    let srv!: Awaited<ReturnType<typeof wsServer>>;
    while (!srv) await new Promise((r) => setTimeout(r, 5));
    const t = await unixWsTransport(srv.path, '/devtools/browser');
    await ready;
    assert.match(srv.upgrades[0], /^GET \/devtools\/browser HTTP\/1\.1/);
    assert.match(srv.upgrades[0], /upgrade: websocket/i);
    const msgs: string[] = [];
    let closed = '';
    t.onMessage = (m) => msgs.push(m);
    t.onClose = (r) => (closed = r);

    t.send('{"id":1}');
    t.send('é'.repeat(40_000)); // 80 000 bytes: a 64-bit length
    await peer.wait(2);
    assert.deepEqual(peer.got.map((g) => [g.opcode, g.masked, g.fin]), [[1, true, true], [1, true, true]]);
    assert.equal(peer.got[0].text, '{"id":1}');
    assert.equal(peer.got[1].text, 'é'.repeat(40_000));

    peer.sock.write(serverFrame(1, Buffer.from('short')));
    peer.sock.write(serverFrame(1, Buffer.alloc(300, 'm')));
    // fragmented: text, continuation, a ping in the middle, final continuation
    peer.sock.write(Buffer.concat([serverFrame(1, Buffer.from('frag-'), false), serverFrame(0, Buffer.from('ment-'), false)]));
    peer.sock.write(serverFrame(9, Buffer.from('p1')));
    peer.sock.write(serverFrame(0, Buffer.from('ed'), true));
    await peer.wait(3);
    while (msgs.length < 3) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(msgs, ['short', 'm'.repeat(300), 'frag-ment-ed']);
    assert.equal(peer.got[2].opcode, 10, 'ping answered with pong');
    assert.equal(peer.got[2].text, 'p1');

    // the server closes: the client answers with a close frame and reports it
    peer.sock.write(serverFrame(8, Buffer.from([0x03, 0xe8])));
    await peer.wait(4);
    assert.equal(peer.got[3].opcode, 8);
    while (!closed) await new Promise((r) => setTimeout(r, 5));
    assert.match(closed, /closed/);
    assert.throws(() => t.send('x'));
  });

  it('the client closing sends a close frame', async () => {
    let peer!: Peer;
    const srv = await wsServer('b.sock', (p) => (peer = p));
    const t = await unixWsTransport(srv.path);
    let closed = '';
    t.onClose = (r) => (closed = r);
    t.close();
    while (!peer) await new Promise((r) => setTimeout(r, 5));
    await peer.wait(1);
    assert.equal(peer.got[0].opcode, 8);
    assert.equal(closed, 'closed by client');
  });

  it('rejects a refused upgrade, a wrong accept key and a missing socket', async () => {
    const refused = await wsServer('c.sock', () => {}, { refuse: true });
    await assert.rejects(unixWsTransport(refused.path), (e: any) => e.code === 'net' && /refused the WebSocket upgrade/.test(e.message));
    const bad = await wsServer('d.sock', () => {}, { badAccept: true });
    await assert.rejects(unixWsTransport(bad.path), (e: any) => e.code === 'net' && /Sec-WebSocket-Accept/.test(e.message));
    await assert.rejects(unixWsTransport(join(dir, 'nothing.sock')), (e: any) => e.code === 'net');
  });

  it('carries a CDP client: calls answered, events routed, unknown methods are unsupported', async () => {
    const srv = await wsServer('e.sock', (p) => {
      let seen = 0;
      p.sock.on('data', () => {
        while (p.got.length > seen) {
          const f = p.got[seen++];
          if (f.opcode !== 1) continue;
          const m = JSON.parse(f.text);
          if (m.method === 'Foo.bar') p.sock.write(serverFrame(1, Buffer.from(JSON.stringify({ id: m.id, error: { code: -32601, message: "'Foo.bar' wasn't found" } }))));
          else {
            p.sock.write(serverFrame(1, Buffer.from(JSON.stringify({ method: 'Page.loadEventFired', params: { t: 1 }, sessionId: 'S' }))));
            p.sock.write(serverFrame(1, Buffer.from(JSON.stringify({ id: m.id, result: { product: 'Test/1' } }))));
          }
        }
      });
    });
    const cdp = new Cdp(await unixWsTransport(srv.path));
    const ev = cdp.once('Page.loadEventFired', { sessionId: 'S', timeoutMs: 2000 });
    assert.deepEqual(await cdp.send('Browser.getVersion'), { product: 'Test/1' });
    assert.deepEqual(await ev, { t: 1 });
    await assert.rejects(cdp.send('Foo.bar'), (e: any) => e.code === 'unsupported' && e.method === 'Foo.bar');
    cdp.close();
  });
});

describe('mapCdpError', () => {
  it('maps a method the browser lacks to unsupported, and leaves the others alone', () => {
    assert.equal(mapCdpError('Page.startScreencast', "'Page.startScreencast' wasn't found", -32601).code, 'unsupported');
    assert.equal(mapCdpError('X.y', 'Method not found', undefined).code, 'unsupported');
    assert.equal(mapCdpError('DOM.x', 'Could not find node with given id', -32000).code, 'stale');
    assert.equal(mapCdpError('Runtime.evaluate', 'Execution context was destroyed.', -32000).code, 'internal');
    assert.equal(mapCdpError('Target.x', 'No target with given id found', -32000).code, 'gone');
  });
});
