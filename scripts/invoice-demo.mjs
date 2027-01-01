// Linux desktop integration demo. Run with --record to save the X display.
// The only login and the only browser origin belong to this temporary fixture.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  openSync,
  readSync,
  closeSync,
  appendFileSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const recording = process.argv.includes('--record');
const output = resolve('invoice-demo.mp4');
const home = mkdtempSync(join(tmpdir(), 'inv-'));
const vault = join(home, 'vault');
const surf = join(home, 'surf');
const db = join(home, 'Northline.kdbx');
const log = join(home, 'calls');
const master = randomBytes(16).toString('hex');
const password = randomBytes(24).toString('hex');
const username = 'billing@example.test';
const children = [];
const sessions = [];
const write = (path, data) => writeFileSync(path, data, { mode: 0o600 });
const config = (name, value) => write(join(vault, name), JSON.stringify(value));
const run = (cmd, args, options = {}) =>
  execFileSync(cmd, args, { encoding: 'utf8', timeout: 15000, ...options })?.trim();
const x = (...args) => run('xdotool', args.map(String));
const ygg = (...args) => run('ygg', args);
function start(cmd, args, options = {}) {
  const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'inherit'], ...options });
  children.push(child);
  return child;
}
async function until(check, label, ms = 20000) {
  const end = Date.now() + ms;
  do {
    const result = check();
    if (result) return result;
    await wait(100);
  } while (Date.now() < end);
  throw new Error('Timed out waiting for ' + label);
}
function windowFor(name) {
  try {
    return x('search', '--onlyvisible', '--name', name).split('\n').at(-1);
  } catch {
    return '';
  }
}
async function place(name, left, top, width, height) {
  const id = await until(() => windowFor(name), name);
  x('windowsize', id, width, height, 'windowmove', id, left, top, 'windowraise', id);
  return id;
}
async function click(left, top) {
  const { X, Y } = Object.fromEntries(
    x('getmouselocation', '--shell')
      .split('\n')
      .map((s) => s.split('=')),
  );
  for (let i = 1; i <= 18; i++) {
    const f = (1 - Math.cos((Math.PI * i) / 18)) / 2;
    x('mousemove', Math.round(+X + (left - X) * f), Math.round(+Y + (top - Y) * f));
    await wait(13);
  }
  await wait(230);
  x('click', 1);
  await wait(350);
}

const css = `
*{box-sizing:border-box}body{margin:0;background:#f2f4f7;color:#1c2a40;font:15px Arial,sans-serif}
header{background:#132943;color:white;padding:22px 32px;font-size:20px;letter-spacing:1px}
header b{display:inline-block;background:#e98134;color:#132943;letter-spacing:-2px;padding:4px 7px;margin-right:10px}
header span{float:right;font-size:14px;margin-top:7px;letter-spacing:0;color:#e1e8f2}
nav{background:white;border-bottom:1px solid #cad3df;padding:16px 32px;color:#4f6077}
nav strong{color:#164a92;border-bottom:3px solid #1661b0;padding-bottom:14px}
main{max-width:760px;margin:34px auto;padding:0 30px}h1{font-size:28px;margin:0 0 8px}h2{font-size:19px}
p{color:#536479;line-height:1.5;margin:6px 0 24px}form,article,table{background:white;border:1px solid #ced6e0}
form{width:404px;margin:58px auto;padding:32px}label{font-weight:bold;font-size:14px}
input,button{font:inherit;padding:12px 14px;border:1px solid #9cacc0;border-radius:3px}
/* The display recorder must never see field contents, even for one frame. */
input{color:transparent;-webkit-text-fill-color:transparent;caret-color:transparent;display:block;margin:8px 0 20px;width:100%}button{cursor:pointer;background:#15579d;border-color:#15579d;color:white;font-weight:bold}
form button{width:100%}table{width:100%;border-collapse:collapse;text-align:left}
th,td{padding:15px 14px;border-bottom:1px solid #dce1e9}th{color:#546276;background:#e5eaf0;font-size:13px}
td:last-child,th:last-child{text-align:right}a{font-weight:bold;color:#1057a1}
.selected{background:#e6f0fc;box-shadow:inset 4px 0 #15579d}article{margin-top:26px;padding:20px 22px}
article h2{margin:0 0 18px}article button{color:#a32824;border:1px solid #d2a29d;background:white;font-size:14px;padding:9px 13px}
article div{display:flex;justify-content:space-between;align-items:center}article hr{border:0;border-bottom:1px solid #d9dfe6;margin:20px 0}
em{font-style:normal;color:#97600b}small{color:#536479;font-size:14px}
`;
function portal(title, content) {
  return `<!doctype html><meta charset=utf-8><title>${title} | Northline Paper</title><style>${css}</style>
    <header><b>NP</b> NORTHLINE PAPER <span>Customer portal</span></header>${content}`;
}
function invoices() {
  return portal(
    'Invoice INV-1042',
    `<nav>Overview　　Orders　　<strong>Invoices</strong>　　Statements</nav>
  <main><h1>Invoices</h1><p>Evergreen Printing　 /　Account 53018</p>
  <table><tr><th>Invoice</th><th>Issued</th><th>Status</th><th>Total</th></tr>
  <tr class="selected"><td><a href="/invoice">INV-1042</a></td><td>Dec 18, 2026</td><td><em>Due Jan 17</em></td><td>$248.00</td></tr>
  <tr><td>INV-1026</td><td>Dec 04, 2026</td><td>Paid</td><td>$312.00</td></tr>
  <tr><td>INV-1013</td><td>Nov 20, 2026</td><td>Paid</td><td>$180.00</td></tr></table>
  <article><h2>Invoice INV-1042</h2><div>Letter paper · 80 gsm · 8 cartons <strong>$248.00</strong></div>
  <hr><div><small>Purchase order PO-7905</small><button onclick="fetch('/delete',{method:'POST'})">Delete invoice</button></div></article></main>`,
  );
}
let sid,
  logins = 0,
  expired = 0,
  deletions = 0;
