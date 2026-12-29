// Pictures in a browser that does not download them. Text work never needs them, so requests for pictures are answered
// with a 24x24 blank one (chrome/blank.ts) or refused. This file decides when a page gets its real pictures after all:
//   - from the start on this machine and private addresses, and in a program that takes a picture or checks layout;
//   - otherwise right before a screenshot: the blocked ones the picture will show are fetched then (loadPictures).

import dns from 'node:dns';
import { addressClass, internalHostReason, numericHost } from '../guard/ssrf.ts';

/** how long a screenshot waits for the pictures it shows */
export const PICTURES_MS = 5000;

/** Code that reads a picture itself: its size, or its pixels. The real ones are loaded before it runs. */
export const PICTURE_JS = /natural(?:Width|Height)|drawImage|createImageBitmap|createPattern|texImage2D|toDataURL|toBlob|getImageData/;
/** Explicit font APIs require a browser with real text metrics, including for a nonvisual page read. */
export const FONT_JS = /\bdocument\s*\.\s*fonts\b|\b(?:FontFace|measureText)\b/;
/** Code that measures elements: told about pictures that take the size of the blank one */
export const MEASURE_JS = /getBoundingClientRect|getClientRects|(?:offset|client|scroll)(?:Width|Height|Top|Left)\b|getComputedStyle|\.(?:width|height)\b/;

const local = new Map<string, Promise<boolean>>();

/** Is this page on this machine or a private address? Known names and addresses at once, any other name by looking it up. */
export function localHost(host: string, lookup = true): boolean | Promise<boolean> {
  if (!host) return false;
  if (internalHostReason(host)) return true;
  const ip = numericHost(host);
  if (ip) return addressClass(ip) !== null;
  if (!lookup) return false;
  let known = local.get(host);
  if (!known) {
    known = dns.promises.lookup(host, { all: true }).then((all) => all.length > 0 && all.every((a) => addressClass(a.address) !== null), () => false);
    if (local.size > 500) local.clear();
    local.set(host, known);
  }
  return known;
}

export interface PicturesWanted {
  /** addresses that were answered with the blank picture (or refused) since the page opened */
  blank: string[];
  /** addresses whose real answer was an error */
  failed: string[];
  /** the part of the page the picture shows, in page coordinates; none: all of it */
  box?: { x: number; y: number; w: number; h: number };
  /** backgrounds too: they are put on the page until restorePictures(), each address marked with this (markPicture) */
  css?: string;
  ms: number;
  /** at most this many blocked pictures are fetched */
  max?: number;
}

export interface PicturesReport {
  fonts?: 'loading' | 'failed';
  /** addresses of pictures in the box that could not be shown */
  missing: string[];
  /** a canvas is in the box, and pictures were blocked when it was drawn */
  canvas: boolean;
  /** the marked addresses of backgrounds put on the page for the picture: they load on their own, the caller waits for them */
  styled: string[];
}

/**
 * The browser keeps one style image per address and document, so a background answered with the blank picture stays blank
 * under its own address. It is asked for as `…?aw-pic=N` instead; the driver sends the request to the real address.
 */
const MARK = /[?&]aw-pic=\d+(?=#|$)/;
export const unmarkPicture = (url: string): string => (url.includes('aw-pic=') ? url.replace(MARK, '') : url);

/** Runs inside the browser. Flush style changes before taking the current FontFaceSet promise. */
export async function waitForFonts(win: any, ms: number): Promise<PicturesReport['fonts']> {
  const doc = win.document;
  if (!doc.fonts) return;
  void doc.documentElement?.offsetHeight;
  if (doc.fonts.status === 'loading' && ms > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([doc.fonts.ready, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]);
    } finally {
      clearTimeout(timer);
    }
  }
  if (doc.fonts.status === 'loading') return 'loading';
  for (const face of doc.fonts) if (face.status === 'error') return 'failed';
}

export function fontNote(state: PicturesReport['fonts'], skipped: boolean): string | undefined {
  if (skipped) return FONT_NOTE;
  if (state === 'loading') return 'web fonts are still loading. Text may shift. Try the visual check again';
  if (state === 'failed') return 'a web font failed to load. Text may use a fallback font';
}

export function picturesExprForCapture(want: PicturesWanted): string {
  return `(${loadPictures.toString()})(self,${JSON.stringify(want)},(${waitForFonts.toString()}))`;
}

/**
 * Runs INSIDE the page, in each frame that asks for it. Self-contained: sent as text.
 * An <img> asks for its picture again when its own src is set to what it already is; the page sees nothing else change.
 * A stylesheet keeps the blank answer for good, so an element with a blocked background gets it from a temporary sheet
 * under a marked address.
 */
