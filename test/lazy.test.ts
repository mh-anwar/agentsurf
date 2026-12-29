// Lazy actions in test runs (docs/research/LAZY-ACTIONS.md), without a browser: a fake chrome engine records what the
// runtime asks of it, so the protocol (when an action may return at once, when a step catches up) is checked exactly.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRuntime, lazyKind, type RuntimeImpl } from '../src/runtime.ts';
import { createJar, createWireEngine, encodeForm } from '../src/net/index.ts';
import { createGuard, defaultPolicy } from '../src/guard/index.ts';
import { MemoryStore } from '../src/store/index.ts';
import { parseHtml } from '../src/parse.ts';
import { parseProgram } from '../src/dsl.ts';
import { lazyNext } from '../src/test/runner.ts';
import { actionFrom } from '../src/test/evidence.ts';
import type { Action, ActOptions, Engine, Loaded, SessionCtx, SnapshotOptions } from '../src/types.ts';
import type { LNode } from '../src/tree.ts';
import { PageDriver } from '../src/engines/chrome/page.ts';
import { register as registerLoc } from '../src/checks/expectloc.ts';

/** A page that lives in memory. `effects[label]` runs when the button or field with that text is used. */
class FakeChrome implements Engine {
  readonly tier = 'chrome' as const;
  html = '';
  url = 'http://app.test/';
  log: string[] = [];
  /** what the activity probe answers */
  quiet = true;
  labels = new Map<number, string>();
  /** run on the next 'changed' probe (the page changed while a step waited) and on the next settled read */
  onChanged?: (f: FakeChrome) => void;
  onCatchup?: (f: FakeChrome) => void;
  effects: Record<string, (f: FakeChrome) => void> = {};

  async available() {
    return true;
  }
  live() {
    return true;
  }
  async release() {}
  async close() {}

  private loaded(): Loaded {
    const doc = parseHtml(this.html);
    let n = 1000;
    this.labels.clear();
    const text = (x: LNode): string => (x.t === '#text' ? x.x ?? '' : (x.c ?? []).map(text).join(''));
    const walk = (x: LNode) => {
      if (x.t !== '#text') {
        x.n = ++n;
        this.labels.set(x.n, (x.a?.['aria-label'] ?? '') || text(x).trim() || x.a?.placeholder || '');
      }
      for (const c of x.c ?? []) walk(c);
    };
    walk(doc.root);
    return { url: this.url, status: 200, method: 'GET', contentType: 'text/html', doc, bytes: 1, ms: 1 };
  }

  async open(_ctx: SessionCtx, req: { url: string }): Promise<Loaded> {
    this.log.push('open');
    this.url = req.url;
    return this.loaded();
  }

  async act(ctx: SessionCtx, a: Action, o?: ActOptions): Promise<Loaded> {
    this.steps.push(`${a.do === 'probe' ? `probe:${a.what}` : a.do} ${ctx.step ?? ''}`);
    if (a.do === 'probe') {
      this.log.push(`probe:${a.what}`);
      if (a.what === 'activity') return { url: this.url, status: 200, method: 'GET', contentType: 'text/html', bytes: 0, ms: 0, value: JSON.stringify({ quiet: this.quiet }) };
      if (a.what === 'witness') {
        const t = String(a.args?.text ?? '').toLowerCase();
        const body = this.html.replace(/<[^>]+>/g, ' ').toLowerCase();
        return { url: this.url, status: 200, method: 'GET', contentType: 'text/html', bytes: 0, ms: 0, value: JSON.stringify({ url: this.url, title: '', hit: !t || body.includes(t) }) };
      }
      if (a.what === 'locate') {
        // role=status elements only: <p role="status">text</p>, by name (exact, as the in-page locator would match here)
        const name = a.args?.name === undefined ? undefined : String(a.args.name);
        const matches = [...this.html.matchAll(/<p role="status">([^<]*)<\/p>/g)].filter((m) => name === undefined || m[1] === name).map((m, i) => ({ n: 900 + i, role: 'status', name: m[1], text: m[1], visible: true, disabled: false, focused: false, tag: 'p', attrs: {} }));
        return { url: this.url, status: 200, method: 'GET', contentType: 'text/html', bytes: 0, ms: 0, value: JSON.stringify({ matches, near: [] }) };
      }
      if (a.what === 'changed') {
        const f = this.onChanged;
        this.onChanged = undefined;
        f?.(this);
        if (!f) await new Promise((r) => setTimeout(r, 20));
        return { url: this.url, status: 200, method: 'GET', contentType: 'text/html', bytes: 0, ms: 0, value: JSON.stringify({ c: f ? 1 : 0, why: f ? 'dom' : 'time' }) };
      }
      throw new Error('unexpected probe ' + a.what);
    }
    this.log.push(`${a.do}${o?.lazy ? ':lazy' : ''}`);
    const label = 'n' in a ? this.labels.get(a.n as number) : undefined;
    if (label && this.effects[label]) this.effects[label](this);
    if (o?.lazy) return { url: this.url, status: 200, method: 'GET', contentType: 'text/html', bytes: 0, ms: 1, lazy: true };
    return this.loaded();
  }

