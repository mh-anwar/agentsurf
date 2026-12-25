// search() on a page that shows no search box: where people find the search then, cheapest first, inside one time limit.
//
//   1. a link to the site's search page: read over plain HTTP, its form gives the address
//   2. the addresses most sites have it at (/search?q=, /?s=): believed only when results for these words are there
//   3. in the browser: a box the scripts draw, else the control that opens it (a magnifier), then typed into
//   4. a search page seen on the way whose box needs its scripts: opened there and typed into
//
// Nothing here knows a site. Whether a way worked is decided by answerFor() (sitesearch.ts), never by having got through it.

import { searchTemplate } from './atlas/index.ts';
import { blockText } from './blocks.ts';
import { compile } from './compile.ts';
import { waitForChange } from './eventwait.ts';
import { registrable } from './net/psl.ts';
import type { RunCtx } from './runtime.ts';
import { allActs, type Resolved } from './session.ts';
import { answerFor, fillTemplate, keptWords, saysSearch, SEARCH_WORD, spells, titledSearch } from './sitesearch.ts';
import { AwError, type Act, type Page } from './types.ts';

export const NEEDS_SCRIPTS = "this site's search needs its scripts";

/** All ways together have this long, and the web results that stand in for them come within it too. */
export const SEARCH_LIMIT_MS = 7_500;
/** …but a search whose words the site has taken is not cut off: its answer has this long from then on. */
const TAKEN_MS = 3_500;

/** The one clock of a search(): what is left of it, and the web search that is asked meanwhile. */
export class SearchClock {
  end = Date.now() + SEARCH_LIMIT_MS;
  /** asks the web's engines for this site now (once): it looks as if they will be needed */
  soon: () => void;
  constructor(soon: () => void = () => {}) {
    this.soon = soon;
  }
  left(): number {
    return this.end - Date.now();
  }
  /** a wait of `ms`, or what there is */
  wait(ms: number): number {
    return Math.max(300, Math.min(ms, this.left()));
  }
  taken(): void {
    this.end = Math.max(this.end, Date.now() + TAKEN_MS);
  }
}

/** The page's own search box: a text field that says it searches (type=search, or its label, name or form says so). */
export const searchBox = (page: Page): Act | undefined => searchBoxes(page)[0];

/** …and the others that say so, likeliest first. */
function searchBoxes(page: Page): Act[] {
  const all: { act: Act; s: number }[] = [];
  for (const { act } of allActs(page)) {
    if (!isText(act)) continue;
    let s = act.type?.toLowerCase() === 'search' ? 3 : 0;
    const name = act.form !== undefined && act.fi !== undefined ? page.forms[act.form]?.fields[act.fi]?.name ?? '' : '';
    const says = (x: string) => /search|find|query|look ?up|keyword/i.test(x) || SEARCH_WORD.test(x);
    // (what it says to the visitor goes before what its markup calls it)
    if (says([act.l, ...(act.al ?? [])].join(' '))) s += 6;
    else if (says(`${act.tid ?? ''} ${name}`)) s += 2;
    if (act.form !== undefined && /search|find|query/i.test(page.forms[act.form]?.action ?? '')) s += 1;
    if (s >= 2) all.push({ act, s });
  }
  return all.sort((a, b) => b.s - a.s).map((x) => x.act);
}

const MADE_UP = 'qzvxkjw';

const isText = (act: Act): boolean => act.k === 'input' && !act.dis && (!act.type || /^(text|search)$/i.test(act.type));

/**
 * The box asks for something of its own ("Search your symptoms") and a button elsewhere on the page says just "Search": the
 * site's search is behind that button.
 */
export function narrowBox(page: Page): boolean {
  const box = searchBox(page);
  if (!box || !/\b(?:your|my)\b/i.test(box.l)) return false;
  const at = allActs(page).find((r) => r.act.f === box.f)!;
  return allActs(page).some((r) => Math.abs(r.index - at.index) > 1 && (r.act.k === 'button' || r.act.k === 'click') && r.act.form === undefined && r.block.r !== 'footer' && saysSearch(r.act) === 3);
}