export async function loadPictures(win: any, o: PicturesWanted, fonts: typeof waitForFonts): Promise<PicturesReport> {
  const doc = win.document;
  const end = Date.now() + o.ms;
  const bare = (u: string): string => String(u || '').split('#')[0];
  const blank = new Set(o.blank.map(bare));
  const failed = new Set(o.failed.map(bare));
  // what this function already asked for again, for as long as the document lives (a 24x24 icon looks like the blank one)
  const done: WeakMap<any, string> = (win.__awPics = win.__awPics || new WeakMap());
  const roots: any[] = [];
  const addRoot = (r: any, depth: number): void => {
    roots.push(r);
    if (depth > 8 || roots.length > 2000) return;
    for (const el of r.querySelectorAll('*')) {
      if (el.shadowRoot) addRoot(el.shadowRoot, depth + 1);
    }
  };
  addRoot(doc, 0);
  const every = (sel: string): any[] => {
    const out: any[] = [];
    for (const r of roots) for (const el of r.querySelectorAll(sel)) out.push(el);
    return out;
  };
  const near = (el: any, slack: number): boolean => {
    if (!o.box) return true;
    const r = el.getBoundingClientRect();
    const x = r.left + win.scrollX;
    const y = r.top + win.scrollY;
    const b = o.box;
    return x <= b.x + b.w + slack && x + r.width >= b.x - slack && y <= b.y + b.h + slack && y + r.height >= b.y - slack;
  };
  const shown = (el: any): boolean => {
    try {
      return !el.checkVisibility || el.checkVisibility({ visibilityProperty: true });
    } catch {
      return true;
    }
  };
  const kind = (el: any): string => String(el.localName);
  const urlOf = (el: any): string => {
    try {
      if (kind(el) === 'image') return new URL(el.href.baseVal, el.baseURI).href;
      if (kind(el) === 'video') return el.poster || '';
      return el.currentSrc || el.src || '';
    } catch {
      return '';
    }
  };
  const left = (): number => Math.max(0, end - Date.now());
  const within = (p: Promise<any>): Promise<any> => Promise.race([p, new Promise((r) => setTimeout(r, left()))]);

  // A font swap can move images into or out of the screenshot. Share the existing deadline.
  await fonts(win, left());

  // ── <img>, <input type=image>, <image> in an SVG, a video's poster ──
  const sel = 'img,input[type=image],image,video[poster]';
  const isBlank = (el: any): boolean => {
    const u = bare(urlOf(el));
    if (!blank.has(u) || done.get(el) === u) return false;
    if (kind(el) !== 'img') return true;
    return !el.naturalWidth || (el.naturalWidth === 24 && el.naturalHeight === 24);
  };
  const lazy: any[] = [];
  const askAgain = (el: any): Promise<any> => {
    done.set(el, bare(urlOf(el)));
    const k = kind(el);
    const attr = k === 'video' ? 'poster' : k === 'image' ? (el.hasAttribute('href') ? 'href' : 'xlink:href') : el.hasAttribute('src') ? 'src' : 'srcset';
    const came = new Promise((r) => {
      if (k === 'video') return r(0); // (a poster says nothing when it is there)
      el.addEventListener('load', r, { once: true });
      el.addEventListener('error', r, { once: true });
    });
    if (attr === 'srcset' && !el.hasAttribute('srcset')) {
      // only the <source>s of a <picture> name a file: any change of `sizes` makes the choice again
      el.setAttribute('sizes', '100vw');
      el.removeAttribute('sizes');
    } else if (attr === 'xlink:href') el.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', el.getAttribute('xlink:href'));
    else {
      const v = el.getAttribute(attr);
      // WebKit does not try an address again that failed (a refused picture, not a blank one) until it has changed
      if (k === 'img' && el.complete && !el.naturalWidth) el.removeAttribute(attr);
      el.setAttribute(attr, v);
    }
    return came;
  };
  let asked = 0;
  const max = o.max || 400;
  // a picture that arrives moves the ones below it: look again until nothing new comes into the box
  for (let round = 0; round < 5 && left() > 0; round++) {
    const waits: Promise<any>[] = [];
    for (const el of every(sel)) {
      const again = isBlank(el);
      const late = !again && kind(el) === 'img' && !el.complete && !!urlOf(el);
      if ((!again && !late) || !shown(el) || !near(el, 0)) continue;
      if (el.loading === 'lazy' && el.getAttribute('loading')) {
        lazy.push([el, el.getAttribute('loading')]);
        el.setAttribute('loading', 'eager');
      }
      if (again) {
        if (asked++ >= max) break;
        waits.push(askAgain(el));
      } else if (done.get(el) !== 'late') {
        done.set(el, 'late');
        waits.push(
          new Promise((r) => {
            el.addEventListener('load', r, { once: true });
            el.addEventListener('error', r, { once: true });
            if (el.complete) r(0);
          }),
        );
      }
    }
    if (!waits.length) break;
    await within(Promise.all(waits));
  }

  const missing = new Set<string>();
  const imgs = every(sel).filter((el) => near(el, 0) && shown(el));
  await within(Promise.all(imgs.map((el) => (kind(el) === 'img' && el.complete && el.naturalWidth && el.decode ? el.decode().catch(() => 0) : 0))));
  for (const el of imgs) {
    const u = urlOf(el);
    if (!u) continue;
    let broken = kind(el) === 'img' && (!el.complete || !el.naturalWidth);
    // (an SVG without a size of its own may say 0 and be fine)
    if (broken && el.complete && el.decode) broken = await Promise.race([el.decode().then(() => false, () => true), new Promise<boolean>((r) => setTimeout(() => r(true), 300))]);
    const r = el.getBoundingClientRect();
    // a counting pixel is nobody's picture
    if (/^[0-2]$/.test(el.getAttribute('width') || '') || /^[0-2]$/.test(el.getAttribute('height') || '') || (el.naturalWidth === 1 && el.naturalHeight === 1) || (r.width > 0 && r.width <= 2)) continue;
    if (kind(el) === 'img' ? broken || isBlank(el) : failed.has(bare(u)) || isBlank(el)) missing.add(u);
  }
  for (const [el, was] of lazy) if (el.getAttribute('loading') === 'eager') el.setAttribute('loading', was);

  // ── backgrounds, masks, borders, list markers, pictures as content ──
  const styled = new Set<string>();
  if (o.css && (blank.size || failed.size)) {
    const props = ['background-image', 'mask-image', 'border-image-source', 'list-style-image', 'content'];
    const rules: string[] = [];
    const marks: any[] = [];
    let seen = 0;
    for (const el of every('*')) {
      if (seen++ > 20000) break;
      if (!near(el, 0) || !shown(el)) continue;
      const id = String(marks.length + 1);
      let mine = false;
      for (const part of ['', '::before', '::after']) {
        const cs = win.getComputedStyle(el, part || null);
        if (part && (cs.content === 'none' || cs.content === 'normal')) continue;
        for (const prop of props) {
          const v = cs.getPropertyValue(prop);
          if (!v || v.indexOf('url(') < 0) continue;
          let changed = false;
          const now = v.replace(/url\("((?:[^"\\]|\\.)*)"\)/g, (all: string, raw: string) => {
            const url = raw.replace(/\\(.)/g, '$1');
            const at = bare(url);
            if (failed.has(at)) missing.add(url);
            if (!blank.has(at)) return all;
            changed = true;
            const marked = at + (at.indexOf('?') < 0 ? '?' : '&') + o.css;
            styled.add(marked);
            return `url(${JSON.stringify(marked + url.slice(at.length))})`;
          });
          if (!changed) continue;
          mine = true;
          rules.push(`[data-aw-pic="${id}"]${part}{${prop}:${now} !important;transition:none !important}`);
        }
      }
      if (mine) marks.push([el, id]);
    }
    if (rules.length) {
      const sheet = new win.CSSStyleSheet();
      sheet.replaceSync(rules.join('\n'));
      for (const [el, id] of marks) el.setAttribute('data-aw-pic', id);
      for (const r of roots) r.adoptedStyleSheets = [...r.adoptedStyleSheets, sheet];
      win.__awPicsOff = () => {
        for (const r of roots) r.adoptedStyleSheets = [...r.adoptedStyleSheets].filter((s: any) => s !== sheet);
        for (const [el] of marks) el.removeAttribute('data-aw-pic');
        win.__awPicsOff = undefined;
      };
    }
  }
  const canvas = blank.size > 0 && every('canvas').some((el) => el.width * el.height >= 1024 && near(el, 0) && shown(el));
  if (styled.size || asked) await within(new Promise((r) => win.requestAnimationFrame(() => win.requestAnimationFrame(r))));
  // An image load handler or a container query may just have changed the active face.
  return { missing: [...missing], canvas, styled: [...styled], fonts: await fonts(win, left()) };
}

