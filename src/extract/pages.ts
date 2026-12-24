// records() and collect() over a range of addresses instead of "Next" links:
//
//   records('words', urls='https://x.example/list?offset={0..4160..40}', delay=1, max=10, from=1)
//   collect(name='link', url='url', urls='/list?page={1..30}')          (pages='…{1..30}' is the same)
//
// The pages are visited in order, politely, and their rows merged without repeats. It stops where going on makes no
// sense (a page without items, one that only repeats, a sign-in page, a refusal, the budget, the page cap) and says
// why, which page that was, and the call that goes on from there.

import { setTimeout as sleep } from 'node:timers/promises';
import { blockText } from '../blocks.ts';
import type { Step } from '../dsl.ts';
import { again, countOf, delayOf, WORK_MS } from '../pictures/index.ts';
import { renderLine, terms } from '../render.ts';
import type { RunCtx, RuntimeImpl, VerbHandler } from '../runtime.ts';
import { estimateTokens } from '../tokens.ts';
import { AwError, type Act, type Block } from '../types.ts';
import { extractRow, fieldHint, SELECTORS, type CollectedRow, type Selector } from './collect.ts';
import { matches, rankedItems, recordBlocks } from './index.ts';
import { handOver, isEvidenceOption, printCollected, rowCost, wantsEvidence } from './shape.ts';
import { expandUrls, hasRange, type UrlRange } from './range.ts';

const str = (a: unknown) => (a === undefined || a === null ? '' : String(a));

/** urls='…' or pages='…{1..9}' */
function rangeOf(step: Step): string | undefined {
  const { urls, pages } = step.opts;
  // collect(urls='url') is a field that happens to be called urls
  if (typeof urls === 'string' && !(step.verb === 'collect' && SELECTORS.has(urls))) return urls;
  return typeof pages === 'string' && hasRange(pages) ? pages : undefined;
}

export function register(rt: RuntimeImpl): void {
  const open = rt.verbHandler('open');
  const records = rt.verbHandler('records');
  const collect = rt.verbHandler('collect');
  const ranged = (one: VerbHandler, many: (rc: RunCtx, step: Step, range: string) => Promise<void>): VerbHandler => (rc, step) => {
    const range = rangeOf(step);
    return range ? many(rc, step, range) : one(rc, step);
  };
  if (records) rt.register('records', ranged(records, recordsOver));
  if (collect) rt.register('collect', ranged(collect, collectOver));
  if (open) rt.register('open', (rc, step) => {
    const url = str(step.args[0]);
    if (/\{-?\d+\.\.-?\d+(?:\.\.-?\d+)?\}/.test(url)) throw new AwError('bad_request', 'open() opens one page, not a range of them', `records(urls='${url}') or collect(name='link', urls='${url}') visits them all`);
    return open(rc, step);
  });
}

// ───────────────────────────── the walk ─────────────────────────────

interface Walk {
  /** pages whose rows were taken */
  read: number;
  /** 0-based index of the page to go on from; undefined when there is nothing after this */
  next?: number;
  stop: string;
  why: string;
  range: UrlRange;
  from: number;
  /** some page's list is put together by scripts, which may load more of it than was there to read */
  dynamic: boolean;
  /** pages (from 1) that have content but no list agentsurf recognises */
  loose: number[];
  /** 'end' or 'empty': the whole range, or all of it that has anything */
  done: boolean;
}

const LOGIN_PATH = /(?:^|[/_.-])(?:log-?in|sign-?in|auth(?:orize|entication)?|sso|accounts?)(?:$|[/_.?-])/i;

const place = (url: string) => {
  const u = new URL(url);
  return u.host.replace(/^www\./, '') + u.pathname.replace(/\/+$/, '');
};

