// Public Playwright handles only. No test runner or global test state.
import { partialDeepStrictEqual } from 'node:assert/strict';
import { isDeepStrictEqual as equal } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import type { Locator, Page } from 'playwright-core';
import type { Expect, OnLocator, OnPage, PollOptions, Text, Timeout, Values } from './assertions.mjs';

function timeoutMs(n: number) {
  if (!Number.isFinite(n) || n < 0 || n > 2_147_483_647) throw new RangeError('Invalid expect timeout');
  return n;
}

function label(name: string, negative: boolean, message?: string) {
  return (message ? message + ' — ' : '') + 'expect.' + (negative ? 'not.' : '') + name;
}

// Bound slow reads as well as the delay between attempts. Callback errors are never
// successful negative assertions. An in-flight callback may finish after the deadline.
async function retry(description: string, options: PollOptions, check: (left: number) => Promise<boolean>): Promise<void> {
  const ms = timeoutMs(options.timeout ?? 5000);
  const intervals = options.intervals ?? [25, 50, 100, 200];
  if (!intervals.length || intervals.some(n => !Number.isFinite(n) || n < 0 || n > 2_147_483_647)) throw new RangeError('Invalid expect.poll intervals');
  const end = ms ? performance.now() + ms : Infinity;
  let timer: NodeJS.Timeout | undefined;
  const timeout = () => new Error(`${description} timed out after ${ms}ms`);
  const deadline = ms && new Promise<never>((_, reject) => { timer = setTimeout(() => reject(timeout()), ms); });
  try {
    for (let i = 0; ; i++) {
      const left = Math.ceil(end - performance.now());
      if (left <= 0) throw timeout();
      const reading = check(ms ? left : 0);
      if (await (deadline ? Promise.race([reading, deadline]) : reading)) return;
      await delay(Math.min(end - performance.now(), intervals[Math.min(i, intervals.length - 1)]));
    }
  } finally {
    clearTimeout(timer);
  }
}

function regex(pattern: RegExp, ignoreCase?: boolean): RegExp {
  const flags = pattern.flags.replace(/[gy]/g, '');
  return new RegExp(pattern.source, ignoreCase === undefined ? flags : flags.replace('i', '') + (ignoreCase ? 'i' : ''));
}

function match(actual: string, expected: Text, ignoreCase?: boolean, contains = false, normalize = false) {
  if (expected instanceof RegExp) return regex(expected, ignoreCase).test(actual);
  const clean = (s: string) => {
    if (normalize) s = s.replace(/[\u200b\u00ad]/g, '').trim().replace(/\s+/g, ' ');
    return ignoreCase ? s.toLowerCase() : s;
  };
  return contains ? clean(actual).includes(clean(expected)) : clean(actual) === clean(expected);
}

