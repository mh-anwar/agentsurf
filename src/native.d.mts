import type { SurfSteps } from './steps.mjs';
export * from './steps.mjs';

export interface SurfOptions {
  /** Start with HTTP unless a browser is needed, or start directly in Chrome. */
  engine?: 'auto' | 'chrome';
  /** Enable access to private addresses for trusted local fixtures. */
  allowPrivate?: boolean;
  viewport?: { width: number; height: number };
  budget?: number;
}
export interface SurfSession {
  /** Calls on one session run in order. A failed step rejects with the diagnostic. */
  surf(program: string | SurfSteps): Promise<string>;
  /** Drain pending calls, dispose pages and forget the session. */
  close(): Promise<void>;
}
export interface SurfStorageState {
  cookies?: {
    name: string; value: string; domain: string; path?: string; expires?: number;
    httpOnly?: boolean; secure?: boolean; sameSite?: 'Strict' | 'Lax' | 'None';
  }[];
  origins?: { origin: string; localStorage: { name: string; value: string }[] }[];
}
export interface Surf {
  /** Create an independent session sharing the lazy browser process. */
  newSession(options?: { storageState?: SurfStorageState }): SurfSession;
  /** Drain all sessions and release the runtime. */
  close(): Promise<void>;
}
export declare function createSurf(options?: SurfOptions): Promise<Surf>;
