// The chrome side of src/checks: runs the page-side checks in the engine's isolated world and hands
// their JSON back. The verbs, the wording and the rules live in src/checks; this file only moves data.

import { pageChecks } from '../../checks/inpage.ts';
import { locator } from '../../checks/locate.ts';
import { readVitals } from '../../perf.ts';
import { picturesExpr } from '../../pictures/find.ts';
import { AwError } from '../../types.ts';
import type { PageDriver } from './page.ts';
import type { ChangedOpts, ChangedResult } from './waiter.ts';

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** `expr` is a call on the checks object (`C.audit({...})`); the checks are installed fresh for the call and leave nothing behind. */
let checksSrc: string | undefined;
function inPage(call: string): string {
  checksSrc ??= pageChecks.toString(); // stringified once per process, not per check
  return `(()=>{var __name=(f)=>f;const C=(${checksSrc})(self);return ${call}})()`;
}

/** A page's own layout needs a frame or two to follow a viewport change. */
export async function relayout(d: PageDriver): Promise<void> {
  await d
    .run('Promise.race([new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(1)))),new Promise(r=>setTimeout(r,300))])', { awaitPromise: true, timeoutMs: 2000 })
    .catch(() => {});
  await sleep(60);
}

export async function labelsOn(d: PageDriver, items: { n: number; num: number }[], region: { x: number; y: number; w: number; h: number }): Promise<number> {
  return d.run<number>(inPage(`C.label(${JSON.stringify(items)},${JSON.stringify(region)})`), { timeoutMs: 8000 });
}

export async function labelsOff(d: PageDriver): Promise<void> {
  await d.run(inPage('C.unlabel()'), { timeoutMs: 5000 }).catch(() => {});
}

export function axeExpression(o: { tags?: string[]; disable?: string[]; exclude?: string[] }): string {
  return `axe.run(${o.exclude?.length ? JSON.stringify({ exclude: o.exclude.map((x) => [x]) }) : 'document'},${JSON.stringify({
      resultTypes: ['violations'],
      ...(o.tags?.length ? { runOnly: { type: 'tag', values: o.tags } } : {}),
      ...(o.disable?.length ? { rules: Object.fromEntries(o.disable.map((id) => [id, { enabled: false }])) } : {}),
    })}).then(r=>JSON.stringify({version:axe.version,violations:r.violations.map(v=>({id:v.id,impact:v.impact,help:v.help,count:v.nodes.length,nodes:v.nodes.slice(0,2).map(n=>({target:(n.target||[]).join(' '),html:String(n.html||'').slice(0,100)}))}))}))`;
}

/** axe-core, run in the isolated world: it reads the page's DOM and adds nothing to it. */
async function runAxe(d: PageDriver, source: string, o: { tags?: string[]; disable?: string[]; exclude?: string[] } = {}): Promise<unknown> {
  const contextId = await d.world();
  const send = (expression: string, awaitPromise = false) => d.s.send<any>('Runtime.evaluate', { expression, contextId, awaitPromise, returnByValue: true }, 60_000);
  // axe-core goes into this document's isolated world once (a new document means a new world); every later
  // expect(axe=) on the same document runs the copy already there. Nothing is kept per page on our side.
  const has = await send('typeof axe');
  if (has.result?.value !== 'object') {
    const r = await send(source + '\n;typeof axe');
    if (r.exceptionDetails || r.result?.value !== 'object') throw new AwError('internal', 'axe-core did not load in the page', 'check that the installed axe-core is a browser build (axe.min.js)');
  }
  const r = await send(axeExpression(o), true);
  if (r.exceptionDetails) throw new AwError('internal', `axe-core failed: ${String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).split('\n')[0].slice(0, 200)}`);
  return JSON.parse(String(r.result?.value ?? '{}'));
}

export type CheckAction = { what: 'overflow' | 'controls' | 'audit' | 'problems' | 'imgdiff' | 'locate' | 'changed' | 'witness' | 'activity' | 'perf' | 'pictures' | 'html'; args?: Record<string, unknown> };

export async function runLocator(d: Pick<PageDriver, 'run'>, args: Record<string, unknown>): Promise<string> {
  return JSON.stringify(await d.run(`(()=>{var __name=(f)=>f;self.__awc&&__awc.mark();return (${locator.toString()})(self).query(${JSON.stringify(args)})})()`, { timeoutMs: 10_000 }));
}

