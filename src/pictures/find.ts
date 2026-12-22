// The pictures of a page, as the page writes them: every <img> with all the addresses it names, every element with a
// background picture, og:image. One walk over two kinds of tree: `domHost` reads the HTML as parsed (plain HTTP),
// `pageHost` the live DOM (the script engines). What the addresses mean is decided in pick.ts.
//
// `walkPictures` and `pageHost` are injected into the page with toString(): nothing in them may reference anything
// outside their own body.

/** A picture as written, before any address is resolved or chosen. */
export interface RawPicture {
  k: 'img' | 'bg' | 'meta';
  /** the attributes that can say something about it: addresses, size, caption, class */
  a: Record<string, string>;
  /** srcset of each <source> of its <picture> */
  sets?: string[];
  /** CSS background-image */
  bg?: string;
  /** the link it sits in */
  href?: string;
  /** words beside it, when it has no caption of its own */
  near?: string;
  /** size it is shown at, in CSS pixels (live pages with a layout) */
  box?: [number, number];
  /** size of the file the browser loaded, and which file that was */
  nat?: [number, number];
  cur?: string;
  /** numbers the page view knows it, or what it sits in, by */
  ids?: number[];
  /** base URL, when it is not the page's (a frame) */
  base?: string;
}

export interface RawPictures {
  base: string;
  items: RawPicture[];
}

/** What the walk needs to know about a tree. */
export interface PictureHost {
  root: any;
  base: string;
  /** lower-case tag name; '' for anything that is not an element */
  tag(n: any): string;
  kids(n: any): any[];
  parent(n: any): any;
  attrs(n: any): Record<string, string>;
  text(n: any): string;
  bg(n: any): string;
  /** size, loaded file, numbers and base of the live element */
  live?(n: any): Partial<RawPicture>;
}

export function walkPictures(h: PictureHost): RawPictures {
  const items: RawPicture[] = [];
  const SKIP = /^(script|style|template|object|embed|video|audio|canvas|select|textarea|svg)$/;
  const squash = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 160);
  const keep = (at: Record<string, string>) => {
    const out: Record<string, string> = {};
    for (const k in at) {
      if (/^(src|srcset|alt|title|width|height|class|style|aria-label|loading|content)$/.test(k) || (/^data-/.test(k) && at[k].length < 4000 && /[/.]/.test(at[k]))) out[k] = at[k].length > 8000 && k !== 'srcset' ? at[k].slice(0, 200) : at[k];
    }
    return out;
  };
  /** the caption or card around a picture that says nothing about itself; only when the card holds no other picture */
  const beside = (n: any, link: any): string => {
    if (link) {
      const at = h.attrs(link);
      const t = squash(at['aria-label'] || at.title || h.text(link));
      if (t) return t;
    }
    for (let p = h.parent(n), i = 0; p && i < 5; p = h.parent(p), i++) {
      const t = h.tag(p);
      if (t === 'body' || t === 'main' || t === 'html') break;
      if (t === 'figure' || t === 'li' || t === 'article' || /(^|[\s_-])(card|item|tile|thumb)/i.test(h.attrs(p).class || '')) {
        let imgs = 0;
        const count = (x: any, d: number): void => {
          if (h.tag(x) === 'img') imgs++;
          if (imgs < 2 && d < 30) for (const c of h.kids(x)) count(c, d + 1);
        };
        count(p, 0);
        if (imgs > 1) return '';
        const s = squash(h.text(p));
        if (s) return s;
      }
    }
    return '';
  };
  const add = (n: any, r: RawPicture, link: any): void => {
    if (link) r.href = h.attrs(link).href;
    if (!r.a.alt && !r.a['aria-label'] && !r.a.title) {
      const t = beside(n, link);
      if (t) r.near = t;
    }
    if (h.live) Object.assign(r, h.live(n));
    items.push(r);
  };
  const visit = (n: any, link: any, sets: string[] | null, depth: number): void => {
    if (depth > 400 || items.length >= 3000) return;
    const t = h.tag(n);
    if (!t || SKIP.test(t)) return;
    const at = h.attrs(n);
    if (t === 'meta') {
      if (/^(og:image(:secure_url)?|twitter:image(:src)?)$/i.test(at.property || at.name || '') && at.content) items.push({ k: 'meta', a: { src: at.content } });
      return;
    }
    if (t === 'a' && at.href) link = n;
    if (t === 'picture') {
      sets = [];
      for (const c of h.kids(n)) if (h.tag(c) === 'source') {
        const s = h.attrs(c);
        if (s.srcset || s['data-srcset']) sets.push(s['data-srcset'] || s.srcset);
      }
    }
    if (t === 'img' || (t === 'input' && /^image$/i.test(at.type || ''))) {
      const r: RawPicture = { k: 'img', a: keep(at) };
      if (sets && sets.length) r.sets = sets;
      return add(n, r, link);
    }
    const bg = h.bg(n);
    const lazy = Object.keys(at).some((k) => /^data-.*(bg|background)/.test(k) && /[/.]/.test(at[k]));
    if (bg || lazy) {
      const r: RawPicture = { k: 'bg', a: keep(at) };
      if (bg) r.bg = bg.slice(0, 4000);
      add(n, r, link);
    }
    for (const c of h.kids(n)) visit(c, link, sets, depth + 1);
  };
  visit(h.root, null, null, 0);
  return { base: h.base, items };
}

