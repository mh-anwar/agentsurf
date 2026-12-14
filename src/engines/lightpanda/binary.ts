// Find, install and check the Lightpanda binary.
//
// Lightpanda (https://github.com/lightpanda-io/browser) is a separate program under AGPL-3.0. We
// never bundle or link it: we download its official release binary, check it against a pinned
// sha256, and run it as its own process (see process.ts), always with telemetry disabled.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, chmodSync, constants, createReadStream, createWriteStream, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AwError } from '../../types.ts';

/**
 * The release agentsurf installs and is tested against. 1.0.8 (sha256 7352e539…2eaa on x86_64-linux) was tried on
 * 2026-12-14: everything passes except test/review.extract-cleanup.test.ts e43/e44, where its computed style reads
 * nested `@media` declarations the opposite way from Chrome (so the declared-style reader hides or shows the wrong
 * text). Bump when those two agree again on a newer release; no published advisory affects 1.0.7 (the last one
 * listed upstream is fixed in 1.0.5).
 */
export const LIGHTPANDA_VERSION = '1.0.7';

/** sha256 of every release asset we install, per version */
export const LIGHTPANDA_PINS: Record<string, Record<string, string>> = {
  '1.0.7': {
    'lightpanda-x86_64-linux': '955491863b0eec8c92a2093697205d331a8944174965ba3f772c67492e3a4d16',
    'lightpanda-aarch64-linux': 'ab128c4ee3e4892781be117f0c1efe7ba00b71922fd12e507568ab4f48610511',
    'lightpanda-x86_64-macos': '05ba7d318741790d641da23f942c8e1ed8ddf5e4e4c29888584d39d6c2e4877c',
    'lightpanda-aarch64-macos': '5dd68481f143d373bde21e1d7c567b39e36d962ed8acddf95f6992cfceafbbbc',
  },
};

export const LIGHTPANDA_RELEASES = 'https://github.com/lightpanda-io/browser/releases/download';

export const LIGHTPANDA_NOTE =
  'Lightpanda is a separate program under AGPL-3.0 from lightpanda-io (https://github.com/lightpanda-io/browser); agentsurf downloads its release binary and runs it as its own process.\n' +
  'Its telemetry is always disabled: agentsurf sets LIGHTPANDA_DISABLE_TELEMETRY=true for every run.';

export type LightpandaSource = 'env' | 'managed' | 'path';

export interface LightpandaBinary {
  path: string;
  /** known without running it for a managed install (its folder name); otherwise only after `lightpandaVersion` */
  version?: string;
  source: LightpandaSource;
}

/** the release asset for a platform, or undefined when Lightpanda ships none */
export function lightpandaAsset(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string | undefined {
  const cpu = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : undefined;
  const os = platform === 'linux' ? 'linux' : platform === 'darwin' ? 'macos' : undefined;
  return cpu && os ? `lightpanda-${cpu}-${os}` : undefined;
}

/** `<AGENTSURF_HOME or ~/.agentsurf>/engines/lightpanda` */
export function lightpandaRoot(env: NodeJS.ProcessEnv = process.env, home?: string): string {
  return join(home ?? env.AGENTSURF_HOME ?? join(homedir(), '.agentsurf'), 'engines', 'lightpanda');
}

/** AGENTSURF_LIGHTPANDA=0 or off turns the tier off */
export function lightpandaDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(0|off|false|no)$/i.test((env.AGENTSURF_LIGHTPANDA ?? '').trim());
}

// ───────────────────────────── environment ─────────────────────────────

/** what the child may see of our environment: enough to run, find certs and proxies; no API keys or tokens */
const KEEP_ENV = /^(PATH|HOME|USER|LOGNAME|TMPDIR|TMP|TEMP|TZ|LANG|LANGUAGE|LC_[A-Z]+|XDG_[A-Z_]+|SSL_CERT_FILE|SSL_CERT_DIR|CURL_CA_BUNDLE|(HTTPS?|ALL|NO)_PROXY|SYSTEMROOT|LIGHTPANDA_[A-Z0-9_]+)$/i;

