// perf() and the budgets of expect(): how the page that is open performed, in a few lines.
//
//   perf()                                         TTFB, FCP, LCP, CLS, blocking time, slowest interaction, requests, KB
//   expect(lcp=2500, cls=0.1, tbt=200, kb=500)     "at most": a failure says the value, the budget and the culprit
//
// Everything is read after the fact from what Chrome keeps for the document (buffered PerformanceObserver entries) and
// from the engine's own request log, so nothing has to be set up before open(). What could not be measured is said to
// be so, never shown as 0, and fails a budget. The main document only: frames have timelines of their own.

import { describeThrottle, isOffline, slowFactor } from './conditions.ts';
import { BUDGET_KEYS } from './checks/keys.ts';
import type { Arg, Step } from './dsl.ts';
import type { RunCtx } from './runtime.ts';
import { AwError } from './types.ts';

export type Budget = (typeof BUDGET_KEYS)[number];

/** What readVitals finds in the page. Times are milliseconds since the navigation started; absent = not measured. */
export interface Vitals {
  ttfb?: number;
  fcp?: number;
  lcp?: { ms: number; el: string };
  cls?: { value: number; worst: number; el: string };
  /** blocking time after the first paint: the part over 50 ms of every long task (`more`: the browser's buffer was full) */
  tbt?: { ms: number; tasks: number; longest: number; by: string; more: boolean };
  /** `ms` absent: every interaction was quicker than `under`, the shortest the browser reports */
  inp?: { ms?: number; under: number; what: string; el: string };
  interactions: number;
  hidden: boolean;
}

/** The engine's request log since the page loaded (PageDriver.traffic). */
export interface Traffic {
  /** absent: the page was already open when agentsurf took it over */
  requests?: number;
  bytes?: number;
  types: { type: string; n: number; bytes: number }[];
  largest?: { url: string; bytes: number };
  /** requests agentsurf refused to make (fonts, media, trackers, images when they are off, the policy), by type */
  skipped: { type: string; n: number }[];
  /** this browser loads images */
  images: boolean;
}

export interface PerfReport extends Vitals, Traffic {
  url: string;
  /** the document was put into the browser from an earlier fetch (NavRequest.have): its load times and size are not the site's */
  replayed?: boolean;
}

// ───────────────────────────── in the page ─────────────────────────────

/**
 * Runs in the engine's isolated world at document start: keeps the interactions the browser would forget (its own
 * buffer starts at 104 ms). The callback only runs after an interaction that took 16 ms or more.
 */
export function watchInteractions(w: any): void {
  try {
    const slow: any[] = (w.__aw.slow = []);
    new w.PerformanceObserver((list: any) => {
      for (const e of list.getEntries()) if (e.interactionId) slow.push(e);
      if (slow.length > 100) slow.sort((a, b) => b.duration - a.duration).length = 50;
    }).observe({ type: 'event', durationThreshold: 16, buffered: true });
    w.__aw.slowFrom = 16;
  } catch {}
}

