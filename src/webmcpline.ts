// The one line that says a page publishes tools for agents (WebMCP). The names in it are the site's: only plain, short ones
// are repeated, so that none can pass for agentsurf's own words. Kept apart from webmcp.ts, which needs the runtime.

import { scoreInjection } from './guard/inject.ts';
import type { ToolLook } from './engines/chrome/webmcp.ts';

/** names said when a page opens */
const NAMED = 5;
const PREFIX = 'this page offers tools';
export const SOON = `${PREFIX} to call instead of clicking (WebMCP): tools() lists them`;

/** What a tool may be called: the draft allows letters, digits, _ - and . (128 at most). Others are not shown. */
export const NAME = /^[\w.-]{1,128}$/;

/** `book_flightNow` → `book flight now` */
export const nameWords = (s: string): string =>
  s
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/[_.\-\s]+/g, ' ')
    .trim()
    .toLowerCase();

/** A name fit to stand in agentsurf's own line: plain characters, short, and not a sentence to the agent. */
export const plainName = (s: string): boolean => NAME.test(s) && s.length <= 40 && scoreInjection(nameWords(s)).score < 0.5;

/** What an agent usually came for, first: finding a thing, looking at it, the cart. */
const USEFUL: [RegExp, number][] = [
  [/\b(?:debug|test|profile|telemetry|log)\b/, -2],
  [/\b(?:cancel|clear|delete|remove)\b/, -1],
  [/\b(?:search|find|lookup|query)\b/, 5],
  [/\b(?:product|item|availability|price|flights?|hotels?|rooms?|menu|details?)\b/, 4],
  [/\b(?:cart|basket|bag|book|reserve|schedule|add|create|update)\b/, 3],
  [/\b(?:browse|list|get|filter|show)\b/, 2],
];
export const useful = (name: string) => USEFUL.find(([re]) => re.test(nameWords(name)))?.[1] ?? 0;

export function toolsLine(names: string[]): string {
  const ok = [...new Set(names)].filter(plainName);
  if (!ok.length) return SOON;
  const top = ok.map((n, i) => ({ n, i, u: useful(n) })).sort((a, b) => b.u - a.u || a.i - b.i);
  const rest = names.length - Math.min(NAMED, ok.length);
  return `${PREFIX} to call instead of clicking: ${top.slice(0, NAMED).map((x) => x.n).join(', ')}${rest > 0 ? ` +${rest}` : ''}; tools() lists them`;
}

/** The engine's look at a page ('' = none) as the event it reports. */
export function toolsEvent(raw: unknown): string {
  if (typeof raw !== 'string' || !raw || raw.length > 200_000) return '';
  try {
    const l = JSON.parse(raw) as ToolLook;
    const names = Array.isArray(l.names) ? l.names.filter((n) => typeof n === 'string') : [];
    return names.length ? toolsLine(names) : l.soon ? SOON : '';
  } catch {
    return '';
  }
}

export const isToolsEvent = (e: string): boolean => e.startsWith(PREFIX);