/** Why the page that came back is not the page that was asked for, if it is not. */
function turnedAway(rc: RunCtx, asked: string, items: number, movedOk: boolean): { stop: string; why: string } | undefined {
  const p = rc.page;
  if (rc.wallSeen) return { stop: 'blocked', why: `the site is checking for humans (${rc.wallSeen})` };
  if (p.status === 429) return { stop: 'rate_limited', why: p.notes.find((n) => /rate limiting/.test(n)) ?? 'the site is rate limiting requests (HTTP 429); wait a while' };
  const password = p.forms.some((f) => f.fields.some((x) => x.type === 'password'));
  const moved = place(p.url) !== place(asked);
  if (p.status === 401 || (moved && (password || LOGIN_PATH.test(new URL(p.url).pathname))) || (password && !items)) return { stop: 'login', why: `the site asks to sign in${moved ? ` (${p.url.split('?')[0]})` : ''}` };
  if (p.status === 403) return { stop: 'blocked', why: 'the site refused (HTTP 403)' };
  if (p.status >= 400) return { stop: 'http_error', why: `HTTP ${p.status}` };
  if (p.shell) return { stop: 'javascript_required', why: 'the page needs a browser to show its items' };
  // a list that lives elsewhere now (/list -> /en/list) is still the list; one page of many that leads away is not
  if (moved && !(items && movedOk)) return { stop: 'redirected', why: `it redirects to ${p.url.split('?')[0]}` };
  return undefined;
}

/**
 * Visit the addresses in order. `take` merges one page's items: how many were new, and whether they fitted; a page
 * that did not fit is the one to go on from, so nothing falls between two calls.
 */
async function walk(rc: RunCtx, step: Step, spec: string, take: (items: Block[], first: boolean, loose: boolean) => { fresh: number; full: boolean }): Promise<Walk> {
  const t0 = Date.now();
  const base = rc.rec.page && /^https?:/.test(rc.rec.page.url) ? rc.rec.page.url : undefined;
  const range = expandUrls(spec, base);
  const from = countOf(step, ['from'], 1, 1_000_001) - 1;
  const max = countOf(step, ['max'], 10, 50);
  const delay = delayOf(step, 1000);
  if (from >= range.total) throw new AwError('bad_request', `the range has ${range.total} pages: from=${from + 1} is past its end`);
  const w: Walk = { read: 0, stop: 'end', why: '', range, from, dynamic: false, loose: [], done: true };
  const halt = (stop: string, why: string, next?: number): Walk => Object.assign(w, { stop, why, next, done: next === undefined && (stop === 'end' || stop === 'empty') });
  let elsewhere = false;
  /** lines of the pages so far, and how many words of items the first one had */
  const shown = new Set<string>();
  let usual = 0;
  for (let i = from; i < range.total; i++) {
    if (i - from >= max) return halt('page_limit', `${max} pages per call`, i);
    if (Date.now() - t0 > WORK_MS) return halt('time', 'time is up for this call', i);
    if (i > from && delay) await sleep(delay, undefined, { signal: rc.ctx.signal }).catch(() => {});
    if (rc.ctx.signal?.aborted) return halt('time', 'the call ran out of time', i);
    const url = range.at(i);
    try {
      const u = new URL(url);
      await rc.outflow(u.pathname + u.search, u.origin, u.href);
      await rc.navigate({ url, referer: i > from ? rc.page.url : undefined }, { push: i === from });
    } catch (e) {
      const err = e instanceof AwError ? e : new AwError('internal', (e as Error).message);
      // nothing read yet: the error itself is the answer
      if (!w.read) throw err;
      return halt(err.code === 'policy' ? 'policy' : 'navigation_error', err.message, i);
    }
    const items = recordBlocks(rc.page, 1).filter((b) => !b.hd);
    const away = turnedAway(rc, url, items.length, i === from || elsewhere);
    if (i === from) elsewhere = place(rc.page.url) !== place(url);
    // a 404 past the last page is how many lists end
    if (away) return away.stop === 'http_error' && (rc.page.status === 404 || rc.page.status === 410) && w.read ? halt('empty', `HTTP ${rc.page.status}, so the list ends before it`) : halt(away.stop, away.why, i);
    const words = (bs: Block[]) => bs.reduce((a, b) => a + blockText(b).split(' ').length, 0);
    // a page without a list can still hold the items, written in a way that is not taken for one: then the lines no
    // earlier page had are what is new on it. An empty page has next to none
    const lines = rc.page.blocks.filter((b) => (b.r === 'main' || b.r === 'other') && b.k !== 'h' && !b.hd);
    const fresh = items.length ? [] : lines.filter((b) => !shown.has(b.hx) && blockText(b).split(' ').length >= 4);
    const loose = fresh.length >= 3 && words(fresh) >= (usual ? usual / 4 : 60);
    for (const b of lines) shown.add(b.hx);
    if (items.length) usual ||= words(items);
    if (loose) w.loose.push(i + 1);
    else if (!items.length) return halt('empty', w.read ? 'no items, so the list ends before it' : 'no repeated items on it');
    w.dynamic ||= rc.page.stats.scripts > 0 || rc.isLive();
    const got = take(loose ? fresh : items, i === from, loose);
    if (got.full) return halt('budget', 'the output is full; raise budget for more per call', i === from ? i + 1 : i);
    if (!got.fresh && i > from) return halt('empty', 'it only repeats items of earlier pages, so the list ends before it');
    w.read++;
  }
  return w;
}

