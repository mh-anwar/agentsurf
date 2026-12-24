// Where a step's wall time goes (AGENTSURF_TEST_TRACE=1). `agentsurf test` opens a step bucket around each step; the
// code on the path (engines, runtime) wraps its phases in span('name', fn). Spans record self time: a span inside
// another one is taken out of its parent, so the phases of a step add up to at most the step's wall time and the
// rest is shown as `other`. Workers run concurrently in one process, so the open bucket travels with the async call
// (AsyncLocalStorage), not in a global.
//
// Off (the default) it costs one boolean test per span: no AsyncLocalStorage, no clock reads, no closures kept.

import { AsyncLocalStorage } from 'node:async_hooks';

/** one step's phases: self ms, how many times each ran, and tags (what ended each settle) */
export interface TraceBucket {
  ms: Record<string, number>;
  n: Record<string, number>;
  tags: Record<string, number>;
}

interface Frame {
  bucket: TraceBucket;
  child: number;
}

const env = process.env.AGENTSURF_TEST_TRACE;
const on = !!env && !/^(0|false|no|off)$/i.test(env);
let als: AsyncLocalStorage<Frame> | undefined;

/** Is tracing on (AGENTSURF_TEST_TRACE set and not 0/false/no/off)? */
export function tracing(): boolean {
  return on;
}

const store = () => (als ??= new AsyncLocalStorage<Frame>());

export function newBucket(): TraceBucket {
  return { ms: Object.create(null), n: Object.create(null), tags: Object.create(null) };
}

/** Run `fn` with a fresh bucket open; spans inside it (on any async path it starts) are recorded there. */
export async function traced<T>(fn: () => Promise<T>): Promise<{ value: T; bucket: TraceBucket; ms: number }> {
  const bucket = newBucket();
  const t0 = performance.now();
  const value = await store().run({ bucket, child: 0 }, fn);
  return { value, bucket, ms: performance.now() - t0 };
}

/** Time `fn` as phase `name` of the open step (self time: spans inside it are counted under their own names). */
export function span<T>(name: string, fn: () => Promise<T>): Promise<T> {
  if (!on) return fn();
  const parent = als?.getStore();
  if (!parent) return fn();
  const frame: Frame = { bucket: parent.bucket, child: 0 };
  const t0 = performance.now();
  const done = () => {
    const el = performance.now() - t0;
    const b = frame.bucket;
    b.ms[name] = (b.ms[name] ?? 0) + Math.max(0, el - frame.child);
    b.n[name] = (b.n[name] ?? 0) + 1;
    parent.child += el;
  };
  return store().run(frame, fn).finally(done);
}

/** The same for synchronous work (compile, render, JSON of the session record). */
export function spanSync<T>(name: string, fn: () => T): T {
  if (!on) return fn();
  const parent = als?.getStore();
  if (!parent) return fn();
  const frame: Frame = { bucket: parent.bucket, child: 0 };
  const t0 = performance.now();
  try {
    return store().run(frame, fn);
  } finally {
    const el = performance.now() - t0;
    const b = frame.bucket;
    b.ms[name] = (b.ms[name] ?? 0) + Math.max(0, el - frame.child);
    b.n[name] = (b.n[name] ?? 0) + 1;
    parent.child += el;
  }
}

/** Count `ms` of the open span under a name of its own (what a settle waited for: load, network, DOM). */
export function book(name: string, ms: number): void {
  if (!on || ms <= 0) return;
  const f = als?.getStore();
  if (!f) return;
  f.bucket.ms[name] = (f.bucket.ms[name] ?? 0) + ms;
  f.child += ms;
}

/** Count something about the open step (settle:dom, poll, …). */
export function tag(name: string): void {
  if (!on) return;
  const b = als?.getStore()?.bucket;
  if (b) b.tags[name] = (b.tags[name] ?? 0) + 1;
}

