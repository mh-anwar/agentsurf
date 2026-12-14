// Firefox/WebKit engine (src/engines/playwright) against a scripted fake of Playwright: lifecycle and
// policy races that a real browser only shows by luck, and parity with the chrome engine's actions.
// Needs no browser.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createPlaywrightEngine, type PlaywrightEngine } from '../src/engines/playwright/index.ts';
import { PwDriver } from '../src/engines/playwright/driver.ts';
import { AwError, type Action } from '../src/types.ts';
import { makeCtx } from './chrome.helpers.ts';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let pageIds = 0;

class FakeReq {
  u: string;
  page: FakePage;
  from: FakeReq | null;
  nav: boolean;
  constructor(u: string, page: FakePage, from: FakeReq | null = null, nav = true) {
    this.u = u;
    this.page = page;
    this.from = from;
    this.nav = nav;
  }
  url() {
    return this.u;
  }
  resourceType() {
    return this.nav ? 'document' : 'script';
  }
  redirectedFrom() {
    return this.from;
  }
  isNavigationRequest() {
    return this.nav;
  }
  frame() {
    return this.page.frame;
  }
  method() {
    return 'GET';
  }
  failure() {
    return null;
  }
}

class FakeRes {
  req: FakeReq;
  st: number;
  h: Record<string, string>;
  constructor(req: FakeReq, st: number, h: Record<string, string>) {
    this.req = req;
    this.st = st;
    this.h = h;
  }
  request() {
    return this.req;
  }
  status() {
    return this.st;
  }
  headers() {
    return this.h;
  }
  async body() {
    return Buffer.from('');
  }
}

type Goto = (p: FakePage, url: string) => Promise<unknown>;

class FakePage extends EventEmitter {
  id = ++pageIds;
  current = 'about:blank';
  frame = { url: () => this.current };
  gotos: string[] = [];
  calls: unknown[][] = [];
  fieldVal = '';
  prep: Record<string, unknown> = { kind: 'type', type: 'text', secret: false, empty: true, max: 0, multiline: false, combo: false };
  onGoto: Goto | undefined;
  onForward: Goto | undefined;
  mouse = {
    click: async (x: number, y: number, o?: unknown) => void this.calls.push(['click', x, y, o]),
    move: async (x: number, y: number) => void this.calls.push(['move', x, y]),
  };
  keyboard = {
    insertText: async (t: string) => {
      this.calls.push(['insertText', t]);
      this.fieldVal = t;
    },
    type: async (t: string) => {
      this.calls.push(['type', t]);
      this.fieldVal = t;
    },
    press: async (k: string) => void this.calls.push(['press', k]),
  };
  mainFrame() {
    return this.frame;
  }
  url() {
    return this.current;
  }
  /** a whole document load: request, response, commit, load */
  commit(url: string, o: { status?: number; mime?: string; from?: FakeReq } = {}): FakeReq {
    const req = new FakeReq(url, this, o.from ?? null);
    this.emit('request', req);
    this.emit('response', new FakeRes(req, o.status ?? 200, { 'content-type': o.mime ?? 'text/html' }));
    this.current = url;
    this.emit('framenavigated', this.frame);
    this.emit('domcontentloaded');
    this.emit('load');
    this.emit('requestfinished', req);
    return req;
  }
  async goto(url: string) {
    this.gotos.push(url);
    if (this.onGoto) return this.onGoto(this, url);
    this.commit(url);
    return {};
  }
  async goForward() {
    this.calls.push(['goForward']);
    return this.onForward ? this.onForward(this, '') : null;
  }
  async goBack() {
    return null;
  }
  async evaluate(expr: string) {
    if (expr.includes('__awh.quiet(')) return true;
    if (expr.includes('__awx(')) return { root: { t: 'body', c: [] }, meta: { title: 'fake' }, nodes: 1, truncated: false, url: this.current };
    if (expr.includes('document.documentURI')) return this.current;
    if (expr.includes('__awh.aim(')) return { ok: true, x: 10, y: 20, tag: 'button' };
    if (expr.includes('__awh.prepFill(')) return this.prep;
    if (expr.includes('__awh.fieldValue(')) return { value: this.fieldVal };
    return null;
  }
  async evaluateHandle(expr: string) {
    return this.evaluate(expr);
  }
  async screenshot() {
    return Buffer.from('');
  }
  async close() {}
}

