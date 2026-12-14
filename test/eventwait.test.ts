// Polls that wake on page change (src/eventwait.ts, src/engines/chrome/waiter.ts): the plan, the in-page
// waiter in jsdom, and the runtime's waits against a stub chrome engine. No browser.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { eventWaitOn, pollPlan, waitForChange, FULL_READ_MS } from '../src/eventwait.ts';
import { installWaiter } from '../src/engines/chrome/waiter.ts';
import { installHelpers } from '../src/engines/chrome/inpage.ts';
import { createRuntime } from '../src/runtime.ts';
import { createJar, createWireEngine, encodeForm } from '../src/net/index.ts';
import { createGuard, defaultPolicy } from '../src/guard/index.ts';
import { MemoryStore } from '../src/store/index.ts';
import { readBody, mineEmbedded } from '../src/readers/index.ts';
import { parseHtml } from '../src/parse.ts';
import type { Action, Engine, Loaded, NavRequest, SessionCtx, Tier } from '../src/types.ts';

describe('pollPlan', () => {
  it('never waits longer than the old interval nor past the deadline', () => {
    for (let a = 0; a < 12; a++) {
      for (const left of [-50, 0, 30, 199, 1000]) {
        const p = pollPlan(a, 200, left);
        assert.ok(p.maxMs <= 200 && p.maxMs >= 0 && p.maxMs <= Math.max(0, left), JSON.stringify({ a, left, p }));
        assert.ok(p.minMs <= p.maxMs && p.minMs >= 0);
      }
    }
  });
  it('wakes at once for the first changes, then backs off on a page that keeps changing', () => {
    assert.equal(pollPlan(0, 250, 5000).minMs, 0);
    assert.equal(pollPlan(2, 250, 5000).minMs, 0);
    const later = [3, 4, 5, 6, 20].map((a) => pollPlan(a, 250, 5000).minMs);
    assert.deepEqual(later, [...later].sort((x, y) => x - y), 'monotonic');
    assert.equal(pollPlan(20, 250, 5000).minMs, 200);
    assert.equal(pollPlan(20, 100, 5000).minMs, 80, 'below the interval');
  });
  it('AGENTSURF_TEST_EVENTWAIT=0 turns it off', () => {
    assert.equal(eventWaitOn({}), true);
    assert.equal(eventWaitOn({ AGENTSURF_TEST_EVENTWAIT: '1' }), true);
    assert.equal(eventWaitOn({ AGENTSURF_TEST_EVENTWAIT: '0' }), false);
  });
});

function page(html: string, withHelpers = false) {
  const dom = new JSDOM(html, { url: 'https://app.example/students?q=Ada%20Lovelace' });
  const win = dom.window as any;
  if (withHelpers) installHelpers(win);
  installWaiter(win);
  return { dom, win, doc: win.document as Document, awc: win.__awc };
}
const T = { minMs: 0, maxMs: 250, quietMs: 20, capMs: 60 };

describe('__awc.changed (in-page, jsdom)', () => {
  it('a new document (never read) counts as changed at once', async () => {
    const { awc, dom } = page('<p>x</p>');
    const r = await awc.changed(T);
    assert.equal(r.c, 1);
    assert.ok(r.ms < 150, `${r.ms}`); // at once; loose bound for a loaded machine
    dom.window.close();
  });
  it('nothing changes: resolves at maxMs with c=0', async () => {
    const { awc, dom } = page('<p>x</p>');
    awc.mark();
    const r = await awc.changed({ ...T, maxMs: 80 });
    assert.equal(r.c, 0);
    assert.ok(r.ms >= 75, `${r.ms}`);
    dom.window.close();
  });
  for (const withHelpers of [false, true]) {
    it(`content filled 40 ms after the read wakes it about 20 ms later, not at the timer${withHelpers ? ' (with __awh installed)' : ''}`, async () => {
      const { awc, dom, doc, win } = page('<main id="m"></main>', withHelpers);
      awc.mark();
      win.setTimeout(() => (doc.getElementById('m')!.innerHTML = '<h1>Students</h1>'), 40);
      const r = await awc.changed({ ...T, text: 'Students' });
      assert.equal(r.c, 1);
      assert.ok(r.ms >= 30 && r.ms < 200, `${r.ms}`); // woken by the change, well before the 250 ms timer
      assert.equal(r.h, true);
      dom.window.close();
    });
  }
  it('a change between the read and the wait is not missed', async () => {
    const { awc, dom, doc } = page('<main id="m"></main>');
    awc.mark();
    doc.getElementById('m')!.textContent = 'late';
    await new Promise((r) => setTimeout(r, 30));
    const r = await awc.changed(T);
    assert.equal(r.c, 1);
    assert.ok(r.ms < 40, `${r.ms}`);
    dom.window.close();
  });
  it('a mutation storm wakes within capMs of the first change, and no sooner than minMs', async () => {
    const { awc, dom, doc, win } = page('<p id="t">0</p>');
    awc.mark();
    let i = 0;
    const iv = win.setInterval(() => (doc.getElementById('t')!.textContent = String(++i)), 5);
    try {
      const r = await awc.changed(T);
      assert.equal(r.c, 1);
      assert.ok(r.ms < 140, `debounce is capped: ${r.ms}`);
      const r2 = await awc.changed({ ...T, minMs: 150 });
      assert.equal(r2.c, 1);
      assert.ok(r2.ms >= 145, `back-off: ${r2.ms}`);
    } finally {
      win.clearInterval(iv);
      dom.window.close();
    }
  });
  it('wakes on an input event that changes no attribute (a typed value)', async () => {
    const { awc, dom, doc, win } = page('<input id="i">');
    awc.mark();
    win.setTimeout(() => {
      const el = doc.getElementById('i') as HTMLInputElement;
      el.value = 'x';
      el.dispatchEvent(new win.Event('input', { bubbles: true }));
    }, 30);
    const r = await awc.changed(T);
    assert.equal(r.c, 1);
    assert.ok(r.ms < 120, `${r.ms}`);
    dom.window.close();
  });
  it('marks again when it resolves: the next wait waits for a newer change', async () => {
    const { awc, dom, doc } = page('<p id="t"></p>');
    doc.getElementById('t')!.textContent = 'a';
    assert.equal((await awc.changed(T)).c, 1);
    assert.equal((await awc.changed({ ...T, maxMs: 40 })).c, 0);
    dom.window.close();
  });
});