/** One line on where it stopped and how to go on. */
function receipt(step: Step, w: Walk): string {
  const last = w.next ?? w.from + w.read;
  if (w.stop === 'end') return `all ${w.range.total} pages of the range read${w.from ? ` (from page ${w.from + 1})` : ''}`;
  const page = w.range.at(Math.min(last, w.range.total - 1));
  const here = `stopped at page ${Math.min(last, w.range.total - 1) + 1} of ${w.range.total}, ${page}: ${w.why}`;
  return w.next === undefined || w.next >= w.range.total ? here : `${here}. Go on: ${again(step, { from: w.next + 1 })}`;
}

const identity = (b: Pick<Block, 'i'>) => JSON.stringify([blockText(b), b.i.flatMap((x) => (typeof x !== 'string' && x.k === 'link' ? [(x as Act).href] : []))]);

// ───────────────────────────── records ─────────────────────────────

async function recordsOver(rc: RunCtx, step: Step, spec: string): Promise<void> {
  const q = [...new Set(terms(str(step.args[0])))];
  const seen = new Set<string>();
  const lines: string[] = [];
  let room = rc.remaining - 160;
  let cut = 0;
  const w = await walk(rc, step, spec, (blocks, first) => {
    let fresh = 0;
    let need = 0;
    const mine: string[] = [];
    const ids: string[] = [];
    for (const item of rankedItems(blocks)) {
      const whole = item.length === 1 ? item[0] : ({ i: item.flatMap((x) => [...x.i, ' ']) } as Block);
      const id = identity(whole);
      if (seen.has(id) || ids.includes(id)) continue;
      fresh++;
      ids.push(id);
      if (!matches(whole, q)) continue;
      const line = item.map((x) => renderLine(x, rc.refs, { maxWords: 60 })).join(' — ');
      const est = estimateTokens(line) + 1;
      if (need + est > room) {
        // a later page is left for the next call as a whole; the first one shows what fits
        if (!first) return { fresh, full: true };
        cut++;
        continue;
      }
      need += est;
      mine.push(line);
    }
    for (const id of ids) seen.add(id);
    lines.push(...mine);
    room -= need;
    return { fresh, full: cut > 0 };
  });
  const n = lines.length;
  const pages = w.read + (cut ? 1 : 0);
  rc.emit([
    `${n} record${n === 1 ? '' : 's'}${q.length ? ` matching '${str(step.args[0])}'` : ''} from ${pages} page${pages === 1 ? '' : 's'}${n ? ':' : ''}`,
    ...lines,
    ...(cut ? [`… +${cut} more on this page (raise budget, or narrow with words)`] : []),
    ...(w.loose.length ? [`no list recognised on page ${w.loose.join(', ')}: the lines new on it are shown`] : []),
    receipt(step, w),
  ].join('\n'));
}

