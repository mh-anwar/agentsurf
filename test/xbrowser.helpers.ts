// Why a Playwright browser cannot be tested on this machine, or false when it can.

import * as playwright from 'playwright-core';
import { browserPath, type BrowserName } from '../src/engines/playwright/index.ts';

/** Not installed, or installed without the system libraries it was built for (Playwright's WebKit wants Ubuntu's). Any other failure to start is left for the tests to report. */
export async function cannotRun(name: BrowserName): Promise<string | false> {
  const executablePath = await browserPath(name);
  if (!executablePath) return `${name} is not installed (npx playwright-core install ${name})`;
  try {
    await (await playwright[name].launch({ executablePath })).close();
  } catch (e) {
    if (/missing dependencies to run browsers/i.test(String((e as Error).message))) return `${name} is installed, but this system lacks the libraries it needs (scripts/with-webkit.sh npm test runs it with them)`;
  }
  return false;
}