function values<R>(run: (name: string, compare: (actual: any) => boolean) => R): Values<R> {
  const numeric = (name: string, n: number | bigint, compare: (v: number | bigint, n: number | bigint) => boolean) =>
    run(name, v => {
      if (typeof v !== 'number' && typeof v !== 'bigint') throw new TypeError(name + ' needs a number or bigint');
      return compare(v, n);
    });
  return {
    toBe: e => run('toBe', v => Object.is(v, e)),
    toEqual: e => run('toEqual', v => equal(v, e)),
    toStrictEqual: e => run('toStrictEqual', v => equal(v, e)),
    toMatchObject: e => run('toMatchObject', v => {
      if (Array.isArray(e) && (!Array.isArray(v) || e.length !== v.length)) return false;
      try { partialDeepStrictEqual(v, e); return true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ERR_ASSERTION') return false; throw error; }
    }),
    toBeTruthy: () => run('toBeTruthy', Boolean),
    toBeFalsy: () => run('toBeFalsy', v => !v),
    toBeDefined: () => run('toBeDefined', v => v !== undefined),
    toBeUndefined: () => run('toBeUndefined', v => v === undefined),
    toBeNull: () => run('toBeNull', v => v === null),
    toBeNaN: () => run('toBeNaN', Number.isNaN),
    toBeInstanceOf: type => run('toBeInstanceOf', v => v instanceof type),
    toBeGreaterThan: n => numeric('toBeGreaterThan', n, (v, e) => v > e),
    toBeGreaterThanOrEqual: n => numeric('toBeGreaterThanOrEqual', n, (v, e) => v >= e),
    toBeLessThan: n => numeric('toBeLessThan', n, (v, e) => v < e),
    toBeLessThanOrEqual: n => numeric('toBeLessThanOrEqual', n, (v, e) => v <= e),
    toBeCloseTo: (n, digits = 2) => run('toBeCloseTo', v => typeof v === 'number' && (v === n || Math.abs(v - n) < 0.5 * 10 ** -digits)),
    toHaveLength: n => run('toHaveLength', v => v?.length === n),
    toContain: e => run('toContain', v => typeof v === 'string' ? typeof e === 'string' && v.includes(e) : [...v].includes(e)),
    toContainEqual: e => run('toContainEqual', v => [...v].some(x => equal(x, e))),
    toMatch: e => run('toMatch', v => typeof v === 'string' && match(v, e, undefined, true)),
    toHaveProperty: (path, ...expected) => run('toHaveProperty', v => {
      for (const k of typeof path === 'string' ? path.split('.') : path) {
        if (v == null || !Object.hasOwn(v, k)) return false;
        v = v[k];
      }
      return !expected.length || equal(v, expected[0]);
    }),
    toThrow: e => run('toThrow', v => {
      if (typeof v !== 'function') throw new TypeError('toThrow needs a function');
      try { v(); return false; }
      catch (error) {
        if (e === undefined) return true;
        if (typeof e === 'function') return error instanceof e;
        return match(error instanceof Error ? error.message : String(error), e, undefined, true);
      }
    }),
  };
}

type Web = (name: string, options: Timeout | undefined, read: (timeout: number) => Promise<boolean>) => Promise<void>;

function pageChecks(page: Page, web: Web): OnPage {
  return {
    toHaveURL: (e, o) => web('toHaveURL', o, async () => {
      if (page.isClosed()) throw new Error('Page is closed');
      return typeof e === 'function' ? e(new URL(page.url())) : match(page.url(), e, o?.ignoreCase);
    }),
    toHaveTitle: (e, o) => web('toHaveTitle', o, async () => match(await page.title(), e, o?.ignoreCase, false, true)),
  };
}

function locatorChecks(loc: Locator, web: Web): OnLocator {
  const one = (name: string, options: Timeout | undefined, read: (o: { timeout: number }) => Promise<boolean>, absent = false) =>
    web(name, options, async timeout => {
      const n = await loc.count();
      if (n > 1) throw new Error(`${name} requires one element, found ${n}`);
      return n === 0 ? absent : read({ timeout });
    });
  const text = (name: string, expected: Text | readonly Text[], options?: Timeout & { useInnerText?: boolean; ignoreCase?: boolean }) =>
    web(name, options, async () => {
      const classes = name === 'toHaveClass';
      const contains = name === 'toContainText';
      const actual = classes ? await loc.evaluateAll(els => els.map(el => el.getAttribute('class') ?? ''))
        : options?.useInnerText ? await loc.allInnerTexts() : await loc.allTextContents();
      const matches = (v: string, e: Text) => match(v, e, options?.ignoreCase, contains, !classes);
      if (typeof expected === 'string' || expected instanceof RegExp) {
        if (actual.length > 1) throw new Error(`${name} requires one element, found ${actual.length}`);
        return actual.length === 1 && matches(actual[0], expected);
      }
      if (!contains) return expected.length === actual.length && expected.every((e, i) => matches(actual[i], e));
      let at = 0;
      for (const v of actual) if (at < expected.length && matches(v, expected[at])) at++;
      return at === expected.length;
    });
  return {
    toBeAttached: o => one('toBeAttached', o, async () => o?.attached !== false, o?.attached === false),
    toBeVisible: o => web('toBeVisible', o, async () => await loc.isVisible() === (o?.visible ?? true)),
    toBeInViewport: o => one('toBeInViewport', o, async opt => {
      const threshold = o?.ratio ?? 0;
      if (!(threshold >= 0 && threshold <= 1)) throw new RangeError('Viewport ratio must be between 0 and 1');
      const ratio = await loc.evaluate(el => new Promise<number>(resolve => {
        const observer = new IntersectionObserver(([entry]) => {
          observer.disconnect();
          resolve(entry.intersectionRatio);
        });
        observer.observe(el);
      }), undefined, opt);
      return ratio > 0 && ratio >= threshold;
    }),
    toBeHidden: o => web('toBeHidden', o, () => loc.isHidden()),
    toBeDisabled: o => one('toBeDisabled', o, opt => loc.isDisabled(opt)),
    toBeEnabled: o => one('toBeEnabled', o, async opt => await loc.isEnabled(opt) === (o?.enabled ?? true)),
    toBeEditable: o => one('toBeEditable', o, async opt => await loc.isEditable(opt) === (o?.editable ?? true)),
    toBeChecked: o => one('toBeChecked', o, async opt => await loc.isChecked(opt) === (o?.checked ?? true)),
    toBeEmpty: o => one('toBeEmpty', o, opt => loc.evaluate(el =>
      el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? !el.value : !el.textContent?.trim(), undefined, opt)),
    toBeFocused: o => one('toBeFocused', o, opt => loc.evaluate(el => el.matches(':focus'), undefined, opt)),
    toHaveCount: (n, o) => web('toHaveCount', o, async () => await loc.count() === n),
    toHaveText: (e, o) => text('toHaveText', e, o),
    toContainText: (e, o) => text('toContainText', e, o),
    toHaveClass: (e, o) => text('toHaveClass', e, o),
    toHaveAttribute(name, e?: Text | Timeout, o?: Timeout & { ignoreCase?: boolean }) {
      const pattern = typeof e === 'string' || e instanceof RegExp ? e : undefined;
      return one('toHaveAttribute', typeof e === 'object' && !(e instanceof RegExp) ? e : o, async opt => {
        const value = await loc.getAttribute(name, opt);
        return value !== null && (pattern === undefined || match(value, pattern, o?.ignoreCase));
      });
    },
    toHaveId: (e, o) => one('toHaveId', o, async opt => match(await loc.getAttribute('id', opt) ?? '', e)),
    toHaveValue: (e, o) => one('toHaveValue', o, async opt => match(await loc.inputValue(opt), e)),
    toHaveValues: (e, o) => one('toHaveValues', o, async opt => {
      const selected = await loc.evaluate(el => {
        if (!(el instanceof HTMLSelectElement) || !el.multiple) throw new Error('toHaveValues needs a multiple select');
        return Array.from(el.selectedOptions, x => x.value);
      }, undefined, opt);
      return e.length === selected.length && e.every((expected, i) => match(selected[i], expected));
    }),
    toHaveCSS: (property, e, o) => one('toHaveCSS', o, async opt =>
      match(await loc.evaluate((el, key) => getComputedStyle(el).getPropertyValue(key), property, opt), e)),
    toHaveJSProperty: (property, e, o) => one('toHaveJSProperty', o, async opt =>
      equal(await loc.evaluate((el, key) => (el as any)[key], property, opt), e)),
    toHaveAccessibleName: (e, o) => one('toHaveAccessibleName', o, async opt => {
      // Snapshots may omit a generic wrapper. Intersect with the original locator so a
      // descendant with the requested name can never stand in for its parent.
      const role = /^- ([a-z]+)\b/.exec(await loc.ariaSnapshot(opt))?.[1];
      if (!role || role === 'text') return false;
      const name = e instanceof RegExp ? regex(e, o?.ignoreCase) : o?.ignoreCase ? new RegExp('^' + e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') : e;
      return await loc.and(loc.page().getByRole(role as Parameters<Page['getByRole']>[0], { name, exact: true })).count() === 1;
    }),
  };
}

function configure(timeout: number): Expect {
  timeoutMs(timeout);
  function assertions(actual: any, message?: string, negative = false): object {
    const web: Web = (name, o, read) => retry(label(name, negative, message), { timeout: o?.timeout ?? timeout }, async left => await read(left) !== negative);
    return {
      get not() { return assertions(actual, message, !negative); },
      ...values((name, compare) => {
        if (compare(actual) === negative) throw new Error(label(name, negative, message) + ' failed');
      }),
      ...(typeof actual?.evaluateAll === 'function' ? locatorChecks(actual, web)
        : typeof actual?.mainFrame === 'function' ? pageChecks(actual, web) : {}),
    };
  }
  function poll(read: () => unknown, o: PollOptions = {}, negative = false): object {
    return {
      get not() { return poll(read, o, !negative); },
      ...values((name, compare) => retry(label(name, negative, o.message), { timeout, ...o }, async () => compare(await read()) !== negative)),
    };
  }
  return Object.assign(assertions, { configure: (o: Timeout) => configure(o.timeout ?? timeout), poll }) as Expect;
}

export const expect: Expect = configure(5000);