// ───────────────────────────── collect ─────────────────────────────

const OURS = new Set(['urls', 'pages', 'delay', 'max', 'from', 'diff', 'key']);

async function collectOver(rc: RunCtx, step: Step, spec: string): Promise<void> {
  const fields: Record<string, Selector> = Object.create(null);
  for (const [k, v] of Object.entries(step.opts)) {
    if ((OURS.has(k) && !SELECTORS.has(String(v))) || isEvidenceOption(k, v)) continue;
    if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(k) || !SELECTORS.has(String(v))) throw new AwError('bad_request', `invalid collection field '${k}': use text, link, url, money, or number`, fieldHint(k));
    fields[k] = v as Selector;
  }
  if (step.args.length || !Object.keys(fields).length || Object.keys(fields).length > 12) throw new AwError('bad_request', "collect needs 1–12 named fields, e.g. collect(name='link', price='money', urls='/list?page={1..9}')");
  if (step.opts.diff !== undefined) throw new AwError('bad_request', 'diff= compares one list that follows its Next links; it does not work over a range of addresses');
  const full = wantsEvidence(step);
  const seen = new Set<string>();
  const rows: CollectedRow[] = [];
  let duplicates = 0;
  let omitted = 0;
  let truncated = false;
  let room = Math.max(0, rc.remaining - 500);
  const clean = (row: CollectedRow) => JSON.parse(JSON.stringify(row, (_k, v) => (typeof v === 'string' ? rc.guard.redact(v) : v))) as CollectedRow;
  const w = await walk(rc, step, spec, (blocks, first, loose) => {
    // fields come from whole items; loose lines are not that, so the page is reported as not read
    if (loose) return { fresh: 1, full: false };
    const mine: CollectedRow[] = [];
    const ids = new Set<string>();
    let need = 0;
    let again = 0;
    for (const b of blocks) {
      const id = identity(b);
      if (seen.has(id) || ids.has(id)) {
        again++;
        continue;
      }
      ids.add(id);
      const row = clean(extractRow(rc.page, b, fields));
      for (const [k, v] of Object.entries(row.values)) if (typeof v === 'number' && rc.guard.redact(String(v)) !== String(v)) {
        row.values[k] = null;
        (row.errors ??= {})[k] = 'redacted';
      }
      const est = rowCost(row, full);
      if (need + est > room) {
        if (!first) return { fresh: ids.size, full: true };
        omitted++;
        continue;
      }
      need += est;
      mine.push(row);
    }
    for (const id of ids) seen.add(id);
    duplicates += again;
    truncated ||= rc.page.notes.some((n) => /truncated/i.test(n));
    room -= need;
    rows.push(...mine);
    rc.guard.observe(new URL(rc.page.url).origin, JSON.stringify(mine), rc.jar.has(rc.page.url));
    return { fresh: ids.size, full: omitted > 0 };
  });
  const invalid = rows.filter((r) => r.errors).length;
  const goOn = w.next !== undefined && w.next < w.range.total;
  const result = {
    schema: fields,
    rows,
    coverage: {
      complete: w.done && w.from === 0 && !w.dynamic && !invalid && !omitted && !truncated && !w.loose.length,
      scope: 'address range', stop: w.stop, ...(w.why ? { why: w.why } : {}), pages: w.read + (omitted ? 1 : 0), total: w.range.total, from: w.from + 1,
      returned: rows.length, duplicates, invalid, omitted, truncated, ...(w.dynamic ? { dynamic: true } : {}), ...(w.loose.length ? { unrecognized: w.loose } : {}),
      next: goOn ? { from: w.next! + 1, url: w.range.at(w.next!), run: again(step, { from: w.next! + 1 }) } : null,
    },
  };
  if (!handOver(step, result)) rc.emit(printCollected(result, full, (s) => rc.guard.redact(s)));
}