  /** ctx.step of each call: what the page's console errors and failed requests would be stamped with */
  steps: string[] = [];

  async snapshot(ctx: SessionCtx, o?: SnapshotOptions): Promise<Loaded> {
    this.log.push(o?.settle === false ? 'read:now' : o?.since !== undefined ? 'read:catchup' : 'read');
    this.steps.push(`${this.log[this.log.length - 1]} ${ctx.step ?? ''}`);
    if (o?.since !== undefined && this.onCatchup) {
      const f = this.onCatchup;
      this.onCatchup = undefined;
      f(this);
    }
    return this.loaded();
  }
}

function setup(html: string): { rt: RuntimeImpl; chrome: FakeChrome; run: (src: string, lazy?: boolean, label?: string) => Promise<{ ok: boolean; text: string }> } {
  const chrome = new FakeChrome();
  chrome.html = html;
  const policy = defaultPolicy('local');
  const rt = createRuntime({
    store: new MemoryStore(),
    engines: { wire: createWireEngine({ polite: false }), chrome },
    createJar,
    createGuard: (state) => createGuard(policy, state),
    encodeForm,
    options: { defaultEngine: 'chrome' },
  });
  const sid = 'lazy-' + Math.random().toString(36).slice(2);
  return { rt, chrome, run: (src, lazy, label?: string) => rt.run(sid, src, { lazy, label }) };
}

const PAGE = `<html><head><title>App</title></head><body><main><h1>Home</h1>
<label>Email <input name="email"></label><label>Name <input name="name"></label>
<button onclick="x()">Save</button><a href="#" onclick="y()">Next</a></main></body></html>`;

test('a lazy click returns without reading the page, and the run shows no view', async () => {
  const { chrome, run } = setup(PAGE);
  await run("open('http://app.test/')");
  chrome.log = [];
  const r = await run("click('Save')", true);
  assert.equal(r.ok, true);
  assert.deepEqual(chrome.log, ['click:lazy']);
  assert.doesNotMatch(r.text, /Home/, 'no view rendered while the page is unread');
});

test('closing a session drops only its pending page snapshots, even before catch-up', async t => {
  const { rt } = setup(PAGE);
  t.after(() => rt.close());
  for (const id of ['member', 'member2']) {
    assert.equal((await rt.run(id, "open('http://app.test/')")).ok, true);
    assert.equal((await rt.run(id, "click('Save')", { lazy: true })).ok, true);
  }
  assert.deepEqual([...rt.prePages.keys()], ['member', 'member2']);
  await rt.letGo('member');
  assert.deepEqual([...rt.prePages.keys()], ['member2']);
  await rt.close();
  assert.equal(rt.prePages.size, 0);
});

test('without lazy= the same click settles and reads as before', async () => {
  const { chrome, run } = setup(PAGE);
  await run("open('http://app.test/')");
  chrome.log = [];
  const r = await run("click('Save')");
  assert.equal(r.ok, true);
  assert.deepEqual(chrome.log, ['click']);
});

test('a text expect that became true after the action passes on a read that does not settle', async () => {
  const { chrome, run } = setup(PAGE);
  chrome.effects.Save = (f) => void setTimeout(() => (f.html = f.html.replace('<h1>Home</h1>', '<h1>Home</h1><p>Saved.</p>')), 120);
  await run("open('http://app.test/')");
  await run("click('Save')", true);
  chrome.log = [];
  const r = await run("expect('Saved.')", true);
  assert.equal(r.ok, true, r.text);
  assert.ok(chrome.log.includes('read:now'));
  assert.ok(!chrome.log.includes('read:catchup'), chrome.log.join(' '));
  assert.ok(chrome.log.filter((x) => x === 'probe:witness').length >= 2, 'it looked cheaply until the text was there');
  // the next action catches up (a click may have set off a request or a navigation)
  chrome.log = [];
  await run("click('Next')", true);
  assert.deepEqual(chrome.log, ['read:catchup', 'click:lazy']);
});

test('an expect that already held before the action settles first, as before', async () => {
  const { chrome, run } = setup(PAGE);
  await run("open('http://app.test/')");
  await run("click('Save')", true);
  chrome.log = [];
  const r = await run("expect('Home')", true);
  assert.equal(r.ok, true);
  assert.deepEqual(chrome.log, ['read:catchup']);
});

