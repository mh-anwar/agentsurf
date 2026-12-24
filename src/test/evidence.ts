// What went wrong in the page since the action before a failed step: failed or 4xx/5xx requests and console errors,
// in at most two lines (or, when nothing did, one line on what went wrong earlier in the test). Read once, when a step fails, from what the live page already collected (no browser round trip).

import { problemLines } from '../checks/index.ts';
import type { Problem } from '../engines/chrome/problems.ts';
import type { RuntimeImpl } from '../runtime.ts';
import { liveId, SESSION_NS, type SessionRecord } from '../session.ts';
import { squash } from '../tree.ts';

/** The action a failure is measured from: its source text and when it started (Date.now()). */
export interface LastAction {
  src: string;
  at: number;
}

/**
 * The action a failure is measured from once an acting step starts. A lazy action dispatched before it and not known
 * to be over (AGENTSURF_TEST_LAZY) keeps that place: what it set off can still arrive while this step catches up with
 * it, and is that action's doing. A chain of lazy actions is measured from the first of them.
 */
export function actionFrom(src: string, pendingLazy: LastAction | undefined, at = Date.now()): LastAction {
  return pendingLazy ?? { src, at };
}

/** Steps that only look: problems after them still belong to the action before. */
export const PASSIVE_VERBS = new Set(['expect', 'view', 'find', 'shot', 'console', 'network', 'help', 'read', 'text', 'links', 'wait', 'snapshot', 'screenshot', 'perf', 'url', 'html']);

const clipLine = (s: string, n = 200) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** `POST 500 /api/x` -> `POST /api/x → 500`; `GET FAILED ERR_X /a` -> `GET /a → failed (ERR_X)` */
function requestEntry(line: string): string {
  let m = /^([A-Z]+) (\d{3}) (\S+)(.*)$/.exec(line);
  if (m) return `${m[1]} ${m[3]} → ${m[2]}${m[4]}`;
  m = /^([A-Z]+) FAILED (\S+) (\S*)(.*)$/.exec(line);
  if (m) return `${m[1]} ${m[3] || '?'} → failed (${m[2]})${m[4]}`;
  return line;
}

/**
 * At most two lines: `since click('Add student'): POST /api/students → 500` and `console: TypeError: …`.
 * Only errors that happened at or after `since.at`; nothing the failure already shows (`shown`: its message and excerpt).
 */
export function evidenceLines(problems: readonly Problem[], o: { since: LastAction; url: string; shown: string; start?: number }): string[] {
  const now = linesFrom(problems, o.since.at, `since ${clipLine(squash(o.since.src), 60)}: `, o);
  if (now.length || o.start === undefined || o.start >= o.since.at) return now;
  // Nothing went wrong since the last action, but something did earlier in the test (a save that failed silently, then
  // a reload whose check fails): one line, labelled with the step it happened during.
  const before = problems.filter((p) => p.at !== undefined && p.at >= o.start! && p.at < o.since.at);
  const step = before.find((p) => p.level === 'error' && p.step)?.step;
  return linesFrom(before, o.start, step ? `earlier, during ${clipLine(squash(step), 60)}: ` : 'earlier in this test: ', o).slice(0, 1);
}

function linesFrom(problems: readonly Problem[], from: number, label: string, o: { url: string; shown: string }): string[] {
  // Chrome also logs every failed request as a console error ("Failed to load resource: … 500"): the request line says it
  const recent = problems.filter((p) => p.level === 'error' && p.at !== undefined && p.at >= from && !(p.kind === 'console' && /^Failed to load resource\b/.test(p.text))).map((p) => ({ ...p, doc: 0 }));
  if (!recent.length) return [];
  const shown = o.shown.toLowerCase();
  const already = (text: string) => {
    const key = text.replace(/ \(×\d+\)$/, '').replace(/^Uncaught\s+/, '').slice(0, 60).toLowerCase().trim();
    return key.length >= 8 && shown.includes(key);
  };
  const pick = (kind: 'request' | 'console') => {
    const lines = problemLines(recent, { kind, allow: [], doc: 0, url: o.url }).lines;
    const more = lines[lines.length - 1]?.startsWith('… ') ? lines.pop()!.replace(/^… (\d+) more kinds$/, '+$1 more') : '';
    const out = lines
      .map((l) => {
        // problemLines writes 'error: text', 'error ×2: text', '×2: POST 500 /x'
        const m = /^(?:(?:error|warning)(?: ×(\d+))?|×(\d+)): (.*)$/s.exec(l);
        const n = m ? (m[1] ?? m[2]) : undefined;
        const text = m ? m[3] : l;
        return (kind === 'request' ? requestEntry(text) : text) + (n ? ` (×${n})` : '');
      })
      .filter((l) => !already(l));
    if (out.length && more) out.push(more);
    return out;
  };
  const reqs = pick('request');
  const cons = pick('console');
  if (!reqs.length && !cons.length) return [];
  const since = label;
  if (!reqs.length) return [clipLine(since + 'console: ' + cons.join('; '))];
  const out = [clipLine(since + reqs.join('; '))];
  if (cons.length) out.push(clipLine('console: ' + cons.join('; ')));
  return out;
}

/** The evidence of session `sid` (the user the test runs as now): its live page's problems and those of pages it closed. */
export async function readEvidence(rt: RuntimeImpl, sid: string, since: LastAction, shown: string, start?: number): Promise<string[]> {
  try {
    const rec = await rt.deps.store.get<SessionRecord>(SESSION_NS, sid).catch(() => undefined);
    const id = rec ? liveId(rec) : sid;
    const live = Object.values(rt.deps.engines).flatMap((e) => (e?.problems ? [...(e.problems(id) ?? [])] : []));
    const all = [...(rec?.earlier ?? []), ...live];
    if (!all.length) return [];
    return evidenceLines(all, { since, url: rec?.page?.url ?? '', shown, start });
  } catch {
    return [];
  }
}