/** Runs in the isolated world: nothing here may refer to anything outside its own body. */
export async function readVitals(w: any): Promise<Vitals> {
  const P = w.performance;
  const PO = w.PerformanceObserver;
  const types: string[] = (PO && PO.supportedEntryTypes) || [];
  const seen: Record<string, any[]> = {};
  const open: [string, any][] = [];
  for (const type of ['largest-contentful-paint', 'layout-shift', 'longtask', 'long-animation-frame', 'event', 'first-input']) {
    if (!types.includes(type)) continue;
    try {
      const o = new PO((l: any) => seen[type].push(...l.getEntries()));
      seen[type] = [];
      o.observe({ type, buffered: true });
      open.push([type, o]);
    } catch {
      delete seen[type];
    }
  }
  // buffered entries arrive in a task of their own
  await new Promise((r) => w.setTimeout(r, 50));
  for (const [type, o] of open) {
    seen[type].push(...o.takeRecords());
    o.disconnect();
  }

  const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  // '/js/app.js' on the page's own origin, else 'cdn.example/…/app.js'
  const tail = (u: string) => {
    try {
      const x = new w.URL(u, w.location.href);
      if (x.protocol === 'data:' || x.protocol === 'blob:') return `${x.protocol} URL`;
      const path = x.pathname.length > 50 ? '…' + x.pathname.slice(-49) : x.pathname;
      return x.origin === w.location.origin ? path : x.host + path;
    } catch {
      return cut(String(u), 50);
    }
  };
  const name = (el: any): string => {
    if (el && el.nodeType === 3) el = el.parentElement;
    if (!el || !el.tagName) return '';
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
    const text = String(el.getAttribute('aria-label') || el.getAttribute('alt') || el.innerText || '').replace(/\s+/g, ' ').trim();
    return el.tagName.toLowerCase() + (el.id ? '#' + el.id : cls.length ? '.' + cls.join('.') : '') + (text ? ` "${cut(text, 40)}"` : '');
  };

  const out: Vitals = { interactions: 0, hidden: w.document.visibilityState === 'hidden' };
  const nav = P.getEntriesByType('navigation')[0];
  if (nav && nav.responseStart > 0) out.ttfb = nav.responseStart;
  const fcp = P.getEntriesByType('paint').find((e: any) => e.name === 'first-contentful-paint');
  if (fcp) out.fcp = fcp.startTime;

  const lcp = (seen['largest-contentful-paint'] || []).pop();
  if (lcp) out.lcp = { ms: lcp.startTime, el: (name(lcp.element) || (lcp.id ? '#' + lcp.id : '') || 'an element that is gone') + (lcp.url ? ' ' + tail(lcp.url) : '') };

  // CLS: the worst burst of shifts (gaps under 1 s, at most 5 s), leaving out those right after input
  if (seen['layout-shift'] && fcp) {
    let best: any[] = [];
    let bestSum = 0;
    let run: any[] = [];
    let sum = 0;
    for (const e of seen['layout-shift'].filter((x) => !x.hadRecentInput).sort((a, b) => a.startTime - b.startTime)) {
      if (run.length && (e.startTime - run[run.length - 1].startTime >= 1000 || e.startTime - run[0].startTime >= 5000)) {
        run = [];
        sum = 0;
      }
      run.push(e);
      sum += e.value;
      if (sum > bestSum) {
        bestSum = sum;
        best = [...run];
      }
    }
    const worst = best.sort((a, b) => b.value - a.value)[0];
    out.cls = { value: bestSum, worst: worst ? worst.value : 0, el: worst ? name((worst.sources || []).map((s: any) => s.node).find(Boolean)) || 'an element that is gone' : '' };
  }

  if (seen.longtask && fcp) {
    const own: [number, number][] = (w.__aw && w.__aw.busy) || [];
    const tasks = seen.longtask
      .map((e) => {
        // agentsurf reads the page on its main thread too: that part is not the page's
        const ours = own.reduce((n, [a, b]) => n + Math.max(0, Math.min(b, e.startTime + e.duration) - Math.max(a, e.startTime)), 0);
        return { end: e.startTime + e.duration, start: e.startTime, ms: e.duration - ours };
      })
      .filter((t) => t.ms > 50 && t.end > fcp.startTime);
    // only long animation frames name the script
    const by = new Map<string, number>();
    for (const f of seen['long-animation-frame'] || []) {
      if (!tasks.some((t) => t.start < f.startTime + f.duration && t.end > f.startTime)) continue;
      for (const s of f.scripts || []) {
        if (!s.sourceURL) continue;
        const inline = s.sourceURL.split('#')[0] === w.location.href.split('#')[0];
        const k = (inline ? 'inline script' : tail(s.sourceURL)) + (s.sourceFunctionName ? ` ${s.sourceFunctionName}()` : '');
        by.set(k, (by.get(k) || 0) + s.duration);
      }
    }
    const top = [...by].sort((a, b) => b[1] - a[1])[0];
    out.tbt = { ms: tasks.reduce((n, t) => n + t.ms - 50, 0), tasks: tasks.length, longest: Math.max(0, ...tasks.map((t) => t.ms)), by: top ? top[0] : '', more: seen.longtask.length >= 200 };
  }

  if (seen.event) {
    const kept: any[] = (w.__aw && w.__aw.slow) || [];
    const worst = [...seen.event, ...kept].filter((e) => e.interactionId).sort((a, b) => b.duration - a.duration)[0];
    const count = (k: string) => (P.eventCounts && P.eventCounts.get(k)) || 0;
    out.interactions = Math.max(P.interactionCount || 0, count('pointerdown') + count('keydown'), worst ? 1 : 0);
    const under = (w.__aw && w.__aw.slowFrom) || 104;
    // one interaction is several events (pointerdown, pointerup, click); not each of them keeps its target
    const same = worst ? [...kept, ...seen.event].filter((e) => e.interactionId === worst.interactionId) : [];
    if (worst) out.inp = { ms: worst.duration, under, what: same.some((e) => /^key/.test(e.name)) ? 'key press' : 'click', el: name(same.map((e) => e.target).find(Boolean)) };
    else if (out.interactions) out.inp = { under, what: '', el: '' };
  }
  return out;
}