/** Type into the box and press Enter; when that sets nothing off, press the button beside it. False: no box, or it failed. */
export async function typeSearch(rc: RunCtx, q: string, box = searchBox(rc.page)): Promise<boolean> {
  if (!box) return false;
  try {
    const n = rc.refs.of(box);
    await rc.verb('fill', [n, q]);
    const filled = rc.page;
    // a dialog holds the keyboard: Enter would press whatever it has in focus ("Accept all"), so only a button will do
    const held = rc.isLive() && [...rc.notes, ...filled.notes].some((x) => /typing did not reach the field/.test(x));
    if (!held) await rc.verb('press', ['Enter', n]);
    if (!rc.isLive() || rc.page.url !== filled.url || newLines([filled], rc.page) > 2) return true;
    const acts = allActs(rc.page);
    const i = acts.findIndex((r) => r.act.f === box.f);
    const at = acts[i];
    const press = (r: Resolved) => (r.act.k === 'button' || r.act.k === 'click') && !r.act.dis;
    // the form's own button, one near by that says "Search", or the one that comes right after the box on its line
    const button = at && (acts.find((r) => press(r) && ((r.act.form !== undefined && r.act.form === at.act.form) || (Math.abs(r.index - at.index) <= 2 && saysSearch(r.act)))) ?? acts.slice(i + 1).find((r) => r.index === at.index && press(r) && !NOT_SEND.test(r.act.l)));
    if (button) await rc.verb('click', [rc.refs.of(button.act)]);
    return true;
  } catch {
    return false;
  }
}

const NOT_SEND = /clear|close|cancel|reset|voice|camera|image|filter|l[oö]schen|schlie(?:ß|ss)|effacer|fermer|borrar|cerrar|cancella|chiudi|wissen|sluit|limpar|fechar|очист|закры|сброс|удал|清|关闭|閉|クリア|지우|닫|^[x×✕]$|^unlabeled/iu;

function newLines(was: Page[], now: Page): number {
  const old = new Set(was.flatMap((p) => p.blocks.map((b) => blockText(b))));
  return now.blocks.filter((b) => !old.has(blockText(b))).length;
}

/** The one text field of a page that asks for nothing in particular (a dictionary's word, "What are you looking for?"). */
function loneField(page: Page): Act | undefined {
  const all = allActs(page).filter((r) => isText(r.act) && r.block.r !== 'footer' && r.block.r !== 'cookie' && !/mail|phone|zip|post ?code|plz|password|name|address|from|to\b|origin|destination|date|amount|domain|coupon|code|url|website|link|your|sign|monitor|\bip\b/i.test([r.act.l, ...(r.act.al ?? [])].join(' ')));
  return all.length === 1 ? all[0].act : undefined;
}

