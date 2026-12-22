// From a picture as written to the one address worth having: the largest file its markup names (srcset, <picture>
// sources, lazy-load attributes, a link to the full-size file, a CSS background), and whether it is a picture at all
// or an icon, a sprite or a tracking pixel.

import { squash } from '../tree.ts';
import type { RawPicture, RawPictures } from './find.ts';

export interface Picture {
  /** the largest file, absolute */
  url: string;
  /** the next best one, if that turns out not to be a picture */
  spare?: string;
  cap: string;
  /** pixels of the file, as far as the markup says */
  w?: number;
  h?: number;
  /** CSS pixels it is shown at */
  shown?: [number, number];
  /** the page its link opens */
  href?: string;
  /** numbers the page view may know it by (itself, then what it sits in) */
  ids?: number[];
  /** why it is left out of the list */
  small?: boolean;
}

export interface Picked {
  pictures: Picture[];
  /** pictures written into the page itself (data:, blob:): nothing to fetch */
  inline: number;
  /** pictures whose address the page has not filled in yet */
  waiting: number;
}

interface Candidate {
  url: string;
  w?: number;
  h?: number;
  x?: number;
  /** how likely it is the full size when no width is given */
  rank: number;
}

const LINK = 5, FULL = 4, SET = 3, LAZY = 2, SRC = 1;

const IMAGE_FILE = /\.(?:jpe?g|png|gif|webp|avif|bmp|tiff?|jfif)$/i;
const PLACEHOLDER = /\/placeholders?\/|(?:^|[/_.-])(?:(?:spacer|placeholder|lazy-?load|1x1)(?:[_.-][\w-]*)?\.(?:gif|png|svg|jpe?g|webp)|(?:blank|pixel|transparent|clear|empty|loading|loader|gr[ae]y)(?:[_-]?\d[\dx]*)?\.(?:gif|png|svg))$/i;
const TRACKER = /^https?:\/\/(?:[^/]*\.)?(?:doubleclick\.net|google-analytics\.com|googletagmanager\.com|scorecardresearch\.com|bat\.bing\.com|pixel\.wp\.com|stats\.wp\.com|mc\.yandex\.ru|counter\.yadro\.ru|top-fwz1\.mail\.ru|facebook\.com\/tr|analytics\.[^/]+|px\.ads\.linkedin\.com|vk\.com\/rtrg)(?:[/?]|$)/i;
const ICON = /(?:^|[^a-z])(?:icons?|ico|sprites?|favicon|emoji|badge|logo)(?:$|[^a-z])/i;

/** The addresses and widths of a srcset. An address may hold commas itself, so it ends at a space. */
export function parseSrcset(s: string): { url: string; w?: number; x?: number }[] {
  const out: { url: string; w?: number; x?: number }[] = [];
  let i = 0;
  while (i < s.length && out.length < 60) {
    while (i < s.length && /[\s,]/.test(s[i])) i++;
    let j = i;
    while (j < s.length && !/\s/.test(s[j])) j++;
    let url = s.slice(i, j);
    if (!url) break;
    i = j;
    let d = '';
    if (/,$/.test(url)) url = url.replace(/,+$/, '');
    else {
      while (j < s.length && s[j] !== ',') j++;
      d = s.slice(i, j).trim();
      i = j + 1;
    }
    const w = /(?:^|\s)(\d+)w\b/.exec(d);
    const x = /(?:^|\s)([\d.]+)x\b/.exec(d);
    out.push({ url, ...(w ? { w: Number(w[1]) } : {}), ...(x ? { x: Number(x[1]) } : {}) });
  }
  return out;
}

/** A size written into the address: 1280x960, ?w=1200, /max_1400/, 330px-Name.jpg */
export function sizeInUrl(url: string): { w?: number; h?: number } {
  let s = url;
  try {
    const u = new URL(url);
    const q = u.searchParams;
    // VK lists every size it has under as= and names this one in cs= / size=
    const own = q.get('cs') ?? q.get('size');
    s = own && /^\d{2,4}x\d{1,4}$/.test(own) ? own : u.pathname + (q.has('as') ? '' : u.search);
  } catch {}
  const both = [...s.matchAll(/(?<![\da-z])(\d{2,4})x(\d{1,4})(?!\d)/gi)].pop();
  if (both) return Number(both[2]) >= 10 ? { w: Number(both[1]), h: Number(both[2]) } : { w: Number(both[1]) };
  const w = /[?&](?:w|width|imwidth)=(\d{2,4})(?!\d)/i.exec(s) ?? /(?:^|[/_,])(?:max|w|width)[_=-](\d{2,4})(?!\d)/i.exec(s) ?? /(?:^|[/_-])(\d{2,4})px-/i.exec(s);
  return w ? { w: Number(w[1]) } : {};
}

