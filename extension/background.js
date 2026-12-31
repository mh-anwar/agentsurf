// agentsurf browser extension: relays DevTools commands from the local agentsurf bridge to tabs.
//
// It connects OUT to ws://127.0.0.1:<port>/extension (nothing listens in the browser). The bridge
// may open tabs (kept in an "agentsurf" tab group), drive them through chrome.debugger, and close
// them. It can touch one of your own tabs only after you press "Share this tab" in the popup.
//
// Pairing: the bridge and this extension share a code (`agentsurf bridge` shows it; it is pasted
// into the popup once). Each end proves it holds the code without sending it (src/bridge/hub.ts):
// nothing is sent to a program on the port that cannot prove it, and the bridge sends nothing
// to a connection that cannot.

const DEFAULT_PORT = 4466;
const DEFAULT_CODE = '';
const VERSION = chrome.runtime.getManifest().version;

let ws;
/** the bridge on the other end of ws proved it holds the pairing code */
let authed = false;
/** why the last connection was not paired ('' = no problem) */
let pairError = '';
let retry;
/** tabId -> { owned } : tabs the agent is driving */
const tabs = new Map();
/** tabIds the user offered from the popup, not yet taken */
const offered = new Set();
let groupId;
/** what the agent asked the person to do, while it waits ('' = nothing) */
let waiting = '';

const settings = () => chrome.storage.local.get({ port: DEFAULT_PORT, enabled: true, code: DEFAULT_CODE });
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
async function proof(code, who, a, b) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(normCode(code)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`agentsurf-${who}\n${a}\n${b}`)));
}

// ───────────────────────────── site permissions ─────────────────────────────
// Which sites an agent may use in this browser is the person's call, made here and not by the agent's
// host. mode 'all': any site except blocked ones. mode 'ask': only sites on the allowed list; a new one
// waits in the popup for "Allow once", "Always allow" or "Block".
// A missing preference includes upgrades where the person never chose a mode.
// Only an explicit choice may expand access beyond the allowed sites.
const siteMode = (mode) => mode === 'all' ? 'all' : 'ask';
async function perms() {
  const p = await chrome.storage.local.get({ mode: 'ask', allowed: [], blocked: [] });
  return { ...p, mode: siteMode(p.mode) };
}
/** hosts allowed until the browser restarts ("Allow once") */
const once = new Set();
/** hosts an agent asked for and the person has not answered yet */
const asking = new Set();
/** tabId -> the URL the tab is on (kept current by tabs.onUpdated) */
const tabUrl = new Map();

const hostOf = (url) => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.hostname.toLowerCase() : '';
  } catch {
    return '';
  }
};
const covers = (list, host) => list.some((h) => host === h || host.endsWith('.' + h));

/** '' when the agent may use this host; otherwise the reason it may not (shown to the agent). */
async function refusal(host) {
  if (!host) return '';
  const p = await perms();
  if (covers(p.blocked, host)) return `the user has blocked ${host} for agents in their browser`;
  if (p.mode !== 'ask' || covers(p.allowed, host) || once.has(host)) return '';
  if (!asking.has(host)) {
    asking.add(host);
    badge();
    try {
      chrome.notifications.create('agentsurf-site-' + host, { type: 'basic', iconUrl: 'icon128.png', title: 'agentsurf: allow this site?', message: `An agent wants to use ${host}. Open the agentsurf button to allow or block it.`, priority: 2 });
    } catch {}
  }
  return `the user has not allowed ${host} for agents yet: they were asked in the agentsurf extension (toolbar button). Try again once they have answered, or work on another site`;
}

function send(obj) {
  if (ws && ws.readyState === 1 && authed) ws.send(JSON.stringify(obj));
}

const connected = () => !!ws && ws.readyState === 1 && authed;

function badge() {
  const on = connected();
  const n = tabs.size;
  const attention = waiting || asking.size;
  chrome.action.setBadgeText({ text: on ? (waiting ? '!' : asking.size ? '?' : n ? String(n) : '') : '' });
  chrome.action.setBadgeBackgroundColor({ color: attention ? '#dc2626' : '#2563eb' });
  chrome.action.setTitle({ title: on && waiting ? `agentsurf is waiting for you: ${waiting}` : on ? (n ? `agentsurf: an agent is using ${n} tab${n > 1 ? 's' : ''}` : 'agentsurf: connected') : pairError ? 'agentsurf: ' + pairError : 'agentsurf: not connected' });
}

