// The bridge hub and the extension pair with a code: the extension end must prove it holds the code before the hub
// sends it anything, and the hub proves it too, so neither a local process claiming an extension Origin nor something
// else listening on the port can stand in for the other end. No browser needed: a raw WebSocket client plays the
// extension.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from '../src/engines/chrome/cdp.ts';
import { bridgeKey, startHub, type Hub } from '../src/bridge/hub.ts';

/** A WebSocket client that can send any Origin (as a local process can). */
async function rawWs(url: string, origin: string): Promise<{ msgs: any[]; send(o: unknown): void; closed: Promise<void>; close(): void } | undefined> {
  const u = new URL(url);
  return new Promise((resolve) => {
    const req = request({
      host: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64'), Origin: origin },
    });
    req.on('error', () => resolve(undefined));
    req.on('response', () => resolve(undefined));
    req.on('upgrade', (_res, socket: Socket, head: Buffer) => {
      const msgs: any[] = [];
      let buf = Buffer.alloc(0);
      let done!: () => void;
      const closed = new Promise<void>((r) => (done = r));
      socket.on('close', done);
      socket.on('error', () => {});
      const onData = (d: Buffer) => {
        buf = Buffer.concat([buf, d]);
        for (;;) {
          if (buf.length < 2) return;
          let len = buf[1] & 0x7f;
          let off = 2;
          if (len === 126) (len = buf.readUInt16BE(2)), (off = 4);
          else if (len === 127) (len = Number(buf.readBigUInt64BE(2))), (off = 10);
          if (buf.length < off + len) return;
          const op = buf[0] & 0x0f;
          if (op === 1) msgs.push(JSON.parse(buf.subarray(off, off + len).toString()));
          buf = buf.subarray(off + len);
        }
      };
      socket.on('data', onData);
      if (head.length) onData(head);
      const send = (o: unknown) => {
        const p = Buffer.from(JSON.stringify(o));
        const mask = randomBytes(4);
        const head = p.length < 126 ? Buffer.from([0x81, 0x80 | p.length]) : Buffer.from([0x81, 0x80 | 126, p.length >> 8, p.length & 0xff]);
        const body = Buffer.from(p.map((b, i) => b ^ mask[i % 4]));
        socket.write(Buffer.concat([head, mask, body]));
      };
      resolve({ msgs, send, closed, close: () => socket.destroy() });
    });
    req.end();
  });
}

const hmac = (key: string, ...parts: string[]) => createHmac('sha256', key.toUpperCase().replace(/[^A-Z0-9]/g, '')).update(parts.join('\n')).digest('hex');
const until = async (what: string, ok: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe('bridge pairing', () => {
  let dir = '';
  let hub: Hub;
  const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'aw-pair-'));
    hub = await startHub({ port: 0, stateFile: join(dir, 'bridge.json'), waitForExtensionMs: 300 });
  });
  after(async () => {
    await hub?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('the pairing code is made once, kept readable only by the user, and the same on the next start', async () => {
    const file = join(dir, 'bridge-key');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(bridgeKey(join(dir, 'bridge.json')), hub.pairCode);
    assert.match(hub.pairCode, /^[A-Z2-7]{4}(?:-[A-Z2-7]{4}){5}$/);
    const again = await startHub({ port: 0, stateFile: join(dir, 'bridge.json') });
    assert.equal(again.pairCode, hub.pairCode);
    await again.close();
  });

  it('a local process claiming an extension Origin without the code gets nothing and does not replace the extension', async () => {
    const fake = await rawWs(`ws://127.0.0.1:${hub.port}/extension`, EXT);
    if (fake) {
      fake.send({ event: 'hello', product: 'Chrome/1.0', userAgent: 'x', version: '1' });
      await fake.closed;
      assert.ok(!fake.msgs.some((m) => typeof m.id === 'number'), `no command reached it: ${JSON.stringify(fake.msgs)}`);
    }
    assert.equal(hub.status().extension, false);
    // the agent's request finds no extension rather than a fake one
    const agent = await connect(hub.url);
    await assert.rejects(agent.send('Target.createTarget', { url: 'about:blank' }), /not connected/);
    agent.close();
  });

  it('a wrong code is refused; the right one connects, and the hub proved it holds the code first', async () => {
    const n = randomBytes(16).toString('hex');
    const wrong = await rawWs(`ws://127.0.0.1:${hub.port}/extension?n=${n}`, EXT);
    assert.ok(wrong);
    await until('the challenge', () => wrong.msgs.length > 0);
    const ch = wrong.msgs[0];
    wrong.send({ event: 'hello', product: 'Chrome/1.0', userAgent: 'x', version: '1', proof: hmac('WRONG', 'agentsurf-ext', ch.nonce, n) });
    await wrong.closed;
    assert.equal(hub.status().extension, false);

    const n2 = randomBytes(16).toString('hex');
    const ext = await rawWs(`ws://127.0.0.1:${hub.port}/extension?n=${n2}`, EXT);
    assert.ok(ext);
    await until('the challenge', () => ext.msgs.length > 0);
    const c2 = ext.msgs[0];
    assert.equal(c2.event, 'auth');
    assert.equal(c2.proof, hmac(hub.pairCode, 'agentsurf-hub', n2, c2.nonce), 'the hub proves it knows the code');
    ext.send({ event: 'hello', product: 'Chrome/1.0', userAgent: 'x', version: '1', proof: hmac(hub.pairCode, 'agentsurf-ext', c2.nonce, n2) });
    await until('the extension to be connected', () => hub.status().extension);
    // now the agent's commands reach it
    const agent = await connect(hub.url);
    const made = agent.send('Target.createTarget', { url: 'about:blank' }).catch(() => undefined);
    await until('createTab', () => ext.msgs.some((m) => m.method === 'createTab'));
    const cmd = ext.msgs.find((m) => m.method === 'createTab');
    ext.send({ id: cmd.id, result: { tabId: 7, targetId: 'T7' } });
    assert.deepEqual(await made, { targetId: 'T7' });
    agent.close();

    // a second connection that cannot prove the code does not push the paired one out
    const intruder = await rawWs(`ws://127.0.0.1:${hub.port}/extension?n=${randomBytes(16).toString('hex')}`, EXT);
    intruder?.send({ event: 'hello', product: 'Chrome/1.0', proof: 'f'.repeat(64) });
    await intruder?.closed;
    assert.equal(hub.status().extension, true);
    ext.close();
  });
});
