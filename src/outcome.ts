// What an agent's action did, when that is not what it looks like. A page often accepts a click or a value without a
// word and does nothing with it: the button waits for a box to be ticked, the field empties itself, the sort order is
// chosen but not sent. The program goes on, its last find() answers about the page, and the agent reports success.
//
// A false alarm costs more than silence (an agent told that a step failed repeats it), so each note here states only
// what was observed, and anything short of certain says nothing:
//   - a click or Enter that set nothing off (src/engines/chrome/pulse.ts decides; real Chrome only)
//   - a field that is empty again, or back to what it held, right after fill()
//   - what the engine saw while acting ("the control did not change state"), when more steps follow and the page view
//     that would have carried it is not shown
//   - a sort order or filter that is set while the list on the page is line for line the one from before

import { blockText } from './blocks.ts';
import type { Step } from './dsl.ts';
import { waitForChange } from './eventwait.ts';
import type { RunCtx } from './runtime.ts';
import { allActs, type Resolved } from './session.ts';
import type { Act, Block, FormDef, Page } from './types.ts';

const WATCHED = new Set(['click', 'fill', 'select', 'check', 'uncheck', 'submit', 'press']);
/** steps that go on filling in the same form: what it does is not decided yet */
const STILL_FILLING = new Set(['fill', 'select', 'check', 'uncheck', 'submit', 'press', 'click', 'upload']);
/** engine events about the action itself (chrome engine.ts, ghost actions.ts) */
const OF_ACTION = /^(?:the field (?:now reads|holds at most|did not keep)|the [\w-]+ field (?:did not accept|\[)|the control did not change state|\[.*\] is still (?:un)?checked|clicked option .* may not have taken|the form was not s(?:en|ubmit)t)/;
/** controls that answer outside the page: the clipboard, a printer, a sound, the pointer */
const OUTSIDE = /\b(?:copy|copied|share|print|play|pause|mute|unmute|listen|zoom|full ?screen|download|save as)\b/i;

export interface Before {
  page: Page;
  /** the control the step names, as it was */
  act?: Act;
}

/** The control a step names, without the errors of resolving it: undefined when it is not plainly one control. */
function named(page: Page, rc: RunCtx, target: unknown): Resolved | undefined {
  const all = allActs(page);
  if (typeof target === 'number') {
    const f = rc.refs.get(target)?.f;
    return f === undefined ? undefined : all.find((x) => x.act.f === f);
  }
  const want = String(target ?? '').toLowerCase().trim();
  const hits = all.filter((x) => x.act.l.toLowerCase().trim() === want || x.act.al?.some((a) => a.toLowerCase().trim() === want));
  return hits.length === 1 ? hits[0] : undefined;
}

export function beforeStep(rc: RunCtx, step: Step): Before | undefined {
  rc.idle = false;
  if (!rc.interactive || !rc.rec.page || !WATCHED.has(step.verb)) return undefined;
  return { page: { ...rc.rec.page, blocks: [...rc.rec.page.blocks] }, act: { ...(named(rc.rec.page, rc, step.args[0])?.act as Act) } };
}

const content = (b: Block) => b.r === 'main' || b.r === 'other';
const holds = (b: Block) => b.i.some((x) => typeof x !== 'string' && /^(?:select|check|radio|input|textarea)$/.test(x.k));

/** The lines of the page's lists and tables that are not controls, in order; empty when it has fewer than five. */
export function listLines(page: Page): string[] {
  const size = new Map<number, number>();
  for (const b of page.blocks) if (b.g !== undefined && content(b) && !holds(b)) size.set(b.g, (size.get(b.g) ?? 0) + 1);
  return Math.max(0, ...size.values()) < 5 ? [] : page.blocks.filter((b) => content(b) && !holds(b)).map((b) => b.hx);
}

/** A form that asks for a person's details or writes something: a choice in it is not meant to change a list. */
const entryForm = (f: FormDef | undefined): boolean =>
  !!f && (f.method === 'POST' || f.fields.some((x) => /^(?:email|password|tel|textarea|file|date)$/.test(x.type)) || f.fields.filter((x) => x.type === 'text').length > 2);

const sendButton = (page: Page, form: number | undefined): Act | undefined =>
  form === undefined ? undefined : allActs(page).find((x) => x.act.k === 'button' && x.act.form === form && !x.act.dis)?.act;

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

async function listOutcome(rc: RunCtx, step: Step, was: Before): Promise<void> {
  const lines = listLines(was.page);
  if (!lines.length || !rc.rec.page || rc.page.url !== was.page.url || !same(lines, listLines(rc.page))) return;
  const now = was.act?.f === undefined ? undefined : allActs(rc.page).find((x) => x.act.f === was.act!.f)?.act;
  // chosen already before the step, or not plainly the same control: nothing to say
  if (!now || (now.val === was.act!.val && now.on === was.act!.on)) return;
  if (entryForm(now.form === undefined ? undefined : rc.page.forms[now.form])) return;
  if (rc.isLive()) {
    // the new list may be on its way
    const end = Date.now() + 1500;
    for (let i = 0; Date.now() < end && !rc.ctx.signal?.aborted; i++) {
      const w = await waitForChange(rc, { intervalMs: 500, attempt: i, end });
      if (!w.changed) continue;
      await rc.reread();
      if (rc.page.url !== was.page.url || !same(lines, listLines(rc.page))) return;
    }
  }
  const button = sendButton(rc.page, now.form);
  if (!button && !rc.isLive()) return;
  rc.note(`{${now.l}} is set, but the list on the page is still the one from before: same lines, same order` + (button ? `; [${button.l}]${rc.refs.of(button)} sends the choice` : ''));
}

function fillOutcome(rc: RunCtx, step: Step, was: Before): void {
  const typed = String(step.args[1] ?? '').trim();
  if (!typed || typed.includes('{{secret:') || !was.act?.f || rc.page.url !== was.page.url) return;
  const now = allActs(rc.page).find((x) => x.act.f === was.act!.f)?.act;
  if (!now || (now.k !== 'input' && now.k !== 'textarea') || /^(?:password|file|hidden|range|color)$/.test(now.type ?? '')) return;
  const shown = (now.val ?? '').trim();
  if (shown && (shown !== (was.act.val ?? '').trim() || shown.toLowerCase() === typed.toLowerCase())) return;
  // a tag field turns what was typed into a chip beside it; an editor shows it as text
  const start = typed.toLowerCase().replace(/\s+/g, ' ').slice(0, 30);
  if (rc.page.blocks.some((b) => blockText(b).toLowerCase().includes(start))) return;
  rc.note(`{${now.l}} did not keep "${typed.length > 40 ? typed.slice(0, 39) + '…' : typed}": it ${shown ? `still holds "${shown}"` : 'is empty again'}`);
}

/** After a step of an agent's program: say what did not happen. Never fails the step. */
export async function sayOutcome(rc: RunCtx, step: Step, was: Before, next?: Step): Promise<void> {
  try {
    const page = rc.rec.page;
    if (!page || rc.rec.lazy) return;
    // the view printed after the last step carries these itself
    if (next) for (const n of page.notes) if (OF_ACTION.test(n)) rc.note(n);
    if (step.verb === 'fill') return fillOutcome(rc, step, was);
    if (step.verb === 'select' || step.verb === 'check' || step.verb === 'uncheck') {
      if (!next || !STILL_FILLING.has(next.verb)) await listOutcome(rc, step, was);
      return;
    }
    const target = step.verb === 'press' ? step.args[1] : step.args[0];
    if (rc.idle && !OUTSIDE.test(`${was.act?.l ?? ''} ${target ?? ''}`) && same(was.page.blocks.map((b) => b.hx), page.blocks.map((b) => b.hx))) {
      rc.note(`nothing happened after ${step.src.length > 60 ? step.src.slice(0, 59) + '…' : step.src}: no request, no change on the page`);
    }
  } catch {
    // an outcome that cannot be read is not reported
  }
}
