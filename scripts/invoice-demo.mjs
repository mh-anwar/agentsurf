// Run from a checkout with Node 24, Go 1.26 and sandboxed Chromium.
// --record also needs FFmpeg. All browser traffic goes to the loopback fixture.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const repo = fileURLToPath(new URL('../', import.meta.url));
const recording = process.argv.includes('--record');
const out = resolve('invoice-demo.mp4');
const home = mkdtempSync(join(tmpdir(), 'invoice-'));
const vault = join(home, 'vault');
const surf = join(home, 'surf');
const write = (file, data) => writeFileSync(file, data, { mode: 0o600 });
const json = (name, data) => write(join(vault, name), JSON.stringify(data));
const ygg = (...args) => execFileSync('ygg', args, { encoding: 'utf8', timeout: 15000 });
const runtimes = [];
let started = false;
let page = '';
let logins = 0;
let expired = 0;
let sid;
const account = { username: 'billing@example.test', password: randomBytes(20).toString('hex') };
const invoice = 'INV-1042';
const amount = '$248.00';
const supplier = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  const path = req.url.split('?')[0];
  if (path === '/demo') return res.end(page);
  if (path === '/invoice') {
    if (sid && req.headers.cookie === 'supplier=' + sid)
      return res.end('<h1>Northline Paper</h1><p>Invoice ' + invoice + '</p><strong>' + amount + '</strong>');
    if (req.headers.cookie) expired++;
    res.writeHead(303, { location: '/login' });
  } else if (path === '/login' && req.method === 'GET') {
    return res.end('<h1>Northline Paper</h1><form method="post" action="/login"><input name="username" autocomplete="username"><input name="password" type="password" autocomplete="current-password"><button>Sign in</button></form>');
  } else if (path === '/login' && req.method === 'POST') {
    let body = '';
    for await (const piece of req) body += piece;
    const fields = new URLSearchParams(body);
    if (!Object.entries(account).every(([k,v]) => fields.get(k) === v)) return res.end('Invalid password');
    logins++;
    sid = randomBytes(16).toString('hex');
    res.writeHead(303, { location: '/invoice', 'Set-Cookie': 'supplier=' + sid + '; Path=/; HttpOnly; SameSite=Strict' });
  } else res.writeHead(404);
  res.end();
});

// The only stand-in is the password-manager CLI, scoped to this one account.
// Provision the throwaway installation before the first request.
async function prepare(origin) {
  mkdirSync(vault, { mode: 0o700 });
  mkdirSync(surf, { mode: 0o700 });
  const bw = join(home, 'sample-vault');
  const item = { type: 1, id: 'demo', name: 'Northline', login: { ...account, uris: [{ uri: origin }] } };
  writeFileSync(bw, `#!/usr/bin/env node
const item = ${JSON.stringify(item)};
switch(process.argv[2]) {
  case 'unlock': console.log('demo-only'); break;
  case 'status': console.log(JSON.stringify({status:process.env.BW_SESSION?'unlocked':'locked'})); break;
  case 'list': console.log(JSON.stringify([item])); break;
  case 'get': console.log(JSON.stringify(item)); break;
  default: process.exit(1);
}`, { mode: 0o700 });
  json('config.json', { version: 1, providers: [{ name: 'bitwarden', command: bw }] });
  json('rules.json', { version: 1, default: 'never', rules: [
    { agent: 'billing', through: 'agentsurf', site: '127.0.0.1', use: 'sign_in', action: 'allow' },
  ] });
  const key = randomBytes(32);
  write(join(surf, 'ygg.key'), key.toString('hex'));
  write(join(vault, 'agentsurf.sha256'), createHash('sha256').update(key).digest('hex'));
  ygg('agents', 'status');
  started = true;
  const socket = createConnection(join(vault, 'run', 'ygg.sock'));
  socket.setTimeout(10000, () => socket.destroy());
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  async function rpc(message) {
    socket.write(JSON.stringify(message) + '\n');
    return JSON.parse((await lines.next()).value).type;
  }
  try {
    assert.equal(await rpc({ type: 'hello', role: 'user', version: 'demo', protocol: 1 }), 'welcome');
    assert.equal(await rpc({ type: 'unlock', id: '1', provider: 'bitwarden', secret: 'demo' }), 'result');
  } finally { socket.destroy(); }
}