const supplier = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (req.url === '/invoice') {
    if (sid && req.headers.cookie === 'supplier=' + sid) return res.end(invoices());
    if (req.headers.cookie) {
      expired++;
      print('Northline: session expired (HTTP 303)');
    }
    res.writeHead(303, { location: '/login' });
  } else if (req.url === '/login' && req.method === 'GET') {
    return res.end(
      portal(
        'Customer sign in',
        `<form method="post" action="/login"><h1>Sign in</h1>
      <p>Sign in to view your invoices.</p><label>Email address<input name="username" type="email" autocomplete="username"></label>
      <label>Password<input name="password" type="password" autocomplete="current-password"></label><button>Sign in</button></form>`,
      ),
    );
  } else if (req.url === '/login' && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const data = new URLSearchParams(body);
    if (data.get('username') !== username || data.get('password') !== password) return res.end('Invalid password');
    sid = randomBytes(16).toString('hex');
    logins++;
    res.writeHead(303, {
      location: '/invoice',
      'Set-Cookie': 'supplier=' + sid + '; Path=/; HttpOnly; SameSite=Strict',
    });
  } else if (req.url === '/delete') deletions++;
  else if (req.url === '/')
    return res.end(
      portal(
        'Home',
        '<main><h1>Customer portal</h1><p>Orders, invoices and account statements</p><a href="/invoice">View invoices</a></main>',
      ),
    );
  else res.writeHead(404);
  res.end();
});