async function connect() {
  if (ws && ws.readyState <= 1) return;
  const { port, enabled, code } = await settings();
  if (!enabled || !normCode(code)) return badge();
  const mine = hex(crypto.getRandomValues(new Uint8Array(16)));
  let sock;
  try {
    sock = new WebSocket(`ws://127.0.0.1:${port}/extension?n=${mine}`);
  } catch {
    return;
  }
  ws = sock;
  authed = false;
  let said = false;
  sock.onmessage = async (e) => {
    if (ws !== sock) return;
    if (authed) return void onMessage(e.data);
    // the first message is the bridge's proof that it holds the pairing code; nothing is sent before it checks out
    let msg;
    try {
      msg = JSON.parse(e.data);
    } catch {}
    if (msg && msg.event === 'refused') {
      pairError = 'agentsurf did not accept the pairing code: paste the one `agentsurf bridge` shows';
      return sock.close();
    }
    if (said || !msg || msg.event !== 'auth' || typeof msg.nonce !== 'string' || msg.proof !== (await proof(code, 'hub', mine, msg.nonce))) {
      pairError = `the program on port ${port} is not your agentsurf (it does not know the pairing code)`;
      return sock.close();
    }
    said = true;
    const m = /Chrom(?:e|ium)\/([\d.]+)/.exec(navigator.userAgent);
    sock.send(JSON.stringify({ event: 'hello', version: VERSION, userAgent: navigator.userAgent, product: 'Chrome/' + (m ? m[1] : '0.0.0.0'), proof: await proof(code, 'ext', msg.nonce, mine) }));
    authed = true;
    pairError = '';
    sendOffered();
    badge();
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    authed = false;
    ws = undefined;
    void releaseAll();
    badge();
    clearTimeout(retry);
    retry = setTimeout(connect, 2000);
  };
  sock.onerror = () => {};
}

async function releaseAll() {
  for (const [tabId, t] of [...tabs]) {
    tabs.delete(tabId);
    await chrome.debugger.detach({ tabId }).catch(() => {});
    if (t.owned) await chrome.tabs.remove(tabId).catch(() => {});
  }
}

// A shared tab may have navigated since it was offered. Check both the visible
// site and any pending navigation before disclosing its title or attaching.
const tabRefusal = async (tab) => (await refusal(hostOf(tab.url))) || refusal(hostOf(tab.pendingUrl));

async function offeredTabs() {
  const list = [];
  for (const tabId of [...offered]) {
    const t = await chrome.tabs.get(tabId).catch(() => undefined);
    if (!t || await tabRefusal(t)) offered.delete(tabId);
    else if (offered.has(tabId)) list.push({ tabId, url: t.url || '', title: t.title || '' });
  }
  return list;
}

async function sendOffered() {
  send({ event: 'offered', tabs: await offeredTabs() });
}

async function intoGroup(tabId) {
  try {
    if (groupId !== undefined) {
      const g = await chrome.tabGroups.get(groupId).catch(() => undefined);
      if (!g) groupId = undefined;
    }
    groupId = await chrome.tabs.group(groupId === undefined ? { tabIds: [tabId] } : { tabIds: [tabId], groupId });
    await chrome.tabGroups.update(groupId, { title: 'agentsurf', color: 'blue' });
  } catch {}
}

async function targetOf(tabId) {
  const r = await chrome.debugger.sendCommand({ tabId }, 'Target.getTargetInfo');
  return r.targetInfo.targetId;
}

/** set-up and bookkeeping commands that touch nothing of the site's */
const PASSIVE = /^(Runtime\.runIfWaitingForDebugger|Target\.|Page\.enable|Network\.enable|Fetch\.(enable|continueRequest|failRequest)|Log\.enable|Emulation\.|Page\.(setInterceptFileChooserDialog|addScriptToEvaluateOnNewDocument|createIsolatedWorld|stopLoading|getNavigationHistory))/;

