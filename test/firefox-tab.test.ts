// Synthetic trusted extension and document worlds. No profiles or external requests.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { runInContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import { WebSocket } from 'undici';
import { startFirefoxTab } from '../src/bridge/firefox-tab.ts';

const file = (name: string) => readFileSync(new URL('../firefox/' + name, import.meta.url), 'utf8');
const extension = 'moz-extension://abcf0000-ff01-4352-9242-b11a0cab2314';
const page = 'https://example.test/guide?private=remove';
const tab = { id: 42, url: page };
const html = `<style>* { opacity: 1; visibility: visible }</style>
  <h1>Weekend guide</h1>
  <a href="/parks">Parks</a>
  <button type="button">More dates</button>
  <p hidden>Hidden note</p>
  <form><p>Private form</p><input type="password" value="hidden"><button type="button">Submit</button></form>
  <p>Verification code 123456</p><p>token: simulated</p>
  <p contenteditable>Private editor</p>
  <a href="https://elsewhere.test/">Other site</a>
  <a href="javascript:void(0)">Script</a>
  <a href="/window" target="_blank">Open tab</a>
  <a href="/out" download>Download</a>
  <iframe></iframe>`;

function signal<T>() {
  const fns: Array<(msg: T) => void> = [];
  return { addListener(fn: (msg: T) => void) { fns.push(fn); }, fire(msg: T) { for (const fn of fns) fn(msg); } };
}