// ───────────────────────────── wording ─────────────────────────────

const ms = (n: number) => (n < 1000 ? `${Math.round(n)} ms` : `${+(n / 1000).toFixed(2)} s`);
const kb = (n: number) => (n > 0 && n < 1000 ? '<1 KB' : n < 1e6 ? `${Math.round(n / 1000)} KB` : `${(n / 1e6).toFixed(2)} MB`);
const shift = (n: number) => String(+n.toFixed(3));
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const TYPE: Record<string, string> = { document: 'document', stylesheet: 'css', script: 'script', image: 'image', font: 'font', media: 'media', xhr: 'fetch', fetch: 'fetch' };
/** the word for a CDP resource type */
export const typeWord = (t: string) => TYPE[t.toLowerCase()] ?? 'other';

const byBytes = (r: PerfReport) => [...r.types].sort((a, b) => b.bytes - a.bytes).slice(0, 5).map((t) => `${t.type} ${kb(t.bytes)}${t.n > 1 ? ` (${t.n})` : ''}`).join(', ');
const byCount = (r: PerfReport) => [...r.types].sort((a, b) => b.n - a.n).slice(0, 5).map((t) => `${t.n} ${t.type}`).join(', ');

interface Metric {
  /** absent: not measured */
  value?: number;
  show: (n: number) => string;
  label: string;
  /** what caused it, for perf() and a failed budget */
  why: string;
  /** why there is no value */
  missing: string;
}

