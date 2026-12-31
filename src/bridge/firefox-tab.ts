// One foreground Firefox popup and one caller on stdio. No browser endpoint, session
// store, discovery file or automatic reconnect. Neither peer sends the pairing code.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { loadPolicy, listVerdict } from '../guard/policy.ts';
import { checkUrlSafety } from '../guard/ssrf.ts';
import { acceptWs, type WsConn } from './ws.ts';

type Message = Record<string, unknown>;
const json = (line: string): Message | undefined => {
  try {
    const value = JSON.parse(line);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
};

function command(line: string) {
  const msg = line.length <= 256 && json(line);
  if (!msg) return;
  const size = Object.keys(msg).length;
  if (size === 1 && (msg.action === 'read' || msg.action === 'stop')) return { action: msg.action };
  if (size === 2 && msg.action === 'scroll' && (msg.direction === 'up' || msg.direction === 'down'))
    return { action: 'scroll', direction: msg.direction };
  if (size === 2 && msg.action === 'click' && typeof msg.id === 'number' && Number.isSafeInteger(msg.id) && msg.id > 0)
    return { action: 'click', id: msg.id };
}

// Only the fields the person previewed may reach stdout. Never relay diagnostic objects.
function result(action: string, msg: Message) {
  if (msg.ok === false) return { event: 'result', ok: false, reason: 'declined or unavailable' };
  if (msg.ok !== true) return;
  if (action !== 'read') return { event: 'result', ok: true };
  if (!Array.isArray(msg.items) || msg.items.length > 24) return;
  const items = [];
  for (const item of msg.items) {
    if (!item || typeof item.text !== 'string' || item.text.length > 160) return;
    if (item.kind === 'text') items.push({ kind: 'text', text: item.text });
    else if ((item.kind === 'link' || item.kind === 'button') && Number.isSafeInteger(item.id) && item.id > 0)
      items.push({ kind: item.kind, text: item.text, id: item.id });
    else return;
  }
  return { event: 'result', ok: true, items };
}

export async function startFirefoxTab(emit: (event: Message) => void, env: NodeJS.ProcessEnv = process.env) {
  // Avoid loading any secret store or running a credential helper in this browser.
  if (env.AGENTSURF_POLICY || (env.AGENTSURF_MODE && env.AGENTSURF_MODE !== 'local') || env.AGENTSURF_NO_BROWSER === '1')
    throw new Error('Firefox sharing requires local mode, browser access and no external policy file.');
  const policy = loadPolicy({
    AGENTSURF_ALLOW: env.AGENTSURF_ALLOW, AGENTSURF_DENY: env.AGENTSURF_DENY,
    AGENTSURF_READ_ONLY: env.AGENTSURF_READ_ONLY, AGENTSURF_ALLOW_PRIVATE: env.AGENTSURF_ALLOW_PRIVATE,
  });
  const secret = randomBytes(16).toString('hex');
  const server = createServer((_req, res) => res.writeHead(404).end());
  const peers = new Set<WsConn>();
  let client: WsConn | undefined;
  let pending: { seq: number; action: string } | undefined;
  let seq = 0;
  let ended = false;
  let deadline: NodeJS.Timeout;
  const close = () => {
    if (ended) return;
    ended = true;
    clearTimeout(deadline);
    server.close();
    server.closeAllConnections();
    for (const peer of peers) peer.close();
    emit({ event: 'stopped' });
  };

  server.on('upgrade', (req, socket, head) => {
    const nonce = /^\/firefox-tab\/([\da-f]{32})$/.exec(req.url ?? '')?.[1];
    if (ended || client || !nonce || peers.size >= 4 || !/^moz-extension:\/\/[a-f\d-]{36}$/i.test(req.headers.origin ?? ''))
      return socket.destroy();
    const peer = acceptWs(req, socket, head, 32_768);
    if (!peer) return;
    peers.add(peer);
    const challenge = randomBytes(16).toString('hex');
    const proof = (side: string) =>
      createHmac('sha256', secret).update(['agentsurf-firefox-v1', side, nonce, challenge].join('\n')).digest();
    const authTimer = setTimeout(() => peer.close(), 5000);
    peer.onClose = () => {
      clearTimeout(authTimer);
      peers.delete(peer);
      if (client === peer) close();
    };
    let checking = false;
    peer.onMessage = (line) => {
      const msg = json(line);
      if (client !== peer) {
        if (client || !msg || msg.event !== 'share' || typeof msg.proof !== 'string' ||
          !/^[a-f\d]{64}$/.test(msg.proof) || !timingSafeEqual(Buffer.from(msg.proof, 'hex'), proof('popup')))
          return peer.close();
        if (checking || typeof msg.origin !== 'string') return peer.close();
        checking = true;
        void checkUrlSafety(msg.origin, { allowPrivate: policy.allowPrivate }).then((url) => {
          if (client || ended || !peer.open || !url.ok || url.url.origin !== msg.origin ||
              listVerdict(policy, url.host)) return peer.close();
          client = peer;
          clearTimeout(authTimer);
          for (const other of peers) if (other !== peer) other.close();
          clearTimeout(deadline);
          deadline = setTimeout(close, 5 * 60_000);
          peer.send(JSON.stringify({ event: 'shared' }));
          emit({ event: 'shared' });
        }).catch(() => peer.close());
        return;
      }
      if (!msg || !pending || msg.seq !== pending.seq) return close();
      const reply = result(pending.action, msg);
      if (!reply) return close();
      pending = undefined;
      emit(reply);
    };
    peer.send(JSON.stringify({ event: 'pair', challenge, proof: proof('host').toString('hex') }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Firefox pairing requires a local port');
  deadline = setTimeout(close, 90_000);
  return {
    pairing: addr.port + ':' + secret,
    close,
    submit(line: string) {
      if (ended) return;
      const request = command(line);
      if (request?.action === 'stop') return close();
      if (policy.readOnly && request?.action === 'click') return emit({ event: 'error', reason: 'read-only policy' });
      if (!request || !client?.open || pending) {
        emit({ event: 'error', reason: !request ? 'unsupported command' : pending ? 'awaiting response' : 'not shared' });
        return;
      }
      pending = { seq: ++seq, action: request.action };
      client.send(JSON.stringify({ seq, ...request }));
    },
  };
}

export type FirefoxPairingDisplay = (code: string, cancel: () => void) => () => void;

// Existing embedded hosts own the private stderr stream. Agent-facing launches
// explicitly supply a native display and never fall back to this channel.
const embeddedDisplay: FirefoxPairingDisplay = (code) => {
  process.stderr.write('Enter this one-use code in the AgentSurf Firefox popup within 90 seconds: ' + code + '\n');
  return () => {};
};

export async function openFirefoxTabDisplay(
  display: FirefoxPairingDisplay,
  emit: (event: Message) => void,
  start = startFirefoxTab,
) {
  let dismiss: (() => void) | undefined;
  const session = await start((event) => {
    if (event.event === 'shared' || event.event === 'stopped') {
      dismiss?.();
      dismiss = undefined;
    }
    emit(event);
  });
  try {
    dismiss = display(session.pairing, session.close);
  } catch {
    session.close();
    throw new Error('Unable to display the private Firefox pairing dialog.');
  }
  return { close: session.close, submit: session.submit };
}

export async function firefoxTabCommand(display: FirefoxPairingDisplay = embeddedDisplay) {
  let input: ReturnType<typeof createInterface> | undefined;
  const session = await openFirefoxTabDisplay(display, (event) => {
    process.stdout.write(JSON.stringify(event) + '\n');
    if (event.event === 'stopped') input?.close();
  });
  input = createInterface({ input: process.stdin, terminal: false });
  input.on('line', session.submit);
  input.on('close', session.close);
  process.once('SIGINT', session.close);
  process.once('SIGTERM', session.close);
}
