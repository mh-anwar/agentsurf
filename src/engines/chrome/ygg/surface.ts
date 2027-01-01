import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { ownerWait } from '../../../run-clock.ts';
import { VERSION } from '../../../version.ts';
import { AwError } from '../../../types.ts';
import type { CdpSession } from '../cdp.ts';
import { background, isSafeOrigin, type Message } from './extension.mjs';
import { installationKey } from './key.ts';
import { pagePort } from './page.ts';

export const validRevision = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{64}\.[A-Za-z0-9_-]{1,16000}$/.test(s);

const setup = 'Install or update Yggdrasil on PATH and connect your password manager to use signin().';
const unavailable = () => new AwError('unsupported', setup);

// One pipe per live tab. A paused request belongs to this exact connection,
// tab and agent. Never use the MCP agent role or accept approval messages.
class Surface {
  agent: string;
  child;
  ready: Promise<void>;
  closed = false;
  next = 0;
  receive?: (m: Message) => void;
  lost?: () => void;
  expiry?: NodeJS.Timeout;

  constructor(agent: string) {
    this.agent = agent;
    this.child = spawn('ygg', ['surface', 'agentsurf', agent, VERSION], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.ready = new Promise<void>((resolve, reject) => {
      const fail = () => { this.close(); reject(unavailable()); };
      const timer = setTimeout(fail, 8000);
      this.child.once('error', fail);
      this.child.stdin.on('error', fail);
      this.child.stdout.on('error', fail);
      const lines = createInterface({ input: this.child.stdout });
      lines.once('close', () => { clearTimeout(timer); fail(); });
      lines.on('line', line => {
        try {
          if (Buffer.byteLength(line) > 1048576) return fail();
          const m = JSON.parse(line);
          if (m.type === 'welcome' && m.protocol === 1) { clearTimeout(timer); resolve(); }
          else if (m.type === 'ping') this.send({ type: 'pong' });
          else this.receive?.(m);
        } catch { fail(); }
      });
    });
  }

  send(m: Message) {
    if (!this.closed) this.child.stdin.write(JSON.stringify(m) + '\n');
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.expiry);
    this.child.stdin.destroy();
    this.child.kill();
    this.lost?.();
  }
}

const tabs = new WeakMap<CdpSession, Surface>();
export function forgetSurface(s: CdpSession) {
  tabs.get(s)?.close();
  tabs.delete(s);
}

export async function signIn(s: CdpSession, agent: string, url: string, signal: AbortSignal, protect: (values: { password?: string; code?: string }) => void, grant: (revision: string) => void, pause: () => () => void) {
  const origin = new URL(url).origin;
  if (!isSafeOrigin(origin)) throw new AwError('policy', 'Sign-in requires HTTPS or a loopback site.');
  let pipe = tabs.get(s);
  if (!pipe || pipe.closed || pipe.agent !== agent) {
    pipe?.close();
    pipe = new Surface(agent);
    tabs.set(s, pipe);
  }
  const channel = pipe;
  clearTimeout(channel.expiry);
  channel.expiry = undefined;
  await channel.ready;
  const id = String(++channel.next);
  const tab = async () => ({ id: 1, url: (await s.send('Page.getFrameTree')).frameTree.frame.url });
  let unsafe = false, pending = false;
  const fail = () => { unsafe = true; channel.close(); };
  const urlFrame = (await s.send('Page.getFrameTree').catch(e => { channel.close(); throw e; })).frameTree.frame.id;
  const scripting = await pagePort(s, port => bg.pageConnected(port), fail).catch(e => { channel.close(); throw e; });
  const bg = background({
    runtime: {}, permissions: { contains: async () => true }, scripting,
    tabs: { get: tab, query: async () => [await tab()] },
  }, m => {
    if (m.type === 'done') {
      pending = false;
      if (!m.cleared) unsafe = true;
    }
    channel.send(m);
  });
  const off = [
    s.on('Page.frameStartedLoading', p => { if (p.frameId === urlFrame) bg.loading(true); }),
    s.on('Page.frameStoppedLoading', p => { if (p.frameId === urlFrame) bg.loading(false); }),
  ];
  let timer: NodeJS.Timeout | undefined;
  const wait = ownerWait(pause);
  const cancel = () => {
    wait(0);
    channel.send({ type: 'cancel', id });
    timer = setTimeout(fail, 3500);
  };
  try {
    const result = await new Promise<Message>(resolve => {
      channel.lost = () => resolve({ code: 'daemon_unavailable' });
      channel.receive = m => {
        switch (m.type) {
          case 'owner_wait':
            if (m.id === id && !signal.aborted) wait(m.ms);
            break;
          case 'find_tabs': void bg.findTabs(m).catch(fail); break;
          case 'start': pending = true; void bg.start(m).catch(fail); break;
          case 'fill': protect(m.values); bg.fill(m); break;
          case 'end': void bg.end(m.id)?.catch(fail); break;
          case 'error': case 'result': if (m.id === id || !m.id) resolve(m); break;
        }
      };
      if (channel.closed) return channel.lost();
      channel.send({ type: 'sign_in', report_wait: true, surface_key: installationKey(), id, tab_id: 1, url: origin + '/' });
      if (signal.aborted) cancel();
      else signal.addEventListener('abort', cancel, { once: true });
    });
    if (validRevision(result.result?.profile?.revision)) grant(result.result.profile.revision);
    if (pending) unsafe = true;
    if (signal.aborted && !result.after_submit) return 'cancelled';
    const status = result.result?.status ?? result.code;
    const reason = result.result?.reason;
    // Never pass the daemon's message, account, entry names or suggestions on.
    if (!/^[a-z_]{1,48}$/.test(status ?? '') || (reason && !/^[a-z_]{1,48}$/.test(reason))) return 'failed/unclear';
    if (status === 'needs_user' || status === 'needs_code' || result.after_submit) {
      channel.expiry = setTimeout(() => channel.close(), 900000).unref();
    }
    return status + (reason ? '/' + reason : '') + (result.after_submit ? ' (after submit)' : '');
  } finally {
    wait(0);
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    channel.receive = channel.lost = undefined;
    for (const remove of off) remove();
    await bg.close();
    await scripting.dispose();
    if (!channel.expiry || unsafe) channel.close();
    if (unsafe) throw new AwError('gone', 'Sign-in stopped because the page could not be verified or cleared.');
  }
}

// A separate pipe keeps a paused tab's request and cancellation independent.
export async function surfaceRequest(agent: string, message: Message, timeout = 8000, signal?: AbortSignal) {
  const pipe = new Surface(agent);
  const cancel = () => pipe.close();
  let timer: NodeJS.Timeout | undefined;
  try {
    await pipe.ready;
    return await new Promise<Message>((resolve, reject) => {
      pipe.lost = () => reject(unavailable());
      if (signal?.aborted || pipe.closed) return reject(unavailable());
      signal?.addEventListener('abort', cancel, { once: true });
      timer = setTimeout(cancel, timeout);
      pipe.receive = m => {
        if (m.id === '1' && m.type === 'result') resolve(m.result);
        // Yggdrasil sends a deliberate refusal as an error frame. Never
        // pass through arbitrary text or turn a lost connection into consent.
        else if (message.type === 'surface_action' && m.id === '1' && m.type === 'error' && m.code === 'refused_by_user')
          resolve({ approved: false });
        else reject(new AwError('policy', 'Yggdrasil refused access.'));
      };
      pipe.send({ ...message, id: '1', surface_key: installationKey() });
    });
  } finally {
    signal?.removeEventListener('abort', cancel);
    clearTimeout(timer);
    pipe.close();
  }
}
