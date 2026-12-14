// The lightpanda tier: Lightpanda (a headless browser with JavaScript and a DOM but no layout and no pixels) driven
// by the chrome engine over CDP. Lightpanda is AGPL-3.0: we only ever run its binary as a separate process.
//
// Process model (verified on 1.0.7): a Lightpanda connection holds ONE browser context ("Cannot have more than one
// browser context at a time"; a second createTarget on the same connection silently shares its cookies), while one
// `serve` process takes many connections whose cookies and storage are isolated from each other. So there is one
// server process (per variant, below) and one CDP connection per session page (Pool `pagePerConnection`). That costs
// one ~12 MB process for all sessions instead of one per session, a closed connection gives its page's memory back,
// and the server dying closes every connection, which marks every page dead so the next call starts it again.
// The server listens on a unix socket in a 0700 directory (a TCP port would let any local user drive it and read the
// session's cookies); TCP only where unix sockets are unavailable.
//
// Guard: Fetch.enable + requestPaused works in Lightpanda for documents, redirect hops, scripts, stylesheets, images,
// XHR and fetch, so the chrome engine's in-Node URL policy applies unchanged (caps.intercept = true). Defence in
// depth, because Lightpanda resolves names again after Node checked them (DNS rebinding): cloud metadata ranges are
// always blocked in the process (--block-cidrs), and private networks too (--block-private-networks) for sessions
// whose guard does not allow private addresses, which therefore live in a separate "strict" server process.
// WebSocket handshakes are not paused by the Fetch domain (nor refused by --block-urls): the in-page gate
// (../chrome/wsgate.ts) puts each one to the guard before it connects, and the process-level blocks still apply.

import { AwError, type EngineCaps, type SessionCtx } from '../../types.ts';
import { createChromeEngine, type ChromeEngine, type ChromeEngineOptions } from '../chrome/engine.ts';
import type { BrowserMemory, ServeHandle } from '../chrome/launch.ts';
import { findLightpanda, lightpandaDisabled } from './binary.ts';
import { lightpandaServer, type LightpandaProcess, type LightpandaServer } from './process.ts';
import { VERSION } from '../../version.ts';

/**
 * What Lightpanda 1.0.7 cannot do. Its boxes are invented (every element full width, 20 px tall), so there is no
 * layout and nothing to aim at; JPEG screenshots fail and anything drawn would not match a page anyway; it refuses
 * a user agent containing "Mozilla" and accepts but ignores the Emulation calls. It never downloads by itself: the
 * engine pauses each document's response and saves attachments and undisplayable types as Chrome would (page.ts
 * onResponse). DOM.setFileInputFiles works on a real file input, and every request can be paused (see above).
 */
export const LIGHTPANDA_CAPS: EngineCaps = Object.freeze({
  pixels: false,
  layout: false,
  coords: false,
  upload: true,
  download: true,
  emulate: false,
  intercept: true,
  pdf: false,
});

/** Cloud instance-metadata ranges, blocked in every Lightpanda process (src/guard/ssrf.ts refuses them in every mode). */
export const METADATA_CIDRS: readonly string[] = [
  '169.254.0.0/16', // link-local: AWS, GCP, Azure, OCI, ECS/EKS, Tencent …
  '100.100.100.200/32', // Alibaba Cloud
  '192.0.0.192/32', // Oracle Cloud (legacy)
  '168.63.129.16/32', // Azure WireServer
  'fd00:ec2::254/128', // AWS IPv6 metadata
  'fd00:ec2::23/128',
];

/**
 * Flags every server gets: external stylesheets are loaded (Lightpanda's serve loads none by default, and then text
 * hidden by a stylesheet reads as visible: a prompt-injection risk), iframes are loaded (else their content is silently
 * missing; same-origin ones are then read like Chrome's, cross-origin ones stay opaque as in Chrome), no /metrics endpoint. Never --cookie-jar or a
 * shared --http-cache-dir (sessions' cookies would meet on disk), never --http-debug (it logs headers).
 */
const BASE_ARGS = ['--load-resources', 'stylesheet', '--load-resources', 'iframe', '--disable-metrics'];

/** variants: which server a session's page lives in */
const OPEN = '';
const STRICT = 'strict';

export interface LightpandaEngineOptions extends Omit<ChromeEngineOptions, 'tier' | 'caps' | 'lightpanda' | 'spawnServe' | 'variant' | 'variantFor' | 'prewarmVariant' | 'pagePerConnection' | 'endpoint' | 'shared' | 'executable' | 'noSandbox'> {
  /** the binary (default: findLightpanda(env)) */
  bin?: string;
  /** listen on a unix socket (default: yes, where the platform has them) */
  unixSocket?: boolean;
  /**
   * The policy's default for private addresses: blank pages made ahead (prewarm) go into the server that matches it.
   * Each session's own guard decides which server its page lives in.
   */
  allowPrivate?: boolean;
  /** stop a server this long after its last page closed (default 60 s) */
  serverIdleMs?: number;
  /** extra `lightpanda serve` flags */
  serveArgs?: string[];
}

