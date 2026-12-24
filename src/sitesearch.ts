// Where a site's own search is, without its search box: the address a form on the page sends the words to, the one the
// site publishes for browsers (an OpenSearch description) or for search engines (schema.org SearchAction), and the one a
// typed search turned out to lead to. A template is an address with {q} where the words go.

import { blockText } from './blocks.ts';
import { searchTemplate } from './atlas/index.ts';
import { registrable } from './net/psl.ts';
import type { DocMeta } from './tree.ts';
import type { Act, Block, Page } from './types.ts';

const OPENSEARCH = /opensearchdescription/i;

export const fillTemplate = (t: string, q: string): string => t.replace('{q}', encodeURIComponent(q));

/** A template that leads to this site (any host of it) and holds the words once; undefined for anything else. */
function usable(t: string, pageUrl: string): string | undefined {
  try {
    const u = new URL(t.replace('{q}', 'q'), pageUrl);
    if (!/^https?:$/.test(u.protocol) || u.username || registrable(u.hostname) !== registrable(new URL(pageUrl).hostname)) return undefined;
    const abs = /^https?:/i.test(t) ? t : new URL(t.replace('{q}', '__q__'), pageUrl).href.replace('__q__', '{q}');
    return abs.split('{q}').length === 2 && !/[{}]/.test(abs.replace('{q}', '')) ? abs : undefined;
  } catch {
    return undefined;
  }
}

/** The address in the page's schema.org SearchAction ("https://x.example/s?q={search_term_string}"). */
export function actionTemplate(json: DocMeta['json'], pageUrl: string): string | undefined {
  for (const j of json) {
    if (!j.text.includes('SearchAction') || j.text.length > 500_000) continue;
    let root: unknown;
    try {
      root = JSON.parse(j.text);
    } catch {
      continue;
    }
    const todo: unknown[] = [root];
    for (let i = 0; i < todo.length && i < 5000; i++) {
      const o = todo[i];
      if (!o || typeof o !== 'object') continue;
      const r = o as Record<string, unknown>;
      if ([r['@type']].flat().includes('SearchAction')) {
        for (const target of [r.target].flat()) {
          const t = typeof target === 'string' ? target : (target as Record<string, unknown> | undefined)?.urlTemplate;
          const found = typeof t === 'string' ? usable(t.replace(/\{[\w-]+\}/, '{q}'), pageUrl) : undefined;
          if (found) return found;
        }
      }
      todo.push(...Object.values(r));
    }
  }
  return undefined;
}

/** The address of the site's OpenSearch description, if the page names one. */
export function openSearchLink(page: Page): string | undefined {
  const l = page.meta?.links.find((x) => /\bsearch\b/i.test(x.rel) && OPENSEARCH.test(x.type ?? ''));
  try {
    return l && new URL(l.href, page.url).href;
  } catch {
    return undefined;
  }
}