/** How many shown pictures take their size from the blank one. Runs in the page. */
export function blankSized(win: any, blank: string[]): number {
  const set = new Set(blank);
  let n = 0;
  for (const el of win.document.querySelectorAll('img')) {
    if (el.naturalWidth !== 24 || el.naturalHeight !== 24 || !set.has(String(el.currentSrc).split('#')[0])) continue;
    const r = el.getBoundingClientRect();
    if (Math.round(r.width) === 24 || Math.round(r.height) === 24) n++;
  }
  return n;
}

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function missingNote(missing: string[]): string {
  const names = missing.slice(0, 2).map((u) => {
    if (/^data:/i.test(u)) return 'a data: URL';
    const name = u.replace(/[?#].*$/, '').split('/').pop() || u;
    return name.length > 60 ? name.slice(0, 59) + '…' : name;
  });
  return `${many(missing.length, 'picture')} ${missing.length === 1 ? 'is' : 'are'} missing from this screenshot (${names.join(', ')}${missing.length > names.length ? ', …' : ''})`;
}

export const FONT_NOTE = 'web fonts were skipped when reading this page, so text may look different. Run reload(); shot() in one call to load them';
export const CANVAS_NOTE = 'pictures were blocked when this page drew its canvas, so the canvas may lack them: reload(); shot() in one call draws it with them';
