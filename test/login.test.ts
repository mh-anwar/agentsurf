// login('name'): sign in from a stored credential, typed only on the site it is bound to, never shown to the agent.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';
import { findBrowser } from '../src/engines/chrome/launch.ts';
import { serve } from './ghost.helpers.ts';

let server: Server;
let base = '';
const seen: string[] = [];
const page = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;

before(async () => {
  server = createServer((req, res) => {
    const send = (html: string, status = 200, headers: Record<string, string> = {}) => res.writeHead(status, { 'content-type': 'text/html', ...headers }).end(html);
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const u = new URL(req.url!, 'http://x');
      const f = new URLSearchParams(body);
      if (req.method === 'POST') seen.push(u.pathname + ' ' + body);
      if (u.pathname === '/') return send(page('Home', '<p>Welcome.</p><a href="/login">Sign in</a>'));
      if (u.pathname === '/login' && req.method === 'GET') return send(page('Sign in', '<form method="post" action="/login"><label>Email <input name="email" type="email"></label><label>Password <input name="pw" type="password"></label><button>Sign in</button></form>'));
      if (u.pathname === '/login') return f.get('email') === 'maya@example.com' && f.get('pw') === 'correct-horse-9' ? send('', 303, { location: '/account', 'set-cookie': 'sid=1; Path=/' }) : send(page('Sign in', '<p>Wrong email or password.</p><form method="post" action="/login"><input name="email" type="email" aria-label="Email"><input name="pw" type="password" aria-label="Password"><button>Sign in</button></form>'));
      if (u.pathname === '/account') return send(page('Account', /sid=1/.test(req.headers.cookie ?? '') ? '<p>Signed in as Maya.</p>' : '<p>Not signed in.</p>'));
      // user name first, password on the next page
      if (u.pathname === '/two' && req.method === 'GET') return send(page('Sign in', '<form method="post" action="/two"><label>Email or phone <input name="id" type="text"></label><button>Next</button></form>'));
      if (u.pathname === '/two') return send(page('Welcome back', `<form method="post" action="/two/pw"><input type="hidden" name="id" value="${f.get('id')}"><label>Enter your password <input name="pw" type="password"></label><button>Next</button></form>`));
      if (u.pathname === '/two/pw') return f.get('id') === 'maya@example.com' && f.get('pw') === 'correct-horse-9' ? send('', 303, { location: '/account', 'set-cookie': 'sid=1; Path=/' }) : send(page('Sign in', '<p>Wrong.</p>'));
      if (u.pathname === '/challenge') {
        if (req.method === 'GET') return send(page('Sign in', '<form method="post"><label>Password<input name="pw" type="password"></label><button>Sign in</button></form>'));
        return send('', 303, { location: '/verify', 'set-cookie': 'pending=1; Path=/' });
      }
      if (u.pathname === '/digits') return send(page('Continue', '<form method="post"><label>Digits<input name="digits" type="password" autocomplete="one-time-code"></label><button>Verify</button></form>'));
      if (u.pathname === '/verify') return send(page('Continue', '<p>Match 432109 on your device.</p><form method="post"><label>Verification code<input name="otp" type="password"></label><button>Verify</button></form>'));
      if (u.pathname === '/resume') return send(page('Account', /pending=1/.test(req.headers.cookie ?? '') ? '<p>Waiting for approval</p>' : '<p>Signed out</p>'));
      if (u.pathname === '/user-first') {
        if (req.method === 'GET') return send(page('Sign in', '<form method="post"><label>Email<input name="email" type="email"></label><button>Next</button></form>'));
        return send(page('Check your phone', '<p>Match 432109 to continue.</p>'));
      }
      if (u.pathname === '/outcome') {
        if (req.method === 'GET') return send(page('Sign in', '<form method="post"><label>Password<input name="pw" type="password"></label><button>Sign in</button></form>'));
        if (f.get('pw') !== 'correct-horse-9') return send(page('Sign-in failed', '<p>Please try again</p>'));
        return send(page('Your account', '<h2>Security settings</h2><p>Check your phone to change recovery options.</p><a href="/help">Two-factor authentication</a>'));
      }
      send(page('Not found', ''), 404);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

const mk = (extra: Record<string, string> = {}) =>
  createAgentsurf({
    store: 'memory:', ghost: false, chrome: false, atlas: false,
    env: { AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_SECRET_SHOP: 'correct-horse-9', AGENTSURF_SECRET_SHOP_ORIGINS: base, AGENTSURF_SECRET_SHOP_USER: 'maya@example.com', ...extra },
  });

test("login('name') opens the site, follows its sign-in link, types both fields and submits; nothing secret is shown", async () => {
  const rt = await mk();
  try {
    const r = await rt.run('a', "login('shop')");
    assert.ok(r.ok, r.text);
    assert.match(r.text, /note: submitted sign-in 'shop'/);
    assert.match(r.text, /Signed in as Maya/);
    assert.doesNotMatch(r.text, /correct-horse-9|maya@example\.com/);
    assert.ok(seen.includes('/login email=maya%40example.com&pw=correct-horse-9'), seen.join(' | '));
  } finally {
    await rt.close();
  }
});

test('a form that asks for the user name first', async () => {
  const rt = await mk();
  try {
    const r = await rt.run('b', `login('shop', url='${base}/two')`);
    assert.ok(r.ok, r.text);
    assert.match(r.text, /Signed in as Maya/);
  } finally {
    await rt.close();
  }
});

test('a wrong password leaves the form and says so; an unknown name lists the stored ones', async () => {
  const rt = await mk({ AGENTSURF_SECRET_SHOP: 'wrong-pass-1' });
  try {
    const r = await rt.run('c', "login('shop')");
    assert.equal(r.ok, false);
    assert.match(r.text, /the sign-in form is still showing/);
    assert.match(r.text, /Wrong email or password/);
    const u = await rt.run('c', "login('bank')");
    assert.equal(u.ok, false);
    assert.match(u.text, /no stored sign-in is called 'bank'\nstored: shop/);
  } finally {
    await rt.close();
  }
});

test('the credential is never typed on a site it is not bound to', async () => {
  const rt = await mk({ AGENTSURF_SECRET_SHOP_ORIGINS: 'https://shop.example' });
  try {
    const before = seen.length;
    const r = await rt.run('d', `login('shop', url='${base}/login')`);
    assert.equal(r.ok, false);
    assert.match(r.text, /the sign-in form is on http:\/\/127\.0\.0\.1:\d+, and 'shop' is bound to https:\/\/shop\.example/);
    assert.equal(seen.length, before, 'nothing was posted');
  } finally {
    await rt.close();
  }
});

test('a password manager supplies the sign-in: a command that prints the secrets JSON, with "user" beside the password', async () => {
  const json = JSON.stringify({ shop: { value: 'correct-horse-9', user: 'maya@example.com', origins: [base] } });
  const rt = await createAgentsurf({
    store: 'memory:', ghost: false, chrome: false, atlas: false,
    env: { PATH: process.env.PATH, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_SECRETS_CMD: `printf '%s' '${json}'` },
  });
  try {
    const r = await rt.run('m', "login('shop')");
    assert.ok(r.ok, r.text);
    assert.match(r.text, /Signed in as Maya/);
    assert.doesNotMatch(r.text, /correct-horse-9|maya@example\.com/);
  } finally {
    await rt.close();
  }
  await assert.rejects(
    createAgentsurf({ store: 'memory:', ghost: false, chrome: false, atlas: false, env: { PATH: process.env.PATH, AGENTSURF_SECRETS_CMD: 'echo not-json-secret-value' } }),
    (e: Error) => /did not print valid JSON/.test(e.message) && !/not-json-secret-value/.test(e.message),
  );
});

test('verification stops follow-up actions without showing challenge details and keeps session state', async (t) => {
  const rt = await mk();
  t.after(() => rt.close());
  const before = seen.length;
  const r = await rt.run('pending', `login('shop', url='${base}/challenge'); click('Verify')`, { interactive: true });
  assert.equal(r.ok, false, r.text);
  assert.match(r.text, /verification required/i);
  assert.match(r.text, /not run: click/);
  assert.doesNotMatch(r.text, /432109|signed in as|correct-horse-9|maya@example|pending=1/);
  assert.equal(seen.length - before, 1);
  assert.match((await rt.run('pending', 'view()')).text, /Verification code/);
  assert.match((await rt.run('pending', `open('${base}/resume')`)).text, /Waiting for approval/);
  assert.match((await rt.run('other', `open('${base}/resume')`)).text, /Signed out/);
});

test('a masked one-time code is never filled with the stored password', async (t) => {
  const rt = await mk();
  t.after(() => rt.close());
  const before = seen.length;
  const r = await rt.run('verification', `login('shop', url='${base}/verify')`);
  assert.equal(r.ok, false, r.text);
  assert.match(r.text, /verification required/i);
  assert.equal(seen.length, before);
});

test('passwordless approval after the user name stops on the challenge page', async (t) => {
  const rt = await mk();
  t.after(() => rt.close());
  const r = await rt.run('user-first', `login('shop', url='${base}/user-first')`);
  assert.equal(r.ok, false, r.text);
  assert.match(r.text, /verification required/i);
  assert.doesNotMatch(r.text, /432109|signed in as|correct-horse-9|maya@example/);
});

test('formless refusal stops the program, while optional security settings do not block a protected check', async (t) => {
  const wrong = await mk({ AGENTSURF_SECRET_SHOP: 'incorrect-value' });
  t.after(() => wrong.close());
  const r = await wrong.run('refused', `login('shop', url='${base}/outcome'); open('${base}/')`);
  assert.equal(r.ok, false, r.text);
  assert.match(r.text, /not run: open/);
  assert.doesNotMatch(r.text, /signed in as/);
  const rt = await mk();
  t.after(() => rt.close());
  const ok = await rt.run('check', `login('shop', url='${base}/outcome'); expect('Security settings')`);
  assert.ok(ok.ok, ok.text);
  assert.doesNotMatch(ok.text, /signed in as|verification required/i);
});

test('autocomplete identifies a one-time code even when the field has a generic name', async (t) => {
  const rt = await mk();
  t.after(() => rt.close());
  const before = seen.length;
  const r = await rt.run('digits', `login('shop', url='${base}/digits')`);
  assert.equal(r.ok, false, r.text);
  assert.match(r.text, /verification required/i);
  assert.equal(seen.length, before);
});

test('a person approving sign-in elsewhere can resume the same live tab without credential replay', { skip: !findBrowser() }, async (t) => {
  let approved = false;
  let redeemed = false;
  const member = await serve({
    '/callback': (_req, res) => {
      if (!approved || redeemed) return void res.writeHead(403).end();
      redeemed = true;
      res.writeHead(303, { location: '/dashboard', 'set-cookie': 'member=yes; HttpOnly; Path=/dashboard' }).end();
    },
    '/dashboard': (req, res) => {
      const signedIn = req.headers.cookie?.includes('member=yes');
      res.writeHead(200, { 'content-type': 'text/html' }).end(page(signedIn ? 'Verified member dashboard' : 'Sign in required', ''));
    },
  });
  t.after(member.close);
  const app = await serve({
    '/': page('Sign in', '<form method="post" action="/signin"><label>Password<input type="password" name="pw"></label><button>Continue</button></form>'),
    'POST /signin': (_req, res) => { res.writeHead(303, { location: '/pending', 'set-cookie': 'stage=sample; HttpOnly; Path=/approval' }).end(); },
    '/pending': page('Check your phone', `<p>Match 123014</p><script>
      setInterval(async () => { if (await (await fetch('/approval')).text() === 'approved') location.replace('${member.url}/callback') }, 100)
    </script>`),
    '/approval': (req, res) => { res.end(approved && req.headers.cookie?.includes('stage=sample') ? 'approved' : 'pending'); },
  });
  t.after(app.close);
  const rt = await createAgentsurf({
    store: 'memory:', atlas: false,
    env: { AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_SECRET_SHOP: 'synthetic', AGENTSURF_SECRET_SHOP_ORIGINS: app.url, AGENTSURF_CHROME: process.env.AGENTSURF_CHROME },
  });
  t.after(() => rt.close());
  const opts = { interactive: true };
  const pending = await rt.run('handoff', `engine('chrome'); login('shop', url='${app.url}/'); click('Next')`, opts);
  assert.match(pending.text, /verification required/);
  assert.doesNotMatch(pending.text, /123014/);
  approved = true;
  const done = await rt.run('handoff', "wait('Verified member dashboard', timeout=5); expect('Verified member dashboard')", opts);
  assert.ok(done.ok, done.text);
  assert.equal(redeemed, true);
  const other = await rt.run('guest', `open('${member.url}/dashboard'); expect('Sign in required')`, opts);
  assert.ok(other.ok, other.text);
  assert.equal(app.hits.filter((x) => x.startsWith('POST')).length, 1);
});

test('login stops before filling a form with an unapproved destination or submit override', async (t) => {
  const other = await serve({ '/': 'Unrelated site' });
  t.after(other.close);
  const form = (action: string, button: string) => page('Sign in',
    `<form method="post" ${action}><label>Password<input type="password" name="pw"></label><button ${button}>Continue</button></form>`);
  const app = await serve({
    '/destination': form(`action="${other.url}"`, ''),
    '/override': form('', `formaction="${other.url}"`),
  });
  t.after(app.close);
  const rt = await mk({ AGENTSURF_SECRET_SHOP_ORIGINS: app.url });
  t.after(() => rt.close());
  for (const path of ['destination', 'override']) {
    const r = await rt.run(path, `login('shop', url='${app.url}/${path}')`);
    assert.equal(r.ok, false);
    assert.match(r.text, /outside the allowed sites/);
    assert.doesNotMatch(r.text, /correct-horse-9/);
  }
  assert.deepEqual(other.hits, []);
  assert.equal(app.hits.filter(x => x.startsWith('POST')).length, 0);
});

test('login rechecks a live form after filling the password and stops before sending', { skip: !findBrowser() }, async (t) => {
  const app = await serve({
    '/': page('Sign in', `<form method="post"><label>Password<input type="password" name="pw"
      oninput="document.querySelector('h1').textContent='Check your phone'"></label><button>Continue</button></form>`),
  });
  t.after(app.close);
  const rt = await createAgentsurf({ store: 'memory:', atlas: false, env: {
    AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_SECRET_SHOP: 'demo-password', AGENTSURF_SECRET_SHOP_ORIGINS: app.url,
    AGENTSURF_CHROME: process.env.AGENTSURF_CHROME,
  } });
  t.after(() => rt.close());
  const r = await rt.run('changed', `engine('chrome'); login('shop', url='${app.url}/'); click('Continue')`);
  assert.equal(r.ok, false);
  assert.match(r.text, /verification required/);
  assert.doesNotMatch(r.text, /demo-password/);
  assert.equal(app.hits.filter(x => x.startsWith('POST')).length, 0);
});

test('a same-address refresh after session expiry reports only the current page', async (t) => {
  let allowed = true;
  const app = await serve({
    '/': (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store', 'set-cookie': 'sid=sample; Path=/; HttpOnly' })
        .end(page(allowed ? 'Member' : 'Sign in required', allowed ? '<p>Invoice Q721</p>' : ''));
    },
  });
  t.after(app.close);
  const rt = await mk();
  t.after(() => rt.close());
  const run = (program: string) => rt.run('expiry', program, { interactive: true });
  const fresh = `open('${app.url}/', fresh=1)`;
  assert.match((await run(fresh)).text, /Invoice Q721/);
  allowed = false;
  for (const program of ['reload()', fresh]) {
    const r = await run(program);
    assert.ok(r.ok, r.text);
    assert.match(r.text, /Sign in required/);
    assert.doesNotMatch(r.text, /Q721|removed:|no change/);
  }
});
