// Bad conditions as data: network presets and custom link speeds, CPU tiers, and the one-line notation test files and
// `agentsurf test` flags use for them (`slow3g cpu=4 device='iPhone 15'`). Pure: the emulate() verb, the chrome engine,
// the test runner and the static check of test files all read the same tables.

import { findDevice } from './devices.ts';
import type { Arg } from './dsl.ts';
import { AwError, type Emulation, type NetPreset, type NetProfile } from './types.ts';

const str = (a: Arg | undefined) => (a === undefined ? '' : String(a));
const OFF = /^(off|none|no|false|0|reset|full|normal)$/i;
const bad = (message: string, hint?: string) => new AwError('bad_request', message, hint);

// ───────────────────────────── network ─────────────────────────────

/**
 * Network.emulateNetworkConditions values (bytes per second, milliseconds). slow3g, slow4g and fast4g are Chrome
 * DevTools' presets (devtools-frontend front_end/core/sdk/NetworkManager.ts; Puppeteer has the same): the real link
 * times .8 or .9, and its round trip times 5, 3.75 or 2.75, because CDP delays requests, not packets. DevTools has no
 * 2G: that one is WebPageTest's (280/256 kbps, 800 ms round trip) put through DevTools' 4G factors.
 */
export const THROTTLE: Record<NetPreset, NetProfile> = {
  '2g': { latency: 800 * 3.75, down: ((280 * 1000) / 8) * 0.9, up: ((256 * 1000) / 8) * 0.9 },
  slow3g: { latency: 400 * 5, down: ((500 * 1000) / 8) * 0.8, up: ((500 * 1000) / 8) * 0.8 },
  slow4g: { latency: 150 * 3.75, down: ((1600 * 1000) / 8) * 0.9, up: ((750 * 1000) / 8) * 0.9 },
  fast4g: { latency: 60 * 2.75, down: ((9000 * 1000) / 8) * 0.9, up: ((1500 * 1000) / 8) * 0.9 },
};

const PRESETS: Record<string, NetPreset | 'offline'> = {
  '2g': '2g', slow2g: '2g', edge: '2g',
  slow3g: 'slow3g', '3g': 'slow3g', slow: 'slow3g',
  slow4g: 'slow4g', fast3g: 'slow4g', // DevTools renamed Fast 3G to Slow 4G
  fast4g: 'fast4g', '4g': 'fast4g', fast: 'fast4g', lte: 'fast4g',
  offline: 'offline',
};
const SPEEDS_HINT = "throttle='2g' | 'slow3g' | 'slow4g' | 'fast4g' | 'offline' | 'off', or a link of your own: throttle='1.5mbps/500kbps/200ms'";
const MAX_LATENCY = 30_000;

/** '1.5mbps' → bytes per second */
export function parseSpeed(v: Arg, what: string): number {
  const s = str(v).trim();
  const eg = `${what}='500kbps' or ${what}='1.5mbps'`;
  if (/^\d+(\.\d+)?\s*[kmgKMG]?i?B(ps|\/s(ec)?)$/.test(s) || /bytes?/i.test(s)) throw bad(`${what}='${s}' is in bytes: link speeds are in bits per second`, `${eg} (1 MB/s is 8mbps)`);
  const m = /^(\d+(?:\.\d+)?|\.\d+)\s*([kmg])(?:bps|b\/s|bits?\/s)$/i.exec(s);
  if (!m) throw bad(/^[\d.]+$/.test(s) ? `${what}=${s} has no unit` : `${what}='${s}' is not a speed`, eg);
  const bits = Number(m[1]) * { k: 1e3, m: 1e6, g: 1e9 }[m[2].toLowerCase() as 'k' | 'm' | 'g'];
  if (!(bits > 0)) throw bad(`${what} must be more than 0`, "throttle='offline' cuts the network");
  return bits / 8;
}

