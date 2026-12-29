// A first run with no accounts, browser, external site, saved session or configuration changes.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from './index.ts';
import type { RunResult } from './types.ts';

export async function demo(): Promise<RunResult> {
  const site = createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/') res.end('<title>City library</title><main><h1>City library</h1><a href="/hours">Opening hours</a></main>');
    else if (req.url === '/hours') res.end('<title>Opening hours</title><main><h1>Opening hours</h1><p>Monday to Friday 9 am to 6 pm</p><p>Saturday 10 am to 4 pm</p><p>Sunday closed</p></main>');
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => {
    site.once('error', reject);
    site.listen(0, '127.0.0.1', resolve);
  });
  try {
    const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
    const rt = await createAgentsurf({
      store: 'memory:', atlas: false, ghost: false, lightpanda: false, chrome: false, firefox: false, webkit: false,
      env: { AGENTSURF_ALLOW_PRIVATE: '1' },
    });
    try {
      return await rt.run('demo', `open('${url}'); click('Opening hours'); expect('Saturday'); find('Saturday')`, { interactive: true });
    } finally {
      await rt.close();
    }
  } finally {
    site.close();
    site.closeAllConnections();
  }
}