/** What opens the search, likeliest first: a button or a scripted link that says "Search" and little else. */
export function searchOpeners(page: Page): Act[] {
  const score = ({ act, block }: Resolved): number => {
    if (act.dis || !(act.k === 'click' || (act.k === 'button' && act.form === undefined) || (act.k === 'link' && samePlace(act.href, page.url)))) return 0;
    const s = saysSearch(act);
    return s && s + (block.r === 'header' || block.r === 'nav' ? 1 : 0) - (block.r === 'footer' || block.r === 'aside' ? 2 : 0);
  };
  return allActs(page)
    .map((r) => ({ act: r.act, s: score(r) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.act);
}

/** A link that leads nowhere else ("#", "#search", the page itself): its script is what it is for. */
function samePlace(href: string | undefined, here: string): boolean {
  if (!href) return true;
  try {
    const u = new URL(href);
    const h = new URL(here);
    return !/^https?:/.test(u.protocol) || (u.origin === h.origin && u.pathname === h.pathname && u.search === h.search);
  } catch {
    return true;
  }
}

/** Links to a search page of this site (any host of it): by what they say or by their address. */
export function searchLinks(page: Page): string[] {
  const own = registrable(new URL(page.url).hostname);
  const out: { href: string; s: number }[] = [];
  for (const { act } of allActs(page)) {
    if (act.k !== 'link' || !act.href || samePlace(act.href, page.url)) continue;
    let u: URL;
    try {
      u = new URL(act.href);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol) || registrable(u.hostname) !== own) continue;
    // (an address with words in it already is somebody's search, not the search page)
    const asked = [...u.searchParams.values()].some((v) => v.length > 2);
    const s = (SEARCH_PATH.test(lastPart(u.href)) && !asked ? 3 : 0) + saysSearch(act);
    if (s >= 3) out.push({ href: u.href.split('#')[0], s });
  }
  return [...new Set(out.sort((a, b) => b.s - a.s).map((x) => x.href))];
}

const SEARCH_PATH = /^(?:(?:site|advanced)?[-_]?search(?:[-_]?(?:page|results?))?|suche[n]?|recherche[r]?|busca(?:r|dor)?|busqueda|pesquisa[r]?|procurar?|ricerca|cerca|zoeken|sok|sog|haku|szukaj|wyszukiwarka|hledat|hledani|kereses|cautare|arama|ara|poisk|find)$/i;

/** "/de/suche.html?x=1" -> "suche" */
const lastPart = (url: string): string => new URL(url).pathname.split('/').filter(Boolean).pop()?.replace(/\.\w{2,5}$/, '') ?? '';

/** "Only necessary", "Reject all", "Close": what sends a cookie dialog away without agreeing to anything. */
const REFUSE = /^(?:reject|decline|refuse|deny|disagree|(?:accept |use |allow )?(?:only )?(?:strictly )?(?:necessary|essential|required)(?: cookies)?(?: only)?$|continue without|do not (?:accept|consent)|(?:alle[s]? )?ablehnen|nur (?:notwendige|erforderliche|essenzielle)|(?:tout|tous) refuser|refuser|continuer sans|rechazar|solo (?:necesarias|necessari)|rifiuta|continua senza|(?:alles )?weigeren|alleen noodzakelijke|recusar|rejeitar|odrzuc|odmitnout|avvis|avvisa|neka|afvis|hylk|reddet|tumunu reddet|отклонить|только необходимые|拒绝|拒絕|拒否|거부|close$|dismiss$|×$|✕$)/iu;

/** A cookie or consent dialog's own way out that agrees to nothing; false when there is none. */
export function refuseButton(page: Page): Act | undefined {
  const plain = (s: string) => s.trim().normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize('NFC');
  const about = page.blocks.some((b) => (b.r === 'cookie' || b.r === 'dialog') && /cookie|consent|privacy|datenschutz|confidentialit|privacidad|gdpr/i.test(blockText(b)));
  if (!about) return undefined;
  return allActs(page).find((r) => (r.block.r === 'cookie' || r.block.r === 'dialog') && (r.act.k === 'button' || r.act.k === 'click') && REFUSE.test(plain(r.act.l)))?.act;
}

export interface Found {
  /** where the search was, for the reply's line */
  where: string;
  /** the address that led there, when it is one that can be used again */
  template?: string;
  /** the site's own box took the words to this page, and nothing on it is about them */
  unsure?: boolean;
}

type Landed = (rc: RunCtx, was: Page | Page[] | undefined, q: string, waitMs?: number) => Promise<boolean>;

/** A page read over plain HTTP beside the session's own; undefined when it does not answer with one. */
async function peek(rc: RunCtx, url: string, signal: AbortSignal): Promise<Page | undefined> {
  try {
    if (!(await rc.guard.checkUrl(url, 'sub')).ok) return undefined;
    const got = await rc.engine('wire').open({ ...rc.ctx, timeoutMs: Math.min(rc.ctx.timeoutMs, 4000) }, { url, referer: rc.page.url, signal });
    rc.fetches++;
    return got.status === 200 && got.doc ? compile(got.doc, got.url, { tier: 'wire' }) : undefined;
  } catch {
    return undefined;
  }
}

/** Search the site `from` belongs to by the ways above. Undefined, on the page it was on, when none gave results. `tried`: its box was typed into already. */
export async function findSearch(rc: RunCtx, from: Page, q: string, clock: SearchClock, landed: Landed, tried = false): Promise<Found | undefined> {
  const full = rc.ctx.timeoutMs;
  try {
    return await tryWays(rc, from, q, clock, landed, tried);
  } catch (e) {
    // a page that did not load is a way that did not work; what the guard refuses is refused
    if (rc.ctx.signal?.aborted || (e instanceof AwError && e.code === 'policy')) throw e;
    return await back(rc, from);
  } finally {
    rc.ctx.timeoutMs = full;
  }
}

async function tryWays(rc: RunCtx, from: Page, q: string, clock: SearchClock, landed: Landed, tried: boolean): Promise<Found | undefined> {
  const here = new URL(from.url);
  const left = () => clock.left();
  const full = rc.ctx.timeoutMs;
  const on = () => {
    // (no single step may outlast the clock by much either)
    rc.ctx.timeoutMs = Math.min(full, Math.max(2500, left()));
    return left() > 1200 && !rc.ctx.signal?.aborted;
  };
  const go = async (t: string, was: Page[] = [from]): Promise<boolean> => {
    await rc.outflow(q, new URL(t).origin);
    await rc.navigate({ url: fillTemplate(t, q) });
    return landed(rc, was, q, clock.wait(3000));
  };
  // search pages seen whose box needs their scripts, and addresses of pages that call themselves the search and draw later
  const pages: string[] = [];
  const later: { t: string; page: Page }[] = [];
  const enough = AbortSignal.timeout(Math.max(1, Math.min(left(), 3000)));

  const links = searchLinks(from).slice(0, 2);
  const guesses = new Set([...links.filter((l) => SEARCH_PATH.test(lastPart(l))).map((l) => l.split('?')[0] + '?q={q}'), `${here.origin}/search?q={q}`, `${here.origin}/?s={q}`]);
  // side by side: a few small requests cost one round trip
  const linked = await Promise.all(links.map((l) => peek(rc, l, enough)));
  for (const [i, page] of linked.entries()) {
    if (!page) continue;
    const t = searchTemplate(page.forms, new URL(page.url).origin);
    if (t && (await go(t))) return { where: `on its search page ${pathOnly(links[i])}`, template: t };
    pages.push(links[i]);
  }
  // asked for only when no link led there: most sites need none of these requests
  if (rc.interactive) await rc.outflow(q, here.origin);
  const guessed = rc.interactive ? await Promise.all([...guesses].slice(0, 3).map(async (t) => ({ t, page: await peek(rc, fillTemplate(t, q), enough) }))) : [];
  for (const { t, page } of guessed) {
    // nobody said that there is a search here: only a page with results is one, and they are not there for a made-up word
    // (an article at an address with ?q= shows its links whatever is asked, and so does a menu)
    if (page && answerFor([from], page, q, true) === 'results') {
      const other = await peek(rc, fillTemplate(t, MADE_UP), AbortSignal.timeout(2000));
      if (answerFor(other ? [from, other] : [from], page, q, true) === 'results' && (await go(t)) && keptWords(rc.page, q, from)) return { where: `at ${pathOnly(t).replace('{q}', '…')}`, template: t };
    }
    if (page && !pages.length && searchBox(page) && pathOnly(page.url).startsWith('/search')) pages.push(page.url.split('?')[0]);
    else if (page && page.stats.scripts && titledSearch(page) && !titledSearch(from)) later.push({ t, page });
  }

  const typed = async (box: Act | undefined, was: Page[], where: string): Promise<Found | undefined> => {
    if (!(await typeSearch(rc, q, box))) return undefined;
    const taken = () => spells(rc.page.url, q) && !was.some((p) => spells(p.url, q));
    if (taken()) clock.taken();
    if (await landed(rc, was, q, clock.wait(taken() ? 3000 : 2000))) return { where };
    // the site's own search took the words somewhere: another way would only lead there again
    if (taken()) return { where, unsure: true };
    clock.soon();
    return undefined;
  };
  // a page that is linked as the search, or calls itself that, goes before looking for one on this page
  // (what its HTML holds without the scripts is no result)
  if (rc.interactive) {
    for (const { t, page } of later) {
      if (!on()) break;
      if ((await go(t, [from, { ...page, url: fillTemplate(t, MADE_UP) }])) && keptWords(rc.page, q, from)) return { where: `at ${pathOnly(t).replace('{q}', '…')}`, template: t };
      // (the search page, but it calls the words something else in its address: its box knows)
      const box = titledSearch(rc.page) && on() ? searchBox(rc.page) : undefined;
      const got = box && (await typed(box, [from, rc.page], `on its search page ${pathOnly(rc.page.url).split('?')[0]}`));
      if (got) return got;
    }
    for (const url of new Set(pages)) {
      if (!on() || later.some((x) => x.t.startsWith(url + '?'))) break;
      await rc.navigate({ url }, { from: await rc.nextTier('wire') });
      const got = await typed(searchBox(rc.page), [from, rc.page], `on its search page ${pathOnly(url)}`);
      if (got) return got;
    }
  }
  if (!rc.interactive || !from.stats.scripts || !on()) return clock.soon(), back(rc, from);
  // as a person would: in the browser, where the scripts have drawn what there is
  if (rc.page.url !== from.url) await rc.navigate({ url: from.url });
  if (!rc.isLive()) {
    try {
      await rc.escalate(NEEDS_SCRIPTS);
    } catch {
      return undefined;
    }
  }
  const start = rc.page;
  if (!searchBox(start) && !searchOpeners(start).length) clock.soon();
  for (let round = 0; round < 2 && on(); round++) {
    // (the first was typed into already: a course finder, say, and the next one is the site's search)
    const box = !round && narrowBox(rc.page) ? undefined : searchBoxes(rc.page)[tried && !round ? 1 : 0];
    const hit = box ? await typed(box, [from, rc.page], '') : undefined;
    if (hit) return hit;
    // (a box that did not do it may be another one: "Search your symptoms" beside the site's search)
    for (const opener of searchOpeners(rc.page).slice(0, 2)) {
      if (!on()) break;
      const before = rc.page;
      const opened = await openBox(rc, opener, before, clock.wait(2000));
      // (it has a search, that much is sure now)
      if (opened) clock.taken();
      const got = opened && (await typed(opened, [from, before, rc.page], `behind [${opener.l}]`));
      if (got) return got;
      if (rc.page.url !== before.url) await rc.navigate({ url: from.url }, { from: rc.page.tier });
    }
    const lone = searchBox(rc.page) ? undefined : loneField(rc.page);
    const was = [from, rc.page];
    const plain = lone && on() ? await typed(lone, was, '') : undefined;
    // (nothing said that this field is a search: only results show that it is)
    if (plain && !plain.unsure && (answerFor(was, rc.page, q) === 'results' || SEARCH_PATH.test(lastPart(rc.page.url)))) return plain;
    if (rc.page.url !== was[1].url) await rc.navigate({ url: from.url }, { from: rc.page.tier });
    // a cookie dialog may hold the page back until it is answered: refuse, and look once more
    const refuse = round ? undefined : refuseButton(rc.page);
    if (!refuse) break;
    try {
      await rc.verb('click', [rc.refs.of(refuse)]);
    } catch {
      break;
    }
  }
  return back(rc, from);
}

/** Press what opens the search and wait for a field to type in: one that says so, or the only text field that is new. */
async function openBox(rc: RunCtx, opener: Act, before: Page, ms: number): Promise<Act | undefined> {
  const had = new Set(allActs(before).filter((r) => isText(r.act)).map((r) => r.act.f));
  try {
    await rc.verb('click', [rc.refs.of(opener)]);
  } catch {
    return undefined;
  }
  const end = Date.now() + ms;
  for (let i = 0; ; i++) {
    const fresh = allActs(rc.page).filter((r) => isText(r.act) && !had.has(r.act.f));
    const said = searchBox(rc.page);
    const box = fresh.length === 1 ? fresh[0].act : said && !had.has(said.f) ? said : undefined;
    if (box || !rc.isLive() || Date.now() >= end || rc.ctx.signal?.aborted) return box;
    if ((await waitForChange(rc, { intervalMs: 300, attempt: i, end })).changed) await rc.reread();
  }
}

async function back(rc: RunCtx, from: Page): Promise<undefined> {
  if (rc.page.url !== from.url) await rc.navigate({ url: from.url }).catch(() => {});
  return undefined;
}

const pathOnly = (url: string): string => {
  const at = url.indexOf('/', url.indexOf('//') + 2);
  return at < 0 ? '/' : url.slice(at);
};
