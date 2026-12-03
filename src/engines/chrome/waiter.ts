// Code that runs INSIDE the page (the engine's isolated world), injected with toString() like inpage.ts:
// nothing here may reference anything outside `installWaiter`.
//
// `__awc` lets a waiting step (an expect that does not hold yet, an action whose control is not on the page
// yet) sleep until the page changes instead of for a fixed 200–250 ms:
//
//   __awc.mark()          remember "the page as last read" (called by every full read and every locate)
//   __awc.changed(o)      resolves at the first change since the mark (a DOM mutation, in the document, its open
//                         shadow roots or same-origin frames; or an input / focus / transition / image-load event),
//                         once it has been quiet for o.quietMs (at most o.capMs after the first change, never
//                         before o.minMs), or at o.maxMs with c=0. It marks again when it resolves. With o.text it
//                         also says whether that text can be on the page now (h): a cheap superset of the page text,
//                         so h=false means a full read cannot find it either.
//
// The MutationObserver is the one `__awh.quiet` already keeps (`__awq`, inpage.ts); this adds a counter of
// events a mutation observer does not see, and a set of waiters it wakes. No timers run while nobody waits.

export interface ChangedOpts {
  /** do not resolve before this many ms, even when the page changed (back-off on pages that never stop changing) */
  minMs: number;
  /** resolve (c=0 when nothing changed) after this many ms */
  maxMs: number;
  /** after a change, wait until the page has been quiet this long (a burst of mutations wakes once) ... */
  quietMs: number;
  /** ... but never longer than this after the first change (an animation never goes quiet) */
  capMs: number;
  /** also report whether this text can be on the page now */
  text?: string;
}

export interface ChangedResult {
  /** 1: the page changed since the last read; 0: nothing changed within maxMs */
  c: 0 | 1;
  /** ms spent waiting in the page */
  ms: number;
  /** with text: false when that text is certainly not on the page */
  h?: boolean;
}

export function installWaiter(win: any): void {
  if (win.__awc) return;
  const doc = win.document;
  const now = (): number => win.performance.now();
  const waiters = new Set<() => void>();
  const wake = (): void => {
    for (const f of Array.from(waiters)) f();
  };
  // shared with inpage.ts: its observer calls q.wake on every batch of mutations
  const q = (win.__awq ||= { last: now(), n: 0, seen: new win.WeakSet(), mo: null as any });
  q.ev = q.ev || 0;
  q.evAt = q.evAt || 0;
  q.wake = wake;
  if (!q.mo) {
    // installHelpers did not run (unit tests): keep an observer of our own
    q.mo = new win.MutationObserver((recs: any[]) => {
      q.last = now();
      q.n += recs.length;
      wake();
    });
    try {
      q.mo.observe(doc, { subtree: true, childList: true, attributes: true, characterData: true });
    } catch {}
  }
  // state a mutation observer does not see: a typed value, the focus, a finished transition, a loaded image
  const bump = (): void => {
    q.ev++;
    q.evAt = now();
    wake();
  };
  for (const t of ['input', 'change', 'focusin', 'focusout', 'transitionend', 'animationend', 'load', 'toggle']) {
    try {
      doc.addEventListener(t, bump, true);
    } catch {}
  }
  const tok = (): number => q.n + q.ev;

  // ── does `needle` occur anywhere on the page? A superset of what a full read can match: all text (hidden
  //    too), in open shadow roots and same-origin frames, plus field values, alt/aria-label/title/placeholder,
  //    the title and the address. Case and all whitespace are ignored on both sides.
  const squash = (s: any): string => String(s == null ? '' : s).toLowerCase().replace(/[\s­​-‍⁠﻿]+/g, '');
  const hasText = (needle: string): boolean => {
    const n = squash(needle);
    if (!n) return true;
    const loc = String(win.location && win.location.href);
    let dec = loc;
    try {
      dec = decodeURIComponent(loc);
    } catch {}
    if (squash(doc.title).includes(n) || squash(loc).includes(n) || squash(dec).includes(n)) return true;
    const ATTRS = ['alt', 'aria-label', 'title', 'placeholder', 'value', 'aria-valuetext', 'label'];
    const visit = (root: any, depth: number): boolean => {
      if (depth > 6) return false;
      const top = root.documentElement || root;
      if (squash(top && top.textContent).includes(n)) return true;
      let els: any;
      try {
        els = root.querySelectorAll('*');
      } catch {
        return false;
      }
      for (let i = 0; i < els.length && i < 30000; i++) {
        const e = els[i];
        if (e.shadowRoot && visit(e.shadowRoot, depth + 1)) return true;
        const tag = e.localName;
        if (tag === 'iframe' || tag === 'frame') {
          let d: any = null;
          try {
            d = e.contentDocument;
          } catch {}
          if (d && visit(d, depth + 1)) return true;
          continue;
        }
        if ((tag === 'input' || tag === 'textarea' || tag === 'select') && squash(e.value).includes(n)) return true;
        if (e.attributes && e.attributes.length) {
          for (const a of ATTRS) {
            const v = e.getAttribute(a);
            if (v && squash(v).includes(n)) return true;
          }
        }
      }
      return false;
    };
    try {
      return visit(doc, 0);
    } catch {
      return true; // when in doubt, let the caller read the page
    }
  };

  win.__awc = {
    mark(): number {
      q.mark = tok();
      return q.mark;
    },
    hasText,
    changed(o: ChangedOpts): Promise<ChangedResult> {
      // reach into shadow roots and frames that appeared since the last look
      try {
        if (win.__awh && win.__awh.watchDeep) win.__awh.watchDeep();
      } catch {}
      const t0 = now();
      // a new document (no mark in this world) or a change since the last read: changed already
      let first = q.mark === undefined || tok() !== q.mark ? t0 : 0;
      let lastChange = first ? Math.min(t0, Math.max(q.last || 0, q.evAt || 0)) : 0;
      return new win.Promise((resolve: (r: ChangedResult) => void) => {
        let timer: any = 0;
        let done = false;
        const finish = (c: 0 | 1): void => {
          if (done) return;
          done = true;
          waiters.delete(onWake);
          if (timer) win.clearTimeout(timer);
          q.mark = tok();
          const r: ChangedResult = { c, ms: Math.round(now() - t0) };
          if (typeof o.text === 'string') r.h = hasText(o.text);
          resolve(r);
        };
        const plan = (): void => {
          if (done) return;
          const t = now();
          if (t - t0 >= o.maxMs) return finish(first ? 1 : 0);
          let at = t0 + o.maxMs;
          if (first) at = Math.min(at, Math.max(t0 + o.minMs, Math.min(lastChange + o.quietMs, first + o.capMs)));
          if (t >= at) return finish(1);
          if (timer) win.clearTimeout(timer);
          timer = win.setTimeout(plan, Math.max(1, Math.ceil(at - t)));
        };
        const onWake = (): void => {
          const t = now();
          if (!first) first = t;
          lastChange = t;
          plan();
        };
        waiters.add(onWake);
        plan();
      });
    },
  };
}
