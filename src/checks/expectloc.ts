// Assertions and targets by role, accessible name, label, test id or CSS, optionally inside a scope:
//
//   expect(role='button', name='Send report')              a visible button with that name (substring; name='/re/i'; exact=1)
//   expect(role='button', name='Save', disabled=1)          ... and its state: checked= disabled= enabled= focused= selected=
//                                                            expanded= pressed= (1 or 0), value='…', text='…' (contains), attr='k=v'
//   expect(checked='Kiosk') expect(focused='Email')         shorthand: the control with that name has that state
//   expect(role='row', n=3)  expect(role='dialog', hidden=1)   how many are visible; none visible (or none at all)
//   expect(not='QR codes', role='heading')                  no visible heading with that name
//   expect(label='Clock-in code', value='482 913')          a field by its label;  testid='…'  css='…'
//   expect('Saved', in='dialog:Settings')                   text inside a scope: 'role:name', 'role', '.css' / 'css=…'
//   expect('Available', in='region:Orders >> row:/^Standard/')    nested scopes, outermost first
//   expect(role='region', name='Orders', overflow_px=1)            at most 1px of horizontal overflow
//   within(role='dialog', name='Report a problem') / within('row:Ada') / within()   later steps act inside it
//
// Runs in the real browser (src/checks/locate.ts in the isolated world) and waits like expect('text').

import { slowFactor } from '../conditions.ts';
import type { Step } from '../dsl.ts';
import { VERBS as DSL_VERBS } from '../dsl.ts';
import { waitForChange } from '../eventwait.ts';
import { isBrowser, needChrome, type RunCtx, type RuntimeImpl } from '../runtime.ts';
import { AwError } from '../types.ts';
import { squash } from '../tree.ts';
import { CHECK_KEYS, STATE_KEYS } from './keys.ts';
import { span, tag } from '../trace.ts';
import type { LocMatch, LocResult, LocSpec } from './locate.ts';


const yes = (v: unknown) => v !== undefined && v !== false && v !== 0 && !/^(0|no|false|off)$/i.test(String(v));
/** a state given as a name: expect(checked='Kiosk') */
const asName = (v: unknown) => typeof v === 'string' && !/^(0|1|yes|no|true|false|on|off)$/i.test(v.trim());

export function register(rt: RuntimeImpl): void {
  rt.register('expect_loc', expectLoc);
  rt.register('within', within);
  DSL_VERBS.delete('expect_loc');
}

/** This assertion reads the live DOM and needs no compiled page text. */
export function liveAssertion({ verb, opts }: Step): boolean {
  if (verb !== 'expect' || opts.url !== undefined || opts.url_regex !== undefined || opts.title !== undefined) return false;
  return !CHECK_KEYS.some((k) => opts[k] !== undefined) && wantsLocator(opts, {});
}

/** Does this expect() need the locator (rather than the page-text check)? */
export function wantsLocator(o: Record<string, unknown>, rec: { within?: string }): boolean {
  if (o.overflow_px !== undefined) return true;
  if (o.role !== undefined && String(o.role).toLowerCase() !== 'heading') return true;
  // expect(not='QR codes', role='heading'): no heading with that name (not: the text nowhere on the page)
  if (o.role !== undefined && o.not !== undefined) return true;
  if (o.label !== undefined || o.testid !== undefined || o.test_id !== undefined || o.css !== undefined || o.in !== undefined || o.name !== undefined) return true;
  if (STATE_KEYS.some((k) => o[k] !== undefined) || o.value !== undefined || o.attr !== undefined || o.text !== undefined || o.exact !== undefined) return true;
  // inside within(...), text and headings are looked for in the scope
  return !!rec.within;
}

/**
 * Wait for the page to change (at most `intervalMs`, the old poll timer), then run the locator: on a live chrome
 * page both happen in one round trip (src/eventwait.ts); otherwise a sleep and a locate, as before.
 */
async function locateAfterChange(rc: RunCtx, spec: LocSpec, attempt: number, end: number, intervalMs = 200): Promise<LocResult> {
  const w = await waitForChange(rc, { intervalMs, attempt, end, locate: spec });
  return w.loc ?? (await locate(rc, spec));
}