test('absence and count checks settle first', async () => {
  const { chrome, run } = setup(PAGE);
  await run("open('http://app.test/')");
  await run("click('Save')", true);
  chrome.log = [];
  assert.equal((await run("expect(not='Error')", true)).ok, true);
  assert.deepEqual(chrome.log, ['read:catchup']);
});

test('after a field edit that set nothing off, the next action uses the page as read', async () => {
  const { chrome, run } = setup(PAGE);
  await run("open('http://app.test/')");
  await run("fill('Email', 'a@b.co')", true);
  chrome.log = [];
  await run("fill('Name', 'Ada')", true);
  assert.deepEqual(chrome.log, ['probe:activity', 'fill:lazy']);
  // something happened since (a request, a navigation, the DOM changed): catch up first
  chrome.quiet = false;
  chrome.log = [];
  await run("click('Save')", true);
  assert.deepEqual(chrome.log, ['probe:activity', 'read:catchup', 'click:lazy']);
});

test('a heavy lazy action is always caught up with before the next action', async () => {
  const { chrome, run } = setup(PAGE);
  await run("open('http://app.test/')");
  await run("click('Save')", true);
  chrome.log = [];
  await run("fill('Name', 'Ada')", true);
  assert.deepEqual(chrome.log, ['read:catchup', 'fill:lazy']);
});

test('a run without lazy= ends caught up, and other steps catch up before they run', async () => {
  const { chrome, run } = setup(PAGE);
  await run("open('http://app.test/')");
  await run("click('Save')", true);
  chrome.log = [];
  const r = await run("expect('Saved.', timeout=0.3)");
  assert.equal(r.ok, false);
  await run("click('Save')", true);
  chrome.log = [];
  assert.equal((await run('view()')).ok, true);
  assert.deepEqual(chrome.log, ['read:catchup']);
  // a lazy-flagged positive expect that passes may stay pending; the same expect without the flag catches up at the end
  chrome.effects.Next = (f) => void setTimeout(() => (f.html = f.html.replace('<h1>Home</h1>', '<h1>Home</h1><p>Done</p>')), 60);
  await run("click('Next')", true);
  chrome.log = [];
  assert.equal((await run("expect('Done')")).ok, true);
  assert.equal(chrome.log[chrome.log.length - 1], 'read:catchup');
});

test('lazyKind: positive text and locator expects may run pending; absence, counts and page checks may not', () => {
  const k = (src: string) => lazyKind(parseProgram(src)[0], {});
  assert.equal(k("expect('Saved')"), 'text');
  assert.equal(k("expect(url='/home')"), 'text');
  assert.equal(k("expect('Today', role='heading', level=1)"), 'text');
  assert.equal(k("expect(role='dialog', hidden=1)"), 'loc');
  assert.equal(k("expect(focused='What went wrong')"), 'loc');
  assert.equal(k("expect(not='Error')"), undefined);
  assert.equal(k("expect('Item', n=3)"), undefined);
  assert.equal(k("expect(role='region', name='QR', n=0)"), undefined);
  assert.equal(k("expect(requests=0, console=0, all=1)"), undefined);
  assert.equal(k("expect(overflow=0)"), undefined);
  assert.equal(k("expect(role='button', name='Save', url='/x')"), undefined);
  assert.equal(k("click('Save')"), undefined);
});

test('lazyNext: only plain runtime steps that catch up themselves may follow a lazy action', () => {
  for (const ok of ["expect('Saved')", "click('Next')", "fill('Code', '${mail.code}')", "select('Grade', '3')", "check('Kiosk')", "press('Enter')", "expect(role='row', name='Ada')"]) assert.equal(lazyNext(ok), true, ok);
  for (const no of [undefined, "exec('node x.mjs', as='otp')", "request('/api', status=200)", "mail(to='a@b.co')", "as('parent')", "expect(download='x.csv')", "expect(same='menu', of='nav a')", "snapshot('home')", "screenshot('home')", "open('/x')", 'reload()', "js('1')", "upload('Photo', 'a.png')", "wait('x')", 'view()'])
    assert.equal(lazyNext(no), false, String(no));
});

