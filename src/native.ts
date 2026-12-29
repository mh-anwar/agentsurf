import type { Surf, SurfOptions } from './native.mjs';

export { steps } from './steps.ts';
export type { SurfSteps, SurfLocator, SurfTarget, SurfState } from './steps.mjs';

export async function createSurf(options: SurfOptions = {}): Promise<Surf> {
  if (options.allowPrivate !== undefined && typeof options.allowPrivate !== 'boolean') throw new TypeError('allowPrivate must be a boolean');
  if (options.engine !== undefined && !['auto', 'wire', 'chrome', 'ghost', 'lightpanda'].includes(options.engine)) {
    throw new TypeError('Choose auto, wire, ghost, lightpanda or chrome for the native engine');
  }
  if (options.viewport && ![options.viewport.width, options.viewport.height].every(n => Number.isInteger(n) && n >= 100 && n <= 4000)) {
    throw new RangeError('Use a viewport from 100 to 4000 CSS pixels each way');
  }
  if (options.viewport && options.engine && options.engine !== 'auto' && options.engine !== 'chrome') {
    throw new Error('A viewport needs Chrome. Use the auto or chrome engine.');
  }
  const config = { ...options, viewport: options.viewport && { ...options.viewport } };
  return (await import('./native-session.ts')).createSurf(config);
}
