// How a results page says it is sorted and narrowed, for the line of the search() that led there: "sorted by relevance;
// [Newest]14 sorts by date". An agent takes the first result for the newest otherwise. Read from the controls the page
// shows (a select, a row of links or buttons, a menu button) and nothing else: a page without them gets no word.

import { blockText } from './blocks.ts';
import { allActs, type Resolved } from './session.ts';
import type { Act, Block, Page } from './types.ts';

type Kind = 'relevance' | 'date' | 'other';

const RELEVANCE = /^(?:most relevant|relevan(?:ce|cy|t)|best match(?:es)?|relevanz|beste treffer|pertinence|(?:más )?relevan(?:cia|tes?)|(?:mais )?relev[aâ]n(?:cia|tes?)|(?:più )?rilevan(?:za|ti)|relevantie|relevans|trafno[sś][cć]|(?:по )?релевантност[иь]|相关(?:度|性)?|関連(?:度|性)?順?|관련도?순?|정확도순?)$/iu;
const DATE = /^(?:newest(?: date)?|latest|most recent|recent|(?:newest|latest|most recent|recent)(?: items?| articles?| results?)? first|newest to oldest|new to old|(?:by )?date(?: (?:added|published|posted))?|(?:date )?posted|(?:date )?published|recently (?:added|published)|publi(?:sh|cation) date|neue?ste(?: zuerst)?|aktuellste|datum|(?:les )?plus r[eé]cents?|(?:los )?m[aá]s recientes?|fecha|(?:os )?mais recentes?|data|(?:i )?più recenti|nieuwste|nyeste|senaste|najnowsze|(?:сначала )?новые|по дате|最新|新着順?|新しい順|최신순?)$/iu;
const OTHER = /^(?:oldest(?: first| date)?|old to new|(?:most )?(?:popular|viewed|read)|popularity|(?:top|highest|best) rat(?:ed|ing)|rating|price.*|(?:lowest|highest) price.*|(?:name|title|alphabetical)(?: \(?a.z\)?)?|a.z|z.a|featured|recommend(?:ed)?|trending|best ?sell(?:ing|ers?)|älteste|beliebteste|preis.*)$/iu;
const SORT = /(?:^|\b)(?:sort(?:ed|ing)?(?: (?:results|order))?(?: by)?|order(?:ed)? by|sortier(?:en|t)?(?: nach)?|sortierung|trier(?: par)?|tri par|ordenar(?: por)?|ordina(?:re)?(?: per)?|sorteer(?: op)?|sorter(?: efter)?|sortera(?: p[aå])?|sortuj|сортиров\p{L}*|排序|並び替え|정렬)[\s:]*/iu;
const PERIOD = /^(?:(?:in |the )*(?:last|past)(?: \d+)? (?:hours?|days?|weeks?|months?|years?)|(?:last|past) 24 hours|letzte[nrs]? (?:\d+ )?(?:tage?n?|woche|monat|jahr)|(?:derni[eè]re?s?) (?:\d+ )?(?:jours|semaine|mois|ann[eé]e)|[uú]ltim[oa]s? (?:\d+ )?(?:d[ií]as?|semana|mes|a[ñn]o)|za (?:nedelyu|mesyats))$/iu;
const PLACE = /^(?:.{0,20}\b)?(?:edition|location|region|country|city|near|where|ort|standort|lieu|ville|ubicaci[oó]n|ciudad|localiza[cç][aã]o)\b.{0,20}$/iu;

/** a label without its marks: "Newest (active) ▾" is "Newest" */
const bare = (s: string): string => s.replace(/\((?:active|selected|current|icon|\d+)\)/gi, ' ').replace(/[^\p{L}\p{N}\p{M}\s:–&-]+/gu, ' ').replace(/\s+/g, ' ').trim();
const kindOf = (label: string): Kind | undefined => {
  const s = bare(label).replace(/:$/, '');
  return s.length > 40 ? undefined : RELEVANCE.test(s) ? 'relevance' : DATE.test(s) ? 'date' : OTHER.test(s) ? 'other' : undefined;
};
const say = (label: string, kind: Kind): string => (kind === 'other' ? bare(label).toLowerCase() : kind);
const chosen = (a: Act): boolean => !!a.on || /\((?:active|selected|current)\)/i.test(a.l);
const cut = (s: string): string => (s.length > 30 ? s.slice(0, 29) + '…' : s);

