// archived(): the Wayback Machine's copy of a public page whose site refuses this visitor.
//
//   archived()        the page that was just refused (or the one that is open)
//   archived('url')   any public page
//
// The newest copy is often a copy of the same refusal, so its index is asked for the newest one the site answered with
// a 200. A copy is old and only for reading: every reply that ends on one says from when it is, and its forms are not
// filled in, since what is typed there would go to the archive. The archive learns which address was asked for, so it is
// asked only when the agent runs the step, and never about a page that is somebody's own: a private host, a signed-in
// session, an address with a token in it.
//
// Only this archive: archive.today has served altered copies, and visits to it were used for an attack.

import { oneVisitors } from './atlas/index.ts';
import { localHost } from './engines/pictures.ts';
import { registrable } from './net/psl.ts';
import { QUERY } from './nextstep.ts';
import { normalizeUrl, type RunCtx, type RuntimeImpl } from './runtime.ts';
import { AwError } from './types.ts';

const ARCHIVE = 'https://web.archive.org';
/** the archive's index takes 2 to 6 s */
const LOOKUP_MS = 20_000;
const COPY = /^https?:\/\/web\.archive\.org\/web\/(\d{4})(\d\d)(\d\d)\d*(?:[a-z]{2}_)?\/(.+)$/i;
/** session and page the archive had nothing for: it is not suggested again */
const without = new Set<string>();
/** steps that put something into a page or send it */
const INPUT = ['fill', 'select', 'check', 'uncheck', 'submit', 'upload', 'drop', 'login', 'signin'];

export function register(rt: RuntimeImpl): void {
  rt.register('archived', async (rc, step) => {
    const open = rc.rec.page?.url;
    const asked = step.args.length ? normalizeUrl(String(step.args[0]), open) : pageAsked(rc);
    if (!asked) throw new AwError('bad_request', "archived needs an address: archived('example.com/page'), or open a page first");
    if (copyOf(asked)) throw new AwError('bad_request', 'this is a saved copy already');
    const no = await isPrivate(rc, asked);
    if (no) throw new AwError('policy', `not looked up: ${no}, and the archive would learn its address`);
    const url = asked.split('#')[0];
    // a site this agentsurf may not open is not read by way of its copy either
    const may = await rc.guard.checkUrl(url, 'open');
    if (!may.ok) throw new AwError('policy', may.reason);
    // the address of the page that is open says nothing new; one the agent put together may carry something off a page
    if (step.args.length) await rc.outflow(url, ARCHIVE, url);
    if (without.size > 1000) without.clear();
    const key = `${rc.rec.id} ${url}`;
    const copies = await goodCopies(rc, url).catch((e) => {
      if (e instanceof AwError && e.code === 'blocked') without.add(key);
      throw e;
    });
    if (!copies.length) without.add(key);
    if (!copies.length) throw new AwError('unsupported', 'the Wayback Machine has no usable copy of this page', "search('words', site='web') looks for another source");
    for (const c of copies) {
      const at = `${ARCHIVE}/web/${c.at}${/html/.test(c.type) ? 'if_' : 'id_'}/${c.url}`;
      await rc.navigate({ url: at });
      rc.rec.opened = { url: at, final: rc.page.url, at: Date.now() };
      // a bot check that came with a 200 is in the index as a good page
      if (!rc.refusedBy()) return;
    }
    without.add(key);
    throw new AwError('unsupported', "the Wayback Machine's copies of this page are the site's refusal too", "search('words', site='web') looks for another source");
  });
  for (const verb of INPUT) {
    const own = rt.verbHandler(verb);
    if (own)
      rt.register(verb, (rc, step) => {
        if (rc.rec.page && copyOf(rc.rec.page.url)) throw new AwError('bad_request', `${verb}() does nothing on a saved copy: it is only for reading`, "follow its links with click(), or search('words', site='web')");
        return own(rc, step);
      });
  }
}

/** What the agent asked for when it got the page that is open: a refusal may have moved it to an address of its own. */
function pageAsked(rc: RunCtx): string | undefined {
  const p = rc.rec.page;
  const o = rc.rec.opened;
  if (!p || !/^https?:/.test(p.url)) return undefined;
  // (a link of a copy may lead to a copy of the refusal: the page behind it has a better one)
  return (rc.refusedBy() && copyOf(p.url)?.url) || (o && o.final === p.url ? o.url : p.url);
}

/** The hint after a refusal, when a copy could answer: a public page, and not the results of a search. */
export async function archiveHint(rc: RunCtx): Promise<string | undefined> {
  const url = pageAsked(rc);
  if (!url || copyOf(url) || !URL.canParse(url) || without.has(`${rc.rec.id} ${url.split('#')[0]}`) || [...new URL(url).searchParams.keys()].some((k) => QUERY.test(k))) return undefined;
  if ((await isPrivate(rc, url)) || !(await rc.guard.checkUrl(ARCHIVE + '/', 'open')).ok) return undefined;
  return 'archived() opens the last good copy the Wayback Machine has of it, which may be old';
}