class FakeContext extends EventEmitter {
  pages: FakePage[] = [];
  closed = false;
  delay: number;
  constructor(delay: number) {
    super();
    this.delay = delay;
  }
  async route() {}
  async addInitScript() {
    return { dispose: async () => {} };
  }
  async newPage() {
    if (this.delay) await sleep(this.delay);
    const p = new FakePage();
    this.pages.push(p);
    return p;
  }
  async close() {
    this.closed = true;
  }
  async cookies() {
    return [];
  }
  async addCookies() {}
  async clearCookies() {}
}

class FakeBrowser extends EventEmitter {
  contexts: FakeContext[] = [];
  closed = false;
  delay = 0;
  isConnected() {
    return !this.closed;
  }
  version() {
    return 'fake 1';
  }
  async newContext() {
    const c = new FakeContext(this.delay);
    this.contexts.push(c);
    return c;
  }
  async close() {
    this.closed = true;
    this.emit('disconnected');
  }
}

function fakeEngine(o: { delay?: number; prewarm?: boolean; maxContexts?: number } = {}): { engine: PlaywrightEngine; browser: FakeBrowser; pages: () => FakePage[] } {
  const browser = new FakeBrowser();
  browser.delay = o.delay ?? 0;
  const pw = { firefox: { executablePath: () => process.execPath, launch: async () => browser } };
  const engine = createPlaywrightEngine({ browser: 'firefox', loader: async () => pw, netQuietMs: 0, domQuietMs: 0, prewarm: o.prewarm, maxContexts: o.maxContexts, blockHosts: false });
  return { engine, browser, pages: () => browser.contexts.flatMap((c) => c.pages) };
}

const driverOpts = { viewport: { width: 800, height: 600 }, images: false, isTracker: () => false, probe: false, netQuietMs: 0, domQuietMs: 0, settleCapMs: 1000 };

// ── 1 ─────────────────────────────────────────────────────────────────────────

describe('playwright engine: the prewarmed spare page', () => {
  it('goes to one session only when two sessions start at once', async () => {
    const { engine, pages } = fakeEngine({ delay: 30 });
    try {
      await engine.open(makeCtx('s1'), { url: 'https://one.test/' });
      await Promise.all([engine.open(makeCtx('s2'), { url: 'https://two.test/' }), engine.open(makeCtx('s3'), { url: 'https://three.test/' })]);
      const two = pages().filter((p) => p.gotos.includes('https://two.test/'));
      const three = pages().filter((p) => p.gotos.includes('https://three.test/'));
      assert.equal(two.length, 1);
      assert.equal(three.length, 1);
      assert.notEqual(two[0], three[0], 'two sessions were given the same page (and context)');
      assert.equal(engine.stats().contexts, 3);
    } finally {
      await engine.close();
    }
  });
});

describe('playwright engine: maxContexts', () => {
  it('holds when two sessions start at the same moment and an idle context could make room', async () => {
    const { engine } = fakeEngine({ delay: 30, prewarm: false, maxContexts: 2 });
    try {
      await engine.open(makeCtx('old'), { url: 'https://old.test/' });
      await Promise.all([engine.open(makeCtx('n1'), { url: 'https://n1.test/' }), engine.open(makeCtx('n2'), { url: 'https://n2.test/' })]);
      assert.equal(engine.stats().contexts, 2, 'the idle context was kept and a third one made');
      assert.equal(engine.stats().evictions, 1);
    } finally {
      await engine.close();
    }
  });
});