/**
 * The environment Lightpanda runs with: `base` (default process.env) filtered down to what it needs,
 * with LIGHTPANDA_DISABLE_TELEMETRY forced to 'true'. No caller can turn telemetry back on.
 */
export function lightpandaEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined || !KEEP_ENV.test(k) || /^LIGHTPANDA_DISABLE_TELEMETRY$/i.test(k)) continue;
    out[k] = v;
  }
  out.LIGHTPANDA_DISABLE_TELEMETRY = 'true';
  return out;
}

// ───────────────────────────── discovery ─────────────────────────────

const isExecutable = (p: string): boolean => {
  try {
    if (!statSync(p).isFile()) return false;
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** "1.0.10" before "1.0.9" */
const versionDesc = (a: string, b: string): number => {
  const ka = a.split(/\D+/).map(Number);
  const kb = b.split(/\D+/).map(Number);
  for (let i = 0; i < Math.max(ka.length, kb.length); i++) {
    const d = (kb[i] || 0) - (ka[i] || 0);
    if (d) return d;
  }
  return 0;
};

function managed(root: string): LightpandaBinary | undefined {
  let versions: string[];
  try {
    versions = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return undefined;
  }
  // the pinned version first, then whatever else was installed, newest first
  versions.sort((a, b) => (a === LIGHTPANDA_VERSION ? -1 : b === LIGHTPANDA_VERSION ? 1 : versionDesc(a, b)));
  for (const v of versions) {
    const p = join(root, v, 'lightpanda');
    if (isExecutable(p)) return { path: p, version: v, source: 'managed' };
  }
  return undefined;
}

function onPath(env: NodeJS.ProcessEnv): string | undefined {
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, 'lightpanda');
    if (isExecutable(p)) return p;
  }
  return undefined;
}

const found = new Map<string, LightpandaBinary | undefined>();

/**
 * Where Lightpanda is: AGENTSURF_LIGHTPANDA=<path> (0/off = disabled), then the managed install,
 * then `lightpanda` on PATH. Cached per process and never spawns anything; call
 * `lightpandaVersion` when the version of a non-managed binary matters.
 */
export function findLightpanda(env: NodeJS.ProcessEnv = process.env): LightpandaBinary | undefined {
  const key = [env.AGENTSURF_LIGHTPANDA, env.AGENTSURF_HOME, env.HOME, env.PATH].join('\0');
  if (found.has(key)) return found.get(key);
  let hit: LightpandaBinary | undefined;
  const explicit = (env.AGENTSURF_LIGHTPANDA ?? '').trim();
  if (lightpandaDisabled(env)) hit = undefined;
  else if (explicit) hit = isExecutable(explicit) ? { path: explicit, source: 'env' } : undefined; // a wrong explicit path is not silently replaced
  else {
    hit = managed(lightpandaRoot(env));
    if (!hit) {
      const p = onPath(env);
      if (p) hit = { path: p, source: 'path' };
    }
  }
  found.set(key, hit);
  return hit;
}

/** forget cached discovery results (after install/uninstall, and in tests) */
export function resetLightpandaCache(): void {
  found.clear();
  versions.clear();
}

const versions = new Map<string, Promise<string>>();

/** `<bin> version`, cached per path + mtime + size */
export function lightpandaVersion(bin: string): Promise<string> {
  let key = bin;
  try {
    const st = statSync(bin);
    key = `${bin}\0${st.mtimeMs}\0${st.size}`;
  } catch {}
  let p = versions.get(key);
  if (!p) {
    p = new Promise<string>((resolve, reject) => {
      execFile(bin, ['version'], { timeout: 5000, env: lightpandaEnv() }, (err, stdout) => {
        const v = String(stdout).trim().split('\n')[0]?.trim() ?? '';
        if (err || !v) reject(new AwError('unsupported', `lightpanda at ${bin} did not report its version${err ? `: ${err.message}` : ''}`, 'run `agentsurf lightpanda install`'));
        else resolve(v);
      });
    });
    p.catch(() => versions.delete(key));
    versions.set(key, p);
  }
  return p;
}