/** Run the in-page locator once. */
export async function locate(rc: RunCtx, spec: LocSpec): Promise<LocResult> {
  // Reuse an active browser. A failed wire lookup must not start an unrelated
  // installed browser when the session has disabled Chromium.
  await needChrome(rc, 'finding elements by role and name', isBrowser(rc.rec.page?.tier));
  await rc.ensureLive();
  const res = await rc.live({ do: 'probe', what: 'locate', args: spec as Record<string, unknown> });
  try {
    return JSON.parse(res.value ?? 'null') as LocResult;
  } catch {
    throw new AwError('internal', 'the element search returned nothing readable');
  }
}

const desc = (m: { role: string; name: string }) => `${m.role}${m.name ? ` '${clip(m.name)}'` : ''}`;
const clip = (s: string, n = 60) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function specOf(step: Step, rec: { within?: string }, nameFrom?: string): LocSpec {
  const o = step.opts;
  const spec: LocSpec = {};
  if (o.role !== undefined) spec.role = String(o.role).toLowerCase();
  const name = o.name !== undefined ? String(o.name) : nameFrom;
  if (name !== undefined) spec.name = name;
  if (yes(o.exact)) spec.exact = true;
  if (o.label !== undefined) spec.label = String(o.label);
  const tid = o.testid ?? o.test_id;
  if (tid !== undefined) spec.testid = String(tid);
  if (o.css !== undefined) spec.css = String(o.css);
  if (o.level !== undefined) spec.level = Number(o.level);
  const scope = o.in !== undefined ? String(o.in) : rec.within;
  if (scope) spec.within = scope;
  return spec;
}

function what(spec: LocSpec): string {
  const bits = [spec.role ?? (spec.label !== undefined ? 'field' : spec.testid !== undefined ? 'element' : spec.css !== undefined ? 'element' : 'element')];
  if (spec.level) bits[0] = `level ${spec.level} ${bits[0]}`;
  if (spec.text !== undefined) bits.push(`with text '${spec.text}'`);
  if (spec.name !== undefined) bits.push(`named '${spec.name}'`);
  if (spec.label !== undefined) bits.push(`labelled '${spec.label}'`);
  if (spec.testid !== undefined) bits.push(`with test id '${spec.testid}'`);
  if (spec.css !== undefined) bits.push(`matching ${spec.css}`);
  if (spec.within) bits.push(`in ${spec.within}`);
  return bits.join(' ');
}

type Check = (m: LocMatch) => string | undefined;

