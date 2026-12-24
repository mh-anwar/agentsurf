// Asking the person before a consequential step.
//
// THE INTERFACE is one function, `AskPerson`: hand it a `Question`, get their `Answer`; only 'yes' lets the step go on.
// The server supplies it per run (RunOptions.ask) when the client can put a question to a person (src/server/questions.ts),
// and the guard calls it from checkStep(). Whoever judges a step elsewhere (a request held in the browser) calls
// guard.checkStep() with what is really sent, or `ask` with a Question of its own. Without an `ask`, the guard
// refuses with a confirm('…') token, as it always did.
//
//   - The run's own time limit stands still during a question; an engine's timer around a held request does not.
//   - Questions of one run are put one after another.
//   - The model has no part in it: the answer arrives beside the tool's arguments, never in them, and with an `ask`
//     confirm() approves nothing.
//
// A question is read by a person who may be in a hurry, and part of it was written by a web page that may want a "yes".
// So: agentsurf's own words come first and are fixed; the page's words are named as such, cleaned and cut short.

import type { RunOptions, Verdict } from '../types.ts';
import type { Consequence } from './actions.ts';

export interface Question {
  kind: Consequence | 'outflow';
  /** URL (or origin) it goes to, from the address, never from the page's text */
  to: string;
  /** URL (or origin) of the page it comes from, when known */
  from?: string;
  /** one more sentence in agentsurf's own words: never page text */
  said?: string;
  /** the page's words: the button's label */
  label?: string;
  /** the page's words: what is sent, as names or `name: value` (mask secrets first) */
  fields?: string[];
}

/** 'no': they refused; 'dismissed': closed without choosing; 'timeout': no answer in time; 'gone': nobody left to ask. */
export type Answer = 'yes' | 'no' | 'dismissed' | 'timeout' | 'gone';
export type AskPerson = (q: Question) => Promise<Answer>;

/** Run options with a way to ask; without `ask` the client cannot. */
export type AskingRunOptions = RunOptions & { ask?: AskPerson };

/**
 * A guard's verdict where a person can be asked. `asked`: they were just asked and said yes (time has passed: the page may
 * have changed). `ask`: a refusal from a check that cannot wait; calling it asks them and gives the verdict that counts.
 */
export type AskVerdict = Verdict & { asked?: true; ask?: () => Promise<Verdict> };

const HEAD: Record<Question['kind'], (site: string) => string> = {
  purchase: (s) => `Send this order to ${s}?`,
  payment: (s) => `Make this payment on ${s}?`,
  transfer: (s) => `Make this money transfer on ${s}?`,
  deletion: (s) => `Delete this on ${s}?`,
  sending: (s) => `Send or publish this on ${s}?`,
  cancellation: (s) => `Cancel this on ${s}?`,
  outflow: (s) => `Send your data to ${s}?`,
};

const MAX_LABEL = 60;
const MAX_FIELD = 40;
const MAX_FIELDS = 6;
const MAX_HOST = 60;

/**
 * Text a web page wrote, fit to stand in a question: one line, no control, invisible or direction-changing characters,
 * no quotes that could end ours early, nothing a client would render as a link or markup, at most `max` characters.
 */
export function pageWords(s: string, max: number): string {
  const t = s
    .slice(0, 4000)
    .normalize('NFC')
    .replace(/[\p{Z}\s]+/gu, ' ')
    .replace(/[\p{C}\u115f\u1160\u3164\uffa0\u2800]/gu, '')
    .replace(/(\p{M}{2})\p{M}+/gu, '$1')
    .replace(/(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S*/gi, '(link)')
    .replace(/["“”„‟«»〝〞＂]/g, "'")
    .replace(/[`*_<>[\]|\\]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
  const chars = [...t];
  return chars.length > max ? chars.slice(0, max - 1).join('').trimEnd() + '…' : t;
}

/** For a person: the host as the browser goes to it (punycode for look-alike letters), its end kept when long: that is who owns it. */
export function siteName(url: string): string {
  try {
    const u = new URL(url);
    const h = u.host.length > MAX_HOST ? '…' + u.host.slice(1 - MAX_HOST) : u.host;
    const local = /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(u.hostname);
    return u.protocol === 'http:' && !local ? `${h} (connection not encrypted)` : h;
  } catch {
    return 'an unknown site';
  }
}

/** The question as the person reads it. Few lines, the weightiest first: Claude Code folds away all but the first three. */
export function questionText(q: Question): string {
  const to = siteName(q.to);
  const from = q.from ? siteName(q.from) : to;
  const lines = [HEAD[q.kind](to)];
  if (from !== to) lines.push(`The page is on ${from}, but this goes to ${to}.`);
  if (q.said) lines.push(q.said);
  const page: string[] = [];
  const label = pageWords(q.label ?? '', MAX_LABEL);
  if (label) page.push(`button "${label}"`);
  const fields = (q.fields ?? []).map((f) => pageWords(f, MAX_FIELD).replace(/^(\S+) \1$/i, '$1')).filter(Boolean);
  if (fields.length) page.push(`it sends ${fields.slice(0, MAX_FIELDS).join(', ')}${fields.length > MAX_FIELDS ? ` and ${fields.length - MAX_FIELDS} more` : ''}`);
  if (page.length) lines.push(`The website's own words, not checked: ${page.join('; ')}.`);
  lines.push('agentsurf stopped the agent here: nothing has been sent yet.');
  return lines.join('\n');
}

/** What the agent is told when the answer was not yes. */
export const REFUSED: Record<Exclude<Answer, 'yes'>, string> = {
  // (some clients decline by themselves when told never to ask: Codex with approval_policy "never")
  no: 'agentsurf asked for the user\'s approval and the answer was no, so it was not done. Do not look for another way to do it',
  dismissed: 'agentsurf asked for the user\'s approval, but the question was closed without a decision, so it was not done. Talk to the user before trying again',
  timeout: 'agentsurf asked for the user\'s approval, but nobody answered in time, so it was not done. Tell the user; the same step asks them again',
  gone: 'it needs the user\'s approval and the client that could ask them went away, so it was not done',
};
