import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { createAgentsurf } from '../src/index.ts';
import { ownerWait, RunClock } from '../src/run-clock.ts';

test('owner waits preserve the remaining sign-in time and cannot renew themselves', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.method(performance, 'now', () => Date.now());
  const clock = new RunClock(5000);
  const wait = ownerWait(() => clock.pause());
  const tick = (ms: number) => t.mock.timers.tick(ms);
  tick(3000);
  wait(120_000);
  tick(60_000);
  assert.equal(clock.signal.aborted, false);
  wait(0);
  tick(1000);
  wait(90_000);
  tick(80_000);
  wait(90_000);
  tick(10_000);
  assert.equal(clock.signal.aborted, false);
  tick(1000);
  assert.equal(clock.signal.aborted, true);
});

// A scripted POST in the same document survives in ordinary DevTools logs.
// The daemon reply stays private even when the site displays the account.
test('Yggdrasil keeps passwords and codes private while allowing account names', { skip: process.platform === 'win32' }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'surf-ygg-'));
  const old = { PATH: process.env.PATH, AGENTSURF_HOME: process.env.AGENTSURF_HOME };
  t.after(() => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
  });
  process.env.PATH = home + delimiter + old.PATH;
  process.env.AGENTSURF_HOME = home;
  mkdirSync(join(home, 'profiles'));
  const values = { username: 'fictional-user-82@example.test', password: 'mock-Password-75', code: '845739' };
  writeFileSync(join(home, 'ygg'), `#!${process.execPath}
const values = ${JSON.stringify(values)};
const send = m => process.stdout.write(JSON.stringify(m)+'\\n');
if (process.argv.slice(2,5).join('/') !== 'surface/agentsurf/example') process.exit(1);
send({type:'welcome',protocol:1});
const profile = {directory:process.env.AGENTSURF_HOME+'/profiles',revision:'a'.repeat(64)+'.MTI3LjAuMC4x'};
let id;
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const m = JSON.parse(line);
  if (m.type === 'surface_action') {
    require('node:fs').appendFileSync(profile.directory+'/questions', m.detail+'\\n');
    if (m.detail.includes('Transfer money')) process.exit(0);
    if (m.detail.includes('Delete invoice')) send({id:m.id,type:'result',result:{approved:true}});
    else send({id:m.id,type:'error',code:'refused_by_user'});
  }
  if (m.type === 'surface_access') send({id:m.id,type:require('node:fs').existsSync(profile.directory+'/deny')?'error':'result',result:profile});
  if (m.type === 'sign_in') { id = m.id; send({...m,type:'find_tabs',id:'find'}); }
  if (m.type === 'tabs') send({...m.tabs[0],type:'start',id:'op'});
  if (m.type === 'form') send({type:'fill',id:'op',origin:m.origin,step:m.step,values,expires_at:Date.now()+20000});
  if (m.type === 'done') send({type:'result',id,result:{profile,account:values.username,message:values.password,status:m.cleared?m.outcome:'failed'}});
});
`, { mode: 0o700 });
  let accepted = false;
  const server = createServer(async (req, res) => {
    if (req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      accepted = Object.entries(values).every(([k, v]) => new URLSearchParams(body).get(k) === v);
      res.setHeader('Set-Cookie', 'account=' + values.username + '; Path=/');
      res.end('ok');
      return;
    }
    res.setHeader('Content-Type', 'text/html');
    res.end(`<form method=post>
      <input name=username autocomplete=username>
      <input name=password type=password autocomplete=current-password>
      <input name=code autocomplete=one-time-code>
      <button>Sign in</button></form>
      <script>document.querySelector('form').onsubmit=async function(e){
        e.preventDefault();
        const data=new URLSearchParams(new FormData(this));
        console.error(data.toString());
        await fetch('/',{method:'POST',body:data});
        this.hidden=true;
        const header = document.createElement('header');
        header.textContent = 'Welcome ' + data.get('username');
        document.body.append(header);
        for (const label of ['Buy now', 'Transfer money', 'Cancel subscription', 'Delete invoice']) {
          const button = document.createElement('button');
          button.textContent = label;
          button.onclick = () => header.textContent = 'Performed ' + label;
          document.body.append(button);
        }
        if (location.pathname === '/mirror') document.body.append(data.get('password'));
        if (location.pathname === '/order') document.body.append('Order #845739');
        if (location.pathname === '/field') {
          const copy = document.createElement('input');
          copy.value = data.get('code');
          document.body.append(copy);
        }
        if (location.pathname === '/address') history.replaceState(null, '', '?otp=' + data.get('code'));
      }</script>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const rt = await createAgentsurf({ requireSandbox: true, store: 'memory:', ghost: false,
    env: { ...process.env, AGENTSURF_CONFIRM: 'never', AGENTSURF_ASK: 'never', AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_ATLAS: '0', AGENTSURF_USAGE_LOG: '' } });
  t.after(() => rt.close?.());
  const run = (p: string) => rt.run('test', p);
  const login = await run(`engine('chrome'); open('http://127.0.0.1:${address.port}/')`);
  assert.match(login.text, /Use Yggdrasil here/);
  await run('record("login")');
  assert.match((await run("signin('example')")).text, /without recording/);
  assert.equal(accepted, false);
  await run('record(stop=1)');
  const result = await run("signin('example')");
  assert.equal(result.text, 'signed_in');
  assert.equal(accepted, true);
  const observed = await run('view(); console(); network()');
  assert.doesNotMatch(observed.text, /Use Yggdrasil here/);
  assert.ok(observed.text.includes('Welcome ' + values.username));
  const stub = await rt.deps.store.get<{ ygg: { file: string } }>('session', 'test');
  assert.ok(stub && !JSON.stringify(stub).includes(values.username));
  const saved: { cookies: { name: string; value: string }[] } = JSON.parse(readFileSync(join(home, 'profiles', stub.ygg.file), 'utf8'));
  assert.ok(saved);
  const all = JSON.stringify([result, observed, saved]);
  assert.ok(saved.cookies.some(c => c.name === 'account' && c.value === values.username), 'account cookie kept');
  for (const field of [values.password, values.code]) assert.ok(!all.includes(field), 'a fill escaped');

  // The program cannot answer, even with prompts and confirmation disabled.
  for (const label of ['Buy now', 'Transfer money', 'Cancel subscription']) {
    const no = await run("agent('example'); confirm('12345678'); click('" + label + "')");
    assert.equal(no.ok, false, no.text);
    assert.match(no.text, label === 'Transfer money' ? /went away/ : /answer was no/);
    assert.ok(readFileSync(join(home, 'profiles', 'questions'), 'utf8').includes(label), no.text);
  }
  const yes = await run("agent('example'); click('Delete invoice'); view()");
  assert.match(yes.text, /Performed Delete invoice/);
  const questions = readFileSync(join(home, 'profiles', 'questions'), 'utf8');
  for (const label of ['Buy now', 'Transfer money', 'Cancel subscription', 'Delete invoice']) assert.ok(questions.includes(label));
  assert.equal((await run("agent('other'); view()")).ok, false);
  assert.match((await run('view()')).text, /agent\('your name'\)/);
  assert.equal((await run("agent('example'); view()")).ok, true);
  writeFileSync(join(home, 'profiles', 'deny'), '');
  assert.equal((await run('view()')).ok, false, 'continuing still checks access');
  rmSync(join(home, 'profiles', 'deny'));

  // An unrelated order number can match a code. An address containing the
  // code or visible text containing the password must still close the tab.
  for (const path of ['order', 'mirror', 'address', 'field']) {
    await rt.run(path, `engine('chrome'); open('http://127.0.0.1:${address.port}/${path}')`);
    const reply = await rt.run(path, "signin('example')");
    if (path === 'order') assert.match(reply.text, /^signed_in\b/);
    else {
      assert.match(reply.text, /could not be verified or cleared/);
      const state = JSON.stringify([reply, await rt.deps.store.get('session', path)]);
      assert.ok(!state.includes(values.password) && !state.includes(values.code));
    }
  }

  // An idle signed-in tab must close even without another tool call.
  await rt.run('ordinary', "engine('chrome'); open('http://127.0.0.1:" + address.port + "/')");
  const live = (name: string) => rt.openPages().some(p => p.session === name);
  assert.ok(live('order'));
  rmSync(join(home, 'profiles'), { recursive: true });
  for (let i = 0; i < 60 && live('order'); i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(!live('order') && live('ordinary'));
});