describe('__awc.hasText: a superset of what a full read can match', () => {
  const { awc, doc, dom } = page(
    '<title>Roster</title><div><p>Ada</p><p>Lovelace</p></div><img alt="School crest"><input placeholder="Search students"><input id="v"><button aria-label="Close dialog">×</button><div id="host"></div><p hidden>Secret note</p>',
  );
  (doc.getElementById('v') as HTMLInputElement).value = 'typed value';
  doc.getElementById('host')!.attachShadow({ mode: 'open' }).innerHTML = '<span>Inside shadow</span>';
  it('finds text across elements, in any case and spacing, in attributes, values, shadow roots, the title and the address', () => {
    for (const s of ['Ada Lovelace', 'ADA  LOVELACE', 'school crest', 'Search students', 'typed value', 'Close dialog', 'Inside shadow', 'Roster', 'Secret note', 'Ada Lovelace', '/students', '']) assert.equal(awc.hasText(s), true, s);
  });
  it('says no only when the text is nowhere', () => {
    for (const s of ['Grace Hopper', 'Saved!']) assert.equal(awc.hasText(s), false, s);
  });
  it('closes', () => dom.window.close());
});

// ── the runtime's waits, against a stub chrome engine ──

const policy = defaultPolicy('local');
const base = { createJar, createGuard: (state: unknown) => createGuard(policy, state), encodeForm, readBody, mineEmbedded };

/**
 * A "chrome" whose page says `text` only from the `readyAt`-th read on. The 'changed' probe answers with what the
 * test scripts: it records every call, so a test can count full reads and waits.
 */
function stubChrome(o: { readyAt: number; hint?: (call: number) => boolean | undefined; changedMs?: number }) {
  const log: string[] = [];
  let reads = 0;
  const html = (ready: boolean) => `<html><head><title>App</title></head><body><main>${ready ? '<h1>Students</h1><p>Welcome back</p>' : '<p>Loading</p>'}</main></body></html>`;
  const loaded = (url: string): Loaded => {
    reads++;
    const doc = parseHtml(html(reads >= o.readyAt));
    return { url, status: 200, method: 'GET', contentType: 'text/html', doc, bytes: 100, ms: 1 };
  };
  let url = '';
  let waits = 0;
  const e: Engine & { log: string[] } = {
    tier: 'chrome' as Tier,
    log,
    async available() {
      return true;
    },
    async open(_ctx: SessionCtx, req: NavRequest) {
      url = req.url;
      log.push('open');
      return loaded(url);
    },
    async snapshot() {
      log.push('read');
      return loaded(url);
    },
    async act(_ctx: SessionCtx, a: Action): Promise<Loaded> {
      if (a.do === 'probe' && a.what === 'changed') {
        const call = waits++;
        log.push('wait');
        await new Promise((r) => setTimeout(r, o.changedMs ?? 5));
        const h = o.hint?.(call);
        return { url, status: 200, method: 'GET', contentType: 'text/html', bytes: 0, ms: 1, value: JSON.stringify({ c: 1, ms: 5, ...(h === undefined ? {} : { h }) }) };
      }
      throw new Error(`unexpected ${a.do}`);
    },
    live: () => true,
    async release() {},
    async close() {},
  };
  return e;
}

