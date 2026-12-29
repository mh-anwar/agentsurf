// Saved sign-ins. A profile is a file of cookies and localStorage, in Playwright's storageState
// format, so the files a Playwright test suite already writes (`context.storageState({ path })`)
// work as they are. profile('instructor') loads one into the session; profile('x', save=1) writes
// the session's current sign-in out. Values never reach the model: only counts are reported.
//
// Files live in AGENTSURF_PROFILES (default ~/.config/agentsurf/profiles), one <name>.json each.
// A run on behalf of a tenant (an HTTP server's API key) has its own folder, tenants/<tenant>/, so one
// tenant's profile('bob') is never another's. The one tenant of a server without keys ("anon") is the
// machine's own user and shares the main folder with the CLI and stdio. AGENTSURF_PROFILES=off
// disables the verb.

import { mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AwError, type CookieData } from './types.ts';

export interface Profile {
  cookies: CookieData[];
  /** origin -> localStorage items */
  storage: Record<string, Record<string, string>>;
}

interface PwCookie {
  name: string;
  value: string;
  domain: string;
  path?: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
  partitionKey?: unknown;
}
interface PwState {
  cookies?: PwCookie[];
  origins?: { origin: string; localStorage?: { name: string; value: string }[] }[];
}

function profileDir(env: Record<string, string | undefined> = process.env): string | undefined {
  const d = env.AGENTSURF_PROFILES;
  if (d === 'off' || d === '0') return undefined;
  return d || join(homedir(), '.config', 'agentsurf', 'profiles');
}

/** the tenant's folder name: every character outside [A-Za-z0-9_-] as ~xx, so ".", ".." and "a:b" are plain names */
const tenantDir = (t: string) => t.replace(/[^A-Za-z0-9_-]/g, (c) => '~' + c.charCodeAt(0).toString(16).padStart(2, '0'));

function pathFor(name: string, env?: Record<string, string | undefined>, tenant?: string): string {
  let dir = profileDir(env);
  if (!dir) throw new AwError('policy', 'saved sign-ins are turned off on this server (AGENTSURF_PROFILES=off)');
  if (!/^[\w.-]{1,64}$/.test(name) || name.startsWith('.')) throw new AwError('bad_request', `profile names are letters, digits, '-', '_' and '.', got '${name}'`);
  if (tenant !== undefined && tenant !== 'anon') dir = join(dir, 'tenants', tenantDir(tenant));
  return join(dir, name.endsWith('.json') ? name : name + '.json');
}

export function parseProfile(text: string): Profile {
  let s: PwState;
  try {
    s = JSON.parse(text);
  } catch {
    throw new AwError('bad_request', 'the profile file is not JSON (expected Playwright storageState: {cookies, origins})');
  }
  return profileFromState(s, 'file');
}