/** The checks one matched element must pass, each returning why it fails. */
function stateChecks(o: Record<string, unknown>, focus: LocResult['focus']): Check[] {
  const c: Check[] = [];
  const flag = (v: unknown, get: (m: LocMatch) => boolean | undefined, on: string, off: string) => {
    if (v === undefined) return;
    const want = asName(v) ? true : yes(v);
    c.push((m) => (!!get(m) === want ? undefined : `${desc(m)} is ${want ? off : on}`));
  };
  flag(o.checked, (m) => m.checked === true, 'checked', 'not checked');
  if (o.unchecked !== undefined) c.push((m) => (m.checked === true ? `${desc(m)} is checked` : undefined));
  flag(o.disabled, (m) => m.disabled, 'disabled', 'enabled');
  flag(o.enabled, (m) => !m.disabled, 'enabled', 'disabled');
  flag(o.selected, (m) => m.selected, 'selected', 'not selected');
  flag(o.expanded, (m) => m.expanded, 'expanded', 'collapsed');
  if (o.collapsed !== undefined) c.push((m) => (m.expanded ? `${desc(m)} is expanded` : undefined));
  flag(o.pressed, (m) => m.pressed, 'pressed', 'not pressed');
  if (o.focused !== undefined) {
    const want = asName(o.focused) ? true : yes(o.focused);
    c.push((m) => (m.focused === want ? undefined : want ? `${desc(m)} does not have the focus (${focus ? `it is on ${desc(focus)}` : 'nothing has it'})` : `${desc(m)} has the focus`));
  }
  if (o.empty !== undefined) c.push((m) => ((m.value ?? m.text) === '' ? undefined : `${desc(m)} is not empty: '${clip(m.value ?? m.text)}'`));
  if (o.value !== undefined) {
    const v = String(o.value);
    const re = /^\/(.*)\/([a-z]*)$/s.exec(v);
    c.push((m) => {
      const got = m.value ?? '';
      const ok = re ? new RegExp(re[1], re[2]).test(got) : got === v;
      return ok ? undefined : `${desc(m)} has the value '${clip(got)}', expected '${v}'`;
    });
  }
  if (o.text !== undefined) {
    const v = String(o.text);
    const re = /^\/(.*)\/([a-z]*)$/s.exec(v);
    c.push((m) => {
      const ok = re ? new RegExp(re[1], re[2]).test(m.text) : m.text.toLowerCase().includes(squash(v).toLowerCase());
      return ok ? undefined : `${desc(m)} says '${clip(m.text, 120)}', expected it to contain '${v}'`;
    });
  }
  if (o.attr !== undefined) {
    const raw = String(o.attr);
    const i = raw.indexOf('=');
    const k = (i < 0 ? raw : raw.slice(0, i)).trim();
    const v = i < 0 ? undefined : raw.slice(i + 1).trim();
    c.push((m) => {
      const got = m.attrs[k];
      if (got === undefined) return `${desc(m)} has no ${k} attribute`;
      return v === undefined || got === v ? undefined : `${desc(m)} has ${k}="${clip(got)}", expected "${v}"`;
    });
  }
  return c;
}

/** One evaluation of the assertion: undefined when it holds, else why not. */
function judge(step: Step, spec: LocSpec, r: LocResult, own: string | undefined): string | undefined {
  const o = step.opts;
  if (r.noScope) return o.hidden !== undefined && yes(o.hidden) && !own ? undefined : r.noScope;
  const vis = r.matches.filter((m) => m.visible);
  const nth = o.nth !== undefined ? Number(o.nth) : yes(o.last) ? -1 : undefined;
  const pick = nth === undefined ? vis : nth === -1 ? vis.slice(-1) : vis.slice(nth - 1, nth);
  const nearLine = () => {
    if (!r.near.length) return '';
    return ` (${spec.role ?? 'elements'} here: ${r.near.slice(0, 6).map((x) => `'${clip(x.name, 40)}'${x.visible ? '' : ' (hidden)'}`).join(', ')})`;
  };
  // how many
  const nWant = o.n ?? o.count;
  if (nWant !== undefined) {
    const want = Number(nWant);
    if (vis.length === want) return undefined;
    const list = vis.slice(0, 5).map((m) => `'${clip(m.name || m.text, 40)}'`).join(', ');
    return `expected ${want} visible ${what(spec)}, found ${vis.length}${list ? `: ${list}` : ''}${vis.length < r.matches.length ? ` (and ${r.matches.length - vis.length} hidden)` : ''}`;
  }
  // none should be visible
  const hidden = o.hidden !== undefined ? (asName(o.hidden) ? true : yes(o.hidden)) : o.visible !== undefined && !asName(o.visible) ? !yes(o.visible) : false;
  if (hidden || o.not !== undefined) {
    return pick.length ? `${desc(pick[0])} is visible but should not be${pick.length > 1 ? ` (${pick.length} are)` : ''}` : undefined;
  }
  if (!r.matches.length) return `no ${what(spec)} on the page${nearLine()}`;
  if (!pick.length) return nth !== undefined && vis.length ? `there are only ${vis.length} visible ${what(spec)}` : `${desc(r.matches[0])} is on the page but not visible`;
  if (o.overflow_px !== undefined) {
    if (pick.length !== 1) return `expected one visible ${what(spec)} for overflow, found ${pick.length}`;
    const m = pick[0];
    if (m.overflowPx === undefined || !Number.isFinite(m.overflowPx)) return `cannot measure horizontal overflow of ${desc(m)}`;
    if (m.overflowPx > Number(o.overflow_px)) return `${desc(m)} overflows horizontally by ${m.overflowPx}px, expected at most ${o.overflow_px}px`;
  }
  const checks = stateChecks(o, r.focus);
  if (!checks.length) return undefined;
  // the assertion holds when one of the visible matches passes every check
  let why: string | undefined;
  for (const m of pick) {
    const fails = checks.map((c) => c(m)).filter(Boolean) as string[];
    if (!fails.length) return undefined;
    why ??= fails.join('; ');
  }
  return pick.length > 1 ? `${why} (and ${pick.length - 1} more like it)` : why;
}

