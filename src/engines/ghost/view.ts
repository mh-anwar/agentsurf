// What the page process needs from a DOM, whichever one it runs on: our own (own.ts, the default)
// or jsdom (jsdom.ts, kept to compare against, AGENTSURF_GHOST_DOM=jsdom).

import type { Clock } from './clock.ts';
import type { ModuleLoader } from './modules.ts';
import type { SurfaceHooks } from './surface.ts';
import type { LoadMsg, NavIntent, NetKind } from './protocol.ts';

/** what a DOM asks of the page process */
export interface ViewHost {
  clock: Clock;
  cpuMs: number;
  modules(): ModuleLoader;
  navigate(intent: NavIntent): void;
  /** something the agent is told: a popup, a dialog, a form that did not validate */
  note(kind: string, msg: string): void;
  error(msg: string): void;
  consoleError(args: unknown[]): void;
  uncaught(e: unknown): void;
  cpuKilled(): void;
  /** a request to the parent; the id cancels it with abort() */
  request(spec: any, cb: (err: string | null, r?: any) => void): number;
  abort(rid: number): void;
  getCookie(): string;
  setCookie(v: string): void;
  /** work that is no timer and holds the settle open: +1, then -1 */
  busy(delta: number): void;
  importMap(text: string): void;
  dynamicImport(spec: string, referrer: string, attrs: unknown): Promise<any>;
  /** called with the window before anything is parsed */
  ready(win: any, ctx: object): void;
}

/** a page as the page process sees it */
export interface View {
  win: any;
  ctx: object;
  hooks: SurfaceHooks;
  /** parse the document and run its scripts (they go on running inside settles) */
  start(): void;
  /** does a script listen for clicks on this very element? */
  listens(el: any): boolean;
  /** the pointer is on this element now */
  hover(el: any): void;
  /** report an exception of page code the way a browser does */
  report(e: unknown, url: string): void;
  /** a promise nobody handled; true when the page took care of it */
  rejected(e: unknown): boolean;
  /** go back inside the document's own history; false when there is nowhere to go */
  back(): boolean;
  /** is a history step still on its way? */
  travelling(): boolean;
  /** around an extraction, which asks for the computed style of every element */
  styles(fn: () => void): void;
  close(): void;
}

export type { LoadMsg, NetKind };
