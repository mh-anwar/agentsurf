// What will this program need on the page it is about to open? A later step
// still checks capabilities itself. Never infer requirements across a change
// of page, account or engine, or an unknown extension verb.
import type { Step } from './dsl.ts';
import { BUDGET_KEYS, wantsLocator } from './checks/keys.ts';
import { FONT_JS, PICTURE_JS } from './engines/pictures.ts';

export type BrowserNeed = 'signin' | 'pixels' | 'layout' | 'locator' | 'coords' | 'performance' | 'diagnostics';

const SAME_PAGE = new Set(['view', 'links', 'outline', 'url', 'find', 'fill', 'select', 'check']);

export function browserNeed(steps: readonly Step[], start: number): BrowserNeed | undefined {
  for (let i = start; i < steps.length; i++) {
    const { verb, args, opts } = steps[i];
    if (verb === 'signin') return 'signin';
    if (verb === 'shot') return 'pixels';
    if (verb === 'overflow' || verb === 'audit') return 'layout';
    if (verb === 'perf') return 'performance';
    if (verb === 'expect') {
      if (BUDGET_KEYS.some(k => opts[k] !== undefined)) return 'performance';
      if (opts.console !== undefined || opts.requests !== undefined) return 'diagnostics';
      if (['overflow', 'no_overflow', 'audit', 'axe', 'overflow_px'].some(k => opts[k] !== undefined)) return 'layout';
      if (wantsLocator(opts, {})) return 'locator';
      continue;
    }
    if (verb === 'click' && !args.length && opts.x !== undefined && opts.y !== undefined) return 'coords';
    if (verb === 'scroll' && opts.dy !== undefined) return 'coords';
    if (verb === 'js' || verb === 'peek') {
      const code = String(args[0] ?? '');
      if (PICTURE_JS.test(code)) return 'pixels';
      if (LAYOUT_JS.test(code)) return 'layout';
    }
    if (!SAME_PAGE.has(verb)) break;
  }
  return undefined;
}

/** layout and style reads: Lightpanda has no layout, so these return made-up values there */
const GEOMETRY_JS = /getBoundingClientRect|getClientRects|offset(Width|Height|Top|Left|Parent)|client(Width|Height|Top|Left)|scroll(Width|Height|Top|Left|By|To|IntoView)|inner(Width|Height)|outer(Width|Height)|elementsFromPoint|elementFromPoint|getComputedStyle|checkVisibility|IntersectionObserver|ResizeObserver|matchMedia|devicePixelRatio|visualViewport/;
export const LAYOUT_JS = new RegExp(GEOMETRY_JS.source + '|' + FONT_JS.source);
