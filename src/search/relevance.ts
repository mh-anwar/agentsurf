// Is a search engine's answer about the question? An engine that takes us for a robot does not always refuse: Bing's plain
// HTTP endpoints answer "Celtics 126-105 Lakers final score" with a power company's login pages, ten well-formed
// results with a 200. Fused with the others, they push the right ones down, and an agent believes them.

import type { SearchResult } from '../types.ts';

const STOP = new Set(
  ('a an and are as at be best by can do does for from get how i in is it its list me my near new not of on or our should that the their this to top up us use used using was we what when where which who why will with you your ' +
    'le la les de des du un une et en el los las y der die das und ein eine il lo e o os da').split(' '),
);

const fold = (s: string) => s.toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '');

/** The words a result has to be about: no operators, no stop words; all of them when nothing else is left. */
export function topicWords(q: string): string[] {
  const all = [...new Set(fold(q.replace(/(^|\s)-?(?:site|intitle|inurl|filetype):\S+/gi, ' ').replace(/(^|\s)-\S+/g, ' ')).match(/[\p{L}\p{N}]+/gu) ?? [])].filter((w) => w !== 'or' && w !== 'and');
  const kept = all.filter((w) => !STOP.has(w) && (w.length > 1 || /\p{N}/u.test(w) || w.charCodeAt(0) > 0x2e80));
  return kept.length ? kept : all;
}

/** How many of the words a result shows (title, snippet, address); plurals and endings count ("airdrops": "AirDrop"). */
export function onTopic(r: SearchResult, words: string[]): number {
  const hay = fold(`${r.title} ${r.snippet} ${safeDecode(r.url)}`);
  return words.filter((w) => hay.includes(w.length > 5 ? w.slice(0, Math.max(5, w.length - 2)) : w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w)).length;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Words a result needs to count as being about the query: one of one or two, two of three or more. */
const need = (words: string[]) => (words.length <= 2 ? 1 : 2);

/**
 * An answer that ignores the question: of five results or more, at most one in five is about it. A script without
 * spaces (Chinese, Japanese, Thai) is one long "word" here, and is never judged.
 */
export function offTopic(results: SearchResult[], q: string): boolean {
  const words = topicWords(q);
  if (!words.length || results.length < 5 || /[\u0e00-\u0e7f\u3040-\u30ff\u3400-\u9fff]/.test(q)) return false;
  return results.filter((r) => onTopic(r, words) >= need(words)).length <= results.length * 0.2;
}

/** Without the results that share not one word with the query, as long as enough others are left. */
export function dropStrays(results: SearchResult[], q: string): SearchResult[] {
  const words = topicWords(q);
  if (!words.length || /[\u0e00-\u0e7f\u3040-\u30ff\u3400-\u9fff]/.test(q)) return results;
  const kept = results.filter((r) => onTopic(r, words) > 0);
  return kept.length >= 3 ? kept : results;
}
