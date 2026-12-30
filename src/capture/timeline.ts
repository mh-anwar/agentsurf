// Timeline timestamps are absolute seconds. Sample frame zero at zero, then every 1/fps.
import { parseChord } from '../engines/chrome/keys.ts';

export type Input =
  | { at: number; action: 'down' | 'up' | 'press'; key: string }
  | { at: number; action: 'click'; x: number; y: number };

export interface Settings {
  width: number;
  height: number;
  fps: number;
  frames: number;
  seed: number;
}

export function settings(values: { size?: string; duration?: string; fps?: string; seed?: string }): Settings {
  const size = /^(\d+)x(\d+)$/i.exec(values.size ?? '1280x720');
  const width = Number(size?.[1]), height = Number(size?.[2]);
  if (!size || ![width, height].every(n => n >= 2 && n <= 3840 && n % 2 === 0) || width * height > 3840 * 2160) {
    throw new Error('--size needs two even dimensions up to 3840 per side and 3840×2160 total pixels, e.g. 1280x720');
  }
  const fps = Number(values.fps ?? 24);
  if (!Number.isInteger(fps) || fps < 1 || fps > 60) throw new Error('--fps needs an integer from 1 to 60');
  const seconds = Number(values.duration ?? 6);
  if (!(seconds > 0 && seconds <= 300)) throw new Error('--duration needs a number of seconds above 0 and up to 300');
  const seed = Number(values.seed ?? 1);
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('--seed needs an integer from 0 to 4294967295');
  const frames = Math.max(1, Math.ceil(seconds * fps - 1e-9));
  return { width, height, fps, frames, seed };
}

export function stillFrame(time: string, { frames, fps }: Settings): number {
  const seconds = Number(time);
  if (!(seconds >= 0 && seconds < frames / fps)) throw new Error('--still needs a time inside the video in seconds');
  return Math.min(frames - 1, Math.floor(seconds * fps + 1e-9));
}

export function parseTimeline(events: unknown, { frames, fps, width, height }: Settings): Input[] {
  if (!Array.isArray(events) || events.length > 10_000) throw new Error('Expected a JSON array of up to 10000 timeline events');
  const held = new Set<string>();
  let previous = 0;
  return events.map((event, index): Input => {
    const invalid = (message: string) => new Error(`Timeline event ${index + 1}: ${message}`);
    if (!event || typeof event !== 'object' || Array.isArray(event)) throw invalid('expected an object with at and one action');
    const { at } = event;
    if (!Number.isFinite(at) || at < 0) throw invalid('at must be a non-negative number of seconds');
    if (at < previous) throw invalid('put events in time order');
    if (at * fps > frames - 1 + 1e-9) throw invalid(`after the last frame at ${(frames - 1) / fps}s. Increase --duration`);
    previous = at;
    const actions = Object.keys(event).filter(key => key !== 'at');
    const action = actions[0];
    if (actions.length !== 1 || !['click', 'press', 'up', 'down'].includes(action)) {
      throw invalid('choose exactly one action from down, up, press or click');
    }
    const value = event[action];
    if (action === 'click') {
      if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite) ||
          value[0] < 0 || value[0] >= width || value[1] < 0 || value[1] >= height) {
        throw invalid(`click needs [x, y] inside the ${width}x${height} viewport`);
      }
      return { at, action, x: value[0], y: value[1] };
    }
    if (typeof value !== 'string' || !value || value.length > 32 || (value.length > 1 && value.includes('+'))) {
      throw invalid('use one key at a time, e.g. ArrowRight or Space. Hold modifiers with down and up');
    }
    let key;
    try {
      key = parseChord(value).key;
    } catch {
      throw invalid('unknown key. Try ArrowRight, Space or a single letter');
    }
    const id = key.code || key.key;
    if (action === 'up' && !held.delete(id)) throw invalid(`${id} has no matching down`);
    if (action !== 'up' && held.has(id)) throw invalid(`${id} is already held`);
    if (action === 'down') held.add(id);
    return { at, action: action as 'down' | 'up' | 'press', key: value };
  });
}
