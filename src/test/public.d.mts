import type { Browser, BrowserContext, BrowserContextOptions, Page } from 'playwright-core';

export interface SurfTest {
  page: Page;
  context: BrowserContext;
  /** Run agentsurf steps against this page. Failures throw. */
  surf(program: string): Promise<string>;
  close(): Promise<void>;
}

export interface SurfTestOptions {
  context?: BrowserContextOptions;
  /** Allow local test servers. Defaults to false. */
  allowPrivate?: boolean;
}

export declare function createSurfTest(browser: Browser, options?: SurfTestOptions): Promise<SurfTest>;

export * from './browsers.mjs';
export { expect, type Expect } from './assertions.mjs';