/** 200, '200ms', '0.2s' → milliseconds */
export function parseLatency(v: Arg): number {
  const m = /^(\d+(?:\.\d+)?|\.\d+)\s*(ms|s)?$/i.exec(str(v).trim());
  if (!m) throw bad(`latency='${str(v)}' is not a time`, "latency=200 (milliseconds), '200ms' or '0.2s'");
  const ms = Number(m[1]) * (m[2]?.toLowerCase() === 's' ? 1000 : 1);
  if (ms > MAX_LATENCY) throw bad(`latency is at most ${MAX_LATENCY} ms`);
  return ms;
}

/** A preset name, 'offline', a link of your own ('down/up/latency', any part left out), or undefined for full speed. */
export function parseThrottle(v: Arg): Emulation['throttle'] {
  const raw = str(v).trim();
  const s = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!s || OFF.test(s)) return undefined;
  if (PRESETS[s] && !raw.includes('/')) return PRESETS[s];
  // 'kbit/s' has a slash of its own
  const parts = raw.replace(/\/s(ec)?\b/gi, 'ps').replace(/bits?ps/gi, 'bps').split('/').map((x) => x.trim()).filter(Boolean);
  if (!parts.some((x) => /^[\d.]+\s*[a-z]+$/i.test(x)) || /^\d+g$/.test(s)) throw bad(`unknown network speed '${raw}'`, SPEEDS_HINT);
  const p: NetProfile = { latency: 0, down: -1, up: -1 };
  const speeds: number[] = [];
  let timed = false;
  for (const x of parts) {
    if (/^[\d.]+\s*m?s$/i.test(x)) {
      if (timed) throw bad(`throttle='${raw}' has two latencies`, SPEEDS_HINT);
      timed = true;
      p.latency = parseLatency(x);
    } else speeds.push(parseSpeed(x, speeds.length ? 'up' : 'down'));
  }
  if (speeds.length > 2) throw bad(`throttle='${raw}' has ${speeds.length} speeds: it takes download/upload/latency`, SPEEDS_HINT);
  // one speed is the link's speed both ways
  if (speeds.length) [p.down, p.up] = [speeds[0], speeds[1] ?? speeds[0]];
  return p;
}

/** The link a session is on: its numbers, or undefined at full speed (offline is not a speed). */
export function netProfile(e: Emulation | undefined): NetProfile | undefined {
  const t = e?.throttle;
  return !t || t === 'offline' ? undefined : typeof t === 'string' ? THROTTLE[t] : t;
}

export const isOffline = (e: Emulation | undefined): boolean => !!e?.offline || e?.throttle === 'offline';

export function describeThrottle(t: Emulation['throttle']): string {
  if (!t || typeof t === 'string') return t ?? 'full speed';
  const speed = (b: number) => (b * 8 >= 1e6 ? `${+((b * 8) / 1e6).toFixed(2)} Mbps` : `${+((b * 8) / 1e3).toFixed(1)} kbps`);
  return [t.down > 0 ? `${speed(t.down)} down` : '', t.up > 0 ? `${speed(t.up)} up` : '', t.latency ? `${+t.latency.toFixed(1)} ms latency` : ''].filter(Boolean).join(' / ') || 'full speed';
}

// ───────────────────────────── CPU ─────────────────────────────

/** Chrome DevTools' presets: mid-tier mobile is a 4x slowdown, low-tier 6x */
const CPU_TIERS: Record<string, number> = { mid: 4, midtier: 4, low: 6, lowtier: 6, lowend: 6 };

/** 4, '4x', 'mid', 'low' → a slowdown factor; undefined = full speed */
export function parseCpu(v: Arg): number | undefined {
  const s = str(v).trim().toLowerCase();
  if (OFF.test(s) && s !== '0') return undefined;
  const c = CPU_TIERS[s.replace(/[^a-z]/g, '')] ?? (/^\d+(\.\d+)?x?$/.test(s) ? parseFloat(s) : NaN);
  if (!(c >= 1 && c <= 20)) throw bad(`cpu is a slowdown factor from 1 to 20, 'mid' (4x) or 'low' (6x), not '${str(v)}'`, "emulate(cpu=4) or emulate(cpu='low')");
  return c > 1 ? c : undefined;
}