describe('expect() waits on page change', () => {
  const run = async (chrome: ReturnType<typeof stubChrome>, prog: string, env?: string) => {
    const was = process.env.AGENTSURF_TEST_EVENTWAIT;
    if (env !== undefined) process.env.AGENTSURF_TEST_EVENTWAIT = env;
    try {
      const rt = createRuntime({ store: new MemoryStore(), engines: { wire: createWireEngine({ polite: false }), chrome }, ...base });
      const t0 = Date.now();
      const r = await rt.run('s', `engine('chrome'); open('http://127.0.0.1:9/'); ${prog}`);
      await rt.close();
      return { r, ms: Date.now() - t0 };
    } finally {
      if (was === undefined) delete process.env.AGENTSURF_TEST_EVENTWAIT;
      else process.env.AGENTSURF_TEST_EVENTWAIT = was;
    }
  };

  it('re-reads as soon as the page changes, not after 250 ms', async () => {
    const chrome = stubChrome({ readyAt: 3 });
    const { r, ms } = await run(chrome, "expect('Welcome back')");
    assert.equal(r.ok, true, r.text);
    assert.deepEqual(chrome.log, ['open', 'wait', 'read', 'wait', 'read']);
    assert.ok(ms < 400, `${ms} ms`);
  });

  it('skips the full read while the text cannot be on the page', async () => {
    // the in-page check says "not there" for the first 3 wakes
    const chrome = stubChrome({ readyAt: 2, hint: (c) => c >= 3 });
    const { r } = await run(chrome, "expect('Welcome back')");
    assert.equal(r.ok, true, r.text);
    assert.deepEqual(chrome.log, ['open', 'wait', 'wait', 'wait', 'wait', 'read']);
  });

  it(`still reads the whole page at least every ${FULL_READ_MS} ms when the in-page check keeps saying no`, async () => {
    const chrome = stubChrome({ readyAt: 2, hint: () => false, changedMs: 100 });
    const { r } = await run(chrome, "expect('Welcome back')");
    assert.equal(r.ok, true, r.text);
    const waits = chrome.log.filter((x) => x === 'wait').length;
    assert.ok(waits >= 8 && waits <= 12, chrome.log.join(','));
    assert.equal(chrome.log.at(-1), 'read');
  });

  it('fails at the deadline after a last full read (the excerpt is fresh)', async () => {
    const chrome = stubChrome({ readyAt: 99, hint: () => false, changedMs: 30 });
    const { r } = await run(chrome, "expect('Nowhere', timeout=300)");
    assert.equal(r.ok, false);
    assert.match(r.text, /'Nowhere' is not on the page/);
    assert.equal(chrome.log.at(-1), 'read');
  });

  it('AGENTSURF_TEST_EVENTWAIT=0: the old 250 ms timer, no in-page waits', async () => {
    const chrome = stubChrome({ readyAt: 2 });
    const { r, ms } = await run(chrome, "expect('Welcome back')", '0');
    assert.equal(r.ok, true, r.text);
    assert.deepEqual(chrome.log, ['open', 'read']);
    assert.ok(ms >= 240, `${ms} ms`);
  });
});

describe('waitForChange off the event path', () => {
  it('a ghost page keeps the timer', async () => {
    const rc = { ctx: {}, rec: { page: { tier: 'ghost' } }, rt: { deps: { engines: {} } } } as any;
    const t0 = Date.now();
    const w = await waitForChange(rc, { intervalMs: 50, attempt: 0, end: Date.now() + 1000 });
    assert.equal(w.why, 'timer');
    assert.ok(Date.now() - t0 >= 45);
  });
  it('a failing in-page wait falls back to the old pace (no busy loop)', async () => {
    const rc = {
      ctx: { id: 's' },
      rec: { page: { tier: 'chrome' } },
      rt: { deps: { engines: { chrome: { act: 1, live: () => true } } } },
      live: async () => {
        throw new Error('page crashed');
      },
    } as any;
    const t0 = Date.now();
    const w = await waitForChange(rc, { intervalMs: 60, attempt: 0, end: Date.now() + 1000 });
    assert.equal(w.changed, true);
    assert.ok(Date.now() - t0 >= 55);
  });
  it('a navigation mid-wait reports a change and drops the stale text check and element search', async () => {
    const rc = {
      ctx: { id: 's' },
      rec: { page: { tier: 'chrome' } },
      rt: { deps: { engines: { chrome: { act: 1, live: () => true } } } },
      live: async () => ({ value: JSON.stringify({ c: 1, ms: 0, why: 'nav', h: false, loc: { matches: [], near: [] } }) }),
    } as any;
    const w = await waitForChange(rc, { intervalMs: 200, attempt: 0, end: Date.now() + 1000, text: 'x' });
    assert.deepEqual(w, { changed: true, why: 'nav' });
  });
});
