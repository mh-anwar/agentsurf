// The page around a thin answer.
//
// find('stars') on a list of repositories answers with twelve lines that say "Star", and the agent asks the same page
// again: read(), view(), or find() with other words. In 210 recorded runs that was one in four of the turns after the first,
// and the page from its title on often held what the second look brought (docs/research/LOOK-AHEAD.md). So when an agent's
// call ends in a find() with a short answer, the page follows in the same reply: once per page, never past the call's
// budget, and not when the agent has already been shown most of it. Not after a miss: the agent mostly goes elsewhere then.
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
const AROUND = 500;
/** with less room than this left in the call's budget there is no point in starting */
const LEAST = 300;
/** the page counts as shown when this share of its text has been */
const SHOWN = 0.6;

const isContent = (b: Block): boolean => b.r === 'main' || b.r === 'other' || b.r === 'dialog';
const keyOf = (p: Page): string => p.url.split('#')[0] + '\n' + p.title;

export function register(rt: RuntimeImpl, env: Record<string, string | undefined> = process.env): void {
  if (/^(0|false|no|off)$/i.test(env.AGENTSURF_AROUND ?? '')) return;
  rt.hooks.push({
    step(rc, step) {
      if (!rc.interactive || !rc.lastStep) return;
      if (step.verb === 'find' && !rc.out.some((t) => /^no (?:match for|line on this page)/.test(t))) showAround(rc);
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
  const title = p.blocks.findIndex((b) => b.k === 'h' && (b.lv ?? 1) === 1 && isContent(b) && b.r !== 'dialog');
  const text = renderRead(p, st, rc.refs, { budget: Math.min(AROUND, rc.remaining), from: Math.max(0, title), links: true }).text;
  rc.emit(`${text.endsWith('(end of page)') && title <= 0 ? 'The whole page' : 'The page'}:\n${text}`);
}