/** expect(...) with a role, label, test id, CSS, scope or element state. Waits until it holds or the time is up. */
async function expectLoc(rc: RunCtx, step: Step): Promise<void> {
  const o = step.opts;
  const own = step.args.length ? String(step.args[step.args.length - 1]) : undefined;
  // a state given as a name is the element's name: expect(checked='Kiosk')
  let nameFrom: string | undefined = own;
  for (const k of STATE_KEYS) if (asName(o[k]) && o.name === undefined && own === undefined) nameFrom = String(o[k]);
  if (o.not !== undefined && (o.role !== undefined || o.label !== undefined || o.testid !== undefined || o.css !== undefined)) nameFrom = String(o.not);
  const spec = specOf(step, rc.rec as { within?: string }, nameFrom);
  // expect('Saved', in='dialog:Settings') / expect(not='Error', in='row:Ada'): text inside the scope
  const textOnly = spec.role === undefined && spec.label === undefined && spec.testid === undefined && spec.css === undefined && o.name === undefined && !STATE_KEYS.some((k) => asName(o[k]));
  // expect('1 student', exact=1): an element whose whole text is that (getByText with exact)
  if (spec.exact && own !== undefined && o.name === undefined && !spec.role && !spec.label && !spec.testid && !spec.css) {
    spec.text = own;
    delete spec.name;
  }
  if (o.overflow_px !== undefined) {
    if (typeof o.overflow_px !== 'number' || !Number.isFinite(o.overflow_px) || o.overflow_px < 0) throw new AwError('bad_request', 'overflow_px needs a nonnegative number of pixels');
    if (o.n !== undefined || o.count !== undefined || o.not !== undefined || o.hidden !== undefined || o.visible !== undefined) throw new AwError('bad_request', 'check overflow_px separately from count, absence or visibility');
    spec.measureOverflow = true;
    if (textOnly && !spec.text && spec.within && own === undefined) spec.roots = true;
  }
  const textOnly2 = textOnly && !spec.text && !spec.measureOverflow;
  if (!spec.role && !spec.label && !spec.testid && !spec.css && !spec.text && spec.name === undefined && !spec.within) throw new AwError('bad_request', "expect needs something to find: role='button', name='Save', label='Email', testid='…' or css='…'");
  const timeoutMs = o.timeout === undefined ? 5000 * slowFactor(rc.ctx.emulate) : Math.min(Number(o.timeout) < 100 ? Number(o.timeout) * 1000 : Number(o.timeout), rc.waitLeft());
  const inScope = textOnly2 && !!spec.within;
  const look: LocSpec = inScope ? { within: spec.within, roots: true, scopeTerms: [own ?? '', String(o.not ?? '')] } : spec;
  let r = await locate(rc, look);
  // after a lazy action (AGENTSURF_TEST_LAZY=1) a pass is accepted only once the action has been caught up with
  // (settled and read): a pass on the first look may predate the action's effects, and one after a failed look may be
  // an optimistic update the server's answer rolls back (docs/research/LAZY-ACTIONS.md). Looks are event-driven, so
  // "it was false, then true" says nothing about the action having finished.
  let caught = false;
  for (let attempt = 0, end = Date.now() + timeoutMs; ; attempt++) {
    const why = inScope ? scopeText(r, spec.within!, own, o.not !== undefined ? String(o.not) : undefined) : judge(step, spec, r, own);
    if (!why && !caught && rc.rec.lazy) {
      caught = true;
      await rc.catchUp();
      r = await locate(rc, look);
      continue;
    }
    if (!why) return;
    if (Date.now() >= end || rc.ctx.signal?.aborted) throw new AwError('bad_request', why);
    tag('poll:expectloc');
    r = await span('wait', () => locateAfterChange(rc, look, attempt, end));
  }
}