async function until(fn: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (fn()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('missing expected event from synthetic Firefox tab');
}

async function fixture(t: TestContext, options: { env?: NodeJS.ProcessEnv; badCode?: boolean; origin?: string } = {}) {
  const events: Record<string, unknown>[] = [];
  const session = await startFirefoxTab(event => events.push(event), options.env ?? {});
  const opts = { runScripts: 'outside-only' as const, pretendToBeVisual: true };
  const doc = new JSDOM(html, { ...opts, url: page });
  const popup = new JSDOM(file('popup.html'), { ...opts, url: extension + '/popup.html' });
  t.after(() => { session.close(); popup.window.close(); doc.window.close(); });
  const byId = (id: string) => popup.window.document.getElementById(id)!;
  const query = (selector: string) => doc.window.document.querySelector<HTMLElement>(selector)!;
  const clicks: string[] = [];
  const scrolls: number[] = [];
  const injections: unknown[] = [];
  query('button').addEventListener('click', () => clicks.push('clicked'));
  const elements = Array.from(doc.window.document.querySelectorAll('*'));
  for (const [index, el] of elements.entries()) {
    Object.defineProperty(el, 'innerText', { get: () => el.textContent });
    el.getBoundingClientRect = () => new doc.window.DOMRect(5, index * 20, 100, 18);
  }
  doc.window.document.elementFromPoint = (_x, y) => elements[Math.floor(y / 20)] ?? null;
  doc.window.scrollBy = (({ top }: ScrollToOptions) => scrolls.push(top!)) as typeof doc.window.scrollBy;

  const incoming = signal<unknown>();
  const outgoing = signal<unknown>();
  const disconnected = signal<void>();
  const connected = signal<unknown>();
  const activated = signal<{ tabId: number }>();
  const updated = signal<number>();
  const popupPort = {
    name: 'agentsurf-document-v1', sender: { frameId: 0, tab, url: page, id: 'fixture' },
    onMessage: incoming, postMessage: outgoing.fire, onDisconnect: disconnected, disconnect: disconnected.fire,
  };
  const browser = {
    runtime: {
      id: 'fixture', onConnect: connected, connect() {
        queueMicrotask(() => connected.fire(popupPort));
        return { onMessage: outgoing, postMessage: incoming.fire, onDisconnect: disconnected, disconnect: disconnected.fire };
      },
    },
    tabs: { query: async () => [tab], onActivated: activated, onUpdated: updated, onRemoved: signal<number>() },
    scripting: { executeScript(spec: unknown) { injections.push(JSON.parse(JSON.stringify(spec))); runInContext(file('document.js'), doc.getInternalVMContext()); } },
  };
  Object.defineProperty(popup.window.crypto, 'subtle', { value: crypto.subtle });
  Object.assign(popup.window, { browser, TextEncoder, WebSocket: class extends WebSocket {
    constructor(url: string) { super(url, { headers: { origin: options.origin ?? extension } }); }
  } });
  Object.assign(doc.window, { browser });
  runInContext(file('popup.js'), popup.getInternalVMContext());
  await until(() => !byId('pair').hidden);
  assert.deepEqual(injections, []);
  session.submit('{"action":"read"}');
  assert.equal(events.pop()?.reason, 'not shared');
  const code = session.pairing;
  (byId('code') as HTMLInputElement).value = options.badCode ? code.slice(0, -1) + (code.endsWith('a') ? 'b' : 'a') : code;
  byId('share').click();
  await until(() => events.length > 0 || !!byId('stop').hidden);
  return { session, events, byId, clicks, scrolls, injections, query, doc, popup, activated };
}

test('Firefox asks only for temporary tab access and scripting', () => {
  const manifest = JSON.parse(file('manifest.json'));
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting']);
  for (const key of ['background', 'host_permissions', 'content_scripts', 'externally_connectable']) assert.equal(key in manifest, false);
});

test('the popup sends only approved visible labels and requires fresh approval to click', async t => {
  const { session, byId, events, injections, clicks, scrolls } = await fixture(t);
  assert.deepEqual(events.slice(), [{ event: 'shared' }]);
  assert.deepEqual(injections, [{ target: { tabId: 42, frameIds: [0] }, files: ['document.js'] }]);
  session.submit('{"action":"eval","text":"not a command"}');
  assert.equal(events.pop()?.reason, 'unsupported command');
  session.submit('{"action":"read"}');
  await until(() => !byId('request').hidden);
  assert.equal(events.length, 1);
  assert.equal(byId('preview').textContent, 'Weekend guide\n[1] Parks\n[2] More dates');
  byId('approve').click();
  await until(() => events.length === 2);
  assert.deepEqual(events[1], { event: 'result', ok: true, items: [
    { kind: 'text', text: 'Weekend guide' },
    { kind: 'link', id: 1, text: 'Parks' },
    { kind: 'button', id: 2, text: 'More dates' },
  ] });
  session.submit('{"action":"click","id":2}');
  await until(() => !byId('request').hidden);
  assert.equal(clicks.length, 0);
  byId('approve').click();
  await until(() => events.length === 3);
  assert.deepEqual(clicks, ['clicked']);
  session.submit('{"action":"click","id":2}');
  await until(() => events.length === 4);
  assert.equal(events[3]?.ok, false);
  session.submit('{"action":"scroll","direction":"down"}');
  await until(() => events.length === 5);
  assert.equal(scrolls.length, 1);
  byId('stop').click();
  await until(() => events.at(-1)?.event === 'stopped');
  session.submit('{"action":"scroll","direction":"up"}');
  assert.equal(scrolls.length, 1);
});

test('decline and late target changes cannot authorize a click', async t => {
  const { session, events, byId, query, clicks, activated } = await fixture(t);
  session.submit('{"action":"read"}');
  await until(() => !byId('request').hidden);
  byId('decline').click();
  await until(() => events.length === 2);
  assert.deepEqual(events[1], { event: 'result', ok: false, reason: 'declined or unavailable' });
  session.submit('{"action":"click","id":2}');
  await until(() => events.length === 3);
  assert.equal(events[2]?.ok, false);
  session.submit('{"action":"read"}');
  await until(() => !byId('request').hidden);
  byId('approve').click();
  await until(() => events.length === 4);
  session.submit('{"action":"click","id":4}');
  await until(() => !byId('request').hidden);
  query('button').textContent = 'Changed';
  byId('approve').click();
  await until(() => events.length === 5);
  assert.equal(events[4]?.ok, false);
  assert.deepEqual(clicks, []);
  activated.fire({ tabId: 88 });
  await until(() => events.at(-1)?.event === 'stopped');
});

test('a pending preview is revoked when the document leaves', async t => {
  const { session, events, byId, doc } = await fixture(t);
  session.submit('{"action":"read"}');
  await until(() => !byId('request').hidden);
  doc.window.dispatchEvent(new doc.window.Event('pagehide'));
  byId('approve').click();
  await until(() => events.at(-1)?.event === 'stopped');
  assert.deepEqual(events, [{ event: 'shared' }, { event: 'stopped' }]);
});

test('a second connection cannot replace a paired popup and closing the popup cancels pending approval', async t => {
  const { session, events, byId, popup } = await fixture(t);
  const addr = session.pairing.split(':')[0];
  const second = new WebSocket('ws://127.0.0.1:' + addr + '/firefox-tab/' + '1'.repeat(32),
    { headers: { origin: extension } });
  let opened = false;
  second.onopen = () => { opened = true; };
  await until(() => second.readyState === WebSocket.CLOSED);
  assert.equal(opened, false);
  session.submit('{"action":"read"}');
  await until(() => !byId('request').hidden);
  popup.window.dispatchEvent(new popup.window.Event('pagehide'));
  byId('approve').click();
  await until(() => events.at(-1)?.event === 'stopped');
  assert.deepEqual(events, [{ event: 'shared' }, { event: 'stopped' }]);
});

test('wrong code or a web-page origin cannot gain access', async t => {
  for (const opts of [{ badCode: true }, { origin: 'https://example.test' }]) {
    const { events, injections } = await fixture(t, opts);
    assert.deepEqual(injections, []);
    assert.deepEqual(events, []);
  }
});

test('local browser policy applies before any agent action', async t => {
  const blocked = await fixture(t, { env: { AGENTSURF_DENY: 'example.test' } });
  assert.deepEqual(blocked.events, []);
  const safe = await fixture(t, { env: { AGENTSURF_READ_ONLY: '1' } });
  safe.session.submit('{"action":"click","id":1}');
  assert.equal(safe.events.at(-1)?.reason, 'read-only policy');
  for (const env of [{ AGENTSURF_NO_BROWSER: '1' }, { AGENTSURF_MODE: 'hosted' }]) {
    await assert.rejects(startFirefoxTab(() => {}, env), /requires local mode/);
  }
});

test('the CLI never prints its ephemeral pairing code to protocol stdout', () => {
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  const result = spawnSync(process.execPath, [cli, 'firefox-tab'], {
    input: '{"action":"stop"}\n', encoding: 'utf8', env: { AGENTSURF_USAGE_TEST: '1' },
  });
  assert.equal(result.status, 0);
  assert.equal(/\d{1,5}:[a-f0-9]{32}/.test(result.stderr), true);
  assert.equal(result.stdout.trim(), '{"event":"stopped"}');
});
