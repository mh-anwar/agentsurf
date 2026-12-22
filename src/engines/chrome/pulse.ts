// Did a click (or Enter) set anything off at all? For an agent's runs: a control that is dead until something else is
// done, or a form the browser itself refuses to send, looks like success unless somebody says so.
//
// "Nothing" is claimed only when every sign is absent: no request, navigation, popup, dialog or download (the driver's
// counters), no DOM mutation, and in the page no scroll, no focus moved elsewhere, no field changed, no media, no
// stored value. A page with a canvas or a player can answer in pixels alone, so nothing is claimed there.

import type { LazyMark, PageDriver } from './page.ts';

/** Runs in the page, before the action. The listeners go again in `endPulse`. */
function startPulse(win: any): void {
  const doc = win.document;
  const store = (): string => {
    let s = String(doc.cookie || '').length + ':';
    try {
      for (const st of [win.localStorage, win.sessionStorage]) for (let i = 0; i < st.length && i < 200; i++) s += st.key(i) + '=' + String(st.getItem(st.key(i))).slice(0, 200) + ';';
    } catch {}
    return s;
  };
  const p: any = { signs: 0, bad: [], focus: doc.activeElement, store, before: store(), off: [] };
  const on = (type: string, f: (e: any) => void) => {
    win.addEventListener(type, f, true);
    p.off.push(() => win.removeEventListener(type, f, true));
  };
  for (const t of ['scroll', 'input', 'play', 'pause', 'copy', 'cut', 'toggle', 'fullscreenchange', 'beforeprint']) on(t, () => p.signs++);
  // a field that was typed into reports its change when the click takes the focus off it: that is no effect of the click
  on('change', (e) => e.target !== p.focus && p.signs++);
  on('click', (e) => (p.path = e.composedPath()));
  on('invalid', (e) => {
    const el = e.target;
    if (p.bad.length >= 4 || !el || !el.validationMessage) return;
    // the label's own words: a select inside it would add its options
    const words = el.labels && el.labels[0] ? [...el.labels[0].childNodes].filter((n: any) => n !== el && !(n.contains && n.contains(el))).map((n: any) => n.textContent).join(' ').trim() : '';
    const lab = words || el.getAttribute('aria-label') || el.placeholder || el.name || el.type || '';
    p.bad.push([String(lab).replace(/\s+/g, ' ').trim().slice(0, 60), String(el.validationMessage).slice(0, 100)]);
  });
  win.__awp = p;
}

/** Runs in the page, once the action has settled: what the browser refused, and whether the page stayed still. */
function endPulse(win: any): { still: boolean; bad: [string, string][] } | null {
  const doc = win.document;
  const p = win.__awp;
  if (!p) return null;
  delete win.__awp;
  for (const f of p.off) f();
  const now = doc.activeElement;
  // pressing a control focuses it, or takes the focus off a field: neither is an effect
  const moved = now && now !== p.focus && now !== doc.body && now !== doc.documentElement && !(p.path && p.path.includes(now));
  const pixels = !!doc.querySelector('canvas,video,audio');
  return { still: !p.signs && !moved && !pixels && p.store() === p.before, bad: p.bad };
}

interface Begun {
  mark: LazyMark;
  events: number;
}
const begun = new WeakMap<PageDriver, Begun>();

/** Call right before the action's events are sent (after scrolling to the control, which is no effect of the action). */
export async function beginPulse(d: PageDriver, events: number): Promise<void> {
  const mark = d.mark();
  await d.run(`(${startPulse.toString()})(self)`, { timeoutMs: 2000 }).catch(() => {});
  await d.markDom(mark);
  begun.set(d, { mark, events });
}

/** After the settle. `idle`: the action set nothing off. `refused`: the fields the browser would not send the form with. */
export async function readPulse(d: PageDriver, events: number): Promise<{ idle?: boolean; refused?: string }> {
  const b = begun.get(d);
  begun.delete(d);
  if (!b || d.navSince(b.mark)) return {};
  const { quiet } = await d.quietSince(b.mark);
  const r = await d.run<ReturnType<typeof endPulse>>(`(${endPulse.toString()})(self)`, { timeoutMs: 2000 }).catch(() => null);
  if (!r) return {};
  if (r.bad.length && d.counters.requests === b.mark.req) return { refused: r.bad.map(([l, m]) => `{${l}} "${m}"`).join(', ') };
  return quiet && r.still && events === b.events ? { idle: true } : {};
}
