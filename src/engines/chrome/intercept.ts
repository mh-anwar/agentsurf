// Which requests the Chrome engine must pause in Node (CDP Fetch domain) and which it can leave to the browser.
// Pausing costs a CDP round trip per request, so the patterns are as narrow as the active features allow.
// Pure functions: see docs/research/INTERCEPTION.md for the reasons and the security argument.

import { isPermissive, type Guard, type NetControl } from '../../types.ts';

export interface FetchPattern {
  urlPattern?: string;
  resourceType?: string;
  requestStage: 'Request' | 'Response';
}

/** Always pause fonts and media to decide per page. Pings are dropped outright. */
export const DROPPED_TYPES: readonly string[] = ['Font', 'Media', 'TextTrack', 'Ping', 'CSPViolationReport', 'Prefetch'];

/** Local files also use HTTP, on the loopback server in localfiles.ts. No DNS lookup or private LAN addresses. */
export function sameLocalMediaOrigin(page: string, securityOrigin: string | undefined, request: string): boolean {
  const doc = URL.parse(page);
  const media = URL.parse(request);
  return !!doc && !!media && doc.protocol === 'http:' && media.protocol === 'http:' &&
    !doc.username && !doc.password && !media.username && !media.password &&
    /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(doc.hostname) &&
    doc.origin === securityOrigin && media.origin === securityOrigin;
}

/** Full interception: what a page starts with (init) and what any enforcing guard keeps. */
export const ALL_REQUESTS: readonly FetchPattern[] = [{ urlPattern: '*', requestStage: 'Request' }];

/**
 * Documents are paused again once their response headers are in. In Chrome for the bytes of a PDF, which it later only
 * gives as its viewer's HTML (page.ts keepPdf). Lightpanda neither downloads nor keeps the page on a 204, so the engine
 * decides there (page.ts onResponse) and aborts the navigation, which leaves the current page standing.
 */
export const DOCUMENT_RESPONSES: FetchPattern = { resourceType: 'Document', requestStage: 'Response' };

/** Every response is paused once its headers are in: route(har=…, update=1) reads its body there. */
export const ALL_RESPONSES: FetchPattern = { urlPattern: '*', requestStage: 'Response' };

/**
 * A guard that enforces anything. Only the guard object permissiveGuard() made (marked, src/types.ts isPermissive)
 * does not; an unknown guard, or a wrapper around a permissive one, is assumed to enforce.
 */
export function guardChecksSubresources(guard: Guard | undefined): boolean {
  return !!guard && !isPermissive(guard);
}

export interface InterceptNeeds {
  guard: Guard | undefined;
  images: boolean;
  net: Pick<NetControl, 'routes' | 'auth' | 'har'> | undefined;
  /** tracker hosts the browser-side block list cannot express (they need the in-Node check on every request) */
  exoticTrackers?: boolean;
  /** the tracker host list (plain domain names): their subdomains are paused and matched by host in Node */
  trackers?: readonly string[];
}

/**
 * Every request must be paused when the guard has to vet each origin a page talks to (SSRF, deny lists: a verdict
 * needs DNS, so it cannot be a static list), when a route() mock may match any URL, or when auth() may need
 * answering, and when a HAR file answers or records. Otherwise only documents (navigation guard, POST reshaping) and the dropped resource types.
 */
export function interceptAll(n: InterceptNeeds): boolean {
  return guardChecksSubresources(n.guard) || !!n.net?.routes?.length || !!n.net?.auth || !!n.net?.har || !!n.exoticTrackers;
}

export function fetchPatterns(n: InterceptNeeds): FetchPattern[] {
  if (interceptAll(n)) return [...ALL_REQUESTS];
  const types = ['Document', ...DROPPED_TYPES, ...(n.images ? [] : ['Image'])];
  const out: FetchPattern[] = types.map((resourceType) => ({ resourceType, requestStage: 'Request' as const }));
  // a tracker's subdomains: a glob cannot be anchored to the host (`*://*.h/*` also matches a URL that only names
  // the host in its path or query), so they are paused and Node decides by the parsed host (a false match continues)
  for (const urlPattern of trackerSubdomainPatterns(n.trackers ?? [])) out.push({ urlPattern, requestStage: 'Request' });
  return out;
}

/** Fetch patterns that catch every request to a subdomain of the hosts (and some others, which Node lets through). */
export function trackerSubdomainPatterns(hosts: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of hosts) {
    const h = plain(raw);
    if (h) out.add(`*://*.${h}/*`);
  }
  return [...out];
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
 * Network.setBlockedURLs patterns for tracker hosts: the browser refuses them without asking Node. Used only in the
 * narrowed mode (no enforcing guard, no route() or auth(): see blockedUrls). Anchored to the host: each pattern starts
 * with the scheme and the exact host, so a URL that merely carries a tracker host in its path or query
 * (`https://site/r?u=https://tracker/`) is not refused. Subdomains are left to trackerSubdomainPatterns (paused, then
 * matched by host in Node). It also refuses a top-level navigation to the exact host (narrowed mode only).
 */
export function trackerBlockPatterns(hosts: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of hosts) {
    const h = plain(raw);
    if (!h) continue;
    out.add(`http://${h}/*`);
    out.add(`https://${h}/*`);
  }
  return [...out];
}

/**
 * The browser-side block list for this page: tracker hosts in the narrowed mode only. Under full interception (an
 * enforcing guard, a route(), auth(), odd tracker hosts) it is empty and Node refuses trackers on each paused request
 * as before, a top-level navigation to a tracker host included in what it lets through.
 */
export function blockedUrls(n: InterceptNeeds, hosts: readonly string[]): string[] {
  return interceptAll(n) ? [] : trackerBlockPatterns(hosts);
}