export async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256');
  await pipeline(createReadStream(path), h);
  return h.digest('hex');
}

// ───────────────────────────── install ─────────────────────────────

export interface InstallOptions {
  /** AGENTSURF_HOME; default env.AGENTSURF_HOME or ~/.agentsurf */
  home?: string;
  version?: string;
  /** required for a version without a pin; for a pinned one it overrides the pin (reported as `pinOverridden`) */
  sha256?: string;
  /** install this local release binary (offline) instead of downloading; still checked against the sha256 */
  from?: string;
  fetch?: typeof fetch;
  /** release download base (tests point it at a local server) */
  baseUrl?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  /** download even when a verified copy is already installed */
  force?: boolean;
  onProgress?: (received: number, total: number | undefined) => void;
  env?: NodeJS.ProcessEnv;
}

export interface Installed {
  path: string;
  version: string;
  sha256: string;
  bytes: number;
  /** false when a verified copy was already there, or when it was copied from a local file */
  downloaded: boolean;
  /** the local file it was copied from */
  from?: string;
  /** true when an explicit sha256 replaced the pinned one (or there was no pin) */
  pinOverridden?: boolean;
}

/**
 * Download (or, with `from`, copy), verify and install one release binary. Never runs on its own: callers decide.
 * The bytes go to a private temp file next to the target and are renamed into place only once the checksum
 * matches, so two installs at once, or one that dies half way, never leave a partial `lightpanda`.
 */
