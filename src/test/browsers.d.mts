import type { Browser, LaunchOptions } from 'playwright-core';
export type { Browser, BrowserContext, BrowserContextOptions, LaunchOptions, Locator, Page } from 'playwright-core';

export interface BrowserLauncher<Name extends 'chromium' | 'firefox' | 'webkit'> {
  name(): Name;
  executablePath(): string;
  /** Launch an isolated browser process. Chromium always requires the sandbox. */
  launch(options?: LaunchOptions): Promise<Browser>;
}

export declare const chromium: BrowserLauncher<'chromium'>;
export declare const firefox: BrowserLauncher<'firefox'>;
export declare const webkit: BrowserLauncher<'webkit'>;
export declare const devices: typeof import('playwright-core').devices;
/** The installed driver version, without the leading v in container image tags. */
export declare const playwrightVersion: string;