/** The results address in an OpenSearch description. */
export function openSearchTemplate(xml: string, pageUrl: string): string | undefined {
  for (const [tag] of xml.matchAll(/<(?:\w+:)?Url\b[^>]*>/gi)) {
    const at = (n: string) => new RegExp(`\\b${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)?.slice(1).find((x) => x !== undefined);
    if (!/^text\/html\b/i.test(at('type') ?? '') || /post/i.test(at('method') ?? '')) continue;
    const t = (at('template') ?? '')
      .replace(/&amp;/g, '&')
      .replace(/\{searchTerms\??\}/, '{q}')
      .replace(/\{(?:startPage|startIndex|pw|pi)\??\}/g, '1')
      .replace(/\{(?:input|output)Encoding\??\}/g, 'UTF-8')
      .replace(/\{[\w:]+\?\}/g, '');
    const found = usable(t, pageUrl);
    if (found) return found;
  }
  return undefined;
}

/**
 * The page can be left for its search as it is: a form on it leads to another address, or it says where the search is.
 * (A script's form that "leads" to the page it is on is not to be believed.)
 */
export function knowsSearch(page: Page): boolean {
  if (page.meta?.search || openSearchLink(page)) return true;
  try {
    const here = new URL(page.url);
    const t = searchTemplate(page.forms, here.origin);
    return !!t && (new URL(t.replace('{q}', 'q')).pathname !== here.pathname || !page.stats.scripts);
  } catch {
    return false;
  }
}

/** "Search" in the languages of most sites, as a word of its own ("research" is none). */
export const SEARCH_WORD = /(?<![\p{L}\p{N}])(?:search(?:ing|box|bar|field|form|button|icon|toggle)?|find|suche[n]?|suchbegriff|suchfeld|durchsuchen|recherche[rz]?|chercher|buscar?|buscador|b[uú]squeda|pesquis(?:ar?|e)|procurar?|cerca|ricerca|zoek(?:en|opdracht)?|s[oö]k|s[oø]g|s[oø]k|haku|hae|etsi|szukaj|wyszuk\w*|hledat|hled[aá]n[ií]|h[lľ]ada[tť]|keres[eé]s|keres|c[aă]uta(?:re|[tț]i)?|ara|arama|поиск|найти|искать|пошук|търсене|претрага|pretraga|tra[zž]i|αναζήτηση|חיפוש|بحث|البحث|جستجو|t[iì]m ki[eế]m|cari|pencarian|खोज(?:ें)?)(?![\p{L}\p{M}\p{N}])|検索|搜索|搜尋|搜寻|查找|검색|ค้นหา/iu;
/** …and these are other things that have the word in them */
const OTHER_SEARCH = /engine|console|saved|recent|history|clear|close|cancel|voice|by image|with image|camera|research|filters?\b|job|career|store|dealer|find (?:a|an|my|your|out|us)\b|findings/i;

/** short words that are "search" in one language and something else in another ("cerca de") or in a sentence */
const AMBIGUOUS = /^(?:find|cerca|ara|hae|cari|keres|s[oö]k|tra[zž]i|recherche|busca)$/i;
const OPENS = /^(?:open|show|toggle|expand|click to|go to|display|use|abrir|mostrar|ouvrir|afficher|apri|mostra|open de|otw[oó]rz|poka[zż]|открыть|показать|[oö]ffne|zeige)(?![\p{L}])/iu;

/** How surely does this control say it is the search: 3 it says just that, 2 in a few words, 1 by a name in its markup; 0 it does not. */
export function saysSearch(act: Pick<Act, 'l' | 'al' | 'h' | 'tid'>): number {
  const count = (s: string) => s.split(/\s+/).length;
  // alone it is the search; in a few words it is when they begin or end with it ("Search the site", "Site search"), or open it
  const alone = (s: string) => count(s) === 1 && SEARCH_WORD.test(s);
  const says = (s: string, most: number) => {
    if (s.length > most || count(s) > 5 || OTHER_SEARCH.test(s) || !SEARCH_WORD.test(s)) return false;
    if (count(s) === 1 || OPENS.test(s)) return true;
    const ends = [s.split(/\s+/)[0], count(s) <= 3 ? s.split(/\s+/).pop()! : ''];
    return ends.some((w) => SEARCH_WORD.test(w) && !AMBIGUOUS.test(w));
  };
  const label = act.l.replace(/\(icon\)/, '').trim();
  if (alone(label) && !OTHER_SEARCH.test(label)) return 3;
  if (says(label, 40) || (act.al ?? []).some((x) => says(x, 40))) return 2;
  // a name only its markup knows ("site-search-toggle"), on a control that says nothing else
  return [act.tid ?? '', act.h ?? ''].map((x) => x.replace(/[-_]+/g, ' ')).some((x) => x.length <= 40 && SEARCH_WORD.test(x) && !OTHER_SEARCH.test(x)) ? 1 : 0;
}

const NOTHING = /\b(?:no|0|zero) (?:\w+ ){0,3}(?:results?|matche?s|items|articles|products|posts|stories|records|hits|entries)\b|\bnothing (?:was |were )?(?:found|match\w*)|\b(?:did ?n[o'’]t|could ?n[o'’]t|did not|could not|does not|cannot|can ?n?[o'’]t) (?:\w+ ){0,2}(?:match|find)\b|keine? (?:\w+ )?(?:ergebnis\w*|treffer)|nichts gefunden|aucune? (?:\w+ )?r[eé]sultat|(?:sin|ning[uú]n) resultados?|no (?:se (?:han )?encontr|hay resultados)|nessun risultato|geen (?:\w+ )?resultaten|nenhum (?:\w+ )?resultado|brak wynik[oó]w|ž[aá]dn[eé] v[yý]sledky|inga (?:tr[aä]ffar|resultat)|ingen (?:treff|resultater)|sonu[cç] bulunamad[iı]|ничего не найдено|не найдено|見つかりません|没有找到|未找到|沒有找到|검색 ?결과가 없/iu;

/** "253 results", "Treffer: 12": the page counts what it found (more than none) */
const COUNTS = /(?<![\d.,])[1-9][\d.,\s\u00a0]*\+? (?:\w+ )?(?:results?|matches|hits|treffer|ergebnisse|r[eé]sultats?|resultados?|risultati|resultaten|wynik(?:i|[oó]w)|resultat|tr[aä]ffar|tulosta|sonu[cç]|результат\p{L}*)|(?:results?|treffer|ergebnisse|r[eé]sultats|resultados|risultati|件数)\D{0,3}[1-9]|[1-9][\d,]* ?(?:件|건|条结果|個結果)/iu;

/** Of this text, is a word of the search in it (or the start of a longer one)? */
function speaker(q: string): (s: string) => boolean {
  const words = q.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const long = words.filter((w) => w.length > 3);
  const starts = (long.length ? long : words).map((w) => w.slice(0, 5));
  return (s) => !starts.length || starts.some((w) => s.toLowerCase().includes(w));
}

const isField = (b: Block) => b.i.some((x) => typeof x !== 'string' && (x.k === 'input' || x.k === 'textarea'));

/** Do the results speak of what was searched for? One of its words, or the start of a longer one, is on the page. */
export function speaksOf(page: Page, q: string): boolean {
  const seen = speaker(q);
  // (a search box that holds the words again, and nothing else that does, is an empty results page or none at all)
  return page.blocks.some((b) => (b.r === 'main' || b.r === 'other') && !isField(b) && seen(blockText(b)));
}

/**
 * What came of a search made from the pages `was`? 'results': lines about these words that were not there before; 'none':
 * the page says that nothing matches; 'echo': it only repeats the words; undefined: this is not an answer to the search
 * (the page it was made from again, or not a word about it). `strict` asks for two links about the words: for an address
 * nobody has said is a search.
 */
export function answerFor(was: Page[], page: Page, q: string, strict = false): 'results' | 'none' | 'echo' | undefined {
  const seen = speaker(q);
  const old = new Set(was.flatMap((p) => p.blocks.map((b) => blockText(b))));
  const kept = page.blocks.filter((b) => old.has(blockText(b))).length;
  const again = old.size >= 8 && kept >= page.blocks.length * 0.7;
  const moved = !was.length || !was.some((p) => place(p.url) === place(page.url));
  // on a page like the one before, only what is new can be an answer; on another page a result may be a line seen before
  const fresh = (b: Block) => (moved && !again) || !old.has(blockText(b));
  const asked = spells(page.url, q);
  // (some sites list their results in what is marked as a side column)
  const all = page.blocks.filter((b) => b.r !== 'cookie' && b.r !== 'footer' && (b.r !== 'aside' || (asked && !old.has(blockText(b)))) && !isField(b) && fresh(b));
  // (results that open under a box in the header are read there; the header itself is nothing new)
  const lines = all.filter((b) => (b.r !== 'header' && b.r !== 'nav') || !old.has(blockText(b)));
  const about = lines.filter((b) => seen(blockText(b)));
  const linked = (b: Block) => b.i.some((x) => typeof x !== 'string' && !!x.href);
  const body = about.filter((b) => (b.r !== 'header' && b.r !== 'nav' ? true : was.length > 0 && linked(b)));
  const words = plain(q);
  const repeats = (b: Block) => {
    const t = plain(blockText(b));
    return !linked(b) && t.includes(words) && (b.k === 'h' || t.length <= words.length + 40) && (b.k === 'h' || /["“”'«»„:]|results?|search|ergebnis|r[eé]sult|risultat|検索|搜索|검색/i.test(blockText(b)) || t.includes(`for ${words}`));
  };
  const hits = body.filter((b) => !repeats(b));
  // links about the words: by what they say, or by the line they stand in
  const links = new Set(hits.flatMap((b) => {
    const to = b.i.flatMap((x) => (typeof x !== 'string' && x.href ? [x] : []));
    const say = to.filter((x) => seen(x.l));
    return (say.length ? say : to.slice(0, 1)).map((x) => x.href);
  }));
  // A results page shows what it was asked: in its box, its title, a heading. (A part of the title that is a section of the
  // site, "… | University", was a line of the page before.)
  // (nor is what was in its title already: "Local Events & Things to Do")
  const parts = new Set([...[...old].map(plain), ...was.flatMap(titles)]);
  const titled = titles(page).some((t) => t.includes(words) && !parts.has(t));
  const boxed = page.blocks.some((b) => b.i.some((x) => typeof x !== 'string' && x.k === 'input' && !!x.val && plain(x.val) === words));
  const shows = titled || boxed || lines.some(repeats);
  // (a search that found nothing, said with a 404, still shows the question; a page that is gone does not)
  if (page.status === 404 && !shows) return undefined;
  if (strict) return links.size >= 2 ? 'results' : undefined;
  const none = lines.some((b) => b.r !== 'header' && b.r !== 'nav' && blockText(b).length <= 240 && NOTHING.test(blockText(b)));
  // somewhere else, and nothing there shows the question: a page that happens to have the word in it
  if (was.length && moved && !asked && !shows) return none ? 'none' : undefined;
  const counted = () => page.blocks.some((b) => (b.r === 'main' || b.r === 'other') && !old.has(blockText(b)) && blockText(b).length <= 80 && COUNTS.test(blockText(b)));
  // the same place with the words in its address alone: a front page read by its scripts has other lines than its HTML had, and
  // is a front page still
  if (was.length && !moved && asked && !was.some((p) => spells(p.url, q)) && !shows && !counted()) return none ? 'none' : undefined;
  if (links.size >= 2) return 'results';
  if (none) return 'none';
  if (hits.length >= 2) return 'results';
  // Results that do not name the words: the address has them now and did not before, and the page's box holds them too, or it
  // counts what it found. A search page often keeps its path, and most of its lines when it sorts by date; the count is new.
  const took = asked && !was.some((p) => spells(p.url, q)) && (counted() || titled || (!again && boxed));
  return body.length || took ? 'echo' : undefined;
}

/** The page calls itself the search: "Search", "Suche | Shop". */
export const titledSearch = (page: Page): boolean => page.title.split(/ [|–—:·-] /).some((t) => t.trim().split(/\s+/).length <= 2 && SEARCH_WORD.test(t) && !OTHER_SEARCH.test(t));

/** Letters and digits only, whatever stands between them: "San Francisco, CA" and "/san-francisco-ca/" are the same words. */
const plain = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

/** The parts of a page's title: "kettle", "search results", "shop" */
const titles = (p: Page): string[] => p.title.split(/ [|–—:·-] /).map(plain);

/** Are the words of the search in this address? */
export function spells(url: string, q: string): boolean {
  const low = url.toLowerCase();
  if ([encodeURIComponent(q), encodeURIComponent(q).replace(/%20/g, '+'), q].some((s) => low.includes(s.toLowerCase()))) return true;
  const words = plain(q);
  if (!words.includes(' ')) return false;
  let at = url.replace(/^\w+:\/\/[^/]*/, '').replace(/\+/g, ' ');
  try {
    at = decodeURIComponent(at);
  } catch {
    // not UTF-8: as it is written
  }
  return ` ${plain(at)} `.includes(` ${words} `);
}

/** Did the page keep the words it was asked: in its address, a box, or its title (the site's name, there before, aside)? */
export const keptWords = (page: Page, q: string, from: Page): boolean =>
  spells(page.url, q) ||
  titles(page).some((t) => t.includes(plain(q)) && !plain(from.title).includes(t)) ||
  page.blocks.some((b) => b.i.some((x) => typeof x !== 'string' && x.k === 'input' && !!x.val && plain(x.val) === plain(q)));

/** The same address asked for other words; undefined when these are not in it exactly once. */
export function respell(url: string, q: string, other: string): string | undefined {
  for (const [from, to] of [[encodeURIComponent(q), encodeURIComponent(other)], [encodeURIComponent(q).replace(/%20/g, '+'), encodeURIComponent(other).replace(/%20/g, '+')], [plain(q).replace(/ /g, '-'), plain(other).replace(/ /g, '-')]]) {
    const parts = url.split(from);
    if (parts.length === 2) return parts.join(to);
  }
  return undefined;
}

/** Does a result name one of the words? (a line with a link, outside the menus) */
export function namesAny(page: Page, q: string): boolean {
  const seen = speaker(q);
  return page.blocks.some((b) => b.r !== 'header' && b.r !== 'nav' && b.r !== 'footer' && b.r !== 'cookie' && !isField(b) && b.i.some((x) => typeof x !== 'string' && !!x.href) && seen(blockText(b)));
}

const LITTLE = new Set('a an and any are as at be been best by can current day do does find for from get good great has have how i in into is it its latest list me more most my near new news of on or our page recent review reviews see show some than that the their there these this to today top under up update updates use was we were what when where which who why will with you your article articles event events guide guides information info website site official der die das und oder für von mit ein eine im in zu den dem des le la les des du un une et pour dans sur au aux el los las de del y para en con por o os as um uma e do da no na il lo gli di per'.split(' '));

/**
 * The two most telling parts of a search of three words or more, in the order they were written: names first ("Los Angeles" is
 * one part), then numbers and hyphenated or long words. Undefined when that leaves nothing out.
 */
export function fewerWords(q: string): string | undefined {
  const all = q.replace(/["“”]/g, ' ').match(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}'’.&-]*/gu) ?? [];
  if (all.length < 3) return undefined;
  const parts: { t: string; i: number; s: number }[] = [];
  // (a search written in capitals throughout, or not at all, has no names to go by)
  const named = all.some((w) => /^\p{Ll}/u.test(w));
  all.forEach((w, i) => {
    const last = parts[parts.length - 1];
    const big = (x: string | undefined) => !!x && /^\p{Lu}/u.test(x);
    // ("Los", "New" and the like begin a name when one follows)
    const name = named && big(w) && (!LITTLE.has(w.toLowerCase()) || (/^(?:los|las|la|el|le|les|the|new|san)$/i.test(w) && big(all[i + 1])));
    // "God of War" is one name
    const joined = last?.s === 100 && last.i === i - 2 && /^(?:of|de|the|and|&|van|von|du|da)$/.test(all[i - 1]);
    if (name && last?.s === 100 && (last.i === i - 1 || joined)) return void ((last.t += (joined ? ` ${all[i - 1]} ` : ' ') + w), (last.i = i));
    if (!name && LITTLE.has(w.toLowerCase())) return;
    // (what is written first is mostly what it is about)
    parts.push({ t: w, i, s: name ? 100 : Math.min(w.length, 12) + (/\p{N}|-/u.test(w) ? 8 : 0) - i });
  });
  const kept = [...parts].sort((a, b) => b.s - a.s || a.i - b.i).slice(0, 2).sort((a, b) => a.i - b.i).map((p) => p.t).join(' ');
  return kept && plain(kept) !== plain(q) ? kept : undefined;
}

/** The page a search led to is the page it was made from: same path, and nearly every line of it. */
export function samePageAgain(was: Page, now: Page): boolean {
  if (place(was.url) !== place(now.url) || was.blocks.length < 8) return false;
  const old = new Set(was.blocks.map((b) => b.hx));
  return now.blocks.filter((b) => !old.has(b.hx)).length <= Math.max(2, now.blocks.length * 0.1);
}

const place = (url: string): string => {
  try {
    const u = new URL(url);
    return u.host.replace(/^www\./, '') + u.pathname.replace(/\/+$/, '');
  } catch {
    return url;
  }
};

/**
 * The template in the address a typed search led to. Only when the words are in it once and whatever else it carries is
 * short and plain: an id or a token in it may belong to this visit, or to this visitor.
 */
export function templateFrom(url: string, q: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (url.length > 300 || !q.trim()) return undefined;
  const spelled = [encodeURIComponent(q), encodeURIComponent(q).replace(/%20/g, '+')];
  // (a script's own search page may keep the words behind the #)
  const inHash = !spelled.some((s) => (u.pathname + u.search).toLowerCase().includes(s.toLowerCase())) && /^#[!/?\w=&.-]*[=/][^=&/]+$/.test(u.hash);
  const base = u.origin + u.pathname + u.search + (inHash ? u.hash : '');
  const hit = [...new Set(spelled)].map((s) => base.toLowerCase().split(s.toLowerCase()).length === 2 && ([base.toLowerCase().indexOf(s.toLowerCase()), s.length] as const)).find(Boolean);
  if (!hit) return undefined;
  const t = base.slice(0, hit[0]) + '{q}' + base.slice(hit[0] + hit[1]);
  const [path, query = ''] = inHash ? [t.split('#')[0], t.split('#')[1].replace(/^[^?]*\?/, '')] : t.split('?');
  const plain = (s: string) => s === '{q}' || /^[a-z][a-z_-]{0,15}$|^\d{0,3}$/i.test(s);
  if (!new URLSearchParams(query).size && !path.includes('{q}')) return undefined;
  if (![...new URLSearchParams(query).values()].every(plain) || !path.split('/').slice(3).every((s) => s === '{q}' || !/\d{4}|[^\w.*{}-]/.test(s))) return undefined;
  return usable(t, url);
}