/** Every value perf() knows, with its culprit, or the reason it has none. */
export function metrics(r: PerfReport): Record<Budget, Metric> {
  const paint = r.hidden ? 'the page is in the background, where nothing is painted' : 'nothing has been painted yet';
  const taken = 'the page was already open when agentsurf took it over; reload() measures it';
  const tbt = r.tbt;
  if (r.replayed) {
    const { replayed: _, ...rest } = r;
    const m = metrics(rest);
    const missing = 'the browser started from HTML fetched just before; reload() measures it';
    for (const k of ['ttfb', 'fcp', 'lcp', 'kb'] as const) m[k] = { ...m[k], value: undefined, why: '', missing };
    return m;
  }
  return {
    ttfb: { value: r.ttfb, show: ms, label: 'TTFB', why: '', missing: 'the browser has no response time for this page' },
    fcp: { value: r.fcp, show: ms, label: 'FCP', why: '', missing: paint },
    lcp: { value: r.lcp?.ms, show: ms, label: 'LCP', why: r.lcp?.el ?? '', missing: paint },
    cls: { value: r.cls?.value, show: shift, label: 'CLS', why: r.cls?.value ? `largest shift ${shift(r.cls.worst)}, ${r.cls.el}` : '', missing: paint },
    tbt: { value: tbt?.ms, show: (n) => ms(n) + (tbt?.more ? ' or more' : ''), label: 'TBT', why: tbt?.tasks ? `${many(tbt.tasks, 'long task')}, longest ${ms(tbt.longest)}${tbt.by ? `, mostly ${tbt.by}` : ''}` : '', missing: paint },
    inp: {
      value: r.inp ? (r.inp.ms ?? r.inp.under) : undefined,
      show: (n) => (r.inp?.ms === undefined ? `under ${ms(n)}` : ms(n)),
      label: 'INP',
      why: r.inp?.ms !== undefined ? `slowest of ${many(r.interactions, 'interaction')}, ${r.inp.what}${r.inp.el ? ` on ${r.inp.el}` : ''}` : '',
      missing: 'nobody has clicked or typed on this page yet',
    },
    requests_max: { value: r.requests, show: (n) => many(n, 'request'), label: '', why: byCount(r), missing: taken },
    kb: { value: r.bytes === undefined ? undefined : r.bytes / 1000, show: (n) => kb(n * 1000), label: '', why: `${byBytes(r)}${r.largest && (r.requests ?? 0) > 1 ? `; largest ${r.largest.url} ${kb(r.largest.bytes)}` : ''}`, missing: taken },
  };
}

/** What agentsurf itself kept from loading: the page would have been heavier, and maybe slower, without it. */
function skippedLine(r: PerfReport): string {
  const left = r.skipped.filter((s) => r.images || s.type !== 'image').map((s) => many(s.n, s.type === 'css' ? 'stylesheet' : s.type === 'fetch' || s.type === 'other' ? `${s.type} request` : s.type));
  if (!r.images) left.unshift('images (AGENTSURF_IMAGES=1 loads them)');
  return left.length ? `agentsurf did not load, so not measured: ${left.join(', ')}` : '';
}

export function perfLines(r: PerfReport, conditions = ''): string[] {
  const m = metrics(r);
  const lines: string[] = [];
  const missing = new Map<string, string[]>();
  const put = (k: Budget) => {
    const x = m[k];
    if (x.value !== undefined) return `${x.label} ${x.show(x.value)}`;
    const name = x.label || (k === 'kb' ? 'KB' : 'requests');
    missing.set(x.missing, [...(missing.get(x.missing) ?? []), name]);
    return '';
  };
  const first = [put('ttfb'), put('fcp'), put('lcp')].filter(Boolean).join(' · ');
  if (first) lines.push(first + (m.lcp.why ? `, ${m.lcp.why}` : ''));
  for (const k of ['cls', 'tbt', 'inp'] as const) {
    const s = put(k);
    if (s) lines.push(s + (m[k].why ? `: ${m[k].why}` : ''));
  }
  if (r.requests === undefined) (put('requests_max'), put('kb'));
  else lines.push(`${m.requests_max.show(r.requests)}, ${m.kb.show(m.kb.value ?? 0)}${m.kb.why ? `: ${m.kb.why}` : ''}`);
  for (const [why, names] of missing) lines.push(`not available: ${names.join(', ')} (${why})`);
  const skipped = skippedLine(r);
  if (skipped) lines.push(skipped);
  return [`performance of ${r.url}${conditions ? ` (${conditions})` : ''}`, ...lines];
}

// ───────────────────────────── budgets ─────────────────────────────