/** Run one check; the answer is JSON text (the engine's `Loaded.value`). */
export async function runCheck(d: PageDriver, a: CheckAction): Promise<string> {
  const args = a.args ?? {};
  switch (a.what) {
    case 'overflow':
    case 'controls':
    case 'audit':
      if (a.what === 'audit' && typeof args.axe === 'string') return JSON.stringify(await runAxe(d, args.axe, args as { tags?: string[]; disable?: string[]; exclude?: string[] }));
      return runDomCheck(d, a.what, args);
    case 'locate':
      return runLocator(d, args);
    case 'changed': {
      // wait for the page to change (src/eventwait.ts); with locate, run the element search right after, in the same round trip
      const o: ChangedOpts = { minMs: num(args.minMs), maxMs: num(args.maxMs), quietMs: num(args.quietMs), capMs: num(args.capMs) };
      if (typeof args.text === 'string') o.text = args.text;
      const then = args.locate ? `.then(function(r){r.loc=(${locator.toString()})(self).query(${JSON.stringify(args.locate)});return r})` : '';
      const r = await d.waitChange<ChangedResult & { loc?: unknown }>(`(()=>{var __name=(f)=>f;return __awc.changed(${JSON.stringify(o)})${then}})()`, o.maxMs);
      return JSON.stringify(typeof r === 'string' ? { c: 1, ms: 0, why: r } : { ...r, why: r.c ? 'dom' : 'time' });
    }
    case 'problems':
      return JSON.stringify({ doc: d.docSeq, url: d.url, problems: d.problems });
    case 'perf':
      return JSON.stringify({ url: d.url, ...(await d.run(`(()=>{var __name=(f)=>f;return (${readVitals.toString()})(self)})()`, { awaitPromise: true, timeoutMs: 10_000 })), ...d.traffic(), replayed: d.replayed() || undefined });
    case 'pictures':
      // the pictures of the page (src/pictures); with ua=true only what the browser calls itself, for download()
      if (args.ua) return JSON.stringify(await d.run('navigator.userAgent', { timeoutMs: 3000 }));
      return JSON.stringify(await d.run(picturesExpr('self', args.layout !== false), { timeoutMs: 15_000 }));
    case 'html':
      return JSON.stringify(await d.run(`__awh.html(${JSON.stringify({ n: args.n, part: args.part })})`, { timeoutMs: 10_000 }));
    case 'activity':
      // after a lazy action: did anything happen since? (driver state and one look at the DOM; never waits)
      return JSON.stringify(await d.quietSince());
    case 'witness': {
      // a cheap look for a lazy expect (src/runtime.ts lazyExpect): the address, the title, and whether the text is anywhere
      // in the document (all text, hidden too, shadow roots included): a superset of what the page view shows
      const text = typeof args.text === 'string' && args.text ? args.text : undefined;
      const r = await d.run<{ title: string; hit: boolean }>(`({title:String(document.title||''),hit:${text ? `!!__awh.probe(${JSON.stringify({ any: [text] })}).ok` : 'true'}})`, { timeoutMs: 3000 });
      return JSON.stringify({ url: d.url, title: r?.title ?? '', hit: !!r?.hit });
    }
    case 'imgdiff':
      return JSON.stringify(await d.run(inPage(`C.imgdiff(${JSON.stringify(args.a)},${JSON.stringify(args.b)})`), { awaitPromise: true, timeoutMs: 30_000 }));
    default:
      throw new AwError('bad_request', `unknown check "${(a as { what: string }).what}"`);
  }
}

export async function runDomCheck(d: Pick<PageDriver, 'run'>, what: 'overflow' | 'controls' | 'audit', args: Record<string, unknown>): Promise<string> {
  switch (what) {
    case 'overflow':
      return JSON.stringify(await d.run(inPage(`C.overflow(${JSON.stringify({ clipped: !!args.clipped, max: args.max })})`), { timeoutMs: 20_000 }));
    case 'controls':
      return JSON.stringify(await d.run(inPage('C.controls()'), { timeoutMs: 20_000 }));
    case 'audit':
      return JSON.stringify(await d.run(inPage(`C.audit(${JSON.stringify({ rules: args.rules ?? [] })})`), { timeoutMs: 30_000 }));
  }
}
