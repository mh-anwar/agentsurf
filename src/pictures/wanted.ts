// Does a program need the pictures of the pages it opens? Then the browser loads them from the start: a canvas drawn
// from them is right, and nothing has to be fetched again before a screenshot (src/engines/pictures.ts).

import type { Step } from '../dsl.ts';
import { FONT_JS, MEASURE_JS, PICTURE_JS } from '../engines/pictures.ts';

const PIXELS = new Set(['shot', 'look', 'overflow', 'audit', 'record']);
const CHECKS = ['overflow', 'overflow_px', 'no_overflow', 'audit', 'axe'];

export function wantsPictures(steps: Step[]): boolean {
  return steps.some((s) => PIXELS.has(s.verb) || (s.verb === 'expect' && CHECKS.some((k) => s.opts[k] !== undefined)) || ((s.verb === 'js' || s.verb === 'peek') && PICTURE_JS.test(String(s.args[0] ?? ''))));
}

/** A font or geometry read needs text metrics, but it should not download every picture. */
export function wantsFonts(steps: Step[]): boolean {
  return steps.some((s) => {
    if (s.verb !== 'js' && s.verb !== 'peek') return false;
    const code = String(s.args[0] ?? '');
    return FONT_JS.test(code) || MEASURE_JS.test(code);
  });
}
