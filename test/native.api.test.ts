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

test('malformed account imports fail before use and never echo the supplied data', async t => {
  const pool = await createSurf({ engine: 'wire' });
  t.after(pool.close);
  const marker = 'synthetic-private-value';
  const cookie = { name: 'account', value: marker, domain: 'example.test' };
  const origin = { origin: 'https://example.test', localStorage: [{ name: 'user', value: marker }] };
  for (const state of [
    null, [], {}, marker, { cookies: marker }, { origins: {} }, { cookies: [cookie, null] },
    { cookies: [cookie, { ...cookie, secure: marker }] },
    { cookies: [{ ...cookie, partitionKey: 'https://example.test' }] },
    { cookies: [{ ...cookie, path: marker }] },
    { origins: [{ ...origin, origin: marker }] },
    { origins: [{ ...origin, origin: 'https://example.test/' + marker }] },
    { origins: [{ ...origin, origin: 'https://' + marker + '@example.test' }] },
    { cookies: [cookie], origins: [{ ...origin, localStorage: [{ name: marker }] }] },
  ]) {
    assert.throws(() => pool.newSession({ storageState: state as never }), (error: Error) =>
      /storageState/.test(error.message) && !String(error.stack).includes(marker));
  }
  await pool.newSession({ storageState: { origins: [origin] } }).close();
  await pool.newSession({ storageState: { cookies: [] } }).close();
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

test('wire-only sessions cannot launch a script engine and expose per-call costs without URL data', async t => {
  const site = await serve({ '/': '<main>Initial note</main><script>document.querySelector("main").textContent="Updated note"</script>' });
  t.after(site.close);
  const pool = await createSurf({ engine: 'wire', allowPrivate: true });
  t.after(pool.close);
  const { run, surf } = pool.newSession();
  const result = await run(`open('${site.url}'); expect('Initial note')`, { budget: 200 });
  assert.equal(result.ok, true, result.text);
  assert.equal(result.stats.tier, 'wire');
  assert.equal(result.stats.steps, 2);
  assert.equal(result.stats.fetches, 1);
  assert.ok(result.stats.tokens > 0);
  assert.ok(!('url' in result.stats));
  assert.ok(!('images' in result));
  for (const engine of ['chrome', 'mine', 'ghost', 'lightpanda', 'firefox', 'webkit']) {
    const failed = await run(`engine('${engine}')`);
    assert.equal(failed.ok, false, failed.text);
  }
  const missing = await run("expect('Updated note', timeout=0)");
  assert.equal(missing.ok, false);
  assert.equal(missing.stats.tier, 'wire');
  await assert.rejects(surf('view()', { budget: 0 }), /budget/);
  const cancelled = await run(`open('${site.url}/again')`, { signal: AbortSignal.abort() });
  assert.equal(cancelled.ok, false);
  assert.equal(site.hits.length, 1);
  assert.match(await surf('view()'), /Initial note/);
});

test('native viewport sizing is applied on first open and screenshots are available as data', async t => {
  if (!findBrowser()) return t.skip('Chrome unavailable');
  const site = await serve({ '/': '<main>Ready</main><script>document.querySelector("main").textContent=innerWidth+"x"+innerHeight</script>' });
  t.after(site.close);
  const pool = await createSurf({ viewport: { width: 360, height: 740 }, allowPrivate: true });
  t.after(pool.close);
  const { run } = pool.newSession();
  const result = await run(`open('${site.url}'); expect('360x740'); shot()`);
  assert.ok(result.ok, result.text);
  assert.equal(result.stats.tier, 'chrome');
  assert.ok(result.images && result.images[0].mime.startsWith('image/'));
  assert.ok(Buffer.from(result.images[0].data, 'base64').length > 200);
});

test('native engine and size validation rejects ambiguous requests', async () => {
  await assert.rejects(createSurf({ engine: 'other' as 'wire' }), /engine/);
  await assert.rejects(createSurf({ engine: 'wire', viewport: { width: 360, height: 740 } }), /Chrome/);
  await assert.rejects(createSurf({ viewport: { width: 0, height: 740 } }), /viewport/);
  await assert.rejects(createSurf({ allowPrivate: 'false' as unknown as boolean }), /allowPrivate/);
  await assert.rejects(createSurf({ budget: Infinity }), /budget/);
});

for (const engine of ['ghost', 'lightpanda'] as const) {
  test('a native ' + engine + ' script session cannot escalate to Chrome', async t => {
    if (engine === 'lightpanda' && !(await import('../src/engines/lightpanda/binary.ts')).findLightpanda()) return t.skip('Lightpanda unavailable');
    const site = await serve({ '/': '<main>Initial</main><script>document.querySelector("main").textContent="Rendered with script"</script>' });
    t.after(site.close);
    const pool = await createSurf({ engine, allowPrivate: true });
    t.after(pool.close);
    const { run } = pool.newSession();
    const result = await run(`open('${site.url}'); expect('Rendered with script')`);
    assert.ok(result.ok, result.text);
    assert.equal(result.stats.tier, engine);
    assert.equal((await run("engine('chrome')")).ok, false);
    assert.equal(site.hits.filter(h => h === 'GET /').length, 1);
  });
}

test('fork captures a sign-in in call order and excludes live pages, history and later edits', async t => {
  if (!findBrowser()) return t.skip('Chrome unavailable');
  const site = await serve({
    '/join': (_, res) => {
      res.setHeader('Set-Cookie', 'member=demo; HttpOnly; Path=/');
      res.setHeader('Content-Type', 'text/html');
      res.end('<main>Welcome</main><script>localStorage.team = "North"</script>');
    },
    '/leave': (_, res) => {
      res.setHeader('Set-Cookie', 'member=; Max-Age=0; Path=/');
      res.setHeader('Content-Type', 'text/html');
      res.end('<main>Signed out</main><script>localStorage.clear()</script>');
    },
    '/home': (req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(`<main>${req.headers.cookie === 'member=demo' ? 'Member' : 'Guest'}</main>
        <script>document.querySelector('main').append(' ' + (localStorage.team || 'none'))</script>`);
    },
  });
  t.after(site.close);
  const pool = await createSurf({ engine: 'chrome', allowPrivate: true });
  t.after(pool.close);
  const parent = pool.newSession();
  const [_, fork] = await Promise.all([
    parent.surf(`open('${site.url}/join'); expect('Welcome')`),
    parent.fork(),
    parent.surf(`open('${site.url}/leave'); expect('Signed out')`),
  ]);
  assert.equal((await fork.run('view()')).ok, false);
  const home = `open('${site.url}/home')`;
  await Promise.all([parent.surf(home + "; expect('Guest none')"), fork.surf(home + "; expect('Member North')")]);
  await parent.close();
  await assert.rejects(parent.fork(), /closed/);
  await fork.surf("expect('Member North')");
});

test('fork before first use copies a private seed without visiting any page', async t => {
  const site = await serve({ '/': (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(req.headers.cookie === 'x=1' ? '<main>Account</main>' : '<main>Guest</main>');
  } });
  t.after(site.close);
  const pool = await createSurf({ engine: 'wire', allowPrivate: true });
  t.after(pool.close);
  const parent = pool.newSession({ storageState: { cookies: [{ domain: new URL(site.url).hostname, name: 'x', value: '1' }] } });
  const child = await parent.fork();
  await parent.close();
  assert.equal(site.hits.length, 0);
  await child.surf(`open('${site.url}'); expect('Account')`);
});
