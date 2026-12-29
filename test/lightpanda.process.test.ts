// Lightpanda process: start on a private Unix socket (or TCP), the forced telemetry switch, crash
// and close handling, the shared handle (restart on next lease, idle shutdown), the exit hook.
// Runs against a fake binary; one test uses the real one when it is on this machine.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findLightpanda, LIGHTPANDA_VERSION, lightpandaDisabled, lightpandaServer, serveArgs, startLightpanda, type LightpandaProcess } from '../src/engines/lightpanda/index.ts';
import { AwError } from '../src/types.ts';

const FIXTURE = fileURLToPath(new URL('./fixtures/fake-lightpanda.cjs', import.meta.url));
const PROCESS_TS = fileURLToPath(new URL('../src/engines/lightpanda/process.ts', import.meta.url));

function tmp(t: { after(fn: () => void): void }): string {
  const d = mkdtempSync(join(tmpdir(), 'aw-lp-proc-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

function fakeBin(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, 'lightpanda');
  writeFileSync(p, `#!/bin/sh\nexec "${process.execPath}" "${FIXTURE}" "$@"\n`);
  chmodSync(p, 0o755);
  return p;
}

/** kill whatever a test started, even when it failed half-way */
function reap(t: { after(fn: () => void | Promise<void>): void }, p: LightpandaProcess): LightpandaProcess {
  t.after(() => p.close());
  return p;
}

const exited = (p: LightpandaProcess) => new Promise<string>((r) => p.onExit(r));

/** gone, or a zombie nobody reaped yet */
function gone(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat[stat.lastIndexOf(')') + 2] === 'Z';
  } catch {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  }
}

function getJson(o: { socketPath: string } | { host: string; port: number }, path: string): Promise<any> {
  return new Promise((resolve, reject) => {
    http
      .get({ ...o, path, agent: false }, (res) => {
        let b = '';
        res.on('data', (d) => (b += d));
        res.on('end', () => resolve(JSON.parse(b)));
      })
      .on('error', reject);
  });
}

test('starts on a private Unix socket by default and closes cleanly', { skip: process.platform === 'win32' }, async (t) => {
  const bin = fakeBin(tmp(t));
  const p = reap(t, await startLightpanda({ bin }));
  assert.ok(p.socketPath);
  assert.equal(p.port, undefined);
  assert.equal(p.wsUrl, `ws+unix://${p.socketPath}:/`);
  assert.equal(statSync(dirname(p.socketPath)).mode & 0o777, 0o700);
  assert.equal(p.product, 'Lightpanda/fake');
  assert.equal(p.version, '1.0.7');
  assert.equal((await getJson({ socketPath: p.socketPath }, '/json/version')).Browser, 'Lightpanda/fake');
  assert.ok(p.alive());
  if (process.platform === 'linux') assert.ok((p.rss() ?? 0) > 1024 * 1024);
  assert.ok(p.stderr().some((l) => /server running/.test(l)));
  const pid = p.pid;
  await p.close();
  assert.equal(p.alive(), false);
  assert.equal(p.rss(), undefined);
  assert.ok(gone(pid));
  assert.equal(existsSync(dirname(p.socketPath)), false, 'socket dir removed');
});

test('TCP on 127.0.0.1 when asked', async (t) => {
  const bin = fakeBin(tmp(t));
  const p = reap(t, await startLightpanda({ bin, unixSocket: false }));
  assert.equal(p.host, '127.0.0.1');
  assert.ok(p.port! > 0);
  assert.equal(p.wsUrl, `ws://127.0.0.1:${p.port}/`);
  assert.equal((await getJson({ host: '127.0.0.1', port: p.port! }, '/json/version'))['Lightpanda-Version'], '1.0.7');
  await p.close();
});

test('telemetry is forced off even when the caller env turns it on; secrets stay out', async (t) => {
  const d = tmp(t);
  const bin = fakeBin(d);
  const out = join(d, 'env.json');
  const p = reap(
    t,
    await startLightpanda({
      bin,
      env: { PATH: process.env.PATH, HOME: d, LIGHTPANDA_DISABLE_TELEMETRY: 'false', ANTHROPIC_API_KEY: 'sk-ant-secret' },
      args: ['--fake-env-out', out],
    }),
  );
  const seen = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(seen.LIGHTPANDA_DISABLE_TELEMETRY, 'true');
  assert.equal(seen.ANTHROPIC_API_KEY, undefined);
  await p.close();
});

test('serveArgs maps options to lightpanda serve flags', () => {
  assert.deepEqual(
    serveArgs(
      { blockPrivateNetworks: true, blockCidrs: ['10.0.0.0/8', '-10.0.0.42/32'], httpProxy: 'http://p:3128', maxConnections: 4, httpTimeoutMs: 9000, httpConnectTimeoutMs: 2000, watchdogMs: 5000, maxHeapMb: 256, userAgentSuffix: 'agentsurf', obeyRobots: true, logLevel: 'error', args: ['--x'] },
      { host: '127.0.0.1', port: 9333 },
    ),
    ['serve', '--host', '127.0.0.1', '--port', '9333', '--block-private-networks', '--block-cidrs', '10.0.0.0/8', '--block-cidrs', '-10.0.0.42/32', '--http-proxy', 'http://p:3128', '--cdp-max-connections', '4', '--http-timeout', '9000', '--http-connect-timeout', '2000', '--watchdog-ms', '5000', '--v8-max-heap-mb', '256', '--user-agent-suffix', 'agentsurf', '--obey-robots', '--log-level', 'error', '--x'],
  );
  assert.deepEqual(serveArgs({}, { socketPath: '/tmp/s/cdp.sock' }), ['serve', '--unix-socket', '/tmp/s/cdp.sock']);
});

test('no binary, a binary that dies, one that never answers, a taken port: AwErrors with its log', async (t) => {
  const d = tmp(t);
  await assert.rejects(startLightpanda({ env: { AGENTSURF_LIGHTPANDA: '0' } }), (e: AwError) => e.code === 'unsupported');
  assert.ok(lightpandaDisabled({ AGENTSURF_LIGHTPANDA: 'off' }));
  await assert.rejects(startLightpanda({ bin: '/bin/false' }), (e: AwError) => e.code === 'internal' && /exited with code 1/.test(e.message));
  const bin = fakeBin(d);
  const pidFile = join(d, 'pid');
  await assert.rejects(startLightpanda({ bin, readyTimeoutMs: 2000, args: ['--fake-never-ready', '--fake-pid-out', pidFile] }), (e: AwError) => e.code === 'internal' && /within 2000 ms/.test(e.message) && /server running/.test(e.message));
  const pid = Number(readFileSync(pidFile, 'utf8'));
  for (let i = 0; i < 50 && !gone(pid); i++) await new Promise((r) => setTimeout(r, 20)); // let SIGKILL land
  assert.ok(gone(pid), 'a child that never answered is killed');

  const taken = createServer();
  await new Promise<void>((r) => taken.listen(0, '127.0.0.1', r));
  t.after(() => taken.close());
  const port = (taken.address() as { port: number }).port;
  await assert.rejects(startLightpanda({ bin, port }), (e: AwError) => /address already in use/.test(e.message));
});

test('a crash is reported to onExit with the log tail', async (t) => {
  const bin = fakeBin(tmp(t));
  const p = reap(t, await startLightpanda({ bin, args: ['--fake-crash-after', '150'] }));
  assert.equal(await exited(p), 'exited with code 3');
  assert.equal(p.alive(), false);
  assert.match(p.stderr().join('\n'), /boom/);
});

test('close sends SIGTERM, then SIGKILL after 2 s', async (t) => {
  const bin = fakeBin(tmp(t));
  const p = reap(t, await startLightpanda({ bin, args: ['--fake-ignore-term'] }));
  const t0 = Date.now();
  await p.close();
  const ms = Date.now() - t0;
  assert.ok(ms >= 1900 && ms < 4000, `took ${ms} ms`);
  assert.equal(p.exitReason(), 'killed by SIGKILL');
  assert.ok(p.stderr().some((l) => /ignoring SIGTERM/.test(l)));
});

test('shared handle: one process per options, restarted on the next lease after a crash', async (t) => {
  const bin = fakeBin(tmp(t));
  const s = lightpandaServer({ bin, idleMs: 60_000 });
  t.after(() => s.close());
  assert.equal(lightpandaServer({ bin, idleMs: 5 }), s, 'same options, same handle (idleMs is not part of the key)');
  assert.notEqual(lightpandaServer({ bin, maxConnections: 2 }), s);

  const [a, b] = await Promise.all([s.lease(), s.lease()]);
  assert.equal(a.proc, b.proc, 'concurrent leases share one start');
  assert.equal(s.leases(), 2);
  const first = a.proc;
  first.kill();
  await exited(first);
  assert.equal(s.current(), undefined, 'nothing restarts on its own');
  a.release();
  a.release();
  assert.equal(s.leases(), 1, 'release is idempotent');
  const c = await s.lease();
  assert.notEqual(c.proc.pid, first.pid);
  assert.ok(c.proc.alive());
  b.release();
  c.release();
  await s.close();
  assert.equal(c.proc.alive(), false);
});

test('shared handle: stops after idleMs with no lease, starts again on demand', async (t) => {
  const bin = fakeBin(tmp(t));
  const s = lightpandaServer({ bin, idleMs: 100, logLevel: 'warn' });
  t.after(() => s.close());
  const l = await s.lease();
  const p = l.proc;
  const stopped = exited(p);
  l.release();
  assert.match(await stopped, /SIGTERM|code 0/);
  assert.equal(p.alive(), false);
  assert.equal(s.current(), undefined);
  const l2 = await s.lease();
  assert.ok(l2.proc.alive());
  assert.notEqual(l2.proc.pid, p.pid);
  l2.release();
});

test('the child does not outlive the parent process (SIGTERM, SIGKILL after 2 s)', { skip: process.platform !== 'linux' }, async (t) => {
  const bin = fakeBin(tmp(t));
  const script = `
    const { startLightpanda } = await import(${JSON.stringify(PROCESS_TS)});
    const p = await startLightpanda({ bin: ${JSON.stringify(bin)}, args: ['--fake-ignore-term'] });
    console.log(p.pid);
    process.exit(0);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const t0 = Date.now();
  await new Promise((r) => child.on('exit', r));
  const pid = Number(out.trim());
  assert.ok(pid > 0, out);
  t.after(() => {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  });
  assert.ok(Date.now() - t0 >= 1900, 'waited for SIGTERM first');
  await new Promise((r) => setTimeout(r, 200)); // the orphan is reaped by init
  assert.ok(gone(pid), `lightpanda ${pid} still running`);
});

test('the child does not outlive a parent that was SIGKILLed, and its socket dir goes too', { skip: process.platform !== 'linux' }, async (t) => {
  const bin = fakeBin(tmp(t));
  const script = `
    const { startLightpanda } = await import(${JSON.stringify(PROCESS_TS)});
    const p = await startLightpanda({ bin: ${JSON.stringify(bin)} });
    console.log(p.pid + ' ' + p.socketPath);
    setInterval(() => {}, 1000);`;
  const parent = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => parent.kill('SIGKILL'));
  let out = '';
  const line = new Promise<void>((r) => parent.stdout.on('data', (d) => ((out += d), out.includes('\n') && r())));
  await line;
  const [pidText, sock] = out.trim().split(' ');
  const pid = Number(pidText);
  assert.ok(pid > 0, out);
  t.after(() => {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  });
  assert.ok(!gone(pid), 'the child runs while its parent lives');
  parent.kill('SIGKILL');
  await new Promise((r) => parent.on('exit', r));
  const deadline = Date.now() + 6000;
  while ((!gone(pid) || existsSync(dirname(sock))) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  assert.ok(gone(pid), `lightpanda ${pid} still running after its parent was killed`);
  assert.ok(!existsSync(dirname(sock)), 'the socket dir is removed');
});

// ───────────────────────────── the real binary, when present ─────────────────────────────

const REAL = (() => {
  const bin = findLightpanda();
  if (bin || process.env.AGENTSURF_LIGHTPANDA) return bin?.path;
  const cached = join(homedir(), '.cache', 'agentsurf-lightpanda', LIGHTPANDA_VERSION, 'lightpanda-x86_64-linux');
  return process.platform === 'linux' && process.arch === 'x64' && existsSync(cached) ? cached : undefined;
})();

test('real lightpanda: starts, /json/version says Lightpanda, closes', { skip: REAL ? false : 'no lightpanda binary on this machine' }, async (t) => {
  const p = reap(t, await startLightpanda({ bin: REAL! }));
  const v = await getJson(p.socketPath ? { socketPath: p.socketPath } : { host: p.host!, port: p.port! }, '/json/version');
  assert.match(v.Browser, /^Lightpanda\//);
  assert.match(p.product, /^Lightpanda\//);
  assert.ok(p.version);
  assert.ok(p.wsUrl.startsWith(p.socketPath ? 'ws+unix://' : 'ws://'));
  if (process.platform === 'linux') assert.ok((p.rss() ?? 0) > 0);
  const pid = p.pid;
  await p.close();
  assert.ok(gone(pid));
  assert.match(p.exitReason(), /exited with code 0|killed by SIGTERM/);
});
