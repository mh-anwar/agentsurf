// What an agent's action did, when that is not what it looks like. A page often accepts a click or a value without a
// word and does nothing with it: the button waits for a box to be ticked, the field empties itself, the sort order is
// chosen but not sent. The program goes on, its last find() answers about the page, and the agent reports success.
//
// What a page takes back is typed again, once: a framework that wakes up after the page is drawn empties what was typed
// before it (hydration), and programs fill and send in one call, so a note after the fact comes after the form is gone.
// A field that will not keep its value stops the program before the step that would send the form without it.
//
// A false alarm costs more than silence (an agent told that a step failed repeats it), so each note here states only
// what was observed, and anything short of certain says nothing:
//   - a click or Enter that set nothing off (src/engines/chrome/pulse.ts decides; real Chrome only)
//   - a field that is empty again after fill(), while nothing else on the page changed
//   - what the engine saw while acting ("the control did not change state"), when more steps follow and the page view
//     that would have carried it is not shown
//   - a sort order or filter that is set while the list on the page is line for line the one from before

import { blockText } from './blocks.ts';
import type { Step } from './dsl.ts';
import { waitForChange } from './eventwait.ts';
import type { RunCtx } from './runtime.ts';
import { allActs, type Resolved } from './session.ts';
import { AwError, type Act, type Block, type FormDef, type Page } from './types.ts';

const WATCHED = new Set(['click', 'fill', 'select', 'check', 'uncheck', 'submit', 'press']);
/** steps that go on filling in the same form: what it does is not decided yet */
const STILL_FILLING = new Set(['fill', 'select', 'check', 'uncheck', 'submit', 'press', 'click', 'upload']);
/** engine events about the action itself (chrome engine.ts, ghost actions.ts) */
const OF_ACTION = /^(?:the field (?:now reads|holds at most|did not keep)|the [\w-]+ field (?:did not accept|\[)|the control did not change state|\[.*\] is still (?:un)?checked|clicked option .* may not have taken|the form was not s(?:en|ubmit)t|chose option ".*" for "|that is a text field, not a list)/;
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

/** steps that send what was filled in before them */
const SENDS = new Set(['click', 'submit', 'press']);
/** the fields the program has filled since its last step of another kind, and the steps that filled them */
const filled = new WeakMap<RunCtx, Map<string, Step>>();
/** the note that the last click set nothing off, until a wait() shows otherwise */
const late = new WeakMap<RunCtx, string>();

export async function beforeStep(rc: RunCtx, step: Step): Promise<Before | undefined> {
  rc.idle = false;
  if (!rc.interactive || !rc.rec.page) return undefined;
  if (SENDS.has(step.verb)) for (const [f, by] of filled.get(rc) ?? []) if (!(await keeps(rc, f, by))) throw new AwError('bad_request', `not run: ${lost(rc, f, by)}`, "fill(target, 'text', keys=1) types key by key; view() shows what the page asks for");
  if (!/^(?:fill|select|check|uncheck)$/.test(step.verb)) filled.delete(rc);
  if (!WATCHED.has(step.verb) && !(late.has(rc) && /^(?:wait|expect)$/.test(step.verb))) return undefined;
  return { page: { ...rc.page, blocks: [...rc.page.blocks] }, act: { ...(named(rc.page, rc, step.args[0])?.act as Act) } };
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
  rc.note(`{${now.l}} is set, but the list on the page is still the one from before: same lines, same order` + (button ? `; [${button.l}]${rc.refs.of(button)} sends the choice` : '; the page did not apply it, so go by the rows themselves'));
}

const typedBy = (by: Step) => String(by.args[1] ?? '').trim();
const fieldNow = (rc: RunCtx, f: string) => allActs(rc.page).find((x) => x.act.f === f)?.act;

/** The field stands empty although it was filled. A tag field that made a chip of the text, or an editor that shows it as text, has it. */
function emptied(rc: RunCtx, f: string, by: Step): boolean {
  const now = fieldNow(rc, f);
  if (!now || now.val || (now.k !== 'input' && now.k !== 'textarea') || /^(?:password|file|hidden|range|color)$/.test(now.type ?? '')) return false;
  const start = typedBy(by).toLowerCase().replace(/\s+/g, ' ').slice(0, 30);
  return !rc.page.blocks.some((b) => blockText(b).toLowerCase().includes(start));
}

const lost = (rc: RunCtx, f: string, by: Step) => `{${fieldNow(rc, f)?.l}} does not keep "${typedBy(by).length > 40 ? typedBy(by).slice(0, 39) + '…' : typedBy(by)}": the page empties it again`;

/** Is the value still there? What the page took back is typed once more. */
async function keeps(rc: RunCtx, f: string, by: Step): Promise<boolean> {
  if (!emptied(rc, f, by)) return true;
  await rc.verb('fill', [rc.refs.of(fieldNow(rc, f)!), ...by.args.slice(1)], by.opts);
  if (emptied(rc, f, by)) return false;
  rc.note(`the page emptied {${fieldNow(rc, f)?.l}} after it was filled; it was typed again`);
  return true;
}

async function fillOutcome(rc: RunCtx, step: Step, was: Before): Promise<void> {
  const f = was.act?.f;
  const typed = typedBy(step);
  if (!typed || typed.includes('{{secret:') || !f || rc.page.url !== was.page.url) return;
  // something else came of it (a list filtered, a line added): the field may be empty on purpose
  const rest = (p: Page) => p.blocks.filter((b) => content(b) && !holds(b)).map((b) => b.hx);
  if (!same(rest(was.page), rest(rc.page))) return;
  let mine = filled.get(rc);
  if (!mine) filled.set(rc, (mine = new Map()));
  mine.set(f, step);
  if (!(await keeps(rc, f, step))) rc.note(lost(rc, f, step));
}

/** After a step of an agent's program: say what did not happen. Never fails the step. */
export async function sayOutcome(rc: RunCtx, step: Step, was: Before, next?: Step): Promise<void> {
  try {
    const page = rc.rec.page;
    if (!page || rc.rec.lazy) return;
    // what the click was to bring did come, only later: the note about it was a false alarm
    if ((step.verb === 'wait' && typeof step.args[0] === 'string') || step.verb === 'expect') {
      const i = rc.notes.findIndex((n) => n.startsWith('nothing happened after ') && n === late.get(rc));
      if (i >= 0) rc.notes.splice(i, 1);
      return;
    }
    // the view printed after the last step carries these itself
    if (next) for (const n of page.notes) if (OF_ACTION.test(n)) rc.note(n);
    if (step.verb === 'fill') return await fillOutcome(rc, step, was);
    if (step.verb === 'select' || step.verb === 'check' || step.verb === 'uncheck') {
      if (!next || !STILL_FILLING.has(next.verb)) await listOutcome(rc, step, was);
      return;
    }
    const target = step.verb === 'press' ? step.args[1] : step.args[0];
    // a choice made already, a field clicked to type in it: no effect is what was asked for
    const settled = step.verb !== 'press' && (was.act?.on || /^(?:input|textarea|select|check|radio|file)$/.test(was.act?.k ?? ''));
    if (rc.idle && !settled && !OUTSIDE.test(`${was.act?.l ?? ''} ${target ?? ''}`) && same(was.page.blocks.map((b) => b.hx), page.blocks.map((b) => b.hx))) {
      const said = `nothing happened after ${step.src.length > 60 ? step.src.slice(0, 59) + '…' : step.src}: no request, no change on the page; it may need something else set first`;
      late.set(rc, said);
      rc.note(said);
    }
  } catch {
    // an outcome that cannot be read is not reported
  }
}
