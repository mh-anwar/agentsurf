import type { Surf, SurfOptions } from './native.mjs';

export { steps } from './steps.ts';
export type { SurfSteps, SurfLocator, SurfTarget, SurfState } from './steps.mjs';

export async function createSurf(options: SurfOptions = {}): Promise<Surf> {
  if (options.engine !== undefined && options.engine !== 'chrome' && options.engine !== 'auto') {
    throw new TypeError('Choose auto or chrome for the native engine');
  }
  return (await import('./native-session.ts')).createSurf(options);
}
