import type { SurfSteps } from './steps.mjs';
export * from './steps.mjs';

export type SurfEngine = 'wire' | 'ghost' | 'lightpanda' | 'chrome';
export interface SurfOptions {
  /** Auto can start directly in Chrome for browser checks in the same program. A named engine disables the other script engines. */
  engine?: 'auto' | SurfEngine;
  /** Enable access to private addresses for trusted local fixtures. */
  allowPrivate?: boolean;
  viewport?: { width: number; height: number };
  budget?: number;
}
export interface SurfRunOptions {
  signal?: AbortSignal;
  /** Output budget for this call, from 200 to 30,000 estimated tokens. */
  budget?: number;
}
export interface SurfResult {
  ok: boolean;
  text: string;
  /** Images explicitly requested by the program. Data is base64. */
  images?: { mime: string; data: string }[];
  /** The last page's engine, step count, wall time, estimated output tokens and runtime fetch count. */
  stats: { tier?: SurfEngine; steps: number; ms: number; tokens: number; fetches: number };
}
export interface SurfSession {
  /** Calls on one session run in order. A failed step rejects with the diagnostic. */
  surf(program: string | SurfSteps, options?: SurfRunOptions): Promise<string>;
  /** A failed step returns ok=false. Rejects for a closed session or invalid caller options. */
  run(program: string | SurfSteps, options?: SurfRunOptions): Promise<SurfResult>;
  /** Snapshot cookies and local storage into a separate session, without copying pages or approvals. */
  fork(): Promise<SurfSession>;
  /** Drain pending calls, dispose pages and forget the session. */
  close(): Promise<void>;
}
interface StorageArrays {
  cookies?: {
    name: string; value: string; domain: string; path?: string; expires?: number;
    httpOnly?: boolean; secure?: boolean; sameSite?: 'Strict' | 'Lax' | 'None';
  }[];
  origins?: { origin: string; localStorage: { name: string; value: string }[] }[];
}
export type SurfStorageState = StorageArrays & (
  Required<Pick<StorageArrays, 'cookies'>> | Required<Pick<StorageArrays, 'origins'>>
);
export interface Surf {
  /** Create an independent session sharing the lazy browser process. */
  newSession(options?: { storageState?: SurfStorageState }): SurfSession;
  /** Drain all sessions and release the runtime. */
  close(): Promise<void>;
}
export declare function createSurf(options?: SurfOptions): Promise<Surf>;