export async function installLightpanda(o: InstallOptions = {}): Promise<Installed> {
  const version = o.version ?? LIGHTPANDA_VERSION;
  const asset = lightpandaAsset(o.platform ?? process.platform, o.arch ?? process.arch);
  if (!asset) {
    throw new AwError('unsupported', `Lightpanda ships no binary for ${o.platform ?? process.platform}/${o.arch ?? process.arch}`, 'it runs on Linux and macOS (x86_64, aarch64); use the chrome engine here');
  }
  const pin = LIGHTPANDA_PINS[version]?.[asset]?.toLowerCase();
  const expected = (o.sha256 ?? pin)?.toLowerCase();
  if (!expected) throw new AwError('bad_request', `no pinned sha256 for lightpanda ${version} (${asset})`, `pass the sha256 to install it, or use ${LIGHTPANDA_VERSION}`);
  const pinOverridden = o.sha256 !== undefined && o.sha256.toLowerCase() !== pin ? true : undefined;

  let fromSize: number | undefined;
  if (o.from) {
    try {
      const st = statSync(o.from);
      if (!st.isFile()) throw new Error('not a file');
      fromSize = st.size;
    } catch (e) {
      throw new AwError('bad_request', `--from ${o.from}: ${(e as NodeJS.ErrnoException).code === 'ENOENT' ? 'no such file' : (e as Error).message}`, `pass the release binary (${asset}) you downloaded`);
    }
  }

  const dir = join(lightpandaRoot(o.env ?? process.env, o.home), version);
  const dest = join(dir, 'lightpanda');
  if (!o.force && !o.from && isExecutable(dest)) {
    const have = await sha256File(dest).catch(() => '');
    if (have === expected) return { path: dest, version, sha256: have, bytes: statSync(dest).size, downloaded: false, ...(pinOverridden ? { pinOverridden } : {}) };
  }

  mkdirSync(dir, { recursive: true });
  const url = `${(o.baseUrl ?? LIGHTPANDA_RELEASES).replace(/\/+$/, '')}/${version}/${asset}`;
  const tmp = join(dir, `.lightpanda-${process.pid}-${Math.random().toString(36).slice(2)}.part`);
  try {
    let body: Readable;
    let total: number | undefined;
    if (o.from) {
      body = createReadStream(o.from);
      total = fromSize;
    } else {
      const res = await (o.fetch ?? fetch)(url, { redirect: 'follow' });
      if (!res.ok || !res.body) throw new AwError('net', `downloading ${url} failed: HTTP ${res.status}`, 'check the network and try again');
      total = Number(res.headers.get('content-length')) || undefined;
      body = Readable.fromWeb(res.body as import('node:stream/web').ReadableStream<Uint8Array>);
    }
    const h = createHash('sha256');
    let received = 0;
    body.on('data', (chunk: Buffer) => {
      h.update(chunk);
      received += chunk.length;
      o.onProgress?.(received, total);
    });
    await pipeline(body, createWriteStream(tmp, { mode: 0o600 }));
    const got = h.digest('hex');
    if (got !== expected) {
      if (o.from) {
        const what = o.sha256 ? 'the sha256 you gave' : `the pinned sha256 for lightpanda ${version} (${asset})`;
        throw new AwError('policy', `${o.from} does not match ${what} (got ${got.slice(0, 12)}…, want ${expected.slice(0, 12)}…); nothing was installed`, 'use the release binary for this platform, or pass --sha256 <hex> if you trust this file');
      }
      throw new AwError('policy', `lightpanda ${version} download failed its checksum (got ${got.slice(0, 12)}…, want ${expected.slice(0, 12)}…); nothing was installed`, 'try again; if it repeats, the release changed and agentsurf needs a new pin');
    }
    chmodSync(tmp, 0o755);
    renameSync(tmp, dest); // atomic: a concurrent install replaces it with identical, verified bytes
    resetLightpandaCache();
    return { path: dest, version, sha256: got, bytes: received, downloaded: !o.from, ...(o.from ? { from: o.from } : {}), ...(pinOverridden ? { pinOverridden } : {}) };
  } catch (e) {
    rmSync(tmp, { force: true });
    if (e instanceof AwError) throw e;
    throw new AwError(o.from ? 'bad_request' : 'net', o.from ? `copying ${o.from} failed: ${(e as Error).message}` : `downloading ${url} failed: ${(e as Error).message}`, o.from ? undefined : 'check the network and try again');
  }
}

/**
 * Remove the managed install (and only that); true when there was one. A binary from AGENTSURF_LIGHTPANDA or
 * PATH is never touched: if one lives inside the managed folder, nothing is removed and it says so.
 */
export function uninstallLightpanda(o: { home?: string; env?: NodeJS.ProcessEnv } = {}): boolean {
  const env = o.env ?? process.env;
  const root = lightpandaRoot(env, o.home);
  let had = false;
  try {
    had = statSync(root).isDirectory();
  } catch {}
  if (had) {
    const real = realpathSync(root);
    const external = [(env.AGENTSURF_LIGHTPANDA ?? '').trim(), ...(env.PATH ?? '').split(delimiter).map((d) => (d ? join(d, 'lightpanda') : ''))].filter(Boolean);
    for (const p of external) {
      let rp: string;
      try {
        rp = realpathSync(p);
      } catch {
        continue;
      }
      if (rp.startsWith(real + sep)) throw new AwError('policy', `${p} (from AGENTSURF_LIGHTPANDA or PATH) is inside ${root}; nothing was removed`, 'move that binary out of the managed folder or unset it, then run uninstall again');
    }
  }
  rmSync(root, { recursive: true, force: true });
  resetLightpandaCache();
  return had;
}

// ───────────────────────────── status ─────────────────────────────

export interface LightpandaStatus {
  disabled: boolean;
  path?: string;
  source?: LightpandaSource;
  version?: string;
  sha256?: string;
  /** true: matches the pin for its version and this platform; false: it does not; undefined: no pin to compare with */
  shaOk?: boolean;
  /** true: this is the version agentsurf is tested with */
  tested?: boolean;
  /** one line about a version agentsurf has not been tested with */
  note?: string;
  /** why nothing was found */
  problem?: string;
}