/**
 * VK's addresses list the sizes the file is kept in (as=32x18,…,2560x1440) and name the one wanted (cs=240x0); its
 * pages only ask for small ones. The largest of the list, asked for the same way.
 */
export function largestListed(url: string): { url: string; w: number; h: number } | undefined {
  const m = /[?&]as=([\dx,]+)(?=&|$)/.exec(url);
  if (!m || !/[?&]cs=\d+x\d+/.test(url)) return undefined;
  const [w, h] = m[1].split(',').map((s) => s.split('x').map(Number)).sort((a, b) => b[0] - a[0])[0];
  return w && h ? { url: url.replace(/([?&]cs=)\d+x\d+/, `$1${w}x0`), w, h } : undefined;
}

const cssUrls = (v: string): string[] => [...v.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/gi)].map((m) => m[1] ?? m[2] ?? m[3] ?? '');
const px = (v: string | undefined): number | undefined => (/^\s*\d+(?:\.\d+)?(?:px)?\s*$/.test(v ?? '') ? Math.round(parseFloat(v!)) || undefined : undefined);

/** Does this link open a picture file itself (a gallery's full size), not a page about one (/wiki/File:x.jpg, /blob/x.png)? */
export function isImageLink(url: string): boolean {
  try {
    const p = new URL(url).pathname;
    return IMAGE_FILE.test(p) && !/\/(?:wiki|blob|tree|commit)\/|\/[^/]*:[^/]*$/.test(p);
  } catch {
    return false;
  }
}

/** Largest first. A width beats a guess, unless the guess is a better kind of address (a link to the full size). */
function best(list: Candidate[]): Candidate[] {
  const known = list.filter((c) => c.w).sort((a, b) => b.w! - a.w! || (b.h ?? 0) - (a.h ?? 0) || b.rank - a.rank);
  const rest = list.filter((c) => !c.w).sort((a, b) => b.rank - a.rank || (b.x ?? 0) - (a.x ?? 0));
  const out: Candidate[] = [];
  while (known.length || rest.length) out.push(known.length && (!rest.length || known[0].rank >= rest[0].rank) ? known.shift()! : rest.shift()!);
  return out;
}

