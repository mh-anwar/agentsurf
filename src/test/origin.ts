// A test author can trust one disposable app for one fixture. Nothing in the
// page, the step language, the environment or a restored sign-in opts into it.
import type { RuntimeDeps } from '../runtime.ts';
import type { SurfTestOptions } from './public.mjs';
import { BLANK } from '../types.ts';

export function fixtureOrigin({ trustedTestOrigin: value, allowPrivate }: SurfTestOptions): string | undefined {
  if (value === undefined) return;
  if (allowPrivate) throw new Error('Use trustedTestOrigin instead of allowPrivate for a single mock app');
  // Accept only the origin itself. In particular never silently widen a path
  // such as /sandbox to every endpoint on a server, or accept userinfo.
  if (typeof value === 'string' && /^https?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d{1,5})?\/?$/i.test(value)) {
    const url = URL.parse(value);
    if (url && url.port !== '0' && /^(?:localhost|127(?:\.\d+){3}|\[::1\])$/.test(url.hostname)) return url.origin;
  }
  throw new Error('trustedTestOrigin requires one HTTP(S) loopback origin without a path, e.g. http://127.0.0.1:3000');
}

export function restrictFixture(deps: RuntimeDeps, origin: string, page: { url(): string }): void {
  const create = deps.createGuard;
  const outside = { ok: false, reason: `this test fixture only allows trustedTestOrigin ${origin}` } as const;
  const matches = (dest: string) => URL.parse(dest)?.origin === origin;
  deps.createGuard = (...args) => {
    const guard = create(...args);
    return {
      ...guard,
      async checkUrl(url, why) {
        if (url !== BLANK && !matches(url)) return outside;
        return guard.checkUrl(url, why);
      },
      async checkStep(step) {
        if (step.verb === 'open' && step.dest === BLANK) return guard.checkStep(step);
        if (step.dest !== undefined && !matches(step.dest)) return outside;
        const result = await guard.checkStep(step);
        // Waive only ordinary consequential-action prompts. Keep hard refusals,
        // outflow checks and the other guard methods intact.
        const firstOpen = step.verb === 'open' && step.method === 'GET' && step.dest !== undefined && page.url() === BLANK;
        if (!result.ok && result.needs && (step.origin === origin || firstOpen)) return { ok: true };
        return result;
      },
    };
  };
}