test('PageDriver.quietSince compares the page\'s mutation count with the one read at the mark, not clocks', async () => {
  // a driver with no browser: only the fields quietSince reads, and run() answering the page's __awq.n
  let count = 7;
  const d = Object.assign(Object.create(PageDriver.prototype) as PageDriver, {
    counters: { trackers: 0, blocked: 0, requests: 0 },
    navSeq: 0, docSeq: 0, navAsked: 0, withinSeq: 0, loading: false,
    popupUrl: '', policy: undefined, download: undefined, crashed: '',
    run: async () => count,
  });
  const m = d.mark();
  await d.markDom(m);
  assert.equal(m.dom, 7);
  assert.deepEqual(await d.quietSince(m), { quiet: true });
  // the action changed the DOM at once (well within any clock tolerance): not quiet
  count = 8;
  assert.deepEqual(await d.quietSince(m), { quiet: false, why: 'dom' });
  // no count at the mark (helpers not in yet): never quiet
  count = -1;
  const m2 = d.mark();
  await d.markDom(m2);
  assert.deepEqual(await d.quietSince(m2), { quiet: false, why: 'dom' });
});

test('a locator expect after a lazy action catches up before accepting a pass, even one after a failed look', async () => {
  const { rt, chrome, run } = setup(PAGE);
  registerLoc(rt);
  // an optimistic "Saved" shows while the step waits; the server's answer (the settled read) rolls it back
  chrome.effects.Save = (f) => {
    f.onChanged = (g) => void (g.html = g.html.replace('<h1>Home</h1>', '<h1>Home</h1><p role="status">Saved</p>'));
    f.onCatchup = (g) => void (g.html = g.html.replace('<p role="status">Saved</p>', '<p role="status">Could not save</p>'));
  };
  await run("open('http://app.test/')");
  await run("click('Save')", true);
  chrome.log = [];
  const r = await run("expect(role='status', name='Saved', timeout=0.4)", true);
  assert.equal(r.ok, false, 'the rolled-back optimistic update must not pass');
  assert.ok(chrome.log.includes('read:catchup'), chrome.log.join(' '));
  assert.ok(chrome.log.indexOf('probe:changed') < chrome.log.indexOf('read:catchup'), chrome.log.join(' '));
});

test('a locator expect after a lazy action passes once caught up when the effect stays', async () => {
  const { rt, chrome, run } = setup(PAGE);
  registerLoc(rt);
  chrome.effects.Save = (f) => void (f.onChanged = (g) => void (g.html = g.html.replace('<h1>Home</h1>', '<h1>Home</h1><p role="status">Saved</p>')));
  await run("open('http://app.test/')");
  await run("click('Save')", true);
  chrome.log = [];
  const r = await run("expect(role='status', name='Saved')", true);
  assert.equal(r.ok, true, r.text);
  assert.ok(chrome.log.includes('read:catchup'), chrome.log.join(' '));
});

test('while a lazy action is pending, what the page logs is stamped with that action\'s step, until the next one acts', async () => {
  const { chrome, run } = setup(PAGE);
  await run("open('http://app.test/')", false, 'line 1');
  await run("click('Save')", true, 'line 2');
  chrome.steps = [];
  // an expect that catches up: the settled read is still the click's
  await run("expect('Home')", true, 'line 3');
  assert.deepEqual(chrome.steps, ["read:catchup line 2: click('Save')"]);
  // the next action: catching up is the pending click's, its own dispatch is its own
  await run("click('Next')", true, 'line 4');
  chrome.steps = [];
  await run("click('Save')", true, 'line 5');
  assert.deepEqual(chrome.steps, ["read:catchup line 4: click('Next')", "click line 5: click('Save')"]);
});

test('actionFrom: a pending lazy action stays the action a failure is measured from', () => {
  const lazy = { src: "click('Save')", at: 100 };
  assert.deepEqual(actionFrom("click('Next')", lazy, 200), lazy);
  assert.deepEqual(actionFrom("click('Next')", undefined, 200), { src: "click('Next')", at: 200 });
});

test('a poll inside a step (a control still disabled) reads through reread: it catches up with the pending action', async () => {
  const { rt, chrome } = setup(`<html><head><title>App</title><script>1</script></head><body><main><h1>Home</h1>
<label>Email <input name="email"></label><button disabled>Go</button></main></body></html>`);
  const sid = 'lazy-poll';
  await rt.run(sid, "open('http://app.test/')");
  await rt.run(sid, "fill('Email', 'a@b.co')", { lazy: true });
  // the page's script enables Go a moment after the field is filled
  chrome.onChanged = (g) => void (g.html = g.html.replace('<button disabled>Go</button>', '<button>Go</button>'));
  chrome.log = [];
  const r = await rt.run(sid, "click('Go')", { lazy: true });
  assert.equal(r.ok, true, r.text);
  // nothing happened since the fill (quiet), so the click may use the page as read; the poll's read then settles
  // from the fill (catch-up), not with a plain read that would leave the fill pending in the session record
  assert.ok(chrome.log.includes('read:catchup'), chrome.log.join(' '));
  assert.ok(!chrome.log.includes('read'), chrome.log.join(' '));
});
