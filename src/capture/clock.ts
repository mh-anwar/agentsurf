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

  // Freeze ordinary document-timeline CSS animations at first observation.
  // Leave authored pauses and animations driven by other timelines alone.
  const starts = new WeakMap<Animation, number>();
  function syncAnimations() {
    for (const animation of document.getAnimations()) {
      if (animation.timeline !== document.timeline) continue;
      let start = starts.get(animation);
      if (start === undefined) {
        if (animation.playState !== 'running') continue;
        start = time;
        starts.set(animation, start);
        animation.pause();
      }
      animation.currentTime = (time - start) * animation.playbackRate;
    }
  }

  let advancing = false;
  async function tick(target: number, paint: boolean) {
    if (advancing) throw new Error('Capture clock is already advancing');
    if (!Number.isFinite(target) || target < time) throw new RangeError('Capture time must be monotonic');
    advancing = true;
    try {
      let budget = 4096;
      syncAnimations();
      for (;;) {
        let next: Timer | undefined;
        let id = 0;
        for (const [key, timer] of timers) {
          if (timer.due <= target && (!next || timer.due < next.due)) {
            next = timer;
            id = key;
          }
        }
        if (!next) break;
        if (!budget--) throw new Error('Capture timer limit exceeded (4096 per step)');
        time = next.due;
        timers.delete(id);
        if (next.period) {
          next.due += next.period;
          timers.set(id, next);
        }
        syncAnimations();
        next.run();
        await checkpoint();
        syncAnimations();
      }
      time = target;
      syncAnimations();
      if (!paint) return;
      // Snapshot IDs only. An earlier callback may cancel a later one.
      for (const id of Array.from(frames.keys())) {
        const callback = frames.get(id);
        if (!callback) continue;
        if (!budget--) throw new Error('Capture callback limit exceeded (4096 per step)');
        frames.delete(id);
        callback.call(window, time);
        await checkpoint();
      }
      syncAnimations();
    } finally {
      advancing = false;
    }
  }
  Object.defineProperty(window, '__agentsurfCaptureTick', { value: tick });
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