/** Text in a scope: what the scope's elements say. */
function scopeText(r: LocResult, scope: string, own: string | undefined, not: string | undefined): string | undefined {
  if (r.noScope) return not !== undefined && own === undefined ? undefined : r.noScope;
  // Match before truncating the diagnostic preview, without returning the whole region.
  const visible = r.matches.filter((m) => m.visible);
  const texts = visible.map((m) => m.text);
  const has = (index: number) => visible.some((m) => m.scopeHits?.[index]);
  if (not !== undefined && has(1)) return `'${not}' is in ${scope} but should not be`;
  if (own !== undefined && !has(0)) return `'${own}' is not in ${scope}${texts.length ? ` (it says: '${clip(texts.sort((a, b) => b.length - a.length)[0] ?? '', 120)}')` : ' (it is not visible)'}`;
  return undefined;
}

/** within(role='dialog', name='Report a problem') · within('row:Ada') · within('.card') · within(): later steps act inside it. */
async function within(rc: RunCtx, step: Step): Promise<void> {
  const rec = rc.rec as { within?: string };
  const o = step.opts;
  let scope: string | undefined;
  if (step.args.length) scope = String(step.args[0]);
  else if (o.role !== undefined) scope = `${String(o.role).toLowerCase()}${o.name !== undefined ? `:${String(o.name)}` : ''}`;
  else if (o.css !== undefined) scope = `css=${String(o.css)}`;
  if (!scope) {
    rec.within = undefined;
    return void rc.note('steps act on the whole page again');
  }
  const r = await locate(rc, { within: scope, roots: true });
  if (r.noScope) throw new AwError('bad_request', r.noScope);
  rec.within = scope;
  rc.note(`later steps act inside ${scope} (within() ends it)`);
}

/**
 * Something on the page that is no control, by the text it shows: a file name whose menu opens on hover, the heading of
 * a column a card is dropped on. The error of the search for a control stands when no element, or more than one, shows it.
 */
export async function textTarget(rc: RunCtx, target: unknown, miss: unknown): Promise<number> {
  if (typeof target !== 'string' || !(miss instanceof AwError) || miss.code !== 'bad_request' || !/^nothing /.test(miss.message)) throw miss;
  const r = await locate(rc, { text: target, within: (rc.rec as { within?: string }).within }).catch(() => undefined);
  const seen = (r?.matches ?? []).filter((m) => m.visible);
  const exact = seen.filter((m) => squash(m.text).toLowerCase() === squash(target).toLowerCase());
  const pool = exact.length ? exact : seen;
  if (pool.length !== 1) throw miss;
  return pool[0].n;
}

/**
 * click('Search') where "Search" is a bare div: when exactly one visible element reads just that, it is what a person would
 * press. The page view lists it as a control from then on, so the step goes the way of any button, approval included.
 */
export async function pressText(rc: RunCtx, target: unknown): Promise<number | undefined> {
  if (typeof target !== 'string' || !squash(target) || target.length > 200) return undefined;
  const r = await locate(rc, { text: target, press: true, within: (rc.rec as { within?: string }).within }).catch(() => undefined);
  const hits = (r?.matches ?? []).filter((m) => m.visible && squash(m.text).toLowerCase() === squash(target).toLowerCase());
  return hits.length === 1 && !hits[0].disabled ? hits[0].n : undefined;
}

const NOT_FILLABLE = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option', 'group', 'region', 'dialog', 'img', 'heading']);
const FITS: Record<string, (role: string) => boolean> = {
  fill: (r) => !NOT_FILLABLE.has(r),
  check: (r) => r === 'checkbox' || r === 'radio' || r === 'switch' || r === 'menuitemcheckbox' || r === 'menuitemradio',
  uncheck: (r) => r === 'checkbox' || r === 'switch' || r === 'menuitemcheckbox',
  select: (r) => r === 'combobox' || r === 'listbox',
};
const VALUE_VERBS = new Set(['fill', 'select', 'upload', 'drop']);
/** The step names its control by keyword (label=, testid=, css=, role= with name=), so a positional argument is not the target. */
export function keyedTarget(o: Record<string, unknown>): boolean {
  return o.label !== undefined || o.testid !== undefined || o.test_id !== undefined || o.css !== undefined || (o.role !== undefined && o.name !== undefined);
}