/** Phases in the order the trace line prints them; anything else follows in name order. */
const ORDER = ['launch', 'prewarm-wait', 'context', 'ghost-spawn', 'store', 'sync', 'nav', 'fetch', 'ghost', 'act', 'land', 'settle', 'settle-load', 'settle-net', 'settle-dom', 'extract', 'webmcp', 'compile', 'render', 'locate', 'checks', 'wait'];

/** `[act 35 settle 180(dom) extract 90 … other 87]` for a step that took `total` ms. */
export function formatBucket(b: TraceBucket, total: number): string {
  const names = Object.keys(b.ms).sort((x, y) => {
    const i = ORDER.indexOf(x);
    const j = ORDER.indexOf(y);
    return (i < 0 ? 99 : i) - (j < 0 ? 99 : j) || x.localeCompare(y);
  });
  let sum = 0;
  const parts: string[] = [];
  for (const k of names) {
    const ms = b.ms[k];
    sum += ms;
    let extra = '';
    if (k === 'settle') {
      const ends = Object.keys(b.tags).filter((t) => t.startsWith('settle:')).map((t) => `${t.slice(7)}${b.tags[t] > 1 ? '×' + b.tags[t] : ''}`);
      if (ends.length) extra = `(${ends.join(',')})`;
    } else if (b.n[k] > 1) extra = `×${b.n[k]}`;
    parts.push(`${k} ${Math.round(ms)}${extra}`);
  }
  const polls = Object.keys(b.tags).filter((t) => !t.startsWith('settle:')).map((t) => `${t}×${b.tags[t]}`);
  parts.push(`other ${Math.max(0, Math.round(total - sum))}`);
  return `[${parts.join(' ')}${polls.length ? ' | ' + polls.join(' ') : ''}]`;
}

// ── the whole run: per phase, and per phase for each verb ──

const totals = { steps: 0, ms: 0, phase: new Map<string, number>(), byVerb: new Map<string, { steps: number; ms: number; phase: Map<string, number> }>(), tags: new Map<string, number>() };

/** Add a finished step to the run's totals (verb: click, fill, expect, setup, …). */
export function addToTotals(verb: string, b: TraceBucket, total: number): void {
  totals.steps++;
  totals.ms += total;
  let v = totals.byVerb.get(verb);
  if (!v) totals.byVerb.set(verb, (v = { steps: 0, ms: 0, phase: new Map() }));
  v.steps++;
  v.ms += total;
  let sum = 0;
  for (const [k, ms] of Object.entries(b.ms)) {
    sum += ms;
    totals.phase.set(k, (totals.phase.get(k) ?? 0) + ms);
    v.phase.set(k, (v.phase.get(k) ?? 0) + ms);
  }
  const other = Math.max(0, total - sum);
  totals.phase.set('other', (totals.phase.get('other') ?? 0) + other);
  v.phase.set('other', (v.phase.get('other') ?? 0) + other);
  for (const [k, c] of Object.entries(b.tags)) totals.tags.set(k, (totals.tags.get(k) ?? 0) + c);
}

/** The run's totals as text: phases ranked by ms, then each verb's phases. Step ms are summed over workers. */
export function formatTotals(): string {
  if (!totals.steps) return '';
  const rank = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]).filter(([, ms]) => ms >= 0.5).map(([k, ms]) => `${k} ${Math.round(ms)}`).join(' ');
  const lines = [`trace total: ${totals.steps} steps, ${Math.round(totals.ms)} ms of step time (summed over workers)`, `trace phases: ${rank(totals.phase)}`];
  for (const [verb, v] of [...totals.byVerb].sort((a, b) => b[1].ms - a[1].ms)) lines.push(`trace ${verb} (${v.steps} steps, ${Math.round(v.ms)} ms): ${rank(v.phase)}`);
  if (totals.tags.size) lines.push(`trace counts: ${[...totals.tags].sort((a, b) => b[1] - a[1]).map(([k, c]) => `${k} ${c}`).join(' ')}`);
  return lines.join('\n') + '\n';
}

export function resetTotals(): void {
  totals.steps = 0;
  totals.ms = 0;
  totals.phase.clear();
  totals.byVerb.clear();
  totals.tags.clear();
}
