// What js(), peek() and call() print. The value is the page's, so it is shown as it is but cannot pass for agentsurf's
// own lines, and a script that only read something does not bring the whole page with it.

import type { RunCtx } from './runtime.ts';
import { OWN_LINE } from './render.ts';
import type { Loaded, Page } from './types.ts';

/** The engine hands a string over as JSON ("a\nb"): the string itself. Anything else is compact JSON already. */
export function jsString(value: string | undefined): string {
  if (value === undefined) return 'undefined';
  if (value.startsWith('"')) {
    try {
      const v = JSON.parse(value);
      if (typeof v === 'string') return v;
    } catch {} // the text of a node, which may start with a quote of its own
  }
  return value;
}

/**
 * Page text printed with its line breaks: control and invisible formatting characters go, and a line that starts like
 * one of agentsurf's own (a note, a ✗ failure, a page header) gets the leading backslash renderLine gives it.
 */
export function rawText(s: string): string {
  return s
    .split(/\r\n|[\n\r\u000b\u000c\u0085\u2028\u2029]/)
    .map((l) => l.replace(/[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+/g, ''))
    .map((l) => (OWN_LINE.test(l.trimStart()) ? '\\' + l : l))
    .join('\n');
}

const sig = (p: Page) => `${p.url}\n${p.title}\n${p.blocks.map((b) => b.hx).join(',')}`;

/**
 * After a js() step: is there a page to show? Only when the script changed it. As the last step it then shows what
 * changed since the script ran, on a page the agent has not been shown too; before other steps the page stays as due as
 * it was.
 */
export function afterJs(rc: RunCtx, before: Page, due: boolean, res: Loaded): void {
  const changed = sig(before) !== sig(rc.page);
  if (!rc.lastStep) {
    rc.stale = changed || due;
    return;
  }
  rc.stale = changed;
  if (!changed) {
    // what the page did meanwhile (an alert, a refused request) is told with the page, which is not shown
    for (const e of res.events ?? []) if (!e.startsWith('this page offers tools')) rc.note(e);
    return;
  }
  const last = rc.rec.view.last;
  const bare = (u: string) => u.split('#')[0];
  if (!last || bare(last.url) !== bare(before.url) || bare(before.url) !== bare(rc.page.url)) {
    rc.baseline = { blocks: before.blocks.map((b) => ({ hx: b.hx, r: b.r, i: b.i.map((x) => (typeof x === 'string' ? x : x.l)) })) };
    rc.rec.view.last = { url: before.url, seq: rc.rec.view.seq };
  }
}