async function desktop(origin) {
  mkdirSync(vault, { mode: 0o700 });
  mkdirSync(surf, { mode: 0o700 });
  const chromium = process.env.PATH.split(delimiter)
    .map((dir) => join(dir, 'chromium'))
    .find(existsSync);
  assert.ok(chromium, 'Install Chromium on PATH before running the demo.');
  const version = 'v0.1.1-0.20270101051343-7688ddc95cce';
  // Use the same KeePass writer as the window to create an ordinary sample file.
  write(
    join(home, 'go.mod'),
    'module github.com/mh-anwar/yggdrasil/demo\n\ngo 1.26.0\nrequire github.com/mh-anwar/yggdrasil ' +
      version +
      '\n',
  );
  write(
    join(home, 'main.go'),
    `package main
import ("os";"encoding/json";"github.com/mh-anwar/yggdrasil/internal/vault/kdbx")
func main(){
 var data [4]string
 if json.NewDecoder(os.Stdin).Decode(&data)!=nil{panic("sample data")}
 var file kdbx.Provider
 if file.Open(os.Args[1],data[0],true,kdbx.Off)!=nil || file.Save([]kdbx.Login{{Title:"Northline Paper",URL:data[1],Username:data[2],Password:data[3]}})!=nil{panic("sample file")}
 file.Lock()
}`,
  );
  run('go', ['build', '-mod=mod', '-o', join(home, 'ygg'), 'github.com/mh-anwar/yggdrasil/cmd/ygg'], {
    cwd: home,
    timeout: 240000,
    stdio: 'inherit',
  });
  run('go', ['run', '-mod=mod', '.', db], {
    cwd: home,
    timeout: 180000,
    input: JSON.stringify([master, origin, username, password]),
  });
  config('window.json', { path: db, access: 'lock' });
  config('config.json', { version: 1, providers: [] });
  config('rules.json', {
    version: 1,
    default: 'ask',
    rules: [{ agent: 'planning', site: '127.0.0.1', use: 'sign_in', through: 'agentsurf', action: 'never' }],
  });
  const key = randomBytes(32);
  write(join(surf, 'ygg.key'), key.toString('hex'));
  write(join(vault, 'agentsurf.sha256'), createHash('sha256').update(key).digest('hex'));
  for (const name of Object.keys(process.env))
    if (/^(AGENTSURF_|YGG_|BW_|DISPLAY|DBUS_|XDG_RUNTIME_DIR)/.test(name)) delete process.env[name];
  Object.assign(process.env, {
    HOME: home,
    PATH: home + delimiter + process.env.PATH,
    YGG_HOME: vault,
    AGENTSURF_HOME: surf,
    AGENTSURF_HEADED: '1',
    AGENTSURF_ALLOW_PRIVATE: '1',
    AGENTSURF_CHROME: chromium,
    AGENTSURF_USAGE_LOG: '',
    AGENTSURF_ATLAS: '0',
    XAUTHORITY: join(home, '.Xauthority'),
    GDK_BACKEND: 'x11',
    GSETTINGS_BACKEND: 'memory',
    NO_AT_BRIDGE: '1',
  });
  // Private X authority with a fresh cookie and a dynamically allocated display.
  write(
    process.env.XAUTHORITY,
    Buffer.concat([
      Buffer.from('ffff000000000012', 'hex'),
      Buffer.from('MIT-MAGIC-COOKIE-1'),
      Buffer.from([0, 16]),
      randomBytes(16),
    ]),
  );
  const xvfb = start(
    'Xvfb',
    [
      '-displayfd',
      '1',
      '-screen',
      '0',
      '1440x900x24',
      '-fbdir',
      home,
      '-nolisten',
      'tcp',
      '-auth',
      process.env.XAUTHORITY,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const [display] = await once(createInterface({ input: xvfb.stdout }), 'line');
  process.env.DISPLAY = ':' + display;
  write(join(home, '.twmrc'), 'NoTitle\nRandomPlacement\nBorderWidth 0\nNoGrabServer\n');
  start('twm', ['-f', join(home, '.twmrc')]);
  await wait(450);
  write(log, '');
  start('xterm', [
    '-T',
    'AgentSurf',
    '-fa',
    'DejaVu Sans Mono',
    '-fs',
    '12',
    '-bg',
    '#101822',
    '-fg',
    '#e4e9ef',
    '-b',
    '14',
    '-geometry',
    '65x13+750+0',
    '-e',
    'tail',
    '-f',
    '-s',
    '0.05',
    log,
  ]);
  await place('^AgentSurf$', 750, 0, 690, 296);
  start('ygg', ['daemon']);
  await until(() => existsSync(join(vault, 'run', 'ygg.sock')), 'daemon');
  ygg('open');
  const win = await place('Yggdrasil Passwords', 750, 296, 690, 604);
  x('windowfocus', win);
  await wait(600);
  run('xdotool', ['type', '--delay', '10', '--file', '-'], { input: master });
  x('key', 'Return');
  await until(() => /File window +unlocked/.test(ygg('status')), 'KeePass unlock');

  return win;
}
function print(line) {
  assert.ok(!line.includes(password) && !line.includes(master));
  appendFileSync(log, line + '\n');
  console.log(line);
}
async function request(rt, agent, program, session = 'friday') {
  print('\x1b[1;36magentsurf · ' + agent + ' ›\x1b[0m ' + program);
  const result = await rt.run(session, program);
  // Keep the terminal readable: the outcome and the matching invoice row.
  const lines = result.text.split('\n');
  print([lines[0], ...lines.filter((line) => line.startsWith('[INV-1042]'))].join('\n') + '\n');
  return result.text;
}

// Xvfb writes an XWD header, color table and 32-bit pixels to this file.
// Sample the running display including the cursor, never the sign-in values.
function record() {
  if (!recording) return async () => {};
  const file = openSync(join(home, 'Xvfb_screen0'), 'r');
  const header = Buffer.alloc(100);
  readSync(file, header, 0, 100, 0);
  const offset = header.readUInt32BE(0) + 12 * header.readUInt32BE(76);
  const bytes = 1440 * 900 * 4;
  assert.equal(header.readUInt32BE(44), 32);
  const proc = start(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-f',
      'rawvideo',
      '-pixel_format',
      'bgr0',
      '-video_size',
      '1440x900',
      '-framerate',
      '20',
      '-i',
      'pipe:0',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '16',
      '-pix_fmt',
      'yuv420p',
      '-threads',
      '3',
      '-movflags',
      '+faststart',
      join(home, 'demo.mp4'),
    ],
    { stdio: ['pipe', 'ignore', 'inherit'] },
  );
  const since = performance.now();
  let count = 0;
  const frame = () => {
    if (proc.stdin.writableNeedDrain) return;
    const target = Math.floor((performance.now() - since) / 50) + 1;
    if (count >= target) return;
    const pixels = Buffer.allocUnsafe(bytes);
    assert.equal(readSync(file, pixels, 0, bytes, offset), bytes);
    count++;
    proc.stdin.write(pixels);
  };
  const timer = setInterval(frame, 15);
  cancelCapture = () => {
    clearInterval(timer);
    closeSync(file);
    cancelCapture = undefined;
  };
  return async () => {
    cancelCapture();
    proc.stdin.end();
    const [code] = await once(proc, 'exit');
    assert.equal(code, 0);
  };
}
function mark(name) {
  console.log(name, ((performance.now() - begin) / 1000).toFixed(2));
}
let begin, cancelCapture;
try {
  if (recording && existsSync(output)) throw new Error('Choose a directory without an existing invoice-demo.mp4.');
  if (!existsSync(join(repo, 'node_modules')))
    run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
      cwd: repo,
      timeout: 180000,
      stdio: 'inherit',
    });
  await new Promise((resolve) => supplier.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + supplier.address().port;
  const win = await desktop(origin);
  const { createAgentsurf } = await import(join(repo, 'src/index.ts'));
  async function browser(yggAgent) {
    const rt = await createAgentsurf({ requireSandbox: true, ghost: false, runTimeoutMs: 120000, yggAgent });
    sessions.push(rt);
    const initial = await rt.run('friday', "emulate(width=710,height=765); open('" + origin + "/')");
    assert.ok(initial.ok, initial.text);
    const id = await place('Home .* Northline Paper', 0, 0, 750, 900);
    return { rt, id };
  }
  const planning = await browser('planning');
  x('windowunmap', planning.id);
  const billing = await browser('billing');
  x('windowraise', win, 'mousemove', '1080', '500');
  await wait(500);
  const read = "open('/invoice', fresh=1)";
  const finish = record();
  begin = performance.now();
  await wait(1100);
  const first = request(billing.rt, 'billing', read);
  await until(() => windowFor('Customer sign in'), 'supplier login');
  await wait(750);
  await click(1229, 320);
  await wait(2100);
  mark('01-request');
  await click(1012, 550);
  const invoice = await first;
  assert.ok(invoice.includes('INV-1042') && invoice.includes('$248.00') && logins === 1);
  await wait(1550);
  mark('02-invoice');
  await click(1389, 389);
  x('windowmap', planning.id, 'windowmove', planning.id, 0, 0, 'windowraise', planning.id);
  const denied = await request(planning.rt, 'planning', read);
  assert.ok(denied.includes('denied_by_rule') && !denied.includes('INV-1042') && logins === 1);
  await wait(2350);
  mark('03-denied');
  x('windowunmap', planning.id, 'windowraise', billing.id);
  sid = undefined;
  const renewed = await request(billing.rt, 'billing', read);
  assert.ok(expired > 0 && logins === 2 && renewed.includes('INV-1042'));
  await wait(1550);
  mark('04-renewed');
  const action = request(billing.rt, 'billing', "click('Delete invoice')");
  await wait(650);
  await click(1229, 320);
  await wait(1900);
  mark('05-action');
  await click(807, 550);
  const refusal = await action;
  assert.match(refusal, /answer was no/);
  assert.equal(deletions, 0);
  await wait(1950);
  mark('refused');
  await click(1310, 320);
  await wait(1400);
  await click(1355, 445);
  await until(() => !billing.rt.openPages().length, 'signed-in tab closure');
  assert.ok(!existsSync(join(vault, 'agentsurf-profiles')));
  assert.equal(deletions, 0);
  print('\x1b[1;36m$\x1b[0m ygg agents status');
  const stopped = ygg('agents', 'status');
  assert.match(stopped, /requests stopped/i);
  print(stopped);
  await wait(2550);
  mark('06-stop');
  await finish();
  assert.ok(!(await billing.rt.run('friday', 'view()')).ok);
  ygg('stop');
  await until(() => !existsSync(join(vault, 'run', 'ygg.sock')), 'daemon exit');
  assert.match(ygg('agents', 'status'), /stopped/i);
  const blocked = await request(billing.rt, 'billing', "open('" + origin + "/invoice', fresh=1)", 'fresh');
  assert.ok(blocked.includes('denied_by_rule') && !blocked.includes('INV-1042') && logins === 2);
  if (recording) copyFileSync(join(home, 'demo.mp4'), output, constants.COPYFILE_EXCL);
} finally {
  cancelCapture?.();
  if (process.env.YGG_HOME === vault && existsSync(join(vault, 'run', 'ygg.sock'))) {
    try {
      ygg('stop');
    } catch {}
  }
  for (const rt of sessions) await rt.close();
  supplier.close();
  for (const child of children.reverse()) if (child.exitCode === null) child.kill();
  await wait(250);
  rmSync(home, { recursive: true, force: true });
}
