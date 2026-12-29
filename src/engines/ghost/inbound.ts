// Validate decoded IPC values before they reach session or network state.
import type { FromChild } from './protocol.ts';

export const positiveId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const optional = (v: unknown, max: number) => v === undefined || str(v, max);
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
const boundedNumber = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;
const bytes = (v: unknown) => v instanceof Uint8Array && v.byteLength <= 8 << 20 && v.buffer.byteLength <= 8 << 20;

export function pageUrl(v: unknown): boolean {
  if (!str(v, 8192)) return false;
  const u = URL.parse(v);
  return !!u && (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password;
}

function store(v: unknown): boolean {
  if (!record(v)) return false;
  let size = 0;
  let count = 0;
  for (const k in v) {
    const value = v[k];
    if (!str(value, 8 << 20) || ++count > 10_000) return false;
    size += k.length + value.length;
    if (size > 8 << 20) return false;
  }
  return true;
}

export function validInbound(m: unknown): m is FromChild {
  if (!record(m)) return false;
  switch (m.t) {
    case 'ready':
      return positiveId(m.pid);
    case 'pong':
      return m.id === 0 && boundedNumber(m.rssMb);
    case 'cookie':
      return str(m.value, 8192) && !/[\r\n\0]/.test(m.value);
    case 'netc':
      return positiveId(m.rid);
    case 'net': {
      if (!positiveId(m.rid) || !str(m.url, 1 << 20) || !str(m.method, 16) || !/^[a-z]+$/i.test(m.method)) return false;
      if (m.kind !== 'xhr' && m.kind !== 'script' && m.kind !== 'style') return false;
      if (m.credentials !== 'omit' && m.credentials !== 'same-origin' && m.credentials !== 'include') return false;
      if (m.mode !== 'cors' && m.mode !== 'no-cors' && m.mode !== 'same-origin') return false;
      if (!Array.isArray(m.headers) || m.headers.length > 100) return false;
      let size = 0;
      for (const pair of m.headers) {
        if (!Array.isArray(pair) || pair.length !== 2 || !str(pair[0], 1024) || !str(pair[1], 1 << 17)) return false;
        size += pair[0].length + pair[1].length;
        if (size > 1 << 18) return false;
      }
      return m.body == null || bytes(m.body);
    }
    case 'res': {
      if (!positiveId(m.id)) return false;
      if (m.ok === false) return str(m.code, 32) && str(m.message, 4096) && optional(m.hint, 4096);
      if (m.ok !== true || !str(m.url, 8192) || !positiveId(m.idNext)) return false;
      if (!optional(m.value, 16 << 20) || !optional(m.escalate, 4096) || (m.noHistory !== undefined && typeof m.noHistory !== 'boolean')) return false;
      if (!Array.isArray(m.events) || m.events.length > 100 || !m.events.every((e) => str(e, 4096))) return false;
      if (!store(m.local) || !store(m.session)) return false;
      const s = m.stats;
      if (!record(s) || !['skippedMs', 'tasks', 'wallMs', 'requests', 'nodes', 'rssMb'].every((k) => boundedNumber(s[k])) || typeof s.truncated !== 'boolean' || !str(s.stop, 100)) return false;
      const n = m.nav;
      if (n !== undefined) {
        if (!record(n) || !str(n.url, 8192) || (n.method !== 'GET' && n.method !== 'POST') || !['link', 'form', 'script', 'refresh', 'history'].some((why) => why === n.why)) return false;
        if ((n.body !== undefined && !bytes(n.body)) || !optional(n.contentType, 200) || (typeof n.contentType === 'string' && /[\r\n\0]/.test(n.contentType)) || (n.replace !== undefined && typeof n.replace !== 'boolean')) return false;
        if (n.delta !== undefined && !Number.isSafeInteger(n.delta)) return false;
      }
      return m.doc === undefined || record(m.doc);
    }
    default:
      return false;
  }
}