function board(n, title, caption, billing, other, detail, total) {
  const stopped = n >= 6;
  const color = status => ['Refused', 'Stopped'].includes(status) ? '#ad392e' : status === 'Received' ? '#007254' : '#52617a';
  const row = (name, status) => `<div class="row"><strong>${name}</strong><span style="color:${color(status)}">${status}</span></div>`;
  return `<!doctype html><meta charset=utf-8><style>
  *{box-sizing:border-box}body{margin:0;background:#f6f5ef;color:#162d32;font:24px Arial,sans-serif}
  main{width:1120px;margin:58px auto}header,footer,.row,.top{display:flex;align-items:center;justify-content:space-between}
  header,footer{color:#44615f;font-size:20px}header b{letter-spacing:2px}h1{font: bold 54px Georgia,serif;margin:52px 0 12px}p{margin:0;color:#40595b;font-size:26px}
  section{display:grid;grid-template-columns:1.05fr 1fr;gap:32px;margin:48px 0 36px}
  article{padding:34px;background:white;border:1px solid #d3dcd7;border-radius:20px;min-height:284px}
  .top{font-size:20px;color:#53706d;margin-bottom:23px} .row{height:78px;border-top:1px solid #dce6e2}
  .row span{font-weight:bold}.paper{background:#153f3d;color:#fff}.paper .top{color:#b3dcd1}
  .number{font: bold 44px Georgia,serif;margin:36px 0 15px}.paper span{font-size:24px;color:#d0f1e9}
  footer{border-top:1px solid #c5d2ce;padding-top:26px}button{font: bold 20px Arial;border:0;border-radius:12px;padding:16px 26px;color:white;background:${stopped?'#48575a':'#ae362b'}}
  </style><main><header><b>AGENTSURF &nbsp; + &nbsp; YGGDRASIL</b><span>Local supplier demo &nbsp; / &nbsp; ${n} of 7</span></header>
  <h1>${title}</h1><p>${caption}</p><section><article><div class="top">Agent requests</div>
  ${row('Billing',billing)}${row('Planning',other)}</article>
  <article class="paper"><div class="top">Northline Paper &nbsp; · &nbsp; Supplier</div>
  <div class="number">${detail}</div><span>${total}</span></article></section>
  <footer><span>Successful supplier sign-ins &nbsp; <b>${logins}</b></span>
  <button ${stopped?'disabled':''} onclick="this.textContent='Stopping…'">${stopped?'Agents stopped':'Stop agents'}</button></footer></main>`;
}