/** "v1.0.7", "1.0.7 (abc)" → "1.0.7"; a nightly like "1.0.0-nightly.5" keeps its suffix */
const cleanVersion = (v: string): string => /(\d+\.\d+\.\d+[\w.+-]*)/.exec(v)?.[1] ?? v.trim();

const untestedNote = (version: string): string => `untested version ${cleanVersion(version)} (tested: ${LIGHTPANDA_VERSION})`;

/** why nothing was found, for status and doctor */
function missingProblem(env: NodeJS.ProcessEnv): string {
  const explicit = (env.AGENTSURF_LIGHTPANDA ?? '').trim();
  return explicit ? `AGENTSURF_LIGHTPANDA=${explicit} is not an executable file` : 'not installed: run `agentsurf lightpanda install`';
}

export async function lightpandaStatus(env: NodeJS.ProcessEnv = process.env): Promise<LightpandaStatus> {
  if (lightpandaDisabled(env)) return { disabled: true, problem: 'disabled by AGENTSURF_LIGHTPANDA' };
  const bin = findLightpanda(env);
  if (!bin) return { disabled: false, problem: missingProblem(env) };
  const version = await lightpandaVersion(bin.path).catch(() => bin.version);
  const sha256 = await sha256File(bin.path).catch(() => undefined);
  const asset = lightpandaAsset();
  const pin = version && asset ? LIGHTPANDA_PINS[cleanVersion(version)]?.[asset] : undefined;
  const tested = version ? cleanVersion(version) === LIGHTPANDA_VERSION : undefined;
  return {
    disabled: false,
    path: bin.path,
    source: bin.source,
    version,
    sha256,
    shaOk: pin && sha256 ? pin === sha256 : undefined,
    tested,
    note: version && tested === false ? untestedNote(version) : undefined,
  };
}

/**
 * One line for `agentsurf doctor`: whether Lightpanda is usable, from where, and whether it is the version agentsurf
 * is tested with. Runs `<bin> version` (cached), never hashes the binary.
 */
export async function lightpandaDoctorLine(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  if (lightpandaDisabled(env)) return 'lightpanda off (AGENTSURF_LIGHTPANDA=0)';
  if (!lightpandaAsset()) return `lightpanda not available on ${process.platform}/${process.arch} (optional; it has no release for this platform)`;
  const bin = findLightpanda(env);
  if (!bin) {
    const explicit = (env.AGENTSURF_LIGHTPANDA ?? '').trim();
    return explicit ? `lightpanda not available: ${missingProblem(env)}` : 'lightpanda not installed (optional: agentsurf lightpanda install)';
  }
  const where = bin.source === 'managed' ? 'managed' : bin.source === 'env' ? 'AGENTSURF_LIGHTPANDA' : 'PATH';
  let version: string;
  try {
    version = await lightpandaVersion(bin.path);
  } catch {
    return `lightpanda at ${bin.path} (${where}) did not report its version: reinstall with agentsurf lightpanda install --force`;
  }
  const tested = cleanVersion(version) === LIGHTPANDA_VERSION;
  return `lightpanda ${cleanVersion(version)} available (${where}; telemetry off${tested ? '' : `; ${untestedNote(version)}`})`;
}

/** `agentsurf doctor`'s licence line when a Lightpanda binary is installed; undefined when there is none. */
export function lightpandaLicenceLine(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (lightpandaDisabled(env) || !findLightpanda(env)) return undefined;
  return 'lightpanda is AGPL-3.0 software, run unmodified as a separate process (see NOTICE)';
}

// ───────────────────────────── CLI ─────────────────────────────

