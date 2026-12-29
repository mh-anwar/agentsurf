// One browser, many sessions. Each session gets its own BrowserContext (cookies, storage and
// cache are isolated) with exactly one page in it. Contexts are disposable: the session's cookie
// jar and localStorage snapshot live outside the browser, so evicting a context loses only the JS
// heap. The pool decides who stays alive (LRU + idle TTL), relaunches a browser that died, and
// folds popups back into the page that opened them.
//
// `pagePerConnection` is for CDP servers that hold ONE browser context per connection (Lightpanda: "Cannot have more
// than one browser context at a time"; a second createTarget on the same connection silently shares its cookies).
// There every page gets a connection of its own (a Browser of its own from launch(), all of them talking to one
// server process): its context is disposed by closing that connection, and the server dying closes all of them, which
// marks every page dead so the next call relaunches. The context, session and target ids the server hands out are the
// same on every connection, so contexts, sessions and pages being opened are keyed by connection too: what happens on
// one connection (a page closed, the connection closed) is only the business of the session that lives on it.

import { AwError } from '../../types.ts';
import type { CdpSession } from './cdp.ts';
import { launch, type Browser, type LaunchOptions } from './launch.ts';
import { span } from '../../trace.ts';

export interface PoolOptions extends LaunchOptions {
  /** live contexts kept at most (default 24) */
  maxContexts?: number;
  /** a context untouched for this long is disposed (default 10 minutes) */
  idleMs?: number;
  /** the browser itself is shut down after this long with no contexts (default 5 minutes; 0 = never) */
  browserIdleMs?: number;
  /** one connection (launch()) per page instead of one browser for all pages (see above) */
  pagePerConnection?: boolean;
}

export interface Slot<T> {
  /** agent session id */
  id: string;
  browser: Browser;
  contextId: string;
  targetId: string;
  session: CdpSession;
  createdAt: number;
  lastUsed: number;
  busy: boolean;
  /** why this slot can no longer be used ('' while it can) */
  dead: string;
  /**
   * Set by the engine once a call has done something that must not be repeated (a click, a POST).
   * Until then a call that fails because the browser vanished is retried on a fresh browser.
   */
  committed: boolean;
  /** a tab the user already had open: on release it is detached from, never closed */
  adopted?: boolean;
  /** which server variant the page lives in (LaunchOptions.variant; '' = the default) */
  variant: string;
  data: T;
}

export interface PoolHooks<T> {
  /** The page exists but has not run anything yet. Enable domains and install scripts here. */
  create(slot: Slot<T>): Promise<T>;
  /** Synchronous cleanup of engine data (temp files, timers). The context is disposed by the pool. */
  dispose?(slot: Slot<T>, reason: string): void;
  /** The page opened a new window; it has already been closed. */
  popup?(slot: Slot<T>): void;
  /**
   * A shared or service worker started in the slot's context, attached and paused before its script runs. Put the
   * session's checks on it and resume it; a rejection stops the worker (it is closed, never resumed). Only for a
   * browser whose contexts are ours (not the user's own profile, not one connection per page).
   */
  worker?(slot: Slot<T>, session: CdpSession, info: { targetId: string; type: string; url: string }): Promise<void>;
  /** a worker handed to worker() is gone */
  workerGone?(slot: Slot<T>, sessionId: string): void;
}

const noop = () => {};
const BURST_MS = 5000;

interface Spare<T> {
  ready: Promise<Slot<T> | undefined>;
  slot?: Slot<T>;
  variant: string;
  keepMs?: number;
  startedBrowser: boolean;
}

export class Pool<T> {
  readonly maxContexts: number;
  readonly idleMs: number;
  readonly browserIdleMs: number;

  private opts: PoolOptions;
  private hooks: PoolHooks<T>;
  private browser: Browser | undefined;
  private starting: Promise<Browser> | undefined;
  private slots = new Map<string, Slot<T>>();
  private byContext = new Map<string, Slot<T>>();
  private bySession = new Map<string, Slot<T>>();
  /** shared mode: attach events of pages that may be ours, held until createTarget names the target */
  private held = new Map<string, any>();
  private waitHeld = new Map<string, (p: any) => void>();
  /** shared and service workers handed to hooks.worker: ck(browser, sessionId) -> the slot whose context they run in */
  private workerOwners = new Map<string, Slot<T>>();
  /**
   * Contexts this pool made, ck(browser, browserContextId), until their disposal is done: a worker that starts in one
   * of them while it has no live slot (being disposed) is stopped, not let go.
   */
  private ours = new Set<string>();
  /** contexts being created: ck(browser, browserContextId) -> the browser and the resolver for the page's session */
  private expecting = new Map<string, { b: Browser; resolve: (v: { sessionId: string; targetId: string }) => void }>();
  private locks = new Map<string, Promise<void>>();
  private waiters: (() => void)[] = [];
  private creating = 0;
  /**
   * Blank pages made ahead of need (prewarm): a context with its page set up and resumed at about:blank, not yet
   * anybody's. The next new session takes one instead of making its own. `slot` is set once it is ready.
   */
  private spares: Spare<T>[] = [];
  private lastRelease = 0;
  private spareTimer?: NodeJS.Timeout;
  /** pagePerConnection: the connections of live pages and spares */
  private conns = new Set<Browser>();
  private connIds = new WeakMap<Browser, number>();
  private connSeq = 0;
  private closed = false;
  private closing = false;
  private timer: NodeJS.Timeout | undefined;
  private emptySince = Date.now();

