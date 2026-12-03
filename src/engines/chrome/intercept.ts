// Which requests the Chrome engine must pause in Node (CDP Fetch domain) and which it can leave to the browser.
// Pausing costs a CDP round trip per request, so the patterns are as narrow as the active features allow.
// Pure functions: see docs/research/INTERCEPTION.md for the reasons and the security argument.

import type { Guard, NetControl } from '../../types.ts';

export interface FetchPattern {
  urlPattern?: string;
  resourceType?: string;
  requestStage: 'Request';
}

/** Resource types the engine refuses outright (fonts, media, pings...); Image joins them when images are off. */
export const DROPPED_TYPES: readonly string[] = ['Font', 'Media', 'TextTrack', 'Ping', 'CSPViolationReport', 'Prefetch'];

/** A guard that enforces anything. permissiveGuard() (tests) says so; an unknown guard is assumed to enforce. */
export function guardChecksSubresources(guard: Guard | undefined): boolean {
  return !!guard && !guard.permissive;
}

export interface InterceptNeeds {
  guard: Guard | undefined;
  images: boolean;
  net: Pick<NetControl, 'routes' | 'auth'> | undefined;
  /** tracker hosts the browser-side block list cannot express (they need the in-Node check on every request) */
  exoticTrackers?: boolean;
}

/**
 * Every request must be paused when the guard has to vet each origin a page talks to (SSRF, deny lists: a verdict
 * needs DNS, so it cannot be a static list), when a route() mock may match any URL, or when auth() may need
 * answering. Otherwise only documents (navigation guard, POST reshaping) and the dropped resource types.
 */
export function interceptAll(n: InterceptNeeds): boolean {
  return guardChecksSubresources(n.guard) || !!n.net?.routes?.length || !!n.net?.auth || !!n.exoticTrackers;
}

export function fetchPatterns(n: InterceptNeeds): FetchPattern[] {
  if (interceptAll(n)) return [{ urlPattern: '*', requestStage: 'Request' }];
  const types = ['Document', ...DROPPED_TYPES, ...(n.images ? [] : ['Image'])];
  return types.map((resourceType) => ({ resourceType, requestStage: 'Request' as const }));
}

/** true when some host is not a plain domain name, so trackerBlockPatterns() skips it */
export function hasExoticHosts(hosts: readonly string[]): boolean {
  return hosts.some((h) => !plain(h));
}

function plain(raw: string): string {
  const h = raw.trim().toLowerCase().replace(/^\.+/, '');
  return h && !/[^a-z0-9.-]/.test(h) ? h : '';
}

/**
 * Network.setBlockedURLs patterns for tracker hosts: the browser refuses them without asking Node. Only valid while
 * no route() exists (a route must be able to answer a tracker URL); it also refuses top-level navigations to them.
 */
export function trackerBlockPatterns(hosts: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of hosts) {
    const h = plain(raw);
    if (!h) continue;
    out.add(`*://${h}/*`);
    out.add(`*://*.${h}/*`);
  }
  return [...out];
}
