// Where a site's own search is, without its search box: the address a form on the page sends the words to, the one the
// site publishes for browsers (an OpenSearch description) or for search engines (schema.org SearchAction), and the one a
// typed search turned out to lead to. A template is an address with {q} where the words go.

import { blockText } from './blocks.ts';
import { searchTemplate } from './atlas/index.ts';
import { registrable } from './net/psl.ts';
import type { DocMeta } from './tree.ts';
import type { Page } from './types.ts';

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

/** Do the results speak of what was searched for? One of its words, or the start of a longer one, is on the page. */
export function speaksOf(page: Page, q: string): boolean {
  const words = q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const long = words.filter((w) => w.length > 3);
  const starts = (long.length ? long : words).map((w) => w.slice(0, 5));
  if (!starts.length) return true;
  const seen = (s: string) => starts.some((w) => s.toLowerCase().includes(w));
  // (a search box that holds the words again, and nothing else that does, is an empty results page or none at all)
  return page.blocks.some((b) => (b.r === 'main' || b.r === 'other') && !b.i.some((x) => typeof x !== 'string' && x.k === 'input') && seen(blockText(b)));
}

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
  const base = u.origin + u.pathname + u.search;
  const hit = [...new Set(spelled)].map((s) => base.toLowerCase().split(s.toLowerCase()).length === 2 && ([base.toLowerCase().indexOf(s.toLowerCase()), s.length] as const)).find(Boolean);
  if (!hit) return undefined;
  const t = base.slice(0, hit[0]) + '{q}' + base.slice(hit[0] + hit[1]);
  const [path, query = ''] = t.split('?');
  const plain = (s: string) => s === '{q}' || /^[a-z][a-z_-]{0,15}$|^\d{0,3}$/i.test(s);
  if (!new URLSearchParams(query).size && !path.includes('{q}')) return undefined;
  if (![...new URLSearchParams(query).values()].every(plain) || !path.split('/').slice(3).every((s) => s === '{q}' || !/\d{4}|[^\w.*{}-]/.test(s))) return undefined;
  return usable(t, url);
}