/** The live DOM. `layout: false` where the engine has none (sizes and computed styles are made up there). */
export function pageHost(win: any, o: { layout: boolean }): PictureHost {
  const doc = win.document;
  const reg = win.__aw;
  const inlineBg = (el: any): string => /background(?:-image)?\s*:[^;]*(?:url|image-set)\([^;]*/i.exec(el.getAttribute('style') || '')?.[0] || '';
  const parent = (n: any): any => n.parentElement || (n.parentNode && n.parentNode.host) || null;
  return {
    root: doc.documentElement,
    base: String(doc.baseURI || win.location.href),
    tag: (n) => (n && n.nodeType === 1 ? String(n.localName).toLowerCase() : ''),
    kids: (n) => {
      if (n.localName === 'noscript') {
        // with scripts on, its markup is only text: the real picture of a lazy placeholder is often in there
        const s = String(n.textContent || '');
        if (!/<img/i.test(s) || s.length > 20000) return [];
        try {
          return [...new win.DOMParser().parseFromString(s, 'text/html').body.children];
        } catch {
          return [];
        }
      }
      let inner: any = n.shadowRoot;
      if (n.localName === 'iframe') {
        try {
          inner = n.contentDocument;
        } catch {}
      }
      return inner ? [...inner.children, ...n.children] : [...n.children];
    },
    parent,
    attrs: (n) => {
      const out: Record<string, string> = {};
      for (const a of n.attributes) out[a.name] = String(a.value);
      return out;
    },
    text: (n) => String((o.layout ? n.innerText : n.textContent) || '').slice(0, 400),
    bg: (n) => {
      if (!o.layout) return inlineBg(n);
      const w = n.ownerDocument.defaultView;
      const v = w ? String(w.getComputedStyle(n).backgroundImage || '') : inlineBg(n);
      return /url\(|image-set\(/.test(v) ? v : '';
    },
    live: (n) => {
      const r: Partial<RawPicture> = {};
      const ids: number[] = [];
      for (let p = n, i = 0; reg && p && i < 7; p = parent(p), i++) {
        const id = reg.ids.get(p);
        if (id) ids.push(id);
      }
      if (ids.length) r.ids = ids;
      if (n.ownerDocument !== doc && n.ownerDocument.baseURI) r.base = String(n.ownerDocument.baseURI);
      if (!o.layout) return r;
      const b = n.getBoundingClientRect();
      if (b.width > 0 && b.height > 0) r.box = [Math.round(b.width), Math.round(b.height)];
      if (n.naturalWidth > 0) {
        r.nat = [n.naturalWidth, n.naturalHeight];
        if (n.currentSrc) r.cur = String(n.currentSrc);
      }
      return r;
    },
  };
}

/** The expression a script engine evaluates for the pictures of its page. */
export const picturesExpr = (win: string, layout: boolean): string =>
  `(()=>{var __name=(f)=>f;return (${walkPictures.toString()})((${pageHost.toString()})(${win},${JSON.stringify({ layout })}))})()`;

/** An htmlparser2 document (parseDom). */
export function domHost(dom: any, url: string): PictureHost {
  let base = url;
  const seek = (n: any, d: number): boolean => {
    for (const c of n.children ?? []) {
      if (c.type !== 'tag') continue;
      if (c.name === 'base' && c.attribs.href) {
        try {
          base = new URL(c.attribs.href, url).href;
        } catch {}
        return true;
      }
      if (c.name !== 'body' && d < 3 && seek(c, d + 1)) return true;
    }
    return false;
  };
  seek(dom, 0);
  const text = (n: any, d = 0): string => {
    let s = '';
    for (const c of n.children ?? []) {
      if (s.length > 400 || d > 40) break;
      if (c.type === 'text') s += c.data;
      else if (c.type === 'tag' && c.name !== 'noscript') s += ' ' + text(c, d + 1) + ' ';
    }
    return s;
  };
  return {
    // a document or fragment stands in as an element, so the walk goes into it
    root: { type: 'tag', name: 'html', attribs: {}, children: dom.children ?? [] },
    base,
    tag: (n) => (n?.type === 'tag' ? n.name : ''),
    kids: (n) => n.children ?? [],
    parent: (n) => n.parent,
    attrs: (n) => n.attribs ?? {},
    text: (n) => text(n),
    bg: (n) => /background(?:-image)?\s*:[^;]*(?:url|image-set)\([^;]*(?:;base64,[^;]*)?/i.exec(n.attribs?.style ?? '')?.[0] ?? '',
  };
}
