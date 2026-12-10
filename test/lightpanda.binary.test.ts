// Lightpanda binary: discovery order, the disable switch, the child environment, install with
// checksum verification (against a local server, never GitHub), and the CLI.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  findLightpanda,
  installLightpanda,
  lightpandaAsset,
  lightpandaCli,
  lightpandaEnv,
  lightpandaVersion,
  resetLightpandaCache,
  LIGHTPANDA_NOTE,
  LIGHTPANDA_VERSION,
} from '../src/engines/lightpanda/index.ts';
import { AwError } from '../src/types.ts';

const FIXTURE = fileURLToPath(new URL('./fixtures/fake-lightpanda.cjs', import.meta.url));

function tmp(t: { after(fn: () => void): void }): string {
  const d = mkdtempSync(join(tmpdir(), 'aw-lp-bin-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

/** an executable `lightpanda` in dir that runs the fake */
function fakeBin(dir: string, name = 'lightpanda'): string {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\nexec "${process.execPath}" "${FIXTURE}" "$@"\n`);
  chmodSync(p, 0o755);
  return p;
}

test('discovery order: AGENTWEB_LIGHTPANDA, then the managed install, then PATH', (t) => {
  const d = tmp(t);
  const home = join(d, 'aw');
  const explicit = fakeBin(join(d, 'explicit'));
  const managed = fakeBin(join(home, 'engines', 'lightpanda', LIGHTPANDA_VERSION));
  const onPath = fakeBin(join(d, 'bin'));
  const env = { AGENTWEB_HOME: home, PATH: `/nonexistent:${join(d, 'bin')}` };
  resetLightpandaCache();

  assert.deepEqual(findLightpanda({ ...env, AGENTWEB_LIGHTPANDA: explicit }), { path: explicit, source: 'env' });
  assert.deepEqual(findLightpanda(env), { path: managed, version: LIGHTPANDA_VERSION, source: 'managed' });
  rmSync(join(home, 'engines'), { recursive: true });
  assert.deepEqual(findLightpanda(env), { path: managed, version: LIGHTPANDA_VERSION, source: 'managed' }, 'cached per process');
  resetLightpandaCache();
  assert.deepEqual(findLightpanda(env), { path: onPath, source: 'path' });
  resetLightpandaCache();
  assert.equal(findLightpanda({ AGENTWEB_HOME: home, PATH: '/nonexistent' }), undefined);
  // a wrong explicit path is reported as missing, not silently replaced by another binary
  assert.equal(findLightpanda({ ...env, AGENTWEB_LIGHTPANDA: join(d, 'nope') }), undefined);
});

test('managed install: the pinned version wins, then the newest other one; a non-executable file is skipped', (t) => {
  const d = tmp(t);
  const root = join(d, 'engines', 'lightpanda');
  fakeBin(join(root, '0.9.0'));
  const newer = fakeBin(join(root, '1.0.10'));
  resetLightpandaCache();
  assert.equal(findLightpanda({ AGENTWEB_HOME: d, PATH: '' })?.path, newer);
  const pinned = fakeBin(join(root, LIGHTPANDA_VERSION));
  resetLightpandaCache();
  assert.equal(findLightpanda({ AGENTWEB_HOME: d, PATH: '' })?.path, pinned);
  chmodSync(pinned, 0o644);
  resetLightpandaCache();
  assert.equal(findLightpanda({ AGENTWEB_HOME: d, PATH: '' })?.path, newer);
});

test('AGENTWEB_LIGHTPANDA=0 or off disables it even when a binary is installed', (t) => {
  const d = tmp(t);
  fakeBin(join(d, 'engines', 'lightpanda', LIGHTPANDA_VERSION));
  fakeBin(join(d, 'bin'));
  for (const v of ['0', 'off', 'OFF']) {
    resetLightpandaCache();
    assert.equal(findLightpanda({ AGENTWEB_HOME: d, PATH: join(d, 'bin'), AGENTWEB_LIGHTPANDA: v }), undefined, v);
  }
});

test('lightpandaVersion runs `<bin> version`', async (t) => {
  const bin = fakeBin(tmp(t));
  assert.equal(await lightpandaVersion(bin), '1.0.7');
  await assert.rejects(lightpandaVersion('/bin/false'), AwError);
});

test('lightpandaEnv forces telemetry off and drops secrets', () => {
  const env = lightpandaEnv({
    PATH: '/usr/bin',
    HOME: '/home/x',
    LIGHTPANDA_DISABLE_TELEMETRY: 'false',
    lightpanda_disable_telemetry: '0',
    LIGHTPANDA_LOG: 'x',
    OPENAI_API_KEY: 'sk-secret',
    GITHUB_TOKEN: 'ghp_secret',
    HTTPS_PROXY: 'http://proxy:3128',
  });
  assert.deepEqual(env, { PATH: '/usr/bin', HOME: '/home/x', LIGHTPANDA_LOG: 'x', HTTPS_PROXY: 'http://proxy:3128', LIGHTPANDA_DISABLE_TELEMETRY: 'true' });
});

// ───────────────────────────── install ─────────────────────────────

async function assetServer(t: { after(fn: () => void): void }, body: Buffer): Promise<{ base: string; hits: string[] }> {
  const hits: string[] = [];
  const srv: Server = createServer((req, res) => {
    hits.push(req.url!);
    // GitHub answers release downloads with a redirect to a CDN: do the same
    if (req.url!.startsWith('/releases/')) {
      res.writeHead(302, { location: req.url!.replace('/releases/', '/cdn/') });
      return res.end();
    }
    if (req.url!.startsWith('/cdn/') && req.url!.endsWith(lightpandaAsset()!)) {
      res.writeHead(200, { 'content-length': body.length });
      return res.end(body);
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  return { base: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/releases`, hits };
}

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

test('install: a download that does not match the pin is refused and nothing is left behind', { skip: !lightpandaAsset() }, async (t) => {
  const d = tmp(t);
  const { base, hits } = await assetServer(t, Buffer.from('not really lightpanda'));
  await assert.rejects(installLightpanda({ home: d, baseUrl: base }), (e: AwError) => e instanceof AwError && e.code === 'policy' && /checksum/.test(e.message));
  assert.deepEqual(hits, [`/releases/${LIGHTPANDA_VERSION}/${lightpandaAsset()}`, `/cdn/${LIGHTPANDA_VERSION}/${lightpandaAsset()}`]);
  assert.deepEqual(readdirSync(join(d, 'engines', 'lightpanda', LIGHTPANDA_VERSION)), []);
  resetLightpandaCache();
  assert.equal(findLightpanda({ AGENTWEB_HOME: d, PATH: '' }), undefined);
});

test('install: verified download lands executable at the managed path, and is not fetched twice', { skip: !lightpandaAsset() }, async (t) => {
  const d = tmp(t);
  const body = Buffer.from(`#!/bin/sh\necho 9.9.9\n`);
  const { base, hits } = await assetServer(t, body);
  const progress: number[] = [];
  const r = await installLightpanda({ home: d, version: '9.9.9', sha256: sha(body), baseUrl: base, onProgress: (n) => progress.push(n) });
  const dest = join(d, 'engines', 'lightpanda', '9.9.9', 'lightpanda');
  assert.deepEqual(r, { path: dest, version: '9.9.9', sha256: sha(body), bytes: body.length, downloaded: true });
  assert.equal(statSync(dest).mode & 0o777, 0o755);
  assert.deepEqual(readFileSync(dest), body);
  assert.equal(progress.at(-1), body.length);
  assert.deepEqual(findLightpanda({ AGENTWEB_HOME: d, PATH: '' }), { path: dest, version: '9.9.9', source: 'managed' });
  const again = await installLightpanda({ home: d, version: '9.9.9', sha256: sha(body), baseUrl: base });
  assert.equal(again.downloaded, false);
  assert.equal(hits.length, 2, 'second install did not download');
});

test('install: unsupported platform, unpinned version and HTTP errors are clear AwErrors', async (t) => {
  const d = tmp(t);
  await assert.rejects(installLightpanda({ home: d, platform: 'win32', arch: 'x64' }), (e: AwError) => e.code === 'unsupported' && /win32/.test(e.message));
  await assert.rejects(installLightpanda({ home: d, platform: 'linux', arch: 'x64', version: '0.0.1' }), (e: AwError) => e.code === 'bad_request');
  const { base } = await assetServer(t, Buffer.from('x'));
  await assert.rejects(installLightpanda({ home: d, platform: 'linux', arch: 'x64', baseUrl: base.replace('/releases', '/missing') }), (e: AwError) => e.code === 'net' && /404/.test(e.message));
  assert.equal(lightpandaAsset('linux', 'arm64'), 'lightpanda-aarch64-linux');
  assert.equal(lightpandaAsset('darwin', 'x64'), 'lightpanda-x86_64-macos');
  assert.equal(lightpandaAsset('linux', 'ia32'), undefined);
});

// ───────────────────────────── CLI ─────────────────────────────

test('cli: install prints the AGPL + telemetry note; path, status and uninstall', { skip: !lightpandaAsset() }, async (t) => {
  const d = tmp(t);
  const body = Buffer.from(readFileSync(fakeBin(join(d, 'src'))));
  const { base } = await assetServer(t, body);
  const env = { AGENTWEB_HOME: join(d, 'aw'), PATH: '' };
  const lines: string[] = [];
  const io = { env, out: (l: string) => lines.push(l), err: () => {}, install: { baseUrl: base, sha256: sha(body) } };
  resetLightpandaCache();

  assert.equal(await lightpandaCli(['path'], io), 1);
  assert.equal(await lightpandaCli(['status'], io), 1);
  assert.match(lines.pop()!, /not installed/);

  assert.equal(await lightpandaCli(['install'], io), 0);
  assert.equal(lines[0], LIGHTPANDA_NOTE);
  assert.equal(LIGHTPANDA_NOTE.split('\n').length, 2);
  assert.match(LIGHTPANDA_NOTE, /AGPL-3\.0/);
  assert.match(LIGHTPANDA_NOTE, /telemetry is always disabled/i);
  assert.match(lines[1], /installed lightpanda/);
  const managed = join(d, 'aw', 'engines', 'lightpanda', LIGHTPANDA_VERSION, 'lightpanda');

  lines.length = 0;
  assert.equal(await lightpandaCli(['path'], io), 0);
  assert.deepEqual(lines, [managed]);
  lines.length = 0;
  assert.equal(await lightpandaCli(['status', '--json'], io), 0);
  const st = JSON.parse(lines[0]);
  assert.equal(st.path, managed);
  assert.equal(st.source, 'managed');
  assert.equal(st.version, '1.0.7');
  assert.equal(st.shaOk, false, 'the fake is not the pinned release');

  // uninstall removes only the managed dir
  const mine = fakeBin(join(d, 'bin'));
  lines.length = 0;
  assert.equal(await lightpandaCli(['uninstall'], io), 0);
  assert.equal(existsSync(join(d, 'aw', 'engines', 'lightpanda')), false);
  assert.equal(existsSync(join(d, 'aw')), true);
  assert.equal(existsSync(mine), true);
  assert.equal(await lightpandaCli(['path'], { ...io, env: { ...env, PATH: join(d, 'bin') } }), 0);
  assert.equal(lines.at(-1), mine);

  assert.equal(await lightpandaCli(['bogus'], io), 2);
});
