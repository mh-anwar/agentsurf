// Serialized into the main world before page scripts run. Keep all dependencies
// inside this function, including after bundling. Only the host drives time.
function installClock(seed: number) {
  const origin = 1704067200000; // 2024-01-01 UTC
  let time = 0;
  Object.defineProperties(performance, {
    now: { configurable: true, writable: true, value: () => time },
    timeOrigin: { configurable: true, value: origin },
  });
  Object.defineProperty(document.timeline, 'currentTime', { configurable: true, get: () => time });

  // Chrome timestamps input against the real navigation. Stamp each input
  // when dispatched so a retained event still reports its original time.
  function stamp(event: Event) {
    if (event.isTrusted) Object.defineProperty(event, 'timeStamp', { configurable: true, value: time });
  }
  for (const name of ['keydown', 'keyup', 'keypress', 'beforeinput', 'input', 'pointerdown', 'pointerup',
    'pointermove', 'mousedown', 'mouseup', 'mousemove', 'click']) {
    window.addEventListener(name, stamp, true);
  }

  const RealDate = Date;
  RealDate.now = () => origin + Math.floor(time);
  window.Date = new Proxy(RealDate, {
    apply: () => new RealDate(RealDate.now()).toString(),
    construct: (target, args, ctor) => Reflect.construct(target, args.length ? args : [RealDate.now()], ctor),
  });
  RealDate.prototype.constructor = window.Date;

  // Mulberry32. Do not replace crypto.getRandomValues or other secure APIs.
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ seed >>> 15, seed | 1);
    x ^= x + Math.imul(x ^ x >>> 7, x | 61);
    return ((x ^ x >>> 14) >>> 0) / 4294967296;
  };

  let nextId = 1;
  const nativeFrame = window.requestAnimationFrame.bind(window);
  const frames = new Map<number, FrameRequestCallback>();
  window.requestAnimationFrame = callback => {
    if (typeof callback !== 'function') throw new TypeError('Expected an animation frame callback');
    const id = nextId++;
    frames.set(id, callback);
    return id;
  };
  window.cancelAnimationFrame = id => { frames.delete(Number(id)); };

  type Timer = { due: number; period: number; run: () => void };
  const timers = new Map<number, Timer>();
  function schedule(repeat: boolean, handler: TimerHandler, delay = 0, ...args: unknown[]) {
    const period = Math.max(repeat ? 1 : 0, delay | 0);
    const id = nextId++;
    const run = typeof handler === 'function'
      ? () => handler.apply(window, args)
      : () => window.eval(String(handler));
    timers.set(id, { due: time + period, period: repeat ? period : 0, run });
    return id;
  }
  // Match the browser's shared integer timeout/interval IDs, even when
  // compiling this module in a Node project with NodeJS.Timeout overloads.
  Object.assign(window, {
    setTimeout: schedule.bind(null, false),
    setInterval: schedule.bind(null, true),
    clearTimeout: (id: number) => { timers.delete(Number(id)); },
    clearInterval: (id: number) => { timers.delete(Number(id)); },
  });

  // Yield a full task between callbacks. Awaiting Promise.resolve() once can
  // resume in the middle of a chain of promise jobs. Never await the page's
  // callback result, which might itself be waiting for a later timer or frame.
  const channel = new MessageChannel();
  function checkpoint() {
    return new Promise<void>(resolve => {
      channel.port1.onmessage = () => resolve();
      channel.port2.postMessage(null);
    });
  }

  // The host freezes Chrome's document timelines before navigation. Drive
  // ordinary animations from their first observation, leaving authored pauses
  // and animations on other timelines alone.
  const starts = new WeakMap<Animation, number>();
  function syncAnimations(now: number) {
    time = now;
    let flush = false;
    for (const animation of document.getAnimations()) {
      const effect = animation.effect;
      if (!effect || animation.timeline !== document.timeline) continue;
      if (animation.playState === 'finished') {
        if (starts.delete(animation)) flush = true;
        continue;
      }
      let start = starts.get(animation);
      if (start === undefined) {
        if (animation.playState !== 'running') continue;
        start = time;
        starts.set(animation, start);
        animation.pause();
        flush = true;
      }
      const rate = animation.playbackRate;
      const elapsed = (time - start) * rate;
      const timing = effect.getComputedTiming();
      const end = Number(timing.endTime);
      if (rate !== 0 && Math.abs(elapsed) >= end) {
        // A paused animation stays paused even when sought past its end.
        // Native finish settles the original promise and queues finish events.
        starts.delete(animation);
        animation.finish();
        flush = true;
      } else {
        const position = rate < 0 && Number.isFinite(end) ? end + elapsed : elapsed;
        animation.currentTime = position;
        // A backwards fill can keep the same iteration across the start delay.
        const delay = timing.delay ?? 0;
        if ((Number(timing.localTime) < delay) !== (position < delay) ||
            timing.currentIteration !== effect.getComputedTiming().currentIteration) flush = true;
      }
    }
    return flush;
  }

  // Keep each document's ID space, but run all same-origin callbacks on one
  // timeline. A removed or navigated frame must not keep firing its timers.
  const local = { window, document, timers, frames, syncAnimations };
  const clocks = new Set([local]);
  function register(clock: typeof local) {
    clocks.add(clock);
    return time;
  }
  if (window !== top) {
    try {
      const root = top as Window & { __agentsurfCaptureTick?: { register: typeof register } };
      time = root.__agentsurfCaptureTick?.register(local) ?? 0;
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error;
    }
  }
  async function sync(now: number) {
    let flush = false;
    for (const clock of clocks) {
      if (!clock.document.defaultView) clocks.delete(clock);
      else if (clock.syncAnimations(now)) flush = true;
    }
    // Chrome delivers CSS and Web Animation events during a rendering update.
    // Still captures skip screenshots, so explicitly wait at these boundaries.
    // Page frame callbacks remain queued on the virtual clock.
    if (flush) await new Promise(resolve => nativeFrame(resolve));
  }

  let advancing = false;
  async function tick(target: number, paint: boolean) {
    if (advancing) throw new Error('Capture clock is already advancing');
    if (!Number.isFinite(target) || target < time) throw new RangeError('Capture time must be monotonic');
    advancing = true;
    try {
      let budget = 4096;
      await sync(time);
      for (;;) {
        let next: Timer | undefined;
        let owner = local;
        let id = 0;
        for (const clock of clocks) {
          for (const [key, timer] of clock.timers) {
            if (timer.due <= target && (!next || timer.due < next.due)) {
              next = timer;
              owner = clock;
              id = key;
            }
          }
        }
        if (!next) break;
        if (!budget--) throw new Error('Capture timer limit exceeded (4096 per step)');
        await sync(next.due);
        if (!owner.document.defaultView || !owner.timers.delete(id)) continue;
        if (next.period) {
          next.due += next.period;
          owner.timers.set(id, next);
        }
        next.run();
        await checkpoint();
        await sync(time);
      }
      await sync(target);
      if (!paint) return;
      // Snapshot IDs only. An earlier callback may cancel a later one.
      const batches = Array.from(clocks, clock => ({ clock, ids: Array.from(clock.frames.keys()) }));
      for (const { clock, ids } of batches) {
        for (const id of ids) {
          const callback = clock.frames.get(id);
          if (!callback || !clock.document.defaultView) continue;
          if (!budget--) throw new Error('Capture callback limit exceeded (4096 per step)');
          clock.frames.delete(id);
          callback.call(clock.window, time);
          await checkpoint();
        }
      }
      await sync(time);
    } finally {
      advancing = false;
    }
  }
  Object.defineProperty(window, '__agentsurfCaptureTick', { value: Object.assign(tick, { register }) });
}

/** Pass to Page.addScriptToEvaluateOnNewDocument before navigating. */
export function clockSource(seed: number): string {
  if (!Number.isFinite(seed)) throw new RangeError('Capture seed must be finite');
  return `(${installClock.toString()})(${seed >>> 0})`;
}

function step(ms: number, paint: boolean): string {
  if (!Number.isFinite(ms) || ms < 0) throw new RangeError('Expected a non-negative finite capture time');
  return `window.__agentsurfCaptureTick(${ms},${paint})`;
}

/** Advance to an absolute timestamp before sending input. Evaluate with awaitPromise. */
export function seekSource(ms: number): string {
  return step(ms, false);
}

/** Advance to an absolute timestamp and run one frame. Evaluate with awaitPromise. */
export function advanceSource(ms: number): string {
  return step(ms, true);
}
