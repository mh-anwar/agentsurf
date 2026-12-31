// No real display, session bus, pairing code, browser or listener.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { firefoxDesktopDisplay } from '../src/bridge/firefox-dialog.ts';
import { openFirefoxTabDisplay } from '../src/bridge/firefox-tab.ts';

const env = {
  XDG_SESSION_ID: '7', XDG_SESSION_TYPE: 'wayland', XDG_RUNTIME_DIR: '/run/user/1000',
  WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0', PATH: '/untrusted', LD_PRELOAD: 'untrusted',
  DBUS_SESSION_BUS_ADDRESS: 'untrusted', GTK_MODULES: 'untrusted',
};
const desktop = { User: '1000', Active: 'yes', LockedHint: 'no', Seat: 'seat0', Remote: 'no', Type: 'wayland' };
const placeholder = 'synthetic pairing value';

function fixture() {
  const events: Record<string, unknown>[] = [];
  const launches: unknown[] = [];
  let contents = '';
  let killed = 0;
  let emit!: (msg: Record<string, unknown>) => void;
  const signals = new EventEmitter();
  const child = Object.assign(signals, {
    stdin: new Writable({ write(chunk, _, done) { contents += chunk.toString(); done(); } }),
    kill() { ++killed; signals.emit('exit'); return true; },
    exitCode: null, signalCode: null,
  });
  const deps = {
    systemProgram: (name: string) => '/usr/bin/' + name,
    sessionProperties: () => desktop,
    localFile: () => true,
    openDialog(path: string, args: string[], variables: NodeJS.ProcessEnv) {
      launches.push({ path, args, variables });
      return child;
    },
  };
  const open = (display = firefoxDesktopDisplay(env, 1000, deps)) =>
    openFirefoxTabDisplay(display, msg => events.push(msg), async (onEvent) => {
      emit = onEvent;
      return { pairing: placeholder, close: () => onEvent({ event: 'stopped' }), submit: () => {} };
    });
  return { child, deps, events, launches, open, share: () => emit({ event: 'shared' }),
    contents: () => contents, killed: () => killed };
}

test('the native dialog receives the value over stdin only and disappears once paired', async () => {
  const f = fixture();
  const session = await f.open();
  assert.equal(f.launches.length, 1);
  assert.ok(f.contents().includes(placeholder));
  assert.deepEqual(f.launches, [{
    path: '/usr/bin/zenity',
    args: ['--text-info', '--timeout=90', '--title=AgentSurf · Pair one Firefox tab', '--width=510', '--height=250', '--ok-label=Cancel pairing'],
    variables: { LANG: 'C.UTF-8', GDK_BACKEND: 'wayland', WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: '/run/user/1000' },
  }]);
  assert.ok(!JSON.stringify([session, f.launches, f.events]).includes(placeholder));
  assert.equal(f.killed(), 0);
  f.share();
  assert.equal(f.killed(), 1);
  assert.deepEqual(f.events, [{ event: 'shared' }]);
  session.close();
  assert.equal(f.killed(), 1);
});

test('closing the dialog or losing the pipe revokes an unpaired session without forwarding errors', async () => {
  for (const failure of ['exit', 'error', 'pipe']) {
    const f = fixture();
    await f.open();
    if (failure === 'pipe') f.child.stdin.emit('error', new Error(placeholder));
    else f.child.emit(failure, new Error(placeholder));
    assert.deepEqual(f.events, [{ event: 'stopped' }]);
  }
  const f = fixture();
  await assert.rejects(f.open(() => { throw new Error(placeholder); }), { message: 'Unable to display the private Firefox pairing dialog.' });
  assert.deepEqual(f.events, [{ event: 'stopped' }]);
});

test('no native prompt or fallback on headless, remote, locked, inactive or foreign sessions', () => {
  const f = fixture();
  for (const overrides of [
    { SSH_CONNECTION: 'remote' }, { WAYLAND_DISPLAY: '../other' }, { DISPLAY: '', WAYLAND_DISPLAY: '' },
    { XDG_RUNTIME_DIR: '/tmp/fake' }, { XDG_SESSION_ID: '--help' }, { XDG_SESSION_TYPE: 'tty' },
  ]) assert.throws(() => firefoxDesktopDisplay({ ...env, ...overrides }, 1000, f.deps), /local Linux desktop/);
  for (const overrides of [
    { Remote: 'yes' }, { User: '1001' }, { Active: 'no' }, { LockedHint: 'yes' }, { Seat: '' },
  ]) assert.throws(() => firefoxDesktopDisplay(env, 1000, {
    ...f.deps, sessionProperties: () => ({ ...desktop, ...overrides }),
  }), /local Linux desktop/);
  assert.throws(() => firefoxDesktopDisplay(env, 1000, { ...f.deps, localFile: () => false }), /local Linux desktop/);
  assert.throws(() => firefoxDesktopDisplay(env, 0, f.deps), /local Linux desktop/);
  assert.deepEqual(f.launches, []);
});

test('X11 accepts only the local seat display and a private authority file', () => {
  const f = fixture();
  const x = { ...env, XDG_SESSION_TYPE: 'x11', XAUTHORITY: '/run/user/1000/authority' };
  const deps = { ...f.deps, sessionProperties: () => ({ ...desktop, Type: 'x11', Display: ':0' }) };
  assert.equal(typeof firefoxDesktopDisplay(x, 1000, deps), 'function');
  for (const DISPLAY of ['localhost:10.0', ':1', 'remote:0', ':0;echo']) {
    assert.throws(() => firefoxDesktopDisplay({ ...x, DISPLAY }, 1000, deps), /local Linux desktop/);
  }
  assert.throws(() => firefoxDesktopDisplay({ ...x, XAUTHORITY: 'relative' }, 1000, deps), /local Linux desktop/);
});

test('the agent-facing CLI rejects a headless process before protocol startup', () => {
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  const result = spawnSync(process.execPath, [cli, 'firefox-tab-local'], { input: '', encoding: 'utf8', env: {} });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /local Linux desktop/);
  assert.doesNotMatch(result.stderr, /\d{1,5}:[a-f0-9]{32}/);
});
