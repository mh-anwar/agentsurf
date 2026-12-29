// This module belongs to the test entry point only. Looking up an image tag
// should need just the manifest, without initializing the browser driver.
import { createRequire } from 'node:module';
import type { BrowserLauncher } from './browsers.mjs';
export type { BrowserLauncher, Browser, BrowserContext, BrowserContextOptions, LaunchOptions, Locator, Page } from './browsers.mjs';

type Driver = typeof import('playwright-core');
const load = createRequire(import.meta.url);
function driverPackage() {
  for (const name of ['playwright-core', 'playwright']) {
    try {
      const version: string = load(name + '/package.json').version;
      return { name, version };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw e;
    }
  }
  throw new Error('agentsurf/test needs the optional browser driver. Install it with npm install -D playwright-core');
}

const pkg = driverPackage();
export const playwrightVersion = pkg.version;
let driver: Driver | undefined;
const getDriver = (): Driver => driver ??= load(pkg.name);

function launcher<Name extends 'chromium' | 'firefox' | 'webkit'>(name: Name): BrowserLauncher<Name> {
  return {
    name: () => name,
    executablePath: () => getDriver()[name].executablePath(),
    async launch(options = {}) {
      if (name !== 'chromium') return getDriver()[name].launch(options);
      if (options.chromiumSandbox === false || options.args?.some(arg => /^(-{1,2}|\/)(no-sandbox|disable-[\w-]*sandbox|single-process)(=|$)/i.test(arg.trim()))) {
        throw new Error('agentsurf/test requires the Chromium sandbox. Remove sandbox-disabling options.');
      }
      return getDriver().chromium.launch({ ...options, chromiumSandbox: true });
    },
  };
}

export const chromium = launcher('chromium');
export const firefox = launcher('firefox');
export const webkit = launcher('webkit');

// Preserve property lookup, enumeration and spread without copying the preset list.
export const devices = new Proxy({} as Driver['devices'], {
  get: (_, key) => Reflect.get(getDriver().devices, key),
  has: (_, key) => Reflect.has(getDriver().devices, key),
  ownKeys: () => Reflect.ownKeys(getDriver().devices),
  getOwnPropertyDescriptor: (_, key) => Reflect.getOwnPropertyDescriptor(getDriver().devices, key),
});
