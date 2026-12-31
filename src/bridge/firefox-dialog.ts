// The pairing code travels only through an anonymous pipe to the owner's native
// dialog. No PATH lookup, shell, temporary file, notification or clipboard write.
import { execFileSync, spawn } from 'node:child_process';
import { lstatSync, statSync } from 'node:fs';
import type { Writable } from 'node:stream';
import type { FirefoxPairingDisplay } from './firefox-tab.ts';

const unavailable = 'Firefox pairing needs an active, unlocked local Linux desktop with systemd-logind and Zenity.';

function systemProgram(name: 'loginctl' | 'zenity') {
  for (const dir of ['/run/current-system/sw/bin', '/usr/bin']) {
    const path = dir + '/' + name;
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.uid === 0 && (stat.mode & 0o022) === 0 && (stat.mode & 0o001)) return path;
  }
  throw new Error(unavailable);
}

function sessionProperties(id: string) {
  const result = execFileSync(systemProgram('loginctl'), [
    'show-session', id, '--no-pager', '-p', 'Active', '-p', 'LockedHint', '-p', 'Remote',
    '-p', 'Seat', '-p', 'User', '-p', 'Type', '-p', 'Display',
  ], { encoding: 'utf8', timeout: 3000, env: { LANG: 'C' }, stdio: ['ignore', 'pipe', 'ignore'] });
  return Object.fromEntries(result.trim().split('\n').map(line => line.split('=', 2)));
}

function localFile(path: string, uid: number, kind: 'directory' | 'socket' | 'authority') {
  const stat = lstatSync(path);
  if (stat.uid !== uid && !(kind === 'socket' && path.startsWith('/tmp/.X11-unix/') && stat.uid === 0)) return false;
  if (kind === 'socket') return stat.isSocket();
  return !(stat.mode & 0o077) && (kind === 'directory' ? stat.isDirectory() : stat.isFile());
}

interface Dialog {
  stdin: Writable;
  once(event: 'error' | 'exit', fn: () => void): unknown;
  exitCode: number | null;
  signalCode: string | null;
  kill(): boolean;
}

function openDialog(path: string, args: string[], env: NodeJS.ProcessEnv): Dialog {
  return spawn(path, args, { shell: false, stdio: ['pipe', 'ignore', 'ignore'], env });
}

const desktop = { systemProgram, sessionProperties, localFile, openDialog };

export function firefoxDesktopDisplay(
  env: NodeJS.ProcessEnv = process.env,
  uid = process.platform === 'linux' && process.getuid?.() === process.geteuid?.() ? process.getuid?.() : undefined,
  deps = desktop,
): FirefoxPairingDisplay {
  // Resolve the local session before opening a listener or generating a code.
  let path: string;
  const display: NodeJS.ProcessEnv = { LANG: 'C.UTF-8' };
  try {
    if (!uid || env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY || env.CI ||
        (!env.DISPLAY && !env.WAYLAND_DISPLAY)) throw new Error();
    const id = env.XDG_SESSION_ID || 'self';
    if (!/^[a-zA-Z0-9_]{1,64}$/.test(id)) throw new Error();
    const session = deps.sessionProperties(id);
    if (session.User !== String(uid) || session.Active !== 'yes' || session.LockedHint !== 'no' ||
        session.Remote !== 'no' || !session.Seat || session.Type !== env.XDG_SESSION_TYPE) throw new Error();
    const runtime = '/run/user/' + uid;
    if (env.XDG_RUNTIME_DIR !== runtime || !deps.localFile(runtime, uid, 'directory')) throw new Error();
    display.XDG_RUNTIME_DIR = runtime;
    if (session.Type === 'wayland') {
      const name = env.WAYLAND_DISPLAY;
      if (!name || !/^wayland-\d+$/.test(name) || !deps.localFile(runtime + '/' + name, uid, 'socket')) throw new Error();
      display.GDK_BACKEND = 'wayland';
      display.WAYLAND_DISPLAY = name;
    } else if (session.Type === 'x11') {
      const number = /^:(\d+)(?:\.0)?$/.exec(env.DISPLAY ?? '')?.[1];
      const authority = env.XAUTHORITY || (env.HOME && env.HOME + '/.Xauthority');
      if (!number || session.Display !== ':' + number || !authority?.startsWith('/') ||
          !deps.localFile('/tmp/.X11-unix/X' + number, uid, 'socket') ||
          !deps.localFile(authority, uid, 'authority')) throw new Error();
      display.GDK_BACKEND = 'x11';
      display.DISPLAY = ':' + number;
      display.XAUTHORITY = authority;
    } else throw new Error();
    path = deps.systemProgram('zenity');
  } catch {
    throw new Error(unavailable);
  }

  return (code, cancel) => {
    const child = deps.openDialog(path, [
      '--text-info', '--timeout=90', '--title=AgentSurf · Pair one Firefox tab', '--width=510', '--height=250',
      '--ok-label=Cancel pairing',
    ], display);
    let waiting = true;
    const failed = () => {
      if (!waiting) return;
      waiting = false;
      cancel();
    };
    child.once('error', failed);
    child.once('exit', failed);
    child.stdin.once('error', failed);
    child.stdin.end([
      'Only continue if you requested Firefox access.',
      'Open the AgentSurf toolbar button on the tab you want to share.',
      'Enter this one-use code there within 90 seconds.',
      '', code, '',
      'Keep this window open until paired. Close it to cancel.',
      'Never send this code to an agent or paste it in a chat.',
    ].join('\n'));
    return () => {
      waiting = false;
      if (child.exitCode === null && child.signalCode === null) child.kill();
    };
  };
}