export function pickPictures(raw: RawPictures, pageUrl: string): Picked {
  const byUrl = new Map<string, Picture>();
  let inline = 0;
  let waiting = 0;
  for (const r of raw.items) {
    const base = r.base ?? raw.base ?? pageUrl;
    const cands: Candidate[] = [];
    let data = false;
    const add = (v: string | undefined, rank: number, o: { w?: number; x?: number } = {}) => {
      const s = v?.trim();
      if (!s) return;
      if (/^(?:data|blob):/i.test(s)) {
        data = true;
        return;
      }
      let u: URL;
      try {
        u = new URL(s, base);
      } catch {
        return;
      }
      if (!/^https?:$/.test(u.protocol)) return;
      u.hash = '';
      if (u.href === pageUrl.split('#')[0] || PLACEHOLDER.test(u.pathname)) return;
      const more = largestListed(u.href);
      if (more && more.url !== u.href && !cands.some((c) => c.url === more.url)) cands.push({ ...more, rank });
      const had = cands.find((c) => c.url === u.href);
      const hint = o.w ? { w: o.w } : sizeInUrl(u.href);
      if (had) {
        had.rank = Math.max(had.rank, rank);
        had.w = o.w ?? had.w;
      } else cands.push({ url: u.href, rank, ...hint, x: o.x });
    };
    const attrW = r.k === 'img' ? px(r.a.width) : undefined;
    const attrH = r.k === 'img' ? px(r.a.height) : undefined;
    const addSet = (s: string) => {
      for (const c of parseSrcset(s)) add(c.url, SET, c);
      // densities say how large a file is only next to the width it is shown at, and less surely than its address does
      if (attrW) for (const c of cands) if (!c.w && c.x) c.w = Math.round(c.x * attrW);
    };
    if (r.k === 'bg') for (const u of cssUrls(r.bg ?? '')) add(u, SRC);
    add(r.a.src, SRC);
    if (r.a.srcset) addSet(r.a.srcset);
    for (const [k, v] of Object.entries(r.a)) {
      if (!k.startsWith('data-')) continue;
      if (/srcset/.test(k)) addSet(v);
      // data-src, data-original, data-large_image, data-zoom …: an address of a picture, not of a page (data-href)
      else if (!/^\s*[[{]/.test(v) && !/\s/.test(v.trim()) && (IMAGE_FILE.test(v.split(/[?#]/)[0]) || (/src|image|img|photo|original|background|(?:^|-)bg/.test(k) && /^(?:https?:)?\/|\.\w{2,5}(?:$|\?)/.test(v)))) add(v, /full|orig|large|zoom|big|hi-?res|max|raw/.test(k) ? FULL : LAZY);
      else if (/url\(/.test(v)) for (const u of cssUrls(v)) add(u, LAZY);
    }
    for (const s of r.sets ?? []) addSet(s);
    let href: string | undefined;
    if (r.href) {
      try {
        const u = new URL(r.href, base);
        if (/^https?:$/.test(u.protocol)) href = u.href;
      } catch {}
      if (href && isImageLink(href)) {
        if (cands.length) add(href, LINK);
        href = undefined;
      }
    }
    if (!cands.length) {
      if (data && !PLACEHOLDER.test(r.a.src ?? '') && (r.a.src ?? '').length > 2000) inline++;
      else if (r.k === 'img' && (data || r.a.loading === 'lazy') && (r.box ? r.box[0] > 64 : false)) waiting++;
      continue;
    }
    const [top, next] = best(cands);
    // the blank picture agentsurf answers image requests with is 24x24 (engines/chrome/blank.ts): not this file's size,
    // and a box that took its size from it says nothing either. With a srcset the browser divides by the density it
    // picked, so the size it reports is no file's, only the blank's square shape is left
    const dense = !!(r.a.srcset || r.sets);
    const blank = !!r.nat && r.nat[0] === r.nat[1] && (dense || r.nat[0] === 24);
    let shown: [number, number] | undefined = r.box;
    if (blank && shown && shown[0] === shown[1] && !(attrW && attrH && attrW === attrH)) shown = undefined;
    // a file that did not load leaves a box the size of its alt text
    if (r.k === 'img' && !r.nat && shown && ((attrW && attrH) || Math.min(...shown) <= 64)) shown = undefined;
    if (!shown && attrW && attrH) shown = [attrW, attrH];
    const p: Picture = { url: top.url, cap: squash((r.a.alt || r.a['aria-label'] || r.a.title || r.near || '').replace(/<\/?[a-z][^<>]{0,80}>/gi, ' ')).slice(0, 100) };
    if (r.k === 'meta') p.cap = 'og:image';
    if (next) p.spare = next.url;
    if (top.w) {
      p.w = top.w;
      p.h = top.h ?? (attrW && attrH && attrW > 3 ? Math.round((top.w * attrH) / attrW) : undefined);
    }
    if (r.nat && !blank && !dense && r.cur === top.url) [p.w, p.h] = r.nat;
    if (shown) p.shown = shown;
    if (href) p.href = href;
    if (r.ids) p.ids = r.ids;
    p.small = isSmall(p, r, top.rank, shown ?? (attrW || attrH ? [attrW ?? attrH!, attrH ?? attrW!] : undefined));
    const had = byUrl.get(p.url);
    if (!had) byUrl.set(p.url, p);
    else {
      if (had.cap === 'og:image' || !had.cap) had.cap = p.cap || had.cap;
      had.href ??= p.href;
      had.ids ??= p.ids;
      had.shown ??= p.shown;
      had.w ??= p.w;
      had.h ??= p.h;
      had.small &&= p.small;
    }
  }
  return { pictures: [...byUrl.values()], inline, waiting };
}

/** Icons, sprites, trackers. A thumbnail that leads to a much larger file is a picture however small it is shown. */
function isSmall(p: Picture, r: RawPicture, rank: number, size: [number, number] | undefined): boolean {
  if (TRACKER.test(p.url)) return true;
  if (size && (size[0] <= 3 || size[1] <= 3)) return true;
  if (rank >= FULL || (p.w !== undefined && p.w > 200)) return false;
  const s = size ?? (p.w ? [p.w, p.h ?? p.w] : undefined);
  if (s && s[0] <= 64 && s[1] <= 64) return true;
  const path = p.url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
  const iconic = /\.(?:ico|svg)$/i.test(path) || ICON.test(path) || ICON.test(r.a.class ?? '');
  return iconic && (!s || (s[0] <= 128 && s[1] <= 128) || /sprite/i.test(path));
}
