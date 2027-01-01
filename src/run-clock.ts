import type { AskPerson } from './guard/ask.ts';

/** A run's time limit. It stands still while a person is deciding: their minutes are not the program's. */
export class RunClock {
  readonly #ac = new AbortController();
  #left: number;
  #since = 0;
  #timer?: NodeJS.Timeout;

  constructor(ms: number) {
    this.#left = ms;
    this.#go();
  }
  get signal(): AbortSignal {
    return this.#ac.signal;
  }
  #go() {
    this.#since = performance.now();
    this.#timer = setTimeout(() => this.#ac.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), this.#left).unref();
  }
  pause(): () => void {
    clearTimeout(this.#timer);
    this.#left = Math.max(0, this.#left - (performance.now() - this.#since));
    return () => this.#go();
  }
  /** The same `ask`, one question at a time and off the clock. */
  around(ask: AskPerson, took: (ms: number) => void): AskPerson {
    let last: Promise<unknown> = Promise.resolve();
    return (q) => {
      const next = last.then(async () => {
        const resume = this.pause();
        const t0 = Date.now();
        try {
          return await ask(q);
        } finally {
          took(Date.now() - t0);
          resume();
        }
      });
      last = next.catch(() => {});
      return next;
    };
  }
}

/** A single question can only pause once, even if the surface repeats its signal. */
export function ownerWait(pause: () => () => void) {
  let resume: (() => void) | undefined;
  let limit: NodeJS.Timeout | undefined;
  const finish = () => {
    resume?.();
    resume = undefined;
  };
  return (ms: number) => {
    if (ms === 0) {
      clearTimeout(limit);
      limit = undefined;
      finish();
    } else if (!limit && Number.isInteger(ms) && ms > 0 && ms <= 120_000) {
      resume = pause();
      limit = setTimeout(finish, ms).unref();
    }
  };
}
