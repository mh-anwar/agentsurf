// How a question (src/guard/ask.ts) travels to the person over MCP, and what counts as their answer.
//
// Clients of revision 2026-07-28 get it as the result of the call: `input_required`, with a form and an opaque
// `requestState`; the run waits here, and the client repeats the call with the answer beside the arguments. Clients with a
// handshake (2025-06-18 and later, over stdio) are sent an `elicitation/create` request while the call is open.
//
// "Yes" is one exact value of one required field. An accepted but empty form is not an approval: some clients accept a
// form without fields, or one they cannot draw, by themselves.

import { questionText } from '../guard/ask.ts';
import type { Answer, Question } from '../guard/ask.ts';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** refusing comes first: it is what a hurried Enter picks */
export const NO = 'No, do not do it';
export const YES = 'Yes, go ahead';

/** How long a question stays open, and how long a late answer is still told what became of it. */
export const ASK_MS = 5 * 60_000;
export const LATE_MS = 10 * 60_000;

/** Can this client show a form? `elicitation: {}` means forms; `{url: {}}` alone does not. */
export function canAsk(capabilities: unknown): boolean {
  const e = isObj(capabilities) ? capabilities.elicitation : undefined;
  return isObj(e) && ('form' in e || !('url' in e));
}

/** The form, as `elicitation/create` parameters every version reads the same way. */
export function form(q: Question): Record<string, unknown> {
  return {
    message: questionText(q),
    requestedSchema: { type: 'object', properties: { answer: { type: 'string', title: 'Your decision', enum: [NO, YES] } }, required: ['answer'] },
  };
}

/** The person's decision out of an ElicitResult; anything unclear is not a yes. */
export function readAnswer(r: unknown): Answer {
  if (!isObj(r)) return 'dismissed';
  if (r.action === 'decline') return 'no';
  const said = r.action === 'accept' && isObj(r.content) ? r.content.answer : undefined;
  return said === YES ? 'yes' : said === NO ? 'no' : 'dismissed';
}