try {
  if (recording && existsSync(out)) throw new Error('Choose a directory without an existing invoice-demo.mp4.');
  if (!existsSync(join(repo, 'node_modules')))
    execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: repo, stdio: 'inherit' });
  execFileSync('go', ['install', 'github.com/mh-anwar/yggdrasil/cmd/ygg@e6d56bc598424d1d7f8567ede32f74b1645077b6'],
    { env: { ...process.env, GOBIN: home }, stdio: 'inherit' });
  for (const key of Object.keys(process.env)) if (/^(AGENTSURF_|YGG_|BW_|XDG_|DISPLAY|DBUS_)/.test(key)) delete process.env[key];
  const chromium = process.env.PATH.split(delimiter).map(dir => join(dir, 'chromium')).find(existsSync);
  assert.ok(chromium, 'Install Chromium on PATH before running the demo.');
  Object.assign(process.env, {
    HOME: home, PATH: home + delimiter + process.env.PATH, YGG_HOME: vault, AGENTSURF_HOME: surf,
    AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_CHROME: chromium, AGENTSURF_ATLAS: '0', AGENTSURF_USAGE_LOG: '',
  });
  await new Promise(resolve => supplier.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + supplier.address().port;
  await prepare(origin);
  const { createAgentsurf } = await import('../src/index.ts');
  async function browser(yggAgent) {
    const rt = await createAgentsurf({ requireSandbox: true, ghost: false, runTimeoutMs: 120000, yggAgent });
    runtimes.push(rt);
    return rt;
  }
  const billing = await browser('billing');
  const planning = await browser('planning');
  const monitor = await browser();
  const request = (rt, session = 'friday') => rt.run(session, "open('" + origin + "/invoice', fresh=1)");
  let n = 0;
  let seconds = 0;
  function capture(frame, duration) {
    assert.ok(frame.images?.[0], frame.text);
    const image = Buffer.from(frame.images[0].data, 'base64');
    if (recording) for (let i = 0; i < duration; i++) write(join(home, ++seconds + '.jpg'), image);
  }
  async function show(...args) {
    page = board(++n, ...args);
    console.log(n, args[0], '·', logins, 'supplier sign-ins');
    const frame = await monitor.run('board', "engine('chrome'); open('" + origin + "/demo?step=" + n + "', fresh=1); shot()");
    capture(frame, 4);
  }
  await show('Two agents want the same invoice', 'Only Billing has permission to sign in to the supplier.', 'Waiting', 'Waiting', invoice, 'Friday’s invoice');
  const first = await request(billing);
  assert.ok(first.text.includes(invoice) && first.text.includes(amount) && logins === 1, first.text);
  await show('Billing gets the invoice', 'Yggdrasil approved Billing. AgentSurf signed in without an extension.', 'Received', 'Waiting', invoice, amount + '  ·  sent to Billing');
  const denied = await request(planning);
  assert.ok(denied.text.includes('denied_by_rule') && !denied.text.includes(invoice) && logins === 1, denied.text);
  await show('Planning is refused', 'Same supplier and session name. Planning cannot use Billing’s sign-in.', 'Received', 'Refused', invoice, 'No invoice sent to Planning');
  sid = undefined;
  await show('The supplier ends the session', 'Billing’s saved sign-in no longer works. Its permission still applies.', 'Expired', 'Refused', 'Signed out', 'A fresh sign-in is required');
  const renewed = await request(billing);
  assert.ok(expired > 0 && logins === 2 && renewed.text.includes(invoice), renewed.text);
  await show('Billing signs in again automatically', 'The supplier rejected the old session. AgentSurf recovered on the next read.', 'Received', 'Refused', invoice, amount + '  ·  recovered');
  const click = await monitor.run('board', "click('Stop agents'); view(); shot()");
  assert.ok(click.text.includes('Stopping'), click.text);
  capture(click, 2);
  ygg('agents', 'stop');
  for (let i = 0; i < 100 && billing.openPages().length; i++) await delay(50);
  assert.equal(billing.openPages().length, 0);
  assert.ok(!existsSync(join(vault, 'agentsurf-profiles')));
  assert.ok(!(await billing.run('friday', 'view()')).ok);
  await show('Stop closes Billing’s tab', 'Yggdrasil removed the local profiles. The supplier controls remote sign-out.', 'Stopped', 'Stopped', 'Access stopped', 'No local session remains');
  ygg('stop');
  for (let i = 0; i < 100 && existsSync(join(vault, 'run', 'ygg.sock')); i++) await delay(50);
  assert.match(ygg('agents', 'status'), /stopped/i);
  const blocked = await request(billing, 'fresh');
  assert.ok(blocked.text.includes('denied_by_rule') && !blocked.text.includes(invoice) && logins === 2, blocked.text);
  await show('Still stopped after a restart', 'Billing tried a new session. Only the owner can allow agents again.', 'Stopped', 'Stopped', 'Request refused', 'No new supplier sign-in');
  if (recording) {
    const video = join(home, 'demo.mp4');
    execFileSync('ffmpeg', [
      '-loglevel', 'error', '-framerate', '1', '-i', join(home, '%d.jpg'),
      '-vf', 'fps=24,format=yuv420p', '-c:v', 'libx264', '-threads', '2', '-movflags', '+faststart', video,
    ]);
    copyFileSync(video, out, constants.COPYFILE_EXCL);
    console.log(out);
  }
} finally {
  for (const rt of runtimes) await rt.close();
  if (started) { try { ygg('stop'); } catch {} }
  supplier.close();
  rmSync(home, { recursive: true, force: true });
}
