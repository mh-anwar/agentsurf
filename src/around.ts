// The page around a thin answer.
//
// find('stars') on a list of repositories answers with twelve lines that say "Star", and the agent asks the same page
// again: read(), view(), or find() with other words. In 210 recorded runs that was one in four of the turns after the first,
// and 900 tokens of the page from its title on held most of what the second look brought (docs/research/LOOK-AHEAD.md).
// So when an agent's call ends in a look that found little, the page itself follows in the same reply: once per page,
// never past the call's budget, and not when the agent has already been shown most of it.
//
// Only what the session already holds is shown. Nothing is fetched, and the page, its history and its numbers stay.

import { blockText } from './blocks.ts';
import { renderRead } from './render.ts';
import type { RunCtx, RuntimeImpl } from './runtime.ts';
import { estimateTokens } from './tokens.ts';
import type { Block, Page } from './types.ts';

/** a reply longer than this has said enough */
const THIN = 400;
/** how much of the page follows it */
const AROUND = 900;
/** with less room than this left in the call's budget there is no point in starting */
const LEAST = 300;
/** the page counts as shown when this share of its text has been */
const SHOWN = 0.6;
const START = '\nThe page starts:\n';

const isContent = (b: Block): boolean => b.r === 'main' || b.r === 'other' || b.r === 'dialog';
const keyOf = (p: Page): string => p.url.split('#')[0] + '\n' + p.title;

export function register(rt: RuntimeImpl, env: Record<string, string | undefined> = process.env): void {
  if (/^(0|false|no|off)$/i.test(env.AGENTSURF_AROUND ?? '')) return;
  rt.hooks.push({
    step(rc, step) {
      if (!rc.interactive || !rc.lastStep) return;
      // records() and links() that list some have answered: the rest of the page under them would blur which ones match
      const last = rc.out.at(-1) ?? '';
      if (step.verb === 'find' || (step.verb === 'records' && /^0 records/.test(last)) || (step.verb === 'links' && /^no links match/.test(last))) showAround(rc);
    },
  });
}

/** Add the page, from its title on, to a reply that says little about it. */
export function showAround(rc: RunCtx): void {
  const p = rc.rec.page;
  const st = rc.rec.view;
  if (!p || rc.used >= THIN || rc.remaining < LEAST || st.around === keyOf(p)) return;
  let all = 0;
  let seen = 0;
  for (const b of p.blocks) {
    if (!isContent(b)) continue;
    const n = estimateTokens(blockText(b)) + 1;
    all += n;
    if (st.seen[b.hx] !== undefined) seen += n;
  }
  if (!all || seen >= all * SHOWN) return;
  st.around = keyOf(p);
  // a find() that missed has shown the first lines already
  rc.out = rc.out.map((t) => {
    const at = t.indexOf(START);
    if (at < 0) return t;
    rc.used -= estimateTokens(t.slice(at));
    return t.slice(0, at);
  });
  const title = p.blocks.findIndex((b) => b.k === 'h' && (b.lv ?? 1) === 1 && isContent(b) && b.r !== 'dialog');
  const text = renderRead(p, st, rc.refs, { budget: Math.min(AROUND, rc.remaining), from: Math.max(0, title), links: true }).text;
  rc.emit(`${text.endsWith('(end of page)') && title <= 0 ? 'The whole page' : 'The page'}:\n${text}`);
}
