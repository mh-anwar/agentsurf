// Three looks agents ask for by name: url(), html('part') and find('words', around=600), the passage around a match.

import { blockText } from './blocks.ts';
import type { Step } from './dsl.ts';
import { rawText } from './jsvalue.ts';
import { rank, renderLine, terms } from './render.ts';
import { needChrome, type RuntimeImpl, type RunCtx, type VerbHandler } from './runtime.ts';
import { estimateTokens } from './tokens.ts';
import { AwError, type Block, type Page } from './types.ts';

const SOFT = /(?:^|\s)\S*$/;

/** `text` cut to about `room` characters around position `at`, at word boundaries. */
function cut(text: string, at: number, room: number): string {
  if (text.length <= room) return text;
  const from = Math.max(0, Math.min(at - Math.floor(room / 2), text.length - room));
  let s = text.slice(from, from + room);
  if (from + room < text.length) s = s.replace(SOFT, '') + ' …';
  return from > 0 ? '… ' + s.replace(/^\S*\s/, '') : s;
}

/** The lines around each match, about `chars` characters of them, best match first; undefined when nothing matches. */
export function passages(page: Page, refs: Parameters<typeof renderLine>[1], query: string, chars: number, budget: number): string | undefined {
  const { blocks } = page;
  const phrase = query.toLowerCase().replace(/\s+/g, ' ').trim();
  const low = (i: number) => blockText(blocks[i]).toLowerCase();
  let hits = rank(page, query);
  const exact = hits.filter((h) => low(h.index).includes(phrase));
  if (exact.length) hits = exact;
  else if (hits.some((h) => h.all)) hits = hits.filter((h) => h.all);
  else return undefined; // no line has all the words: find() says how close it got
  if (!hits.length) return undefined;
  const taken = new Set<number>();
  const out: string[] = [];
  let left = budget - 30;
  let inside = 0;
  for (const h of hits) {
    if (taken.has(h.index)) {
      inside++;
      continue;
    }
    const t = low(h.index);
    const at = Math.max(0, exact.length ? t.indexOf(phrase) : Math.min(...terms(query).map((w) => t.indexOf(w)).filter((i) => i >= 0), t.length));
    const line = (i: number, room: number, from: number) => {
      const text = blocks[i].k === 'pre' ? String(blocks[i].i[0]) : blockText(blocks[i]);
      const b: Block = text.length > room ? { ...blocks[i], i: [cut(text, from, room)] } : blocks[i];
      return renderLine(b, refs);
    };
    const lines = new Map([[h.index, line(h.index, chars, at)]]);
    let room = chars - Math.min(chars, t.length);
    // outwards, one line up and one line down in turn; the menus around the content are not part of a passage
    for (let up = h.index - 1, down = h.index + 1; room > 0; up--, down++) {
      const next = [up, down].filter((i) => blocks[i] && !taken.has(i) && blocks[i].r === blocks[h.index].r);
      if (!next.length) break;
      for (const i of next) {
        if (room <= 0) break;
        const n = blockText(blocks[i]).length;
        // (a sliver of the next long line says nothing)
        if (n <= room || room >= 80) lines.set(i, line(i, room, i < h.index ? n : 0));
        room -= n;
      }
    }
    const order = [...lines.keys()].sort((a, b) => a - b);
    const text = order.map((i) => lines.get(i)).join('\n');
    const est = estimateTokens(text) + 2;
    if (out.length && est > left) break;
    left -= est;
    for (const i of order) taken.add(i);
    inside++;
    out.push(text);
    if (left < 60 || out.length >= 8) break;
  }
  const n = hits.length;
  return `${n} ${n === 1 ? 'match' : 'matches'} for '${query}'${inside < n ? `, best ${inside} shown` : ''}, with about ${chars} characters around:\n` + out.join('\n…\n');
}

function around(own: VerbHandler): VerbHandler {
  return async (rc, step) => {
    const given = step.opts.around ?? step.opts.context;
    const words = String(step.args[0] ?? '');
    if (given === undefined || !words) return own(rc, step);
    if (step.opts.from !== undefined) throw new AwError('bad_request', 'find from= cannot be combined with around= or context=');
    const chars = Math.min(6000, Math.max(100, Number(given) > 1 ? Math.round(Number(given)) : 600));
    const text = passages(rc.page, rc.refs, words, chars, rc.remaining);
    if (text === undefined) return own(rc, step);
    rc.emit(clip(text, rc.remaining, `find('…', around=${Math.max(100, Math.round(chars / 2))}) shows less`));
  };
}

function clip(text: string, tokens: number, how: string): string {
  if (estimateTokens(text) <= tokens) return text;
  const room = Math.max(200, tokens * 3 - 60);
  return text.length <= room ? text : `${text.slice(0, room)}… [${text.length - room} more characters; ${how}]`;
}

/** url(): the address and the title of the page, as they are now */
async function url(rc: RunCtx): Promise<void> {
  const p = rc.page;
  if (p.tier === 'chrome' && rc.isLive()) {
    await rc.ensureLive();
    // an app may have moved on by itself since the page was read
    const now = JSON.parse((await rc.live({ do: 'probe', what: 'witness' })).value ?? '{}') as { url?: string; title?: string };
    if (now.url && (now.url !== p.url || (now.title ?? '') !== p.title)) await rc.reread();
  }
  rc.emit(`${rc.page.url}\n${rawText(rc.page.title || '(no title)')}`);
}

/** most tokens of HTML one html() prints, whatever the call's budget */
const HTML_TOKENS = 1500;

/** html('#total') · html('Order summary') · html(12): the HTML of one part, without scripts and styles; html() starts at the main content */
async function html(rc: RunCtx, step: Step): Promise<void> {
  const part = step.args[0] ?? step.opts.css;
  await needChrome(rc, 'html()');
  let n: number | undefined;
  if (typeof part === 'number') {
    const r = rc.resolve({ ...step, args: [part] });
    if ('portable' in r) throw new AwError('bad_request', `${part} is from an earlier page`);
    n = r.act.n;
  }
  const res = JSON.parse((await rc.live({ do: 'probe', what: 'html', args: { n, part: n === undefined && part !== undefined ? String(part) : undefined } })).value ?? 'null') as { html?: string; of?: number; len?: number } | null;
  if (!res?.html) throw new AwError('bad_request', `nothing on this page is '${part}'`, "html() takes a CSS selector, a text on the page or a number: html('table.prices'), html('Total'), html(12)");
  if ((res.of ?? 1) > 1) rc.note(`${res.of} elements match '${part}'; this is the first`);
  rc.emit(clip(rawText(res.html), Math.min(rc.remaining, HTML_TOKENS), "a narrower selector shows the rest: html('css selector')"));
}

export function register(rt: RuntimeImpl): void {
  rt.register('url', url);
  rt.register('html', html);
  const own = rt.verbHandler('find');
  if (own) rt.register('find', around(own));
}