  private n = { launches: 0, crashes: 0, evictions: 0, expired: 0, created: 0, popups: 0, retries: 0, createMs: 0, launchMs: 0, sparesUsed: 0 };

  /** pages open in the browser's default context (the user's profile) and are closed one by one */
  private get shared(): boolean {
    return !!this.opts.shared && !!this.opts.endpoint;
  }

  /** shared and service workers are attached at the browser and handed to the context's slot (see hooks.worker) */
  private get attachesWorkers(): boolean {
    return !!this.hooks.worker && !this.shared && !this.opts.pagePerConnection;
  }

  constructor(opts: PoolOptions, hooks: PoolHooks<T>) {
    this.opts = opts;
    this.hooks = hooks;
    this.maxContexts = Math.max(1, opts.maxContexts ?? 24);
    this.idleMs = Math.max(0, opts.idleMs ?? 600_000);
    this.browserIdleMs = Math.max(0, opts.browserIdleMs ?? 300_000);
  }

  live(id: string): boolean {
    const s = this.slots.get(id);
    return !!s && !s.dead && s.browser.alive();
  }

  /** the live page's own data for this id, if it has one (no browser round trip) */
  peek(id: string): T | undefined {
    const s = this.slots.get(id);
    return s && !s.dead ? s.data : undefined;
  }

  current(): Browser | undefined {
    if (this.opts.pagePerConnection) {
      for (const b of this.conns) if (b.alive()) return b;
      return undefined;
    }
    return this.browser && this.browser.alive() ? this.browser : undefined;
  }

  /** contexts and sessions by browser and id (pagePerConnection: every connection hands out the same ids) */
  private ck(b: Browser | undefined, id: string): string {
    if (!this.opts.pagePerConnection || !b) return id;
    return `${this.connIds.get(b) ?? 0}|${id}`;
  }

  /**
   * Run `fn` with the session's page, creating it if needed. Calls for one session run one at a
   * time; calls for different sessions run concurrently. `fresh` tells the callee that the page was
   * just created and holds nothing of the session yet.
   */
  async use<R>(id: string, timeoutMs: number, fn: (slot: Slot<T>, fresh: boolean) => Promise<R>, adopt?: string, variant = ''): Promise<R> {
    if (this.closed) throw new AwError('gone', 'the browser engine is closed');
    const deadline = Date.now() + Math.max(1000, timeoutMs);
    const prev = this.locks.get(id) ?? Promise.resolve();
    let unlock!: () => void;
    const gate = new Promise<void>((r) => (unlock = r));
    const tail = prev.then(() => gate);
    this.locks.set(id, tail);
    await prev;
    try {
      for (let attempt = 0; ; attempt++) {
        if (this.closed) throw new AwError('gone', 'the browser engine is closed');
        let slot = this.slots.get(id);
        let fresh = false;
        try {
          if (slot && (slot.dead || !slot.browser.alive())) {
            this.drop(slot, slot.dead || 'browser gone');
            slot = undefined;
          }
          // the session now needs a differently configured browser (its policy changed): start over there
          if (slot && slot.variant !== variant) {
            await this.drop(slot, 'variant changed');
            slot = undefined;
          }
          if (!slot) {
            slot = await span('context', () => this.createSlot(id, deadline, adopt, variant));
            fresh = true;
          } else if (adopt) {
            throw new AwError('bad_request', 'this tab already has a page; take the shared tab over in a new tab');
          }
          slot.busy = true;
          slot.committed = false;
          return await fn(slot, fresh);
        } catch (e) {
          const gone = e instanceof AwError && e.code === 'gone';
          const lost = !slot || !!slot.dead || !slot.browser.alive();
          // The browser (or just this page) died under us. If nothing irreversible was sent, do it again.
          if (gone && lost && attempt === 0 && !(slot && slot.committed) && !this.closed && Date.now() < deadline) {
            if (slot) this.drop(slot, 'browser gone');
            this.n.retries++;
            continue;
          }
          if (slot && gone && lost) this.drop(slot, 'browser gone');
          throw e;
        } finally {
          if (slot) {
            slot.busy = false;
            slot.lastUsed = Date.now();
          }
          this.wake();
        }
      }
    } finally {
      unlock();
      if (this.locks.get(id) === tail) this.locks.delete(id);
    }
  }