/** Why the archive is not told about this address in this session; undefined when it may be. */
async function isPrivate(rc: RunCtx, url: string): Promise<string | undefined> {
  const no = notPublic(url);
  if (no) return no;
  const host = new URL(url).hostname;
  const { own, signedIn, signedAt, net } = rc.rec;
  if (own || rc.rt.opts.userBrowser || net?.auth || (signedIn && (!signedAt?.length || signedAt.includes(registrable(host))))) return 'this session is signed in';
  // an intranet's name under a public domain
  return (await localHost(host)) ? 'this is not a public address' : undefined;
}

/** Why this address is nobody else's business; undefined for a public page. */
export function notPublic(url: string): string | undefined {
  const u = new URL(url);
  const host = u.hostname.toLowerCase();
  if (!/^https?:$/.test(u.protocol) || u.port || !/\.[a-z][a-z0-9-]*$/.test(host) || /\.(?:local|localhost|internal|intranet|lan|home|corp|test|arpa|onion)$/.test(host)) return 'this is not a public address';
  if (u.username || u.password || oneVisitors(url) || u.pathname.split('/').some(tokenLike)) return 'this address looks like it belongs to one person';
  return undefined;
}

/** A path part that is a key and not a name: a UUID, or a long run of letters and digits (a shared document's address). */
function tokenLike(part: string): boolean {
  if (/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(part)) return true;
  return part.split(/[-_.~%]/).some((x) => (x.length >= 16 && /[a-z]/i.test(x) && /\d.*\d.*\d/.test(x)) || (x.length >= 20 && /[a-z]/.test(x) && /[A-Z].*[A-Z].*[A-Z]/.test(x)));
}

/** The newest copy the site answered with a 200, and an older one for when that turns out to be a bot check. */
async function goodCopies(rc: RunCtx, url: string): Promise<{ at: string; url: string; type: string }[]> {
  const ask = `${ARCHIVE}/cdx/search/cdx?url=${encodeURIComponent(url)}&output=json&fl=timestamp,original,mimetype&filter=statuscode:200&limit=-5`;
  const was = rc.ctx.timeoutMs;
  rc.ctx.timeoutMs = Math.max(1000, Math.min(LOOKUP_MS, rc.waitLeft() || LOOKUP_MS));
  let status = 0;
  let text = '';
  try {
    rc.fetches++;
    const l = await rc.engine('wire').open(rc.ctx, { url: ask, read: true });
    status = l.status;
    text = l.body?.text ?? '';
  } catch (e) {
    if (rc.ctx.signal?.aborted || (e instanceof AwError && e.code === 'policy')) throw e;
  } finally {
    rc.ctx.timeoutMs = was;
  }
  if (status === 403) throw new AwError('blocked', 'the Wayback Machine does not show copies of this site', "search('words', site='web') looks for another source");
  let rows: unknown;
  try {
    rows = status === 200 ? JSON.parse(text || '[]') : undefined;
  } catch {
    // an error page
  }
  if (!Array.isArray(rows)) throw new AwError('net', `the Wayback Machine did not answer${status ? ` (HTTP ${status})` : ' in time'}`, 'it is often slow: try archived() once more, or search() for another source');
  const all = (rows.slice(1) as string[][]).filter((r) => /^\d{14}$/.test(r[0]) && /^https?:/.test(r[1])).map(([at, original, type]) => ({ at, url: original, type: type ?? '' }));
  const newest = all.at(-1);
  return newest ? (all.length > 1 ? [newest, all[0]] : [newest]) : [];
}

/** The page and the day a saved copy is of; undefined for any other address. */
export function copyOf(url: string): { url: string; day: Date } | undefined {
  const m = COPY.exec(url);
  return m ? { url: m[4], day: new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) } : undefined;
}

/** Said in every reply that ends on a saved copy. */
export function copyNote(url: string, now = Date.now()): string | undefined {
  const c = copyOf(url);
  if (!c) return undefined;
  const days = Math.max(0, Math.floor((now - c.day.getTime()) / 86_400_000));
  const age = days < 1 ? 'today' : days < 60 ? `${days} day${days === 1 ? '' : 's'} ago` : days < 730 ? `${Math.round(days / 30.4)} months ago` : `${Math.floor(days / 365.25)} years ago`;
  const day = c.day.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return `this is the Wayback Machine's copy from ${day} (${age}), not the live site: say so with anything taken from it. Prices, dates and availability may have changed`;
}
