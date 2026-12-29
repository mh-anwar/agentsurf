import type { Locator, Page } from 'playwright-core';

type Text = string | RegExp;
type Timeout = { timeout?: number };
type TextOptions = Timeout & { ignoreCase?: boolean };
type PollOptions = Timeout & { message?: string; intervals?: readonly number[] };
type Negatable<T> = T & { readonly not: Negatable<T> };

interface Values<R> {
  toBe(expected: unknown): R;
  toEqual(expected: unknown): R;
  toStrictEqual(expected: unknown): R;
  toMatchObject(expected: object): R;
  toBeTruthy(): R;
  toBeFalsy(): R;
  toBeDefined(): R;
  toBeUndefined(): R;
  toBeNull(): R;
  toBeNaN(): R;
  toBeInstanceOf(type: Function): R;
  toBeGreaterThan(n: number | bigint): R;
  toBeGreaterThanOrEqual(n: number | bigint): R;
  toBeLessThan(n: number | bigint): R;
  toBeLessThanOrEqual(n: number | bigint): R;
  toBeCloseTo(n: number, digits?: number): R;
  toHaveLength(n: number): R;
  toContain(item: unknown): R;
  toContainEqual(item: unknown): R;
  toMatch(pattern: Text): R;
  toHaveProperty(path: string | readonly (string | number)[], value?: unknown): R;
  toThrow(expected?: Text | (new (...args: any[]) => Error)): R;
}

interface OnPage {
  toHaveURL(url: Text | ((url: URL) => boolean), options?: TextOptions): Promise<void>;
  toHaveTitle(title: Text, options?: TextOptions): Promise<void>;
}

interface OnLocator {
  toBeAttached(options?: Timeout & { attached?: boolean }): Promise<void>;
  toBeVisible(options?: Timeout & { visible?: boolean }): Promise<void>;
  toBeInViewport(options?: Timeout & { ratio?: number }): Promise<void>;
  toBeHidden(options?: Timeout): Promise<void>;
  toBeDisabled(options?: Timeout): Promise<void>;
  toBeEnabled(options?: Timeout & { enabled?: boolean }): Promise<void>;
  toBeEditable(options?: Timeout & { editable?: boolean }): Promise<void>;
  toBeChecked(options?: Timeout & { checked?: boolean }): Promise<void>;
  toBeEmpty(options?: Timeout): Promise<void>;
  toBeFocused(options?: Timeout): Promise<void>;
  toHaveCount(count: number, options?: Timeout): Promise<void>;
  toHaveText(text: Text | readonly Text[], options?: TextOptions & { useInnerText?: boolean }): Promise<void>;
  toContainText(text: Text | readonly Text[], options?: TextOptions & { useInnerText?: boolean }): Promise<void>;
  toHaveAttribute(name: string, value?: Text, options?: TextOptions): Promise<void>;
  toHaveAttribute(name: string, options?: Timeout): Promise<void>;
  toHaveClass(name: Text | readonly Text[], options?: Timeout): Promise<void>;
  toHaveId(id: Text, options?: Timeout): Promise<void>;
  toHaveValue(value: Text, options?: Timeout): Promise<void>;
  toHaveValues(values: readonly Text[], options?: Timeout): Promise<void>;
  toHaveCSS(property: string, value: Text, options?: Timeout): Promise<void>;
  toHaveAccessibleName(name: Text, options?: TextOptions): Promise<void>;
  toHaveJSProperty(property: string, value: unknown, options?: Timeout): Promise<void>;
}

export interface Expect {
  (actual: Locator, message?: string): Negatable<OnLocator & Values<void>>;
  (actual: Page, message?: string): Negatable<OnPage & Values<void>>;
  (actual: unknown, message?: string): Negatable<Values<void>>;
  configure(options: Timeout): Expect;
  poll(read: () => unknown, options?: PollOptions): Negatable<Values<Promise<void>>>;
}

export declare const expect: Expect;
