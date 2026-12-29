import type { Browser, BrowserContext, BrowserContextOptions, Page } from 'playwright-core';

export interface SurfTest {
  page: Page;
  context: BrowserContext;
  /** Run agentsurf steps against this page. Failures throw. */
  surf(program: string): Promise<string>;
  /** Copy current cookies and local storage into a separate fixture with a blank page.
   * Waits for earlier surf calls. Close each fixture independently. */
  fork(options?: SurfTestForkOptions): Promise<SurfTest>;
  /** Drain pending surf and fork calls, then release just this fixture. */
  close(): Promise<void>;
}

export interface SurfTestOptions {
  context?: BrowserContextOptions;
  /** Allow local test servers. Defaults to false. */
  allowPrivate?: boolean;
  /** Allow mock actions without approval on one trusted HTTP(S) loopback origin.
   * Restricts surf URLs and direct browser requests to that origin. Use instead of allowPrivate.
   * Only for synthetic apps under your control, including their redirects and backend. */
  trustedTestOrigin?: string;
}

export interface SurfTestForkOptions extends Omit<SurfTestOptions, 'context'> {
  /** Fresh context settings. Only baseURL defaults to the parent's value. */
  context?: Omit<BrowserContextOptions, 'storageState'>;
  /** Include IndexedDB in the snapshot for apps that keep sign-in state there. */
  indexedDB?: boolean;
}

export declare function createSurfTest(browser: Browser, options?: SurfTestOptions): Promise<SurfTest>;

export * from './browsers.mjs';
export { expect, type Expect } from './assertions.mjs';
