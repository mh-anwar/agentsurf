import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSurf } from '../src/native.ts';
import { findBrowser } from '../src/engines/chrome/launch.ts';
import { serve } from './ghost.helpers.ts';

test('native sessions drain queued calls and refuse further work after close', async t => {
  const site = await serve({ '/': '<main><h1>Notes</h1></main>' });
  t.after(site.close);
  const pool = await createSurf({ allowPrivate: true });
  t.after(pool.close);
  const { surf, close } = pool.newSession();
  const read = surf(`open('${site.url}')`);
  const check = surf("expect('Notes')");
  const done = close();
  assert.equal(done, close());
  assert.match(await read, /Notes/);
  assert.equal(await check, 'ok');
  await done;
  await assert.rejects(surf('view()'), /closed/);
  await pool.close();
  assert.throws(pool.newSession, /closed/);
});

test('direct Chrome sessions isolate sign-ins and keep live script state', async t => {
  if (!findBrowser()) return t.skip('Chrome unavailable');
  const site = await serve({
    '/': `<main><p>Guest</p><button onclick="localStorage.member='yes'; document.cookie='member=yes'; document.querySelector('p').textContent='Signed in'">Enter</button>
      <script>if(localStorage.member || document.cookie) document.querySelector('p').textContent='Member home'</script></main>`,
  });
  t.after(site.close);
  const pool = await createSurf({ engine: 'chrome', allowPrivate: true });
  t.after(pool.close);
  const member = pool.newSession();
  const guest = pool.newSession();
  const open = `open('${site.url}')`;
  const summary = await member.surf(open + "; click('Enter'); expect('Signed in')");
  assert.match(summary, /ok: open → click → expect/);
  assert.doesNotMatch(summary, /Signed in/);
  assert.match(await member.surf("view(); expect('Signed in')"), /Signed in/);
  assert.equal(await member.surf("expect(role='button', name='Enter')"), 'ok');
  await Promise.all([
    member.surf(open + "; expect('Member home')"),
    guest.surf(open + "; expect('Guest')"),
  ]);
  await assert.rejects(guest.surf("expect('Member home', timeout=0)"), /Member home/);
  await member.close();
  assert.equal(await guest.surf("expect('Guest')"), 'ok');
  await pool.close();
  await assert.rejects(guest.surf('view()'), /closed/);
});

test('a native session restores cookies and localStorage together without a driver or profile file', async t => {
  if (!findBrowser()) return t.skip('Chrome unavailable');
  const site = await serve({
    '/': (req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(req.headers.cookie === 'account=demo'
        ? `<main>Loading</main><script>document.querySelector('main').textContent = localStorage.role || 'Missing role'</script>`
        : '<main>Anonymous</main>');
    },
  });
  t.after(site.close);
  const pool = await createSurf({ allowPrivate: true });
  t.after(pool.close);
  const storageState = {
    cookies: [{ name: 'account', value: 'demo', domain: new URL(site.url).hostname, httpOnly: true }],
    origins: [{ origin: site.url, localStorage: [{ name: 'role', value: 'Editor' }] }],
  };
  const restored = pool.newSession({ storageState });
  storageState.cookies[0]!.value = 'changed';
  await restored.surf(`open('${site.url}'); expect('Editor')`);
  await pool.newSession().surf(`open('${site.url}'); expect('Anonymous')`);
});
