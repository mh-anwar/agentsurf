// What js(), peek() and call() print. The value is the page's, so it is shown as it is but cannot pass for agentsurf's
// own lines, and a script that only read something does not bring the whole page with it.

import type { RunCtx } from './runtime.ts';
import { OWN_LINE } from './render.ts';
import type { Loaded, Page } from './types.ts';
import { isToolsEvent } from './webmcpline.ts';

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

/** what a script may call and still only read the page */
const READS = new Set(
  ('querySelector querySelectorAll getElementById getElementsByTagName getElementsByClassName getElementsByName getAttribute hasAttribute closest matches contains item ' +
    'map filter slice join push trim includes indexOf lastIndexOf find findIndex some every flatMap flat from reduce forEach keys values entries concat at sort reverse isArray of ' +
    'split match matchAll test replace replaceAll startsWith endsWith substring substr toLowerCase toUpperCase toString padStart padEnd charAt stringify parse ' +
    'String Number Boolean parseInt parseFloat decodeURIComponent encodeURIComponent getBoundingClientRect getComputedStyle getPropertyValue min max round floor ceil abs').split(' '),
);

/** do the arguments that start at `i` have a comma of their own? */
function hasTwo(s: string, i: number): boolean {
  for (let depth = 0; i < s.length; i++) {
    if ('([{'.includes(s[i])) depth++;
    else if (')]}'.includes(s[i]) && depth-- === 0) return false;
    else if (s[i] === ',' && depth === 0) return true;
  }
  return false;
}

/**
 * Does this script only look something up (js('location.href'), a list of links as text)? Then there is nothing to wait for
 * after it. Anything not plainly so counts as acting: an assignment, a call that is not on the list, await, a timer.
 */
export function onlyReads(code: string): boolean {
  // strings go first; a quote inside a regular expression, or a template with code in it, is not taken apart
  const bare = code.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\$]|\\.)*`/g, '0').replace(/\bnew\s+(?:Set|Map|URL|URLSearchParams|Date|RegExp)\s*\(/g, ' (');
  if (/['"`]/.test(bare) || /\/[^/\n]*['"`][^/\n]*\//.test(code)) return false;
  if (/\b(?:new|await|async|delete|import|class|yield|eval|with|while|do)\b|\+\+|--/.test(bare)) return false;
  // names of its own are fine (const a = …); writing to anything else is not
  const rest = bare.replace(/\b(?:const|let|var)\s+[\w$]+\s*=(?!=)/g, ' ');
  if (/(?:^|[^=!<>])=(?![=>])|>>=|<<=/.test(rest)) return false;
  // a call by a computed name (el[k]()) or of what a call returned
  // (a function written on the spot and run, (() => …)(), is neither)
  const own = /^\s*\(\s*(?:function\b|\([\w$,\s]*\)\s*=>|[\w$]+\s*=>)/.test(rest);
  if (/[\])]\s*\(/.test(own ? rest.replace(/\)\s*\(\s*\)\s*;?\s*$/, ')') : rest)) return false;
  // text.replace(a, b) reads, location.replace(url) leaves the page
  for (const m of rest.matchAll(/\breplace\s*\(/g)) if (!hasTwo(rest, m.index + m[0].length)) return false;
  for (const m of rest.matchAll(/([\w$]+)\s*(?:\?\.)?\s*\(/g)) if (!READS.has(m[1]) && !/^(?:return|typeof|if|in|of|for|function)$/.test(m[1])) return false;
  return true;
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
    for (const e of res.events ?? []) if (!isToolsEvent(e)) rc.note(e);
    return;
  }
  const last = rc.rec.view.last;
  const bare = (u: string) => u.split('#')[0];
  if (!last || bare(last.url) !== bare(before.url) || bare(before.url) !== bare(rc.page.url)) {
    rc.baseline = { blocks: before.blocks.map((b) => ({ hx: b.hx, r: b.r, i: b.i.map((x) => (typeof x === 'string' ? x : x.l)) })) };
    rc.rec.view.last = { url: before.url, seq: rc.rec.view.seq };
  }
}
