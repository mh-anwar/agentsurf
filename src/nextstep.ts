// After a miss, the one next step that is concrete. Agents follow a hint that gives the exact call after a failure and
// pass over tips on calls that worked, so this speaks only when find() or records() came back without the words, says one
// line, and says nothing when no step stands out:
//   - the site sent the visitor to another country's version of what was opened
//   - the page is a list of results: open the first one, or read its further pages
//   - the site has a search of its own that was not asked yet

import { nextLink, recordBlocks } from './extract/index.ts';
import { registrable } from './net/psl.ts';
import { terms } from './render.ts';
import { searchBox } from './findsearch.ts';
import { webSearchHost, type RunCtx, type RuntimeImpl, type VerbHandler } from './runtime.ts';
import type { Act, Page } from './types.ts';

const MISSED = /^(?:no match for |no line on this page has all |(?:.*\. )?0 records)/;
/** the parameter of a results page that holds what was searched for */
export const QUERY = /^(?:q|query|search|search_?(?:term|query|text|words?)|s|k|keywords?|term|text|find_desc|ntt)$/i;

const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

export function register(rt: RuntimeImpl): void {
  for (const verb of ['find', 'records']) {
    const own = rt.verbHandler(verb);
    if (own) rt.register(verb, withNext(own));
  }
}

function withNext(own: VerbHandler): VerbHandler {
  return async (rc, step) => {
    const at = rc.out.length;
    await own(rc, step);
    // (a second line is a hint already: the page's own data has it)
    if (!rc.interactive || !rc.lastStep || rc.out.length !== at + 1 || !MISSED.test(rc.out[at]) || !rc.rec.page || rc.refusedBy()) return;
    const q = typeof step.args[0] === 'string' ? step.args[0].trim() : '';
    const next = q && nextStep(rc.page, q, { opened: rc.rec.opened?.url, records: step.verb === 'records', paged: Number(step.opts.pages) > 1, ref: (a) => rc.refs.of(a) });
    if (next) rc.emit(next);
  };
}

interface Around {
  /** the address the agent opened */
  opened?: string;
  /** records() missed, not find() */
  records?: boolean;
  /** the further pages were read already */
  paged?: boolean;
  ref: (a: Act) => number;
}

export function nextStep(page: Page, q: string, o: Around): string | undefined {
  if (!/^https?:/.test(page.url) || page.status >= 400) return undefined;
  const u = new URL(page.url);
  if (webSearchHost(u.hostname)) return undefined;
  const sent = o.opened ? elsewhere(o.opened, page.url) : undefined;
  if (sent) return `next: ${sent.from} sent you to its version for ${sent.country}; search(${quote(`${q} site:${sent.from}`)}, site='web') looks on the one you asked for`;
  const searched = [...u.searchParams].find(([k, v]) => QUERY.test(k) && v.trim())?.[1];
  const list = recordBlocks(page).filter((b) => !b.hd);
  const pager = list.length >= 5 && !o.paged ? nextLink(page) : undefined;
  const further = pager?.href && pager.href !== page.url ? `next: records(${quote(q)}, pages=5) also reads the further pages of this list` : undefined;
  if (searched !== undefined) {
    if (o.records && further) return further;
    // what was searched for is not a detail of one result
    const asked = new Set(terms(searched));
    const first = terms(q).some((t) => !asked.has(t)) ? list.flatMap((b) => b.i).find((x): x is Act => typeof x !== 'string' && x.k === 'link' && !!x.href && x.l.length > 3) : undefined;
    if (first && list.length >= 3) return `next: these are only the results; click(${o.ref(first)}) opens the first, "${clip(first.l, 60)}"`;
    return further;
  }
  if (further) return further;
  const box = searchBox(page) ?? page.meta?.search;
  return box && terms(q).length && terms(q).length <= 6 ? `next: search(${quote(q)}) asks this site's own search` : undefined;
}

/** country codes that are used as plain endings */
const NOT_A_COUNTRY = new Set(['io', 'ai', 'co', 'tv', 'me', 'fm', 'gg', 'ly', 'to', 'cc', 'so', 'sh', 'eu', 'im', 'is']);
/** a two-letter subdomain is mostly a language (de.wikipedia.org); these are countries */
const COUNTRY_SUB = new Set(['us', 'uk', 'ca', 'au', 'nz', 'ie']);
const LOCALE = /^(?:([a-z]{2})|(?:[a-z]{2})[-_]([a-z]{2}))$/i;
let regions: Intl.DisplayNames | undefined;

/** The country an address is for: /en-ca/, /ca/, ca.shop.example or shop.ca. Undefined when it names none. */
function countryOf(url: URL, langs: boolean): string | undefined {
  const known = (c: string | undefined): string | undefined => {
    if (!c) return undefined;
    const code = c.toUpperCase() === 'UK' ? 'GB' : c.toUpperCase();
    regions ??= new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
    return regions.of(code) ? code : undefined;
  };
  const seg = LOCALE.exec(url.pathname.split('/')[1] ?? '');
  // "/de/" may be a language, "/en-ca/" is a country
  const path = seg && known(seg[2] ?? (langs ? undefined : seg[1]));
  if (path) return path;
  const host = url.hostname.toLowerCase().split('.');
  const sub = host.length > 2 && COUNTRY_SUB.has(host[0]) ? known(host[0]) : undefined;
  const tld = host[host.length - 1];
  return sub ?? (tld.length === 2 && !NOT_A_COUNTRY.has(tld) ? known(tld) : undefined);
}

/** The site is the same and the country is another one than in the address that was asked for. */
export function elsewhere(asked: string, landed: string): { from: string; country: string } | undefined {
  let a: URL;
  let b: URL;
  try {
    a = new URL(asked);
    b = new URL(landed);
  } catch {
    return undefined;
  }
  const brand = (u: URL) => registrable(u.hostname).split('.')[0];
  if (brand(a) !== brand(b)) return undefined;
  // on one host a bare "/de/" in the path may only be the language; between two hosts or beside "/us/" it is the country
  const was = countryOf(a, false);
  const langs = a.hostname === b.hostname && !was;
  const now = countryOf(b, langs);
  // ("/en-us/" is where many a .com keeps its front page, for everyone)
  if (!now || now === was || (now === 'US' && !was) || a.pathname === b.pathname && a.hostname === b.hostname) return undefined;
  const seg = LOCALE.test(a.pathname.split('/')[1] ?? '') ? '/' + a.pathname.split('/')[1] : '';
  return { from: a.hostname.replace(/^www\./, '') + seg, country: new Intl.DisplayNames(['en'], { type: 'region' }).of(now)! };
}