/** lcp=2500, lcp='2.5s', kb=500, kb='1.5mb', cls=0.1 → the number to compare with */
export function parseBudget(key: Budget, v: Arg): number {
  const s = String(v).trim();
  const m = /^(\d+(?:\.\d+)?|\.\d+)\s*([a-z]*)$/i.exec(s);
  const unit = m?.[2].toLowerCase() ?? '';
  const units: Record<string, number> = key === 'kb' ? { '': 1, kb: 1, mb: 1000 } : key === 'cls' || key === 'requests_max' ? { '': 1 } : { '': 1, ms: 1, s: 1000 };
  if (!m || units[unit] === undefined) {
    throw new AwError('bad_request', `${key}='${s}' is not a budget`, key === 'cls' ? 'cls=0.1' : key === 'requests_max' ? 'requests_max=50 (requests=0 is about failed ones)' : key === 'kb' ? "kb=500, or '1.5mb'" : `${key}=2500 (milliseconds), or '2.5s'`);
  }
  return Number(m[1]) * units[unit];
}

/** The budgets that do not hold, a line each; `wait`: some value is not there yet but may still come. */
export function overBudget(r: PerfReport, budgets: [Budget, number][]): { failed: string[]; wait: boolean } {
  const m = metrics(r);
  const failed: string[] = [];
  let wait = false;
  for (const [k, max] of budgets) {
    const x = m[k];
    const label = x.label ? `${x.label} ` : '';
    const limit = k === 'requests_max' ? String(max) : k === 'cls' ? shift(max) : k === 'kb' ? `${+max.toFixed(1)} KB` : ms(max);
    if (x.value === undefined) {
      wait ||= !r.replayed && (k === 'fcp' || k === 'lcp' || k === 'cls' || k === 'tbt');
      failed.push(`${label || k + ' '}could not be measured: ${x.missing}`);
    } else if (k === 'inp' && r.inp?.ms === undefined && x.value > max) {
      failed.push(`INP is ${x.show(x.value)}, but not known more closely: the budget of ${limit} cannot be checked`);
    } else if (x.value > max) failed.push(`${label}${x.show(x.value)} ${k === 'requests_max' && x.value !== 1 ? 'are' : 'is'} over the budget of ${limit}${x.why ? `: ${x.why}` : ''}`);
  }
  return { failed, wait };
}

// ───────────────────────────── steps ─────────────────────────────

async function measure(rc: RunCtx): Promise<PerfReport> {
  const res = await rc.live({ do: 'probe', what: 'perf' });
  return JSON.parse(res.value ?? 'null') as PerfReport;
}

function conditionsOf(rc: RunCtx): string {
  const e = rc.ctx.emulate;
  const speed = e?.throttle && e.throttle !== 'offline' ? describeThrottle(e.throttle) : '';
  return [e?.label, isOffline(e) ? 'offline' : speed, e?.cpu ? `cpu ${e.cpu}x slower` : ''].filter(Boolean).join(', ');
}

/** perf(): the page must be live in Chrome already (src/checks/index.ts sees to it) */
export async function perfVerb(rc: RunCtx): Promise<void> {
  rc.emit(perfLines(await measure(rc), conditionsOf(rc)).join('\n'));
}

/** a program that measures the page: it is loaded from the site as a browser loads it */
export const measures = (program: string): boolean => new RegExp(`\\bperf\\s*\\(|\\b(?:${BUDGET_KEYS.join('|')})\\s*=`, 'i').test(program);

export const wantsBudget = (o: Step['opts']): boolean => BUDGET_KEYS.some((k) => o[k] !== undefined);

/** The budgets of an expect(): the lines of those that fail. A value over budget only grows, so only a missing one is waited for. */
export async function budgetLines(rc: RunCtx, o: Step['opts']): Promise<string[]> {
  const budgets = BUDGET_KEYS.filter((k) => o[k] !== undefined).map((k): [Budget, number] => [k, parseBudget(k, o[k])]);
  const limit = o.timeout === undefined ? 5000 * slowFactor(rc.ctx.emulate) : Math.min(Number(o.timeout) < 100 ? Number(o.timeout) * 1000 : Number(o.timeout), 60_000);
  const end = Date.now() + limit;
  for (;;) {
    const r = overBudget(await measure(rc), budgets);
    if (!r.wait || Date.now() >= end || rc.ctx.signal?.aborted) return r.failed;
    await new Promise((done) => setTimeout(done, 250));
  }
}