/** `kind`, from the address, when it says how the page is sorted ("?sort=relevance", "&orderby=date") */
function inAddress(url: string): Kind | undefined {
  try {
    for (const [k, v] of new URL(url).searchParams) {
      if (!/sort|order(?:by)?$|^o$/i.test(k)) continue;
      if (/relevan|score|^best/i.test(v)) return 'relevance';
      if (/date|posted|newest|latest|recent|publish|created|^time/i.test(v) && !/asc|oldest/i.test(v)) return 'date';
    }
  } catch {
    // no address to read
  }
  return undefined;
}

function sorting(page: Page, ref: (a: Act) => number): string | undefined {
  const menus = (b: Block) => b.r === 'footer' || b.r === 'cookie';
  const acts = allActs(page).filter((r) => !menus(r.block) && !r.act.dis);
  const said = inAddress(page.url);
  /** the page says "Sort by" on this line or just before it */
  const announced = (i: number) => [0, 1, 2].some((d) => page.blocks[i - d] && !menus(page.blocks[i - d]) && SORT.test(blockText(page.blocks[i - d]).slice(0, 80)));

  // a list to choose from
  for (const { act, index } of acts) {
    const opts = (act.opts ?? []).map((l) => ({ l: l.replace(SORT, ''), kind: kindOf(l.replace(SORT, '')), raw: l })).filter((o) => o.kind);
    if (act.k !== 'select' || opts.length < 2 || !(SORT.test([act.l, ...(act.al ?? [])].join(' ')) || announced(index) || opts.some((o) => o.kind === 'relevance'))) continue;
    const now = act.val ? kindOf(act.val.replace(SORT, '')) : undefined;
    const by = opts.find((o) => o.kind === 'date');
    const is = now && `sorted by ${say(act.val!.replace(SORT, ''), now)}`;
    if (now === 'date' || !by) return is;
    return [is, `select(${ref(act)}, '${by.raw.replace(/'/g, "\\'")}') sorts by date`].filter(Boolean).join('; ');
  }

  // choices side by side: one line, or lines next to each other
  // ("Latest" in the site's menu is a part of the site)
  const near = acts.filter((r) => r.block.r !== 'nav' && r.block.r !== 'header' && (r.act.k === 'link' || r.act.k === 'button' || r.act.k === 'click' || r.act.k === 'radio' || r.act.k === 'check') && kindOf(r.act.l));
  for (const first of near) {
    const row = near.filter((r) => r.index >= first.index && r.index <= first.index + 3);
    const kinds = new Set(row.map((r) => kindOf(r.act.l)));
    // the chosen one is often plain text beside the others
    const text = page.blocks.slice(Math.max(0, first.index - 1), first.index + 2).flatMap((b) => (menus(b) || b.r === 'nav' || b.r === 'header' ? [] : b.i.filter((x): x is string => typeof x === 'string'))).flatMap((s) => s.replace(SORT, '|').split(/[|·•,]/)).find((s) => kindOf(s));
    if (text) kinds.add(kindOf(text));
    // ("Latest" in a menu is a section of the site: a sort has something to choose between, and says what it is or offers relevance)
    if (kinds.size < 2 || !(announced(first.index) || kinds.has('relevance'))) continue;
    const on = row.find((r) => chosen(r.act));
    const now = on ? { l: on.act.l, kind: kindOf(on.act.l)! } : text ? { l: text, kind: kindOf(text)! } : said ? { l: said, kind: said } : undefined;
    const by = row.find((r) => kindOf(r.act.l) === 'date');
    const is = now && `sorted by ${say(now.l, now.kind)}`;
    if (now?.kind === 'date' || !by) return is;
    return [is, `[${cut(by.act.l)}]${ref(by.act)} sorts by date`].filter(Boolean).join('; ');
  }

  // one button that says the choice made and opens the others
  const menu = acts.map((r) => ({ r, says: bare([r.act.l, r.act.val ?? ''].join(' ')) })).find(({ r, says }) => {
    if (r.act.k !== 'button' && r.act.k !== 'click' && r.act.k !== 'input') return false;
    const rest = says.replace(SORT, '').trim();
    return rest !== says ? !rest || !!kindOf(rest) : (!!r.act.pop || r.act.k === 'input') && !!kindOf(r.act.k === 'input' ? r.act.val ?? '' : says) && announced(r.index);
  });
  if (menu) {
    const rest = (menu.r.act.k === 'input' ? bare(menu.r.act.val ?? '') : menu.says).replace(SORT, '').trim();
    const kind = kindOf(rest) ?? said;
    return kind ? `sorted by ${say(rest || kind, kind)}${kind === 'date' ? '' : `; [${cut(menu.r.act.l)}]${ref(menu.r.act)} changes that`}` : `[${cut(menu.r.act.l)}]${ref(menu.r.act)} changes the order`;
  }

  // only the choice made is to be read, by itself on its line ("Posted" with an address that says the same)
  const line = page.blocks.find((b) => (b.r === 'main' || b.r === 'other') && b.k !== 'h' && b.i.every((x) => typeof x === 'string') && kindOf(blockText(b).replace(SORT, '')) && (RELEVANCE.test(bare(blockText(b).replace(SORT, ''))) || SORT.test(blockText(b)) || said === kindOf(blockText(b))));
  const kind = line && kindOf(blockText(line).replace(SORT, ''));
  return kind ? `sorted by ${say(blockText(line!).replace(SORT, ''), kind)}` : undefined;
}

