// Runs only in the active top document. No page messages, remote code, HTML,
// field values, frame traversal, page storage, CSS selectors or URLs on the wire.
(() => {
  'use strict';
  if (window !== window.top || document.visibilityState !== 'visible' ||
      !/^https?:$/.test(location.protocol) || document.designMode === 'on') return;
  const initial = location.href;
  const port = browser.runtime.connect({ name: 'agentsurf-document-v1' });
  const abort = new AbortController();
  const targets = new Map();
  let nextId = 0;
  const current = () => location.href === initial && document.visibilityState === 'visible' &&
    document.designMode !== 'on' && !abort.signal.aborted;
  const interval = setInterval(() => { if (!current()) end(); }, 250);
  function end() {
    if (abort.signal.aborted) return;
    abort.abort();
    clearInterval(interval);
    targets.clear();
    port.disconnect();
  }
  for (const name of ['pagehide', 'hashchange', 'popstate', 'visibilitychange'])
    window.addEventListener(name, end, { capture: true, signal: abort.signal });
  port.onDisconnect.addListener(end);

  const sensitive = /\b(?:password|passphrase|passcode|secret|bearer|token|api[ _-]?key|private key|recovery|one.time|otp|verification code|authenticator|cvv|security code|pin)\b|\d{4,}|[\w=-]{24,}|@|[\u202a-\u202e\u2066-\u2069]/iu;
  function inspect(el) {
    if (!el.isConnected || el.childElementCount || el.isContentEditable || el.closest(
      'form,input,textarea,select,dialog,[contenteditable],[hidden],[aria-hidden="true"],[inert],[disabled],[aria-disabled="true"],[role="textbox"],[autocomplete],pre,code'
    )) return;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.top < 0 || r.left < 0 ||
        r.bottom > innerHeight || r.right > innerWidth ||
        document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) !== el) return;
    for (let node = el; node; node = node.parentElement) {
      const css = getComputedStyle(node);
      if (css.visibility !== 'visible' || css.display === 'none' || Number(css.opacity) < 0.8) return;
    }
    const text = el.innerText?.replace(/\s+/gu, ' ').trim();
    if (!text || text.length > 160 || sensitive.test(text)) return;
    if (el.localName === 'a') {
      const url = new URL(el.href);
      if (url.origin !== location.origin || !/^https?:$/.test(url.protocol) || url.username || url.password ||
          el.hasAttribute('download') || el.hasAttribute('ping') || document.querySelector('base[target]') ||
          (el.target && el.target !== '_self')) return;
      return { kind: 'link', text, href: url.href };
    }
    if (el.localName === 'button') {
      if (el.type !== 'button' || el.form) return;
      return { kind: 'button', text };
    }
    return { kind: 'text', text };
  }

  function read() {
    targets.clear();
    const items = [];
    for (const el of document.querySelectorAll('h1,h2,h3,p,a[href],button[type="button"]')) {
      const item = inspect(el);
      if (!item) continue;
      const { text, kind } = item;
      if (kind === 'text') items.push({ kind, text });
      else {
        const id = ++nextId;
        targets.set(id, { el, ...item });
        items.push({ kind, id, text });
      }
      if (items.length >= 24) break;
    }
    return { ok: true, items };
  }

  function act(msg) {
    if (msg.action === 'read') return read();
    if (msg.action === 'scroll' && ['up', 'down'].includes(msg.direction)) {
      targets.clear();
      window.scrollBy({ top: (msg.direction === 'up' ? -1 : 1) * innerHeight * 0.75, behavior: 'instant' });
      return { ok: true };
    }
    const prior = targets.get(msg.id);
    const live = prior && inspect(prior.el);
    if (!live || live.text !== prior.text || live.kind !== prior.kind || live.href !== prior.href) return { ok: false };
    if (msg.action === 'inspect') return { ok: true, kind: live.kind, text: live.text };
    if (msg.action !== 'click') return { ok: false };
    targets.clear();
    prior.el.click();
    return { ok: true };
  }

  port.onMessage.addListener((msg) => {
    try {
      if (!current()) return end();
      const result = act(msg);
      if (!current()) return end();
      port.postMessage(result);
    } catch { end(); }
  });
})();