export interface CliIo {
  env?: NodeJS.ProcessEnv;
  out?: (line: string) => void;
  err?: (line: string) => void;
  /** passed through to installLightpanda (tests) */
  install?: Partial<InstallOptions>;
}

const CLI_HELP = `usage: agentsurf lightpanda <command>
  install [--version V] [--sha256 H] [--force]   download the pinned release into ${'<AGENTSURF_HOME>'}/engines/lightpanda
  install --from FILE [--sha256 H]               offline: copy a release binary you downloaded (checked against the pin;
                                                 a different --sha256 overrides it)
  status [--json]                                where it is, its version, whether it is the tested one, whether its checksum matches the pin
  path                                           print the binary agentsurf would run (exit 1 if none)
  uninstall                                      remove the managed install (a binary you installed yourself stays)`;

/** `agentsurf lightpanda …`; returns the exit code */
export async function lightpandaCli(args: string[], io: CliIo = {}): Promise<number> {
  const env = io.env ?? process.env;
  const out = io.out ?? ((l: string) => console.log(l));
  const err = io.err ?? ((l: string) => console.error(l));
  const [cmd, ...rest] = args;
  const flag = (name: string): string | undefined => {
    const i = rest.indexOf(`--${name}`);
    if (i >= 0) return rest[i + 1];
    const eq = rest.find((a) => a.startsWith(`--${name}=`));
    return eq?.slice(name.length + 3);
  };
  try {
    switch (cmd) {
      case 'install': {
        out(LIGHTPANDA_NOTE);
        let last = -1;
        const r = await installLightpanda({
          env,
          version: flag('version'),
          sha256: flag('sha256'),
          from: flag('from'),
          force: rest.includes('--force'),
          onProgress: (got, total) => {
            if (!total) return;
            const pct = Math.floor((got / total) * 10) * 10;
            if (pct !== last) err(`downloading lightpanda: ${(last = pct)}%`);
          },
          ...io.install,
        });
        const ok = r.pinOverridden ? 'sha256 ok; the pin was overridden by --sha256' : 'sha256 ok';
        out(
          r.from
            ? `installed lightpanda ${r.version} at ${r.path} from ${r.from} (${ok})`
            : r.downloaded
              ? `installed lightpanda ${r.version} at ${r.path} (${ok})`
              : `lightpanda ${r.version} is already installed at ${r.path} (${ok})`,
        );
        return 0;
      }
      case 'status': {
        const s = await lightpandaStatus(env);
        if (rest.includes('--json')) out(JSON.stringify(s, null, 2));
        else if (!s.path) out(`lightpanda: ${s.problem}`);
        else {
          const sha = s.shaOk === true ? 'matches the pin' : s.shaOk === false ? 'DOES NOT match the pin' : 'no pin for this version';
          out(`lightpanda ${s.version ?? '(version unknown)'} at ${s.path} (from ${s.source}); sha256 ${sha}`);
          if (s.note) out(s.note);
        }
        return s.path ? 0 : 1;
      }
      case 'path': {
        const b = lightpandaDisabled(env) ? undefined : findLightpanda(env);
        if (!b) return 1;
        out(b.path);
        return 0;
      }
      case 'uninstall': {
        const root = lightpandaRoot(env);
        out(uninstallLightpanda({ env }) ? `removed ${root}` : `nothing installed at ${root}`);
        const left = findLightpanda(env);
        if (left) out(`agentsurf still finds ${left.path} (from ${left.source === 'env' ? 'AGENTSURF_LIGHTPANDA' : 'PATH'}); that one is yours and was not touched`);
        return 0;
      }
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        out(CLI_HELP);
        return cmd ? 0 : 2;
      default:
        err(`agentsurf lightpanda: unknown command ${cmd}\n${CLI_HELP}`);
        return 2;
    }
  } catch (e) {
    const a = e as AwError;
    err(`agentsurf lightpanda: ${a.message}${a.hint ? ` (${a.hint})` : ''}`);
    return 1;
  }
}