/** "Last week · Last 30 days · Last year", to narrow the list by date. */
function period(page: Page, ref: (a: Act) => number): string | undefined {
  const all = allActs(page).filter((r) => r.block.r !== 'footer' && r.block.r !== 'cookie');
  const list = all.find((r) => r.act.k === 'select' && (r.act.opts ?? []).filter((o) => PERIOD.test(bare(o))).length >= 2)?.act;
  if (list) {
    if (list.val && PERIOD.test(bare(list.val))) return `only ${bare(list.val).toLowerCase()}`;
    return `select(${ref(list)}, '${list.opts!.find((o) => PERIOD.test(bare(o)))}') narrows by date`;
  }
  const row = all.filter((r) => r.act.k !== 'select' && r.act.k !== 'input' && PERIOD.test(bare(r.act.l)));
  const near: Resolved[] = row.filter((r) => Math.abs(r.index - row[0].index) <= 6);
  if (near.length < 2) return undefined;
  const on = near.find((r) => chosen(r.act));
  return on ? `only ${bare(on.act.l).toLowerCase()}` : `${near.slice(0, 3).map((r) => `[${cut(r.act.l)}]${ref(r.act)}`).join(' ')} narrow by date`;
}

/** The place the results are for, when a field of the page holds one ("Choose a location: Durham"). */
function place(page: Page, ref: (a: Act) => number): string | undefined {
  const at = allActs(page).find((r) => (r.act.k === 'input' || r.act.k === 'select') && r.block.r !== 'footer' && r.block.r !== 'cookie' && !!r.act.val && r.act.val.length <= 40 && [r.act.l, ...(r.act.al ?? [])].some((x) => PLACE.test(x)) && !/^(?:all|any|select|choose|worldwide|everywhere|--)/i.test(r.act.val) && r.act.val !== r.act.l)?.act;
  return at && `for ${at.val} ({${cut(at.l)}}${ref(at)})`;
}

/** What the page's own controls say of the order and the limits of its results; undefined when it has none. */
export function arranged(page: Page, ref: (a: Act) => number): string | undefined {
  const out = [sorting(page, ref), period(page, ref), place(page, ref)].filter(Boolean);
  return out.length ? out.join('; ') : undefined;
}
