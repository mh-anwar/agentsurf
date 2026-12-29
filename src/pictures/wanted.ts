// Does a program need the pictures of the pages it opens? Then the browser loads them from the start: a canvas drawn
// from them is right, and nothing has to be fetched again before a screenshot (src/engines/pictures.ts).

import type { Step } from '../dsl.ts';
import { PICTURE_JS } from '../engines/pictures.ts';

const PIXELS = new Set(['shot', 'look', 'overflow', 'audit', 'record']);
const CHECKS = ['overflow', 'overflow_px', 'no_overflow', 'audit', 'axe'];

export function wantsPictures(steps: Step[]): boolean {
  return steps.some((s) => PIXELS.has(s.verb) || (s.verb === 'expect' && CHECKS.some((k) => s.opts[k] !== undefined)) || ((s.verb === 'js' || s.verb === 'peek') && PICTURE_JS.test(String(s.args[0] ?? ''))));
}
