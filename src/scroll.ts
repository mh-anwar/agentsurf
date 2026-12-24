// scroll(until='text'): load a list that grows as it is scrolled until the text shows. It ends in one of four ways and
// says which: the text is there, the list has ended without it, the limit of steps is reached, or the time is up.
// The last three stop the program, as wait('text') does: what follows was written for a page that shows the text.

import { blockText } from './blocks.ts';
import type { Step } from './dsl.ts';
import { renderFind } from './render.ts';
import type { RunCtx } from './runtime.ts';
import { AwError, type Page } from './types.ts';

const STEPS = 50;
const MOST_STEPS = 200;
/** scrolls in a row that bring no new line before the list counts as ended (a slow answer may miss one) */
const QUIET = 3;

const squashed = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const shows = (p: Page, want: string) => p.blocks.some((b) => squashed(blockText(b)).includes(want));
const lines = (p: Page) => new Set(p.blocks.map((b) => b.hx));

export async function scrollUntil(rc: RunCtx, step: Step, scroll: () => Promise<void>): Promise<void> {
  const text = String(step.opts.until ?? '').trim();
  if (!text) throw new AwError('bad_request', "scroll(until=) needs the text to look for: scroll(until='Event 97')");
  const max = step.opts.max === undefined ? STEPS : Number(step.opts.max);
  if (!Number.isInteger(max) || max < 1 || max > MOST_STEPS) throw new AwError('bad_request', `scroll max= must be a whole number from 1 to ${MOST_STEPS}`);
  const seconds = step.opts.timeout === undefined ? undefined : Number(step.opts.timeout);
  if (seconds !== undefined && !(seconds > 0)) throw new AwError('bad_request', 'scroll timeout= is a number of seconds: scroll(until=…, timeout=20)');
  const want = squashed(text);
  const end = Date.now() + Math.min(seconds === undefined ? Infinity : seconds * 1000, rc.waitLeft());
  const times = (n: number) => `${n} scroll${n === 1 ? '' : 's'}`;
  let done = 0;
  let quiet = 0;
  while (!shows(rc.page, want)) {
    const again = `scroll(until='${text.replace(/'/g, "\\'")}') goes on from here`;
    if (rc.ctx.signal?.aborted) throw new AwError('timeout', 'the call was cancelled');
    if (!rc.isLive() && done) throw new AwError('bad_request', `'${text}' is not on this page, and it loads nothing more: the whole page was read`);
    if (quiet >= QUIET) throw new AwError('bad_request', `'${text}' did not show: the list ended after ${times(done - quiet)}, nothing more loads`, "find('words') searches what is loaded; the site's own search or filter may reach further");
    if (done >= max) throw new AwError('bad_request', `'${text}' did not show in ${times(done)} (the limit; max= up to ${MOST_STEPS}); the list was still growing`, again);
    if (Date.now() >= end) throw new AwError('timeout', `'${text}' did not show in the time for this call, after ${times(done)}; the list was still growing`, again);
    const had = lines(rc.page);
    await scroll();
    done++;
    quiet = rc.page.blocks.some((b) => !had.has(b.hx)) ? 0 : quiet + 1;
  }
  rc.note(done ? `'${text}' shows after ${times(done)}` : `'${text}' was on the page already`);
  // the last step: the line itself, not the whole list that was loaded on the way to it
  if (rc.lastStep) rc.emit(renderFind(rc.page, rc.rec.view, rc.refs, text, rc.remaining).text);
}