// The SDK receives plain data from JavaScript too. Validate before allocating a
// session, without including values or URL parser errors in diagnostics.
export function profileFromState(s: PwState, source: 'file' | 'sdk'): Profile {
  const strict = source === 'sdk';
  if (!s || typeof s !== 'object' || Array.isArray(s)
    || (s.cookies !== undefined && !Array.isArray(s.cookies))
    || (s.origins !== undefined && !Array.isArray(s.origins))
    || (strict && s.cookies === undefined && s.origins === undefined)) {
    throw new AwError('bad_request', 'Expected a storageState object with cookies or origins arrays');
  }
  const cookies: CookieData[] = [];
  for (const c of s.cookies ?? []) {
    if (c?.partitionKey != null) throw new AwError('bad_request', 'Partitioned cookies cannot be restored from storageState');
    if (!c || typeof c.name !== 'string' || typeof c.value !== 'string' || typeof c.domain !== 'string') {
      if (strict) throw new AwError('bad_request', 'Invalid storageState cookie');
      continue;
    }
    if (strict && (!c.domain.replace(/^\./, '') || /[\s/?#@]/.test(c.domain)
      || (c.path !== undefined && (typeof c.path !== 'string' || !c.path.startsWith('/')))
      || (c.expires !== undefined && !Number.isFinite(c.expires))
      || (c.httpOnly !== undefined && typeof c.httpOnly !== 'boolean')
      || (c.secure !== undefined && typeof c.secure !== 'boolean')
      || (c.sameSite !== undefined && !['Strict', 'Lax', 'None'].includes(c.sameSite)))) {
      throw new AwError('bad_request', 'Invalid storageState cookie attributes');
    }
    const hostOnly = !c.domain.startsWith('.');
    const d: CookieData = { name: c.name, value: c.value, domain: c.domain.replace(/^\./, '').toLowerCase(), path: c.path || '/', hostOnly };
    if (typeof c.expires === 'number' && c.expires > 0) d.expires = c.expires;
    if (c.httpOnly) d.httpOnly = true;
    if (c.secure) d.secure = true;
    if (c.sameSite === 'Strict' || c.sameSite === 'Lax' || c.sameSite === 'None') d.sameSite = c.sameSite;
    cookies.push(d);
  }
  const storage: Record<string, Record<string, string>> = {};
  for (const o of s.origins ?? []) {
    const url = o && typeof o.origin === 'string' ? URL.parse(o.origin) : null;
    if (strict && (!url || !['http:', 'https:'].includes(url.protocol)
      || url.href !== url.origin + '/' || !Array.isArray(o.localStorage))) {
      throw new AwError('bad_request', 'Expected a storageState HTTP(S) origin and localStorage array');
    }
    if (!url) continue;
    const origin = url.origin;
    if (o.localStorage != null && !Array.isArray(o.localStorage)) throw new AwError('bad_request', 'Invalid storageState localStorage array');
    const entries: [string, string][] = [];
    for (const it of o.localStorage ?? []) {
      if (strict && (!it || typeof it.name !== 'string' || typeof it.value !== 'string')) {
        throw new AwError('bad_request', 'Invalid storageState localStorage entry');
      }
      if (it && typeof it.name === 'string') entries.push([it.name, String(it.value ?? '')]);
    }
    const items = Object.fromEntries(entries);
    if (Object.keys(items).length) storage[origin] = items;
  }
  return { cookies, storage };
}

export function serializeProfile(p: Profile): string {
  const now = Date.now() / 1000;
  const state: PwState = {
    cookies: p.cookies
      .filter((c) => c.expires === undefined || c.expires > now)
      .map((c) => ({
        name: c.name,
        value: c.value,
        domain: c.hostOnly === false ? '.' + c.domain : c.domain,
        path: c.path,
        expires: c.expires ?? -1,
        httpOnly: !!c.httpOnly,
        secure: !!c.secure,
        sameSite: c.sameSite ?? 'Lax',
      })),
    origins: Object.entries(p.storage).map(([origin, items]) => ({ origin, localStorage: Object.entries(items).map(([name, value]) => ({ name, value })) })),
  };
  return JSON.stringify(state, null, 2) + '\n';
}

export function loadProfile(name: string, env?: Record<string, string | undefined>, tenant?: string): Profile {
  const path = pathFor(name, env, tenant);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new AwError('bad_request', `no saved sign-in called '${name}'`, `save one with profile('${name}', save=1) after signing in, or put a Playwright storageState file at ${path}`);
  }
  return parseProfile(text);
}

export function saveProfile(name: string, p: Profile, env?: Record<string, string | undefined>, tenant?: string): string {
  const path = pathFor(name, env, tenant);
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
  writeFileSync(path, serializeProfile(p), { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
}

/** "3 cookies for 2 sites (app.example.com, auth.example.com), storage for 1 origin" — no values. */
export function describeProfile(p: Profile): string {
  const sites = [...new Set(p.cookies.map((c) => c.domain))];
  const shown = sites.slice(0, 4).join(', ') + (sites.length > 4 ? `, +${sites.length - 4}` : '');
  const parts = [`${p.cookies.length} cookie${p.cookies.length === 1 ? '' : 's'}` + (sites.length ? ` for ${shown}` : '')];
  const n = Object.keys(p.storage).length;
  if (n) parts.push(`stored data for ${n} site${n === 1 ? '' : 's'}`);
  return parts.join(', ');
}