/** Why this proxy cannot be given to Lightpanda, or '' when it can (none, or a plain http(s) proxy). */
export function proxyProblem(proxy: string | undefined): string {
  if (!proxy) return '';
  let u: URL;
  try {
    u = new URL(proxy);
  } catch {
    return `the proxy ${proxy.replace(/\/\/[^@/]*@/, '//')} is not a URL`;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return `lightpanda cannot use a ${u.protocol.replace(':', '')} proxy (only http)`;
  // its proxy flag is a command-line argument, which every local user can read (ps)
  if (u.username || u.password) return 'lightpanda would expose the proxy credentials on its command line';
  return '';
}

export function createLightpandaEngine(opts: LightpandaEngineOptions = {}): ChromeEngine {
  const env = opts.env ?? process.env;
  // the configured proxy as the user wrote it: src/index.ts strips credentials from opts.proxy for Chrome, which
  // answers proxy auth itself; Lightpanda cannot, so a proxy with credentials makes the engine unavailable
  const rawProxy = env.AGENTSURF_PROXY || opts.proxy || '';
  const refused = proxyProblem(rawProxy);
  const proxy = refused ? undefined : rawProxy || undefined;
  const maxContexts = Math.max(1, opts.maxContexts ?? 24);
  const used = new Set<LightpandaServer>();

  const serverFor = (variant: string): LightpandaServer =>
    lightpandaServer({
      bin: opts.bin,
      env,
      unixSocket: opts.unixSocket,
      blockPrivateNetworks: variant === STRICT,
      blockCidrs: [...METADATA_CIDRS],
      httpProxy: proxy,
      // every page is a connection: room for all of them plus the blank ones made ahead
      maxConnections: Math.max(64, maxContexts * 2 + 8),
      logLevel: 'warn',
      // Lightpanda refuses any UA that says "Mozilla" (1.0.7, 1.0.8), so pages see an honest one: Lightpanda/X.Y agentsurf/V.
      // A --user-agent in serveArgs replaces it (the two flags may not be combined).
      userAgentSuffix: (opts.serveArgs ?? []).includes('--user-agent') ? undefined : `agentsurf/${VERSION}`,
      idleMs: opts.serverIdleMs,
      args: [...BASE_ARGS, ...(opts.serveArgs ?? [])],
    });

  // a process's exit listeners, so a closed connection can stop listening (LightpandaProcess.onExit cannot)
  const exitSubs = new WeakMap<LightpandaProcess, Set<(reason: string) => void>>();
  const onExit = (p: LightpandaProcess, fn: (reason: string) => void): (() => void) => {
    let set = exitSubs.get(p);
    if (!set) {
      const s = (set = new Set());
      exitSubs.set(p, s);
      p.onExit((reason) => {
        for (const f of [...s]) {
          try {
            f(reason);
          } catch {}
        }
        s.clear();
      });
    }
    if (p.exitReason()) {
      const why = p.exitReason();
      queueMicrotask(() => fn(why));
      return () => {};
    }
    set.add(fn);
    return () => void set.delete(fn);
  };

  async function spawnServe(variant: string): Promise<ServeHandle> {
    if (refused) throw new AwError('unsupported', refused, 'unset AGENTSURF_PROXY for lightpanda, or use the chrome engine');
    const srv = serverFor(variant);
    used.add(srv);
    const lease = await srv.lease();
    const p = lease.proc;
    return {
      socketPath: p.socketPath,
      endpoint: p.socketPath ? undefined : p.wsUrl,
      pid: p.pid,
      memory: (): BrowserMemory => ({ rss: p.rss() ?? 0, pss: 0, processes: p.alive() ? 1 : 0 }),
      exited: () => p.exitReason(),
      onExit: (fn) => onExit(p, fn),
      kill: () => p.kill(),
      release: () => lease.release(),
    };
  }

  // Which server a session's page lives in: its guard is asked about a loopback and a private address (literals, no
  // DNS, no side effects). If neither may be reached the page goes to the server that blocks private networks.
  const variants = new WeakMap<object, Promise<string>>();
  const variantFor = (ctx: SessionCtx): Promise<string> => {
    const g = ctx.guard;
    if (!g) return Promise.resolve(STRICT);
    let v = variants.get(g);
    if (!v) {
      v = Promise.all([g.checkUrl('http://127.0.0.1/', 'sub'), g.checkUrl('http://10.0.0.1/', 'sub')]).then(
        (rs) => (rs.some((r) => r.ok) ? OPEN : STRICT),
        () => STRICT,
      );
      variants.set(g, v);
    }
    return v;
  };

  const { bin: _bin, unixSocket: _unix, allowPrivate, serverIdleMs: _idle, serveArgs: _args, ...rest } = opts;
  const chrome = createChromeEngine({
    ...rest,
    proxy: undefined, // given to the server process, not to contexts
    maxContexts,
    tier: 'lightpanda',
    caps: LIGHTPANDA_CAPS,
    lightpanda: true,
    pagePerConnection: true,
    spawnServe,
    variantFor,
    prewarmVariant: allowPrivate === false ? STRICT : OPEN,
  });

  return {
    ...chrome,
    tier: 'lightpanda',
    caps: LIGHTPANDA_CAPS,
    /** cheap: the binary is there (found once and cached), not disabled, and the proxy can be used */
    async available() {
      if (refused || lightpandaDisabled(env)) return false;
      return !!(opts.bin ?? findLightpanda(env)?.path);
    },
    async close() {
      await chrome.close();
      // the server processes go with the engine (they would stop on their own after serverIdleMs anyway)
      await Promise.all([...used].map((s) => s.close().catch(() => {})));
      used.clear();
    },
  };
}
