// Long-running, opt-in check of real idle timers. Use a sandboxed local Chromium.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createSurf, steps } from '../../src/native.ts';
import { treeMemory } from '../../src/engines/chrome/launch.ts';
import { serve } from '../../test/ghost.helpers.ts';

const cycles = Number(process.argv[2] ?? '1');
assert.ok(Number.isSafeInteger(cycles) && cycles >= 1);
if (process.platform !== 'linux') throw new Error('This check uses Linux process-tree accounting');
const start = performance.now();
let visits = 0;
const site = await serve({
  '/home': (req, res) => {
    const member = req.headers.cookie === 'user=demo';
    visits++;
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Cache-Control', 'no-store');
    res.end(`<!doctype html><link rel="icon" href="data:,"><main>Loading</main><script>
      document.querySelector('main').textContent = '${member ? 'Member' : 'Guest'} ' + (localStorage.team || 'none') + ' visit ${visits}';
    </script>`);
  },
});
const pool = await createSurf({ engine: 'chrome', allowPrivate: true });
const member = pool.newSession({ storageState: {
  cookies: [{ domain: new URL(site.url).hostname, name: 'user', value: 'demo', httpOnly: true }],
  origins: [{ origin: site.url, localStorage: [{ name: 'team', value: 'Editors' }] }],
} });
function sample(label: string) {
  globalThis.gc?.();
  const { processes, pss } = treeMemory(process.pid, true);
  console.log(JSON.stringify({ label, seconds: Math.round((performance.now() - start) / 1000), visits,
    processes, pssMiB: Math.round(pss / 1048576), heapMiB: +(process.memoryUsage().heapUsed / 1048576).toFixed(1) }));
  return processes;
}
try {
  const baseline = sample('before');
  const home = steps().open(site.url + '/home');
  for (let i = 0; i <= cycles; i++) {
    const expected = 2 * i + 1;
    await member.surf(home.expectText('Member Editors visit ' + expected));
    const guest = pool.newSession();
    await guest.surf(home.expectText('Guest none visit ' + (expected + 1)));
    await guest.close();
    assert.equal(visits, expected + 1);
    assert.ok(sample('active') > baseline);
    if (i === cycles) break;
    // The pool checks idle pages every 30s and has 10m page and 5m browser limits.
    await delay(11 * 60_000);
    sample('after page eviction');
    await delay(6 * 60_000);
    assert.equal(sample('after browser shutdown'), baseline);
    assert.equal(visits, expected + 1, 'idle browser repeated a request');
  }
} finally {
  await pool.close();
  await site.close();
  sample('closed');
}