// ───────────────────────────── the emulate() options ─────────────────────────────

/** The network and CPU options of emulate(), put on what the session already has. */
export function withConditions(cur: Emulation, o: Record<string, Arg>): Emulation {
  const next: Emulation = { ...cur };
  const thr = o.throttle ?? o.network;
  if (thr !== undefined) next.throttle = parseThrottle(thr);
  if (o.latency !== undefined || o.down !== undefined || o.up !== undefined) {
    // on top of a preset or an earlier link: only what is named changes
    if (next.throttle === 'offline') throw bad("throttle='offline' has no speed", 'leave out latency=, down= and up=');
    const p: NetProfile = { ...(netProfile(next) ?? { latency: 0, down: -1, up: -1 }) };
    if (o.latency !== undefined) p.latency = parseLatency(o.latency);
    if (o.down !== undefined) p.down = parseSpeed(o.down, 'down');
    if (o.up !== undefined) p.up = parseSpeed(o.up, 'up');
    next.throttle = p.latency || p.down > 0 || p.up > 0 ? p : undefined;
  }
  if (o.offline !== undefined) {
    next.offline = !/^(0|no|false|off|)$/i.test(str(o.offline));
    if (!next.offline && next.throttle === 'offline') next.throttle = undefined;
  }
  if (o.cpu !== undefined) next.cpu = parseCpu(o.cpu);
  return next;
}

/**
 * How much longer the default waits (never one the user wrote) get under this emulation: room for three more round
 * trips and another 300 KB down, 20 KB up, measured against the 5 s an expect() waits; and a quarter of the CPU
 * slowdown, since only part of a wait is script. slow3g: 3.5, slow4g: 1.7, cpu=4: 1.75. At most 8.
 */
export function slowFactor(e: Emulation | undefined): number {
  const p = netProfile(e);
  const net = p ? 3 * p.latency + (p.down > 0 ? 300e6 / p.down : 0) + (p.up > 0 ? 20e6 / p.up : 0) : 0;
  return Math.min(8, 1 + net / 5000 + ((e?.cpu ?? 1) - 1) / 4);
}

// ───────────────────────────── one-line notation (test files, --matrix) ─────────────────────────────

export type ConditionOpts = Record<string, Arg>;

/** what `# emulate:`, `# conditions:` and --matrix may set: emulate()'s options */
export const EMULATE_KEYS: ReadonlySet<string> = new Set([
  'throttle', 'network', 'latency', 'down', 'up', 'cpu', 'offline', 'device', 'width', 'height', 'dpr', 'mobile', 'ua',
  'locale', 'tz', 'timezone', 'geo', 'dark', 'motion', 'contrast', 'forced_colors', 'permissions',
]);

const FULL_SPEED = /^(fast|full|none|off|normal|unthrottled)$/i;