  /** Dispose the session's context now. Waits for a call in flight on that session to finish. */
  async release(id: string, interactive = false): Promise<void> {
    const prev = this.locks.get(id);
    if (prev) await prev.catch(noop);
    const slot = this.slots.get(id);
    if (!slot) return;
    await this.drop(slot, 'released');
    // In a burst of short interactive sessions, use the gap between them to start one
    // blank context. Only on an idle local browser. Never recycle the old page or jar.
    if (!interactive || this.closed || this.slots.size || this.creating || this.spares.length || this.waiters.length ||
        slot.browser.remote || slot.browser !== this.current()) return;
    const now = Date.now();
    const burst = this.lastRelease > 0 && now - this.lastRelease < BURST_MS;
    this.lastRelease = now;
    if (!burst) return;
    const keep = Math.min(BURST_MS, this.idleMs || Infinity, this.browserIdleMs || Infinity);
    void this.prewarm(1, slot.variant, keep).then(() => {
      // The regular idle sweep can be 30 s away. Give the renderer back sooner.
      if (this.closed || !this.spares.length) return;
      clearTimeout(this.spareTimer);
      this.spareTimer = setTimeout(() => this.sweep(), keep + 1).unref();
    }).catch(noop);
  }

  /** Mark a slot unusable (page crashed, engine gave up on it); it is disposed on the next use. */
  kill(slot: Slot<T>, reason: string): void {
    if (!slot.dead) slot.dead = reason;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.closing = true;
    if (this.timer) clearInterval(this.timer);
    clearTimeout(this.spareTimer);
    this.timer = undefined;
    for (const w of this.waiters.splice(0)) w();
    const pending = this.starting;
    for (const slot of [...this.slots.values()]) {
      this.hooks.dispose?.(slot, 'closed');
      // the user's browser keeps running: take away only the tabs we opened
      if (slot.adopted && slot.browser.alive()) await slot.browser.cdp.send('Target.detachFromTarget', { sessionId: slot.session.id }, { timeoutMs: 3000 }).catch(noop);
      else if (this.shared && slot.browser.alive()) await slot.browser.cdp.send('Target.closeTarget', { targetId: slot.targetId }, { timeoutMs: 3000 }).catch(noop);
      // a browser that outlives us must not keep our contexts either
      else if (slot.browser.remote && slot.browser.alive()) await slot.browser.cdp.send('Target.disposeBrowserContext', { browserContextId: slot.contextId }, { timeoutMs: 3000 }).catch(noop);
    }
    // spares still being made see `closed` when they are ready and take themselves down
    for (const sp of this.spares.splice(0)) if (sp.slot) await this.disposeSpare(sp.slot, 'closed', sp.slot.browser.remote);
    this.slots.clear();
    this.byContext.clear();
    this.bySession.clear();
    for (const c of [...this.conns]) await c.close();
    this.conns.clear();
    let b = this.browser;
    if (!b && pending) b = await pending.catch(() => undefined);
    this.browser = undefined;
    if (b) await b.close();
  }

  /** two thirds of the pages it may hold are taken */
  crowded(): boolean {
    return this.slots.size + this.creating >= Math.max(1, Math.floor((this.maxContexts * 2) / 3));
  }

  stats(): Record<string, number> {
    let busy = 0;
    for (const s of this.slots.values()) if (s.busy) busy++;
    const b = this.current();
    const mem = b ? b.memory() : { rss: 0, pss: 0, processes: 0 };
    return {
      contexts: this.slots.size,
      busy,
      waiting: this.waiters.length,
      launches: this.n.launches,
      crashes: this.n.crashes,
      evictions: this.n.evictions,
      expired: this.n.expired,
      created: this.n.created,
      popups: this.n.popups,
      retries: this.n.retries,
      spares: this.spares.length,
      sparesUsed: this.n.sparesUsed,
      createMsAvg: this.n.created ? Math.round((this.n.createMs / this.n.created) * 10) / 10 : 0,
      launchMs: Math.round(this.n.launchMs),
      processes: mem.processes,
      rssBytes: mem.rss,
    };
  }

