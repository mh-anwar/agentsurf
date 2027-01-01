import type { SurfSession } from './native.mjs';

/** One element query. `in` accepts an AgentSurf scope such as "dialog:Settings". */
export type SurfLocator = (
  | { role: string; name?: string; label?: never; testId?: never; css?: never }
  | { label: string; role?: never; name?: never; testId?: never; css?: never }
  | { testId: string; role?: never; name?: never; label?: never; css?: never }
  | { css: string; role?: never; name?: never; label?: never; testId?: never }
) & { in?: string; exact?: boolean };

/** An action accepts a control number, DSL target string, or structured locator. */
export type SurfTarget = number | string | (SurfLocator & ({ role: string; name: string } | { role?: never }));

/** Conditions that must hold on the same visible element. */
export interface SurfState {
  checked?: boolean;
  disabled?: boolean;
  focused?: boolean;
  selected?: boolean;
  expanded?: boolean;
  pressed?: boolean;
  value?: string;
  /** Case-insensitive substring or a /pattern/flags expression. */
  text?: string;
  /** An attribute name, or "name=value". */
  attr?: string;
}

interface Timing {
  /** Milliseconds to retry, or 0 for one check. Defaults to the session's normal wait. */
  timeoutMs?: number;
}

/** An immutable AgentSurf program. Each action returns a new batch. */
export interface SurfSteps {
  js(source: string): SurfSteps;
  peek(source: string): SurfSteps;
  init(source: string): SurfSteps;
  open(url: string): SurfSteps;
  back(): SurfSteps;
  forward(): SurfSteps;
  reload(): SurfSteps;
  view(): SurfSteps;
  read(): SurfSteps;
  /** Continue at the one-based match number shown by a shortened find result. */
  find(text: string, options?: { from?: number }): SurfSteps;
  links(filter?: string): SurfSteps;
  click(target: SurfTarget): SurfSteps;
  hover(target: SurfTarget): SurfSteps;
  fill(target: SurfTarget, value: string): SurfSteps;
  select(target: SurfTarget, option: string): SurfSteps;
  check(target: SurfTarget): SurfSteps;
  uncheck(target: SurfTarget): SurfSteps;
  press(key: string): SurfSteps;
  submit(): SurfSteps;
  expectText(text: string, options?: Timing & { in?: string }): SurfSteps;
  expectNoText(text: string, options?: Timing & { in?: string }): SurfSteps;
  expectUrl(url: string, options?: Timing): SurfSteps;
  expectTitle(title: string, options?: Timing): SurfSteps;
  /** Wait for a visible match, optionally checking its state. */
  expect(locator: SurfLocator, state?: SurfState & Timing): SurfSteps;
  expectHidden(locator: SurfLocator, options?: Timing): SurfSteps;
  expectCount(locator: SurfLocator, count: number, options?: Timing): SurfSteps;
  /** Submit the entire program to the session once. */
  run(session: Pick<SurfSession, 'surf'>): Promise<string>;
  /** Return the DSL source, including any supplied values. */
  toString(): string;
}

export declare function steps(): SurfSteps;