// ── 2 ─────────────────────────────────────────────────────────────────────────

describe('playwright engine: redirect hops the browser follows before the guard answers', () => {
  const hopTo = (target: string) => async (p: FakePage, url: string) => {
    const first = new FakeReq(url, p);
    p.emit('request', first);
    p.emit('response', new FakeRes(first, 302, { location: target }));
    p.emit('requestfinished', first);
    p.commit(target, { from: first });
    return {};
  };

  it('a refusal that arrives after the page settled still refuses the call, and the page is not reused', async () => {
    const { engine, pages } = fakeEngine({ prewarm: false });
    try {
      const ctx = makeCtx('hop');
      const ask = ctx.guard.checkUrl.bind(ctx.guard);
      ctx.guard.checkUrl = async (url, why) => {
        if (why === 'redirect') {
          await sleep(150); // a DNS answer that takes a moment
          return { ok: false, reason: 'that address is on a private network' };
        }
        return ask(url, why);
      };
      await engine.open(ctx, { url: 'https://first.test/' });
      pages()[0].onGoto = hopTo('http://10.0.0.1/secret');
      await assert.rejects(engine.open(ctx, { url: 'https://redirector.test/' }), (e: unknown) => e instanceof AwError && e.code === 'policy' && /private network/.test(e.message));
      assert.equal(engine.live(ctx.id), false, 'a page that followed a refused redirect is retired');
    } finally {
      await engine.close();
    }
  });

  it('an allowed hop is waited for and the page is returned', async () => {
    const { engine, pages } = fakeEngine({ prewarm: false });
    try {
      const ctx = makeCtx('hop-ok');
      const ask = ctx.guard.checkUrl.bind(ctx.guard);
      ctx.guard.checkUrl = async (url, why) => {
        if (why === 'redirect') await sleep(50);
        return ask(url, why);
      };
      await engine.open(ctx, { url: 'https://first.test/' });
      pages()[0].onGoto = hopTo('https://landing.test/');
      const r = await engine.open(ctx, { url: 'https://redirector.test/' });
      assert.equal(r.url, 'https://landing.test/');
      assert.ok(ctx.guard.seen.some((s) => s.why === 'redirect' && s.url === 'https://landing.test/'));
      assert.equal(engine.live(ctx.id), true);
    } finally {
      await engine.close();
    }
  });
});

// ── 3 ─────────────────────────────────────────────────────────────────────────

describe('playwright driver: a navigation answered without a document', () => {
  const driver = () => {
    const page = new FakePage();
    const d = new PwDriver('firefox', new FakeContext(0), page, driverOpts);
    d.begin(makeCtx('nc'));
    return { page, d };
  };

  it('a 204 (the policy answer among them) is not taken for the next document', () => {
    const { page, d } = driver();
    page.commit('https://app.test/');
    assert.equal(d.doc.status, 200);
    const req = new FakeReq('https://app.test/refused', page);
    page.emit('request', req);
    page.emit('response', new FakeRes(req, 204, {}));
    page.emit('requestfailed', req);
    // the app then changes its address with history.pushState: same document
    page.current = 'https://app.test/#/inbox';
    page.emit('framenavigated', page.frame);
    assert.equal(d.doc.status, 200);
    assert.equal(d.doc.mime, 'text/html');
    assert.equal(d.url, 'https://app.test/#/inbox');
  });

  it('a response that never committed (a download) is not taken for the next document', () => {
    const { page, d } = driver();
    page.commit('https://app.test/');
    const dl = new FakeReq('https://app.test/report.zip', page);
    page.emit('request', dl);
    page.emit('response', new FakeRes(dl, 200, { 'content-type': 'application/zip' }));
    page.emit('requestfailed', dl); // the browser turned it into a download: the document stays
    page.current = 'https://app.test/#saved';
    page.emit('framenavigated', page.frame);
    assert.equal(d.doc.mime, 'text/html');
    assert.equal(d.doc.status, 200);
  });

  it('goto onto a 204 from a blank tab still returns without an error', async () => {
    const { page, d } = driver();
    page.onGoto = async (p, url) => {
      const req = new FakeReq(url, p);
      p.emit('request', req);
      p.emit('response', new FakeRes(req, 204, {}));
      throw new Error('page.goto: NS_BINDING_ABORTED');
    };
    await d.navigate('https://empty.test/', undefined, Date.now() + 2000);
    assert.equal(d.url, 'about:blank');
  });
});