  // ───────────────────────────── browser ─────────────────────────────

  private async ensureBrowser(): Promise<Browser> {
    if (this.browser) {
      if (this.browser.alive()) return this.browser;
      this.lostBrowser(this.browser);
    }
    if (!this.starting) {
      this.starting = this.start().finally(() => {
        this.starting = undefined;
      });
    }
    return this.starting;
  }

  private async start(): Promise<Browser> {
    const b = await launch(this.opts);
    if (this.shared) {
      process.stderr.write(
        "agentsurf: AGENTSURF_CDP_SHARED is on. Pages open in YOUR browser's own profile (" + b.product + '): your cookies and logins are visible to the agent, ' +
          'and it can act as you on any site you are signed in to. agentsurf opens its own tabs and closes only those; it never closes your browser or your tabs.\n',
      );
    }
    await this.wire(b);
    this.browser = b;
    this.lastRelease = 0;
    this.emptySince = Date.now();
    this.startTimer();
    return b;
  }

  /** Listen to a new browser (or connection) and have every page it opens attached paused. */
  private async wire(b: Browser): Promise<void> {
    this.n.launches++;
    this.n.launchMs = b.launchMs;
    const cdp = b.cdp;
    cdp.on('Target.attachedToTarget', (p) => this.onAttached(b, p));
    cdp.on('Target.detachedFromTarget', (p) => {
      const key = this.ck(b, p.sessionId);
      const owner = this.workerOwners.get(key);
      if (owner) {
        this.workerOwners.delete(key);
        try {
          this.hooks.workerGone?.(owner, String(p.sessionId));
        } catch {}
        return;
      }
      const slot = this.bySession.get(key);
      if (slot && !slot.dead) slot.dead = 'the page was closed';
    });
    cdp.on('Target.targetCrashed', (p) => {
      for (const slot of this.slots.values()) if (slot.browser === b && slot.targetId === p.targetId && !slot.dead) slot.dead = 'the page crashed';
    });
    b.onExit(() => {
      if (!this.closing && (this.browser === b || (this.conns.has(b) && !this.letGoConns.has(b)))) this.n.crashes++;
      this.lostBrowser(b);
    });
    try {
      // Every new page is attached paused, so nothing runs before the engine has set it up, and a
      // popup can be closed before it loads anything. So are shared and service workers: the page's own request
      // interception does not see their requests, so each gets the checks of the session whose context it runs in.
      const filter = [{ type: 'page', exclude: false }];
      if (this.attachesWorkers) filter.push({ type: 'shared_worker', exclude: false }, { type: 'service_worker', exclude: false });
      await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter });
    } catch (e) {
      await b.close();
      throw e;
    }
    if (this.closed) {
      await b.close();
      throw new AwError('gone', 'the browser engine is closed');
    }
  }

  /**
   * pagePerConnection: a connection of its own for one new page. A live server that refuses one connection (its
   * connection cap, a full accept queue: launch() reports 'net' and leaves the server be) is asked again a few times.
   */
  private async connect(variant: string, deadline: number): Promise<Browser> {
    let b: Browser;
    for (let attempt = 0; ; attempt++) {
      try {
        b = await launch({ ...this.opts, variant });
        break;
      } catch (e) {
        const wait = 50 * 2 ** attempt;
        if (!(e instanceof AwError && e.code === 'net') || attempt >= 3 || this.closed || Date.now() + wait >= deadline) throw e;
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    this.connIds.set(b, ++this.connSeq);
    this.conns.add(b);
    try {
      await this.wire(b);
    } catch (e) {
      this.conns.delete(b);
      throw e;
    }
    this.startTimer();
    return b;
  }

  /** connections closed on purpose (their exit is not a crash) */
  private letGoConns = new WeakSet<Browser>();

  private closeConn(b: Browser): Promise<void> {
    this.letGoConns.add(b);
    this.conns.delete(b);
    return b.close();
  }

  private startTimer(): void {
    if (!this.timer) {
      const every = Math.min(30_000, Math.max(250, Math.floor(Math.min(this.idleMs || Infinity, this.browserIdleMs || Infinity, 120_000) / 4)));
      this.timer = setInterval(() => this.sweep(), every);
      this.timer.unref();
    }
  }

  /** Every slot of a dead browser is gone with it: nothing to dispose over CDP. */
  private lostBrowser(b: Browser): void {
    for (const slot of [...this.slots.values()]) {
      if (slot.browser !== b) continue;
      slot.dead ||= 'browser gone';
      this.forget(slot, 'browser gone');
    }
    for (const [k, slot] of [...this.workerOwners]) if (slot.browser === b) this.workerOwners.delete(k);
    if (this.browser === b) this.ours.clear(); // (only a browser of all pages attaches workers: its context ids are plain)
    for (const sp of this.spares) if (sp.slot?.browser === b) this.forget(sp.slot, 'browser gone');
    this.spares = this.spares.filter((sp) => !sp.slot || sp.slot.browser !== b);
    // only the pages being opened on this browser (pagePerConnection: on this connection) are gone with it
    for (const [ctx, e] of [...this.expecting]) {
      if (e.b !== b) continue;
      this.expecting.delete(ctx);
      e.resolve({ sessionId: '', targetId: '' });
    }
    if (this.browser === b) this.browser = undefined;
    this.conns.delete(b);
    this.wake();
  }

  private onAttached(b: Browser, p: any): void {
    const info = p.targetInfo ?? {};
    const sessionId: string = p.sessionId;
    if (info.type === 'shared_worker' || info.type === 'service_worker') return this.onWorkerAttached(b, p);
    if (this.shared) return this.onAttachedShared(b, p);
    const ctx = this.ck(b, info.browserContextId ?? '');
    const expect = this.expecting.get(ctx);
    if (expect && !info.openerId) {
      this.expecting.delete(ctx);
      expect.resolve({ sessionId, targetId: info.targetId });
      return;
    }
    const owner = this.byContext.get(ctx);
    if (owner || expect) {
      // A second page in one of our contexts is a popup (window.open, target=_blank). A session has
      // one page, so close it; the engine navigates the opener there instead. A popup that can reach
      // its opener blocks the opener until it runs, so let it run with its network cut off.
      this.closePopup(b, p, owner);
      return;
    }
    // Not ours (a shared remote browser): let it go on its way.
    void b.cdp.send('Runtime.runIfWaitingForDebugger', undefined, { sessionId }).catch(noop);
    void b.cdp.send('Target.detachFromTarget', { sessionId }).catch(noop);
  }

  /**
   * A shared or service worker, paused before its script runs. One in a context of ours is the business of the
   * session whose page lives there (a context holds one session's page); one in a context of ours that has no live
   * page (it is being disposed), or whose checks could not be put in place, is closed and never resumed. One in a
   * context that is not ours (a remote browser's other contexts) goes on its way.
   */
  private onWorkerAttached(b: Browser, p: any): void {
    const info = p.targetInfo ?? {};
    const sessionId = String(p.sessionId ?? '');
    const ctx = this.ck(b, String(info.browserContextId ?? ''));
    const owner = this.attachesWorkers ? this.byContext.get(ctx) : undefined;
    if (!owner && !this.ours.has(ctx) && !this.expecting.has(ctx)) return this.letGo(b, sessionId);
    const stop = () => {
      const key = this.ck(b, sessionId);
      if (this.workerOwners.get(key) === owner) this.workerOwners.delete(key);
      void b.cdp.send('Target.closeTarget', { targetId: info.targetId }).catch(noop);
    };
    if (!owner || owner.dead || !owner.data || !this.hooks.worker) return stop();
    this.workerOwners.set(this.ck(b, sessionId), owner);
    let run: Promise<void>;
    try {
      run = this.hooks.worker(owner, b.cdp.session(sessionId), { targetId: String(info.targetId ?? ''), type: String(info.type), url: String(info.url ?? '') });
    } catch (e) {
      run = Promise.reject(e);
    }
    run.catch(stop);
  }

  /**
   * Default-context pages are the user's: a new tab attaches here too, and only the target
   * createTarget returned is ours. Attach events are held until that id is known; the rest are let go.
   */
  private onAttachedShared(b: Browser, p: any): void {
    const info = p.targetInfo ?? {};
    const mine = this.waitHeld.get(info.targetId);
    if (mine) {
      this.waitHeld.delete(info.targetId);
      mine(p);
      return;
    }
    const owner = info.openerId ? [...this.slots.values()].find((s) => s.targetId === info.openerId) : undefined;
    if (owner) return this.closePopup(b, p, owner);
    if (this.creating > 0 && !info.openerId) {
      this.held.set(info.targetId, p);
      return;
    }
    this.letGo(b, p.sessionId);
  }

  private letGo(b: Browser, sessionId: string): void {
    void b.cdp.send('Runtime.runIfWaitingForDebugger', undefined, { sessionId }).catch(noop);
    void b.cdp.send('Target.detachFromTarget', { sessionId }).catch(noop);
  }

  private releaseHeld(b: Browser): void {
    for (const [id, p] of [...this.held]) {
      this.held.delete(id);
      this.letGo(b, p.sessionId);
    }
  }

  private closePopup(b: Browser, p: any, owner: Slot<T> | undefined): void {
    const info = p.targetInfo ?? {};
    const sessionId: string = p.sessionId;
    this.n.popups++;
    const ps = b.cdp.session(sessionId);
    ps.on('Fetch.requestPaused', (q) => void ps.send('Fetch.failRequest', { requestId: q.requestId, errorReason: 'Aborted' }).catch(noop));
    void ps.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }).catch(noop);
    // WebSockets are not paused by Fetch: cut the popup off the network (Chrome; Lightpanda has no such rules)
    void ps.send('Network.enable').catch(noop);
    void ps.send('Network.emulateNetworkConditionsByRule', { matchedNetworkConditions: [{ urlPattern: '', offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }] }).catch(noop);
    void ps.send('Runtime.runIfWaitingForDebugger').catch(noop);
    void b.cdp.send('Target.closeTarget', { targetId: info.targetId }).catch(noop).then(() => b.cdp.dropSession(sessionId, 'popup closed'));
    if (owner) {
      try {
        this.hooks.popup?.(owner);
      } catch {}
    }
  }

  // ───────────────────────────── slots ─────────────────────────────

  /** The browser, started or connected if need be. */
  async browserNow(): Promise<Browser> {
    if (this.closed) throw new AwError('gone', 'the browser engine is closed');
    return this.ensureBrowser();
  }

  /** targets of the pages this pool holds */
  targetIds(): string[] {
    return [...this.slots.values()].map((s) => s.targetId);
  }

  /**
   * Start the browser now and make up to `pages` blank pages for the sessions to come (see `spares`). Only for a
   * browser of our own or an isolated remote one: never opens tabs in the user's profile.
   */
  async prewarm(pages: number, variant = '', keepMs?: number): Promise<void> {
    if (this.closed || this.shared) return;
    // the places are taken at once (each page starts the browser if need be): a session arriving meanwhile waits for
    // one of them instead of making a page of its own next to them
    const want = Math.min(Math.max(0, Math.floor(pages)), this.maxContexts - this.slots.size - this.creating) - this.spares.filter((sp) => sp.variant === variant).length;
    for (let i = 0; i < want; i++) {
      const sp: Spare<T> = { ready: Promise.resolve(undefined), variant, keepMs, startedBrowser: !this.current() };
      sp.ready = this.newSlot('', Date.now() + 20_000, undefined, false, variant).then(
        async (slot) => {
          if (this.closed) {
            await this.disposeSpare(slot, 'closed', slot.browser.remote);
            return undefined;
          }
          sp.slot = slot;
          return slot;
        },
        () => {
          this.spares = this.spares.filter((x) => x !== sp);
          return undefined;
        },
      );
      this.spares.push(sp);
    }
    await Promise.all(this.spares.map((sp) => sp.ready));
  }

  /** pagePerConnection: let a page's connection go (its context goes with it) */
  private async dropConn(slot: Slot<T>, reason: string): Promise<void> {
    const b = slot.browser;
    b.cdp.dropSession(slot.session.id, reason);
    await this.closeConn(b);
  }

  /** `send`: dispose the context in the browser too (not needed when the browser is about to be killed) */
  private async disposeSpare(slot: Slot<T>, reason: string, send = true): Promise<void> {
    slot.dead ||= reason;
    this.forget(slot, reason);
    const b = slot.browser;
    if (this.opts.pagePerConnection) return this.dropConn(slot, reason);
    if (send && b.alive()) await b.cdp.send('Target.disposeBrowserContext', { browserContextId: slot.contextId }, { timeoutMs: 3000 }).catch(noop);
    this.ours.delete(this.ck(b, slot.contextId));
    if (b.alive()) b.cdp.dropSession(slot.session.id, reason);
  }

  /** A blank page made ahead (one being made is waited for: it is further along than a new one would be). */
  private async takeSpare(id: string, variant: string): Promise<Slot<T> | undefined> {
    for (;;) {
      const sp = this.spares.find((x) => x.variant === variant);
      if (!sp) return undefined;
      this.spares = this.spares.filter((x) => x !== sp);
      const slot = await sp.ready;
      if (!slot) continue;
      if (slot.dead || !slot.browser.alive() || this.closed) {
        await this.disposeSpare(slot, slot.dead || 'browser gone');
        continue;
      }
      slot.id = id;
      slot.lastUsed = Date.now();
      slot.busy = true;
      this.slots.set(id, slot);
      this.n.sparesUsed++;
      return slot;
    }
  }

  private async createSlot(id: string, deadline: number, adopt: string | undefined, variant: string): Promise<Slot<T>> {
    if (!adopt && this.spares.some((sp) => sp.variant === variant)) {
      const spare = await span('prewarm-wait', () => this.takeSpare(id, variant));
      if (spare) return spare;
    }
    return this.newSlot(id, deadline, adopt, true, variant);
  }

  private async newSlot(id: string, deadline: number, adopt: string | undefined, register: boolean, variant = ''): Promise<Slot<T>> {
    await this.makeRoom(deadline);
    if (this.closed) throw new AwError('gone', 'the browser engine is closed');
    this.creating++;
    let contextId = '';
    let sharedTarget = '';
    let adoptedSession = '';
    let b: Browser | undefined;
    try {
      b = await span('launch', () => (this.opts.pagePerConnection ? this.connect(variant, deadline) : this.ensureBrowser()));
      const cdp = b.cdp;
      const t0 = performance.now();
      let targetId: string;
      let attached: Promise<{ sessionId: string; targetId: string }>;
      if (adopt) {
        // a tab the user already has open: attach to it, and never close it
        if (!this.shared) throw new AwError('unsupported', "taking over a tab needs the user's own browser", "engine('mine') first");
        const r = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId: adopt, flatten: true });
        targetId = adopt;
        for (const [tid, p] of [...this.held]) {
          if (p.sessionId !== r.sessionId) continue;
          this.held.delete(tid); // its attach event was parked with the strangers' ones
          targetId = tid;
        }
        adoptedSession = r.sessionId;
        attached = Promise.resolve({ sessionId: r.sessionId, targetId });
      } else if (this.shared) {
        // the user's own profile: a new tab in the default context, opened in the background
        targetId = (await cdp.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank', background: true }).catch(() => cdp.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' }))).targetId;
        sharedTarget = targetId;
        const early = this.held.get(targetId);
        this.held.delete(targetId);
        attached = new Promise((resolve) => {
          const done = (p: any) => resolve({ sessionId: p.sessionId, targetId });
          if (early) done(early);
          else this.waitHeld.set(targetId, done);
        });
      } else {
        const made = await cdp.send<{ browserContextId: string }>('Target.createBrowserContext', { disposeOnDetach: false });
        contextId = made.browserContextId;
        const key = this.ck(b, contextId);
        if (this.attachesWorkers) this.ours.add(key);
        const conn = b;
        attached = new Promise<{ sessionId: string; targetId: string }>((resolve) => this.expecting.set(key, { b: conn, resolve }));
        targetId = (await cdp.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank', browserContextId: contextId })).targetId;
      }
      const at = await Promise.race([
        attached,
        new Promise<never>((_, reject) => {
          const t = setTimeout(() => reject(new AwError('timeout', 'the browser did not open a page in 15 s')), 15_000);
          void attached.then(() => clearTimeout(t));
        }),
      ]);
      if (!at.sessionId) throw new AwError('gone', 'the browser went away while opening a page');
      const now = Date.now();
      const slot: Slot<T> = {
        id,
        browser: b,
        contextId,
        targetId: at.targetId || targetId,
        session: cdp.session(at.sessionId),
        createdAt: now,
        lastUsed: now,
        busy: true,
        dead: '',
        committed: false,
        adopted: !!adopt,
        variant,
        data: undefined as T,
      };
      if (!this.shared) this.byContext.set(this.ck(b, contextId), slot);
      this.bySession.set(this.ck(b, at.sessionId), slot);
      try {
        slot.data = await this.hooks.create(slot);
        await slot.session.send('Runtime.runIfWaitingForDebugger');
      } catch (e) {
        this.byContext.delete(this.ck(b, contextId));
        this.bySession.delete(this.ck(b, at.sessionId));
        cdp.dropSession(at.sessionId);
        throw e;
      }
      if (register) this.slots.set(id, slot);
      else slot.busy = false;
      this.n.created++;
      this.n.createMs += performance.now() - t0;
      return slot;
    } catch (e) {
      this.expecting.delete(this.ck(b, contextId));
      if (this.opts.pagePerConnection && b) void this.closeConn(b);
      else if (contextId && b && b.alive()) {
        const key = this.ck(b, contextId);
        void b.cdp.send('Target.disposeBrowserContext', { browserContextId: contextId }).catch(noop).finally(() => this.ours.delete(key));
      }
      if (sharedTarget) {
        this.waitHeld.delete(sharedTarget);
        if (b && b.alive()) void b.cdp.send('Target.closeTarget', { targetId: sharedTarget }).catch(noop);
      }
      if (adoptedSession && b && b.alive()) void b.cdp.send('Target.detachFromTarget', { sessionId: adoptedSession }).catch(noop);
      throw e;
    } finally {
      this.creating--;
      if (this.creating === 0 && b) this.releaseHeld(b);
      this.wake();
    }
  }

  /** Keep the number of contexts at or under the limit: evict the least recently used idle one, or wait. */
  private async makeRoom(deadline: number): Promise<void> {
    for (;;) {
      if (this.closed) throw new AwError('gone', 'the browser engine is closed');
      // (a spare still being made is already counted in `creating`)
      if (this.slots.size + this.creating + this.spares.filter((sp) => sp.slot).length < this.maxContexts) return;
      // a blank page made ahead gives its place up before a session's context is evicted
      const idle = this.spares.find((sp) => sp.slot);
      if (idle) {
        this.spares = this.spares.filter((x) => x !== idle);
        void this.disposeSpare(idle.slot!, 'evicted');
        continue;
      }
      let victim: Slot<T> | undefined;
      for (const s of this.slots.values()) {
        if (s.busy) continue;
        if (!victim || s.lastUsed < victim.lastUsed) victim = s;
      }
      if (victim) {
        this.n.evictions++;
        void this.drop(victim, 'evicted');
        continue;
      }
      const left = deadline - Date.now();
      if (left <= 0) throw new AwError('timeout', `all ${this.maxContexts} browser contexts are busy`, 'try again shortly, or raise maxContexts');
      await new Promise<void>((resolve) => {
        const t = setTimeout(done, left);
        function done() {
          clearTimeout(t);
          resolve();
        }
        this.waiters.push(done);
      });
    }
  }

  private wake(): void {
    for (const w of this.waiters.splice(0)) w();
  }

  private forget(slot: Slot<T>, reason: string): void {
    const key = this.ck(slot.browser, slot.contextId);
    for (const [k, owner] of [...this.workerOwners]) if (owner === slot) this.workerOwners.delete(k);
    if (this.slots.get(slot.id) === slot) this.slots.delete(slot.id);
    if (this.byContext.get(key) === slot) this.byContext.delete(key);
    const sk = this.ck(slot.browser, slot.session.id);
    if (this.bySession.get(sk) === slot) this.bySession.delete(sk);
    try {
      this.hooks.dispose?.(slot, reason);
    } catch {}
    if (slot.id && !this.slots.size) this.emptySince = Date.now();
  }

  private async drop(slot: Slot<T>, reason: string): Promise<void> {
    slot.dead ||= reason;
    this.forget(slot, reason);
    const b = slot.browser;
    if (this.opts.pagePerConnection) {
      await this.dropConn(slot, reason);
      this.wake();
      return;
    }
    if (!b.alive()) return;
    try {
      if (slot.adopted) await b.cdp.send('Target.detachFromTarget', { sessionId: slot.session.id }, { timeoutMs: 10_000 });
      else if (this.shared) await b.cdp.send('Target.closeTarget', { targetId: slot.targetId }, { timeoutMs: 10_000 });
      else await b.cdp.send('Target.disposeBrowserContext', { browserContextId: slot.contextId }, { timeoutMs: 10_000 });
    } catch {}
    this.ours.delete(this.ck(b, slot.contextId));
    b.cdp.dropSession(slot.session.id, reason);
    this.wake();
  }

  private sweep(): void {
    if (this.closed) return;
    const now = Date.now();
    if (this.idleMs) {
      for (const slot of [...this.slots.values()]) {
        if (slot.busy || this.locks.has(slot.id)) continue;
        if (now - slot.lastUsed >= this.idleMs) {
          this.n.expired++;
          void this.drop(slot, 'idle');
        }
      }
    }
    for (const sp of [...this.spares]) {
      const keep = sp.keepMs ?? this.idleMs;
      if (keep && sp.slot && now - sp.slot.lastUsed >= keep) {
        this.spares = this.spares.filter((x) => x !== sp);
        void this.disposeSpare(sp.slot, 'idle');
        // nobody else has a page either: the browser started for this one goes with it
        if (sp.keepMs && sp.startedBrowser && !this.slots.size) this.emptySince = 0;
      }
    }
    const b = this.browser;
    if (b && this.browserIdleMs && !this.slots.size && !this.spares.length && !this.creating && !this.starting && now - this.emptySince >= this.browserIdleMs) {
      // Nobody has needed a browser for a while: give the memory back. The next call launches a new one.
      this.browser = undefined;
      this.closing = true;
      void b.close().finally(() => {
        this.closing = this.closed;
      });
    }
  }
}