/**
 * The live node a step aims at, found by role/name/label/test id inside the current scope, for steps the
 * page view cannot place (a scope is set, or the control is named only by aria-label). Undefined: not found.
 */
export async function locateTarget(rc: RunCtx, step: Step, opts: { actionable?: boolean; must?: boolean } = {}): Promise<number | undefined> {
  const o = step.opts;
  // fill(label='Password', 'value'): with a keyword locator the one positional argument is the value, not the target
  const isValue = VALUE_VERBS.has(step.verb) && step.args.length === 1 && keyedTarget(o);
  const target = !isValue && step.args.length && typeof step.args[0] === 'string' ? String(step.args[0]) : undefined;
  const spec = specOf(step, rc.rec as { within?: string }, target);
  if (target !== undefined && spec.role === undefined && spec.label === undefined && spec.testid === undefined && spec.css === undefined) {
    // a field is found by its label first, then anything with that name
    spec.actionable = true;
  }
  const end = Date.now() + (opts.must ? 5000 : 0);
  for (let attempt = 0; ; attempt++) {
    let r = await locate(rc, spec);
    let vis = r.matches.filter((m) => m.visible && !m.disabled);
    if (!vis.length && spec.actionable && target !== undefined) {
      // by its label (a field), or its visible text
      const r2 = await locate(rc, { label: target, within: spec.within, exact: spec.exact });
      const v2 = r2.matches.filter((m) => m.visible);
      if (v2.length) {
        r = r2;
        vis = v2;
      }
    }
    // fill aims at something that takes text, check at a box, select at a list: a "Show password" button next to the field is not a candidate
    const fits = FITS[step.verb];
    // a choice inside a list has a name too, but nothing can be typed into it
    if (step.verb === 'fill') vis = vis.filter((m) => m.role !== 'option');
    if (fits && vis.length > 1) {
      const narrowed = vis.filter((m) => fits(m.role));
      if (narrowed.length) vis = narrowed;
    }
    const nth = o.nth !== undefined ? Number(o.nth) : undefined;
    if (vis.length) {
      // the exact name wins over a longer one that contains it
      const exact = target !== undefined ? vis.filter((m) => m.name.trim().toLowerCase() === target.trim().toLowerCase()) : [];
      const pool = exact.length ? exact : vis;
      if (nth !== undefined) {
        if (!pool[nth - 1]) throw new AwError('bad_request', `there are only ${pool.length} ${what(spec)}`);
        return pool[nth - 1].n;
      }
      if (pool.length > 1 && opts.must) {
        const names = pool.slice(0, 5).map((m) => desc(m)).join(', ');
        throw new AwError('bad_request', `${pool.length} elements match ${what(spec)}: ${names}`, "add role=, in='…' or nth=N");
      }
      return pool[0].n;
    }
    if (!opts.must) return undefined;
    if (Date.now() >= end || rc.ctx.signal?.aborted) {
      if (r.noScope) throw new AwError('bad_request', r.noScope);
      const hiddenOnes = r.matches.filter((m) => !m.visible);
      throw new AwError('bad_request', hiddenOnes.length ? `${desc(hiddenOnes[0])} is on the page but not visible` : r.matches.some((m) => m.disabled) ? `${desc(r.matches[0])} is disabled` : `no ${what(spec)} on the page${r.near.length ? ` (${spec.role ?? 'elements'} here: ${r.near.slice(0, 6).map((x) => `'${clip(x.name, 40)}'`).join(', ')})` : ''}`);
    }
    tag('poll:locate');
    await span('wait', () => waitForChange(rc, { intervalMs: 200, attempt, end }));
  }
}