/** `slow3g cpu=4 device='iPhone 15'` → emulate()'s options. Checked here, so a typo is found before a browser starts. */
export function parseConditionSpec(spec: string): ConditionOpts {
  const out: ConditionOpts = {};
  const rx = /\s*(?:([A-Za-z_]+)\s*=\s*)?(?:'([^']*)'|"([^"]*)"|([^\s'"]+))/y;
  const size = /\s*(\d+)\s*[x×,]\s*(\d+)(?=\s|$)/iy;
  const text = spec.trim();
  let at = 0;
  while (at < text.length) {
    size.lastIndex = at;
    const dimensions = size.exec(text);
    if (dimensions) {
      out.width = Number(dimensions[1]);
      out.height = Number(dimensions[2]);
      at = size.lastIndex;
      continue;
    }
    rx.lastIndex = at;
    const m = rx.exec(text);
    if (!m) throw bad(`cannot read '${text.slice(at)}'`, "write options as in emulate(): slow3g cpu=4 device='iPhone 15'");
    at = rx.lastIndex;
    const value = m[2] ?? m[3] ?? m[4];
    if (m[1]) {
      const k = m[1].toLowerCase();
      if (!EMULATE_KEYS.has(k)) throw bad(`unknown option '${m[1]}'`, `it takes ${[...EMULATE_KEYS].join(', ')}`);
      out[k] = /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : value;
    } else if (FULL_SPEED.test(value)) Object.assign(out, { throttle: 'off', cpu: 1, offline: 0 });
    else {
      // a bare word is a network speed, else a device
      try {
        parseThrottle(value);
        out.throttle = value;
      } catch (e) {
        const d = findDevice(value);
        if (d?.name !== value.toLowerCase()) throw bad(`'${value}' is not a network speed or a device`, d ? "quote a device name: device='iPhone 15'" : (e as AwError).hint);
        out.device = value;
      }
    }
  }
  for (const n of [out.width, out.height]) {
    if (n !== undefined && (typeof n !== 'number' || !Number.isInteger(n) || n < 100 || n > 4000)) {
      throw bad('invalid viewport size', 'use 360x740 with each dimension between 100 and 4000 pixels');
    }
  }
  withConditions({}, out);
  if (out.device !== undefined && !findDevice(str(out.device))) throw bad(`unknown device '${str(out.device)}'`);
  return out;
}

/** `fast; slow3g cpu=4; mobile: slow4g device='iPhone 15'` → one entry per condition; the name is the text unless one is given. */
export function parseConditions(text: string): { name: string; opts: ConditionOpts }[] {
  const out: { name: string; opts: ConditionOpts }[] = [];
  for (const part of text.split(';').map((x) => x.trim()).filter(Boolean)) {
    const named = /^([^:='"]+):\s*(.*)$/.exec(part);
    const name = (named ? named[1] : part).replace(/\s+/g, ' ').trim();
    if (out.some((c) => c.name.toLowerCase() === name.toLowerCase())) throw bad(`the condition '${name}' is there twice`);
    out.push({ name, opts: parseConditionSpec(named ? named[2] : part) });
  }
  if (!out.length) throw bad('no conditions', "conditions are separated by ';': fast; slow3g cpu=4; offline");
  return out;
}

/** A later layer (a flag, a condition) over an earlier one (the file's header): its network and its screen replace the earlier ones whole. */
export function mergeConditions(...layers: (ConditionOpts | undefined)[]): ConditionOpts {
  const out: ConditionOpts = {};
  for (const l of layers) {
    if (!l) continue;
    if (l.throttle !== undefined || l.network !== undefined) for (const k of ['throttle', 'network', 'latency', 'down', 'up', 'offline']) delete out[k];
    if (l.device !== undefined) for (const k of ['width', 'height', 'dpr', 'mobile', 'ua']) delete out[k];
    Object.assign(out, l);
  }
  return out;
}

/**
 * What a test does with its conditions: the emulate() options its session starts with (none: the test runs as written),
 * and whether the network goes away once its first page is open. An offline browser cannot open anything, so offline
 * from the start would fail every test the same way; what is worth testing is a page that loses its connection.
 */
export function planConditions(opts: ConditionOpts | undefined): { start?: ConditionOpts; offline: boolean } {
  if (!opts) return { offline: false };
  const e = withConditions({}, opts);
  const start: ConditionOpts = { ...opts };
  delete start.offline;
  if (!e.throttle || e.throttle === 'offline') for (const k of ['throttle', 'network', 'latency', 'down', 'up']) delete start[k];
  if (!e.cpu) delete start.cpu;
  return { start: Object.keys(start).length ? start : undefined, offline: isOffline(e) };
}