const handlers = {
  ping: async () => ({}),
  async createTab({ url, background }) {
    const why = await refusal(hostOf(url));
    if (why) throw new Error(why);
    const tab = await chrome.tabs.create({ url: url || 'about:blank', active: background === false });
    try {
      await chrome.debugger.attach({ tabId: tab.id }, '1.3');
    } catch (e) {
      await chrome.tabs.remove(tab.id).catch(() => {});
      throw e;
    }
    tabs.set(tab.id, { owned: true });
    tabUrl.set(tab.id, tab.pendingUrl || tab.url || url || '');
    void intoGroup(tab.id);
    badge();
    return { tabId: tab.id, targetId: await targetOf(tab.id) };
  },
  async attachTab({ tabId }) {
    if (!offered.has(tabId)) throw new Error('that tab was not shared with agentsurf');
    const initial = await chrome.tabs.get(tabId);
    const why = await tabRefusal(initial);
    if (why) throw new Error(why);
    if (!offered.has(tabId)) throw new Error('that tab was not shared with agentsurf');
    await chrome.debugger.attach({ tabId }, '1.3');
    try {
      const t = await chrome.tabs.get(tabId);
      const denied = await tabRefusal(t);
      if (denied) throw new Error(denied);
      if (!offered.has(tabId)) throw new Error('that tab was not shared with agentsurf');
      tabUrl.set(tabId, t.url || '');
    } catch (e) {
      await chrome.debugger.detach({ tabId }).catch(() => {});
      throw e;
    }
    offered.delete(tabId);
    tabs.set(tabId, { owned: false });
    badge();
    return { targetId: await targetOf(tabId) };
  },
  async closeTab({ tabId }) {
    tabs.delete(tabId);
    await chrome.debugger.detach({ tabId }).catch(() => {});
    await chrome.tabs.remove(tabId).catch(() => {});
    badge();
    return {};
  },
  async detachTab({ tabId }) {
    tabs.delete(tabId);
    await chrome.debugger.detach({ tabId }).catch(() => {});
    badge();
    return {};
  },
  // the agent is stuck on something only a person can do (a sign-in, a captcha): bring the tab to the front and say so
  async handoff({ tabId, message }) {
    if (!tabs.has(tabId)) throw new Error('Session with given id not found');
    const tab = await chrome.tabs.update(tabId, { active: true });
    if (tab && tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true, drawAttention: true }).catch(() => {});
    waiting = String(message || 'The agent needs you in this tab').slice(0, 200);
    badge();
    try {
      chrome.notifications.create('agentsurf-handoff', { type: 'basic', iconUrl: 'icon128.png', title: 'agentsurf needs you', message: waiting, priority: 2 });
    } catch {}
    return {};
  },
  async handoffDone() {
    waiting = '';
    badge();
    return {};
  },
  async listTabs() {
    return { tabs: await offeredTabs() };
  },
  async cdp({ tabId, sessionId, method, params }) {
    if (!tabs.has(tabId)) throw new Error('Session with given id not found');
    // going to a site, and doing anything on a page of a site, both need the person's permission for that site
    const why = await refusal(method === 'Page.navigate' ? hostOf(params && params.url) : hostOf(tabUrl.get(tabId) || ''));
    if (why && !PASSIVE.test(method)) throw new Error(why);
    return (await chrome.debugger.sendCommand(sessionId ? { tabId, sessionId } : { tabId }, method, params || {})) || {};
  },
};

async function onMessage(data) {
  let msg;
  try {
    msg = JSON.parse(data);
  } catch {
    return;
  }
  const h = handlers[msg.method];
  if (!h) return send({ id: msg.id, error: { message: `unknown method ${msg.method}` } });
  try {
    send({ id: msg.id, result: await h(msg.params || {}) });
  } catch (e) {
    let m = e && e.message ? e.message : String(e);
    // chrome.debugger wraps protocol errors as a JSON string
    try {
      const j = JSON.parse(m);
      if (j && j.message) m = j.message;
    } catch {}
    send({ id: msg.id, error: { message: m } });
  }
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (source.tabId === undefined || !tabs.has(source.tabId)) return;
  send({ event: 'cdp', tabId: source.tabId, sessionId: source.sessionId, method, params });
});

chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId === undefined || !tabs.delete(source.tabId)) return;
  send({ event: 'detached', tabId: source.tabId, reason });
  badge();
});

// A website can open a window of its own. Adopt it only if that site is allowed too.
chrome.tabs.onCreated.addListener(async (tab) => {
  if (tab.openerTabId === undefined || !tabs.has(tab.openerTabId) || tab.id === undefined) return;
  try {
    if (await tabRefusal(tab) || !tabs.has(tab.openerTabId)) return;
    await chrome.debugger.attach({ tabId: tab.id }, '1.3');
    const current = await chrome.tabs.get(tab.id).catch(() => undefined);
    if (!current || await tabRefusal(current) || !tabs.has(tab.openerTabId)) {
      await chrome.debugger.detach({ tabId: tab.id }).catch(() => {});
      return;
    }
    tabs.set(tab.id, { owned: true });
    tabUrl.set(tab.id, current.pendingUrl || current.url || '');
    send({ event: 'popup', tabId: tab.id, openerTabId: tab.openerTabId, targetId: await targetOf(tab.id), url: tabUrl.get(tab.id) });
  } catch {}
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabUrl.delete(tabId);
  if (offered.delete(tabId)) void sendOffered();
});

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (tabs.has(tabId) && (change.url || tab.url)) tabUrl.set(tabId, change.url || tab.url);
});

// the popup talks to the worker
chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
  (async () => {
    if (msg.type === 'status') {
      const s = await settings();
      const agentTabs = [];
      for (const [tabId, t] of tabs) {
        const tab = await chrome.tabs.get(tabId).catch(() => undefined);
        agentTabs.push({ tabId, owned: t.owned, title: tab ? tab.title || tab.url || '' : '' });
      }
      const p = await perms();
      return { connected: connected(), paired: !!normCode(s.code), pairError, port: s.port, enabled: s.enabled, tabs: agentTabs, offered: [...offered], waiting, mode: p.mode, allowed: p.allowed, blocked: p.blocked, asking: [...asking] };
    }
    if (msg.type === 'site') {
      // the person's answer for one site: 'once' | 'always' | 'block' | 'forget'
      const p = await perms();
      const host = String(msg.host || '').toLowerCase();
      const without = (list) => list.filter((h) => h !== host);
      asking.delete(host);
      once.delete(host);
      let allowed = without(p.allowed);
      let blocked = without(p.blocked);
      if (msg.answer === 'once') once.add(host);
      if (msg.answer === 'always') allowed = [...allowed, host];
      if (msg.answer === 'block') blocked = [...blocked, host];
      await chrome.storage.local.set({ allowed, blocked });
      badge();
      return {};
    }
    if (msg.type === 'mode') {
      const mode = siteMode(msg.mode);
      await chrome.storage.local.set({ mode });
      if (mode === 'all') asking.clear();
      badge();
      return {};
    }
    if (msg.type === 'share') {
      if (msg.on) offered.add(msg.tabId);
      else offered.delete(msg.tabId);
      await sendOffered();
      return {};
    }
    if (msg.type === 'stop') {
      // the user's override: take every tab away from the agent and stay disconnected until switched on again
      await chrome.storage.local.set({ enabled: false });
      offered.clear();
      await releaseAll();
      if (ws) ws.close();
      badge();
      return {};
    }
    if (msg.type === 'settings') {
      const next = { port: Number(msg.port) || DEFAULT_PORT, enabled: !!msg.enabled };
      if (typeof msg.code === 'string' && normCode(msg.code)) {
        next.code = msg.code.trim();
        pairError = '';
      }
      await chrome.storage.local.set(next);
      if (ws) ws.close();
      else void connect();
      return {};
    }
    return {};
  })().then(respond, () => respond({}));
  return true;
});

chrome.alarms.create('agentsurf-connect', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => void connect());
chrome.runtime.onStartup.addListener(() => void connect());
chrome.runtime.onInstalled.addListener(() => void connect());
void connect();
badge();
