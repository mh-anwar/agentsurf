// This popup owns the connection. Closing it destroys both the WebSocket and the
// top-frame port; nothing can grant itself the next document or reconnect.
'use strict';
const byId = (id) => document.getElementById(id);
const statusText = (text) => { byId('status').textContent = text; };
const hex = (bytes) => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
let tab, socket, port, expiry, pending, preview;
let phase = 'idle';
let lastSeq = 0;
const approvedTargets = new Set();

function stop(message = 'Sharing stopped. Reopen the popup to pair again.') {
  if (phase === 'ended') return;
  phase = 'ended';
  clearTimeout(expiry);
  socket?.close();
  port?.disconnect();
  pending = preview = null;
  approvedTargets.clear();
  byId('preview').textContent = byId('code').value = '';
  byId('request').hidden = byId('pair').hidden = byId('stop').hidden = true;
  statusText(message);
}

function reply(result) {
  if (phase !== 'sharing' || !pending || socket.readyState !== WebSocket.OPEN) return stop();
  approvedTargets.clear();
  for (const item of result.items ?? []) if (item.id) approvedTargets.add(item.id);
  socket.send(JSON.stringify({ seq: pending.seq, ...result }));
  pending = preview = null;
  byId('request').hidden = true;
  byId('preview').textContent = '';
  statusText('Sharing this page. Scroll is enabled. You approve text and clicks.');
}

function request(msg) {
  if (pending || msg.seq !== ++lastSeq) return stop();
  pending = msg;
  if (msg.action === 'read') port.postMessage({ action: 'read' });
  else if (msg.action === 'scroll' && ['up', 'down'].includes(msg.direction))
    port.postMessage({ action: 'scroll', direction: msg.direction });
  else if (msg.action === 'click' && Number.isSafeInteger(msg.id)) {
    if (!approvedTargets.has(msg.id)) return reply({ ok: false });
    port.postMessage({ action: 'inspect', id: msg.id });
  }
  else stop();
}

function fromDocument(msg) {
  if (phase !== 'sharing' || !pending) return stop();
  if (!msg.ok) return reply({ ok: false });
  if (pending.action === 'scroll' || pending.confirmed) return reply({ ok: true });
  const reading = pending.action === 'read';
  preview = msg;
  byId('preview').textContent = reading
    ? msg.items.map(item => (item.id ? '[' + item.id + '] ' : '') + item.text).join('\n') || 'No eligible text in view.'
    : msg.kind + ' · ' + msg.text;
  statusText(reading ? 'Review the text below. Decline if it includes private data.' :
    'Click this control? The site decides what a click does. Only approve actions you intend.');
  byId('approve').textContent = reading ? 'Send this text' : 'Click once';
  byId('request').hidden = false;
}

byId('decline').onclick = () => { if (preview) reply({ ok: false }); };
byId('approve').onclick = () => {
  if (!preview || !pending || phase !== 'sharing') return;
  if (pending.action === 'read') return reply({ ok: true, items: preview.items });
  pending.confirmed = true;
  preview = null;
  byId('request').hidden = true;
  port.postMessage({ action: 'click', id: pending.id });
};

browser.runtime.onConnect.addListener((candidate) => {
  const sender = candidate.sender;
  if (phase !== 'injecting' || candidate.name !== 'agentsurf-document-v1' ||
      sender?.id !== browser.runtime.id || sender?.tab?.id !== tab.id ||
      sender.frameId !== 0 || sender.url !== tab.url) return candidate.disconnect();
  port = candidate;
  port.onDisconnect.addListener(() => stop());
  port.onMessage.addListener(fromDocument);
  phase = 'sharing';
  clearTimeout(expiry);
  expiry = setTimeout(stop, 5 * 60_000);
  statusText('Sharing this page. Scroll is enabled. You approve text and clicks.');
  socket.send(JSON.stringify({ event: 'share', proof: popupProof, origin: new URL(tab.url).origin }));
  popupProof = undefined;
});

let popupProof;
async function connect(portNumber, code) {
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(code), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  if (phase !== 'pairing') return;
  socket = new WebSocket('ws://127.0.0.1:' + portNumber + '/firefox-tab/' + nonce);
  socket.onclose = () => stop();
  socket.onerror = () => stop('Connection failed. Reopen the popup and check the pairing code.');
  socket.onmessage = async (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (phase === 'sharing') {
        if (msg.event === 'shared') return;
        return request(msg);
      }
      if (phase !== 'pairing' || msg.event !== 'pair' || !/^[a-f\d]{32}$/.test(msg.challenge)) return stop();
      phase = 'verifying';
      const proof = async (side) => hex(await crypto.subtle.sign('HMAC', key,
        encoder.encode(['agentsurf-firefox-v1', side, nonce, msg.challenge].join('\n'))));
      if (msg.proof !== await proof('host')) return stop('Pairing failed. No page was shared.');
      popupProof = await proof('popup');
      const [current] = await browser.tabs.query({ active: true, currentWindow: true });
      if (phase !== 'verifying' || current?.id !== tab.id || current.url !== tab.url) return stop();
      phase = 'injecting';
      await browser.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, files: ['document.js'] });
    } catch {
      stop('Unable to share this page. Firefox restricts access to some sites.');
    }
  };
}

byId('pair').onsubmit = (event) => {
  event.preventDefault();
  if (phase !== 'idle' || !tab) return;
  const match = /^(\d{1,5}):([a-f\d]{32})$/.exec(byId('code').value.trim());
  if (!match || Number(match[1]) > 65535 || Number(match[1]) < 1) return statusText('Check the one-use code and try again.');
  byId('code').value = '';
  byId('pair').hidden = true;
  byId('stop').hidden = false;
  phase = 'pairing';
  statusText('Pairing with local AgentSurf…');
  expiry = setTimeout(() => stop('Pairing timed out. No page was shared.'), 8000);
  void connect(match[1], match[2]).catch(() => stop());
};
byId('stop').onclick = () => stop();
window.addEventListener('pagehide', () => stop());
browser.tabs.onActivated.addListener(({ tabId }) => { if (tab && tabId !== tab.id) stop(); });
browser.tabs.onUpdated.addListener((id, change) => {
  if (id === tab?.id && (change.status === 'loading' || change.url)) stop();
});
browser.tabs.onRemoved.addListener((id) => { if (id === tab?.id) stop(); });
browser.tabs.query({ active: true, currentWindow: true }).then(([selected]) => {
  if (!selected || selected.incognito || !/^https?:\/\//i.test(selected.url)) return stop('Open a regular web page to share it.');
  if (phase !== 'idle') return;
  const url = new URL(selected.url);
  if (url.username || url.password) return stop('Pages with sign-in details in their address cannot be shared.');
  tab = selected;
  byId('origin').textContent = url.origin;
  statusText('Share this site address with local AgentSurf and allow scrolling. You review text before sending and approve each click.');
  byId('pair').hidden = false;
}).catch(() => stop('Firefox could not share this tab.'));