// ── 4 ─────────────────────────────────────────────────────────────────────────

describe('playwright engine: click count and button', () => {
  const clicks = async (action: Action) => {
    const { engine, pages } = fakeEngine({ prewarm: false });
    try {
      const ctx = makeCtx('clicks');
      await engine.open(ctx, { url: 'https://app.test/' });
      await engine.act(ctx, action);
      return pages()[0].calls.filter((c) => c[0] === 'click');
    } finally {
      await engine.close();
    }
  };

  it('a right click presses the right button', async () => {
    const [c] = await clicks({ do: 'click', n: 7, button: 'right' });
    assert.deepEqual(c, ['click', 10, 20, { button: 'right', clickCount: 1 }]);
  });

  it('a double click clicks twice', async () => {
    const [c] = await clicks({ do: 'click', n: 7, count: 2 });
    assert.deepEqual(c, ['click', 10, 20, { button: 'left', clickCount: 2 }]);
  });
});

// ── 5 ─────────────────────────────────────────────────────────────────────────

describe('playwright engine: fill key by key', () => {
  const fill = async (action: Action, prep: Record<string, unknown> = {}) => {
    const { engine, pages } = fakeEngine({ prewarm: false });
    try {
      const ctx = makeCtx('fill');
      await engine.open(ctx, { url: 'https://app.test/' });
      const p = pages()[0];
      Object.assign(p.prep, prep);
      await engine.act(ctx, action);
      return p.calls.filter((c) => c[0] === 'type' || c[0] === 'insertText');
    } finally {
      await engine.close();
    }
  };

  it('keys=1 sends one key event per character', async () => {
    assert.deepEqual(await fill({ do: 'fill', n: 3, value: 'Ber', keys: true }), [['type', 'Ber']]);
  });

  it('an autocomplete box is typed into key by key, other fields get the text at once', async () => {
    assert.deepEqual(await fill({ do: 'fill', n: 3, value: 'Ber' }, { combo: true }), [['type', 'Ber']]);
    assert.deepEqual(await fill({ do: 'fill', n: 3, value: 'Ber' }), [['insertText', 'Ber']]);
    assert.deepEqual(await fill({ do: 'fill', n: 3, value: 'hunter2' }, { combo: true, secret: true }), [['insertText', 'hunter2']]);
  });
});

// ── 6 ─────────────────────────────────────────────────────────────────────────

describe('playwright engine: forward', () => {
  it('follows back() to the later page', async () => {
    const { engine, pages } = fakeEngine({ prewarm: false });
    try {
      const ctx = makeCtx('fwd');
      await engine.open(ctx, { url: 'https://app.test/' });
      pages()[0].onForward = async (p) => {
        p.commit('https://app.test/later');
        return {};
      };
      const r = await engine.act(ctx, { do: 'forward' });
      assert.equal(r.url, 'https://app.test/later');
    } finally {
      await engine.close();
    }
  });

  it('with no later page is AwError(bad_request) that says so', async () => {
    const { engine } = fakeEngine({ prewarm: false });
    try {
      const ctx = makeCtx('fwd-none');
      await engine.open(ctx, { url: 'https://app.test/' });
      await assert.rejects(engine.act(ctx, { do: 'forward' }), (e: unknown) => e instanceof AwError && e.code === 'bad_request' && /no later page/.test(e.message));
    } finally {
      await engine.close();
    }
  });
});
