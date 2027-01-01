// The chrome tier: real Chromium, driven over raw CDP. The heaviest engine, used only when the
// cheaper tiers cannot handle a page. One browser serves every session; a session's context can be
// thrown away at any moment because its cookies and localStorage live in the session record.

import { accessSync, constants, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { Action, ActOptions, Engine, EngineCaps, Loaded, NavRequest, SessionCtx, SnapshotOptions, Tier } from '../../types.ts';
import { AwError } from '../../types.ts';
import { chose, noOption, pickOption } from '../../options.ts';
import { fileStem, urlMatcher } from '../../netcontrol.ts';
import { hostMatcher, TRACKER_HOSTS } from './blocklist.ts';
import { connect, type CdpSession } from './cdp.ts';
import { labelsOff, labelsOn, relayout, runCheck } from './checks.ts';
import { RunClock } from '../../run-clock.ts';
import { forgetSurface, signIn } from './ygg/surface.ts';
import { isRecording, recordStart, recordStop } from './record.ts';
import { chordEvents, parseChord } from './keys.ts';
import { findBrowser, type Browser } from './launch.ts';
import { PageDriver, type DriverOptions } from './page.ts';
import { beginPulse, readPulse } from './pulse.ts';
import { mergeProblems, type Problem } from './problems.ts';
import { span } from '../../trace.ts';
import type { PageData } from '../../pagedata/source.ts';
import { FONT_JS, MEASURE_JS, PICTURE_JS } from '../pictures.ts';
import { Pool, type PoolOptions, type Slot } from './pool.ts';

export interface ChromeEngineOptions extends PoolOptions {
  viewport?: { width: number; height: number };
  /** Allow same-origin media on loopback pages in our sandboxed browser. */
  localMedia?: boolean;
  /** extra hosts whose requests are dropped; `false` turns the built-in tracker list off */
  blockHosts?: string[] | false;
  /** mark elements that have click listeners but no role and no pointer cursor (default true) */
  listenerProbe?: boolean;
  /** quiet windows that define "settled" (defaults 300 / 200 ms) and the cap on waiting for them (3 s) */
  netQuietMs?: number;
  domQuietMs?: number;
  settleCapMs?: number;
  /** fast settle (DriverOptions.fastSettle); undefined = off */
  fastSettle?: { noisyMs: number; gateMs: number };
  /** where files the page downloads are kept (default ~/.agentsurf/downloads); false refuses downloads */
  downloadDir?: string | false;
  /** the tier this engine is (default 'chrome'); src/engines/lightpanda runs this engine as 'lightpanda' */
  tier?: Tier;
  /**
   * What the browser cannot do (default: everything it can). A step that needs a missing capability is refused with
   * AwError('unsupported') before anything is sent; the runtime routes such steps to a real browser first, this is
   * the backstop. Without coordinates a click is a scripted one and hover is synthesised.
   */
  caps?: EngineCaps;
  /** Lightpanda's protocol differences (DriverOptions.lightpanda) */
  lightpanda?: boolean;
  /** with LaunchOptions.spawnServe: which server variant a session's page must live in (e.g. by its guard) */
  variantFor?: (ctx: SessionCtx) => string | Promise<string>;
  /** the variant prewarm() makes blank pages in ('' = default) */
  prewarmVariant?: string;
}

/** what each capability is, for the refusal message */
const CAP_WORDS: Record<keyof EngineCaps, string> = {
  pixels: 'pixels (screenshots, screencasts)',
  layout: 'layout (element boxes, overflow, contrast and target-size checks)',
  coords: 'coordinates (pointing, dragging, mouse wheel at x,y)',
  upload: 'file uploads',
  download: 'downloads',
  emulate: 'device, locale and user-agent emulation',
  intercept: 'request interception',
  pdf: 'PDF printing',
};

export interface ChromeEngine extends Engine {
  act(ctx: SessionCtx, action: Action, o?: ActOptions): Promise<Loaded>;
  snapshot(ctx: SessionCtx, o?: SnapshotOptions): Promise<Loaded>;
  live(sessionId: string): boolean;
  stats(): Record<string, number>;
  prewarm(pages: number, keepMs?: number): Promise<void>;
  /** the running browser, if any (tests and diagnostics) */
  browser(): Browser | undefined;
}

export const SHARED_NOTE = "this tab is in the user's own browser profile (AGENTSURF_CDP_SHARED): their logins are live here, so act only on what was asked";
/** an agent's page is read once its visible text has not changed for this long, whatever third parties still load (SettleOptions.textMs) */
const TEXT_STILL_MS = 800;
/** a missed wait(): the network and the DOM quiet this long is the end of it, whatever hangs unanswered */
const QUIET_MS = 3000;
/** …and so is a page that never rests (polling, tickers) but has written no new word for this long */
const CHATTER_MS = 6000;
/** how long a page that asked its site or a socket something is given to come up with the answer… */
const ANSWER_MS = 12_000;
/** …and one that shows "Loading…" with nothing under way (none of 47 live pages at rest did) */
const WORKING_MS = 8000;

export const RESTORED = 'browser state restored from cookies; in-page state was reset';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const quote = (s: string) => `'${s.replace(/'/g, "\\'")}'`;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const HTML_MIME = /^(text\/html|application\/xhtml\+xml)$/;

/** actions that only edit a field: the page reacts within a frame or two, so a short settle is enough */
interface Out {
  value?: string;
  file?: Loaded['file'];
}

const LIGHT: Record<string, true> = { fill: true, check: true, select: true, hover: true, shot: true, log: true, dialog: true };
/** actions that send nothing by themselves: what the page sends then is not theirs */
const LOOKING: Record<string, true> = { probe: true, wait: true, log: true, shot: true, har: true, dialog: true, handoff: true };
/** actions that may return as soon as they are dispatched (ActOptions.lazy; docs/research/LAZY-ACTIONS.md) */
const LAZY: Record<string, true> = { click: true, fill: true, select: true, check: true, press: true, hover: true };

// CDP encodes live input and textarea values as indices into a shared string
// table. A code in page text (e.g. an order number) is not a filled field.
interface FormSnapshot {
  strings: string[];
  documents: {
    documentURL: number;
    nodes: { inputValue?: { value: number[] }; textValue?: { value: number[] } };
  }[];
}

function codeRemains(snapshot: FormSnapshot, history: { url: string; userTypedURL?: string }[], codes: Set<string>) {
  const inAddress = (url: string) => {
    let decoded = url;
    try { decoded = decodeURIComponent(url); } catch { /* malformed escape: check the original */ }
    for (const code of codes) if (url.includes(code) || decoded.includes(code)) return true;
    return false;
  };
  if (history.some(entry => inAddress(entry.url) || entry.userTypedURL && inAddress(entry.userTypedURL))) return true;
  return snapshot.documents.some(({ documentURL, nodes }) =>
    inAddress(snapshot.strings[documentURL] ?? '') ||
    [nodes.inputValue, nodes.textValue].some(fields => fields?.value.some(i => codes.has(snapshot.strings[i]))));
}

export function createChromeEngine(opts: ChromeEngineOptions = {}): ChromeEngine {
  const tier: Tier = opts.tier ?? 'chrome';
  const caps = opts.caps;
  /** Refuse a step this browser cannot do, before anything is sent to it. */
  const need = (cap: keyof EngineCaps, what: string): void => {
    if (caps && !caps[cap]) throw new AwError('unsupported', `${what} needs ${CAP_WORDS[cap]}, which the ${tier} engine does not have`, "engine('chrome') can do it");
  };
  const hosts = opts.blockHosts === false ? [] : [...TRACKER_HOSTS, ...(opts.blockHosts ?? [])];
  const driverOpts: DriverOptions = {
    viewport: opts.viewport ?? { width: 1280, height: 800 },
    images: !!opts.images,
    localPictures: opts.images !== false,
    proxied: !!opts.proxy || !!opts.shared,
    isTracker: hostMatcher(hosts),
    trackerHosts: hosts,
    probe: opts.listenerProbe !== false,
    netQuietMs: opts.netQuietMs ?? 300,
    domQuietMs: opts.domQuietMs ?? 200,
    settleCapMs: opts.settleCapMs ?? 3000,
    fastSettle: opts.fastSettle,
    defaultUserAgent: '',
    shared: !!opts.shared && !!opts.endpoint,
    endsWithUs: !opts.endpoint && !opts.spawnServe && !opts.lightpanda,
    downloadDir: opts.downloadDir === false ? false : opts.downloadDir ?? join(process.env.AGENTSURF_HOME ?? join(homedir(), '.agentsurf'), 'downloads'),
    caps,
    lightpanda: !!opts.lightpanda,
  };
  /** problems of pages the pool closed, by session id, until the runtime takes them */
  const gone = new Map<string, Problem[]>();
  const n = { opens: 0, acts: 0, snapshots: 0, rehydrations: 0 };

  const pool = new Pool<PageDriver>(opts, {
    async create(slot) {
      const d = new PageDriver(slot.browser.cdp, slot.session, slot.contextId, slot.targetId, {
        ...driverOpts,
        localMedia: !!opts.localMedia && driverOpts.endsWithUs && !driverOpts.proxied && !slot.browser.noSandbox,
        // a headless shell says so in its user agent, which gets it refused before it is even looked at
        // (a browser that cannot emulate keeps its own, and its Browser.getVersion is not to be believed)
        defaultUserAgent: caps?.emulate === false ? '' : slot.browser.userAgent.replace('HeadlessChrome', 'Chrome'),
        browserVersion: caps?.emulate === false ? undefined : /Chrome\/([\d.]+)/.exec(slot.browser.product)?.[1],
      });
      await d.init();
      return d;
    },
    dispose(slot) {
      // whatever the page had logged outlives it (evicted when idle, tab closed, crashed): the runtime collects it
      const left = slot.data?.problems;
      if (left?.length) {
        gone.set(slot.id, mergeProblems(gone.get(slot.id) ?? [], left));
        while (gone.size > 64) gone.delete(gone.keys().next().value!);
      }
      if (slot.data) forgetSurface(slot.data.s);
      slot.data?.dispose();
    },
    // shared and service workers run in the session's context, out of reach of the page's request interception: each
    // gets the session's checks itself (Lightpanda runs no worker scripts)
    ...(driverOpts.lightpanda
      ? {}
      : {
          worker: (slot: Slot<PageDriver>, session: CdpSession, info: { type: string }) => slot.data.adoptWorker(session, info.type),
          workerGone: (slot: Slot<PageDriver>, sessionId: string) => slot.data?.dropWorker(sessionId),
        }),
  });

  const budget = (ctx: SessionCtx) => Math.max(1000, ctx.timeoutMs > 0 ? ctx.timeoutMs : 30_000);

  /** Run a call body, turning an abort signal into an error and a dead page into a disposed slot. */
  async function serve<R>(ctx: SessionCtx, body: (slot: Slot<PageDriver>, fresh: boolean, deadline: number) => Promise<R>, adopt?: string): Promise<R> {
    if (ctx.signal?.aborted) throw new AwError('timeout', 'the call was cancelled');
    const total = budget(ctx);
    const variant = opts.variantFor ? await opts.variantFor(ctx) : '';
    return pool.use(ctx.id, total, async (slot, fresh) => {
      const deadline = Date.now() + total;
      const d = slot.data;
      d.step = ctx.step ?? '';
      let onAbort: (() => void) | undefined;
      const aborted = new Promise<never>((_, reject) => {
        if (!ctx.signal) return;
        onAbort = () => reject(new AwError('timeout', 'the call was cancelled'));
        ctx.signal.addEventListener('abort', onAbort, { once: true });
      });
      aborted.catch(() => {});
      try {
        return await Promise.race([body(slot, fresh, deadline), aborted]);
      } catch (e) {
        d.read = undefined; // what was read in this call never reached the session
        // A page in an unknown state is worth less than a fresh one: cookies and storage are safe in the session.
        if (ctx.signal?.aborted || d.crashed || (e instanceof AwError && e.code === 'gone')) pool.kill(slot, d.crashed || 'call abandoned');
        throw e;
      } finally {
        d.setActing(false);
        if (onAbort) ctx.signal!.removeEventListener('abort', onAbort);
      }
    }, adopt, variant);
  }

  /** Bring a new context up to the session: cookies in, localStorage queued for its origins. */
  async function hydrate(d: PageDriver, ctx: SessionCtx): Promise<void> {
    await span('sync', async () => {
      await d.begin(ctx);
      await Promise.all([d.cookiesIn(ctx), d.storageIn(ctx)]);
    });
    if (driverOpts.shared) d.note(SHARED_NOTE);
  }

  /** A call arrived for a session whose page is gone: reopen where it was, from cookies and storage. */
  async function rehydrate(d: PageDriver, ctx: SessionCtx, deadline: number): Promise<void> {
    const url = ctx.url!;
    const v = await ctx.guard.checkUrl(url, 'open');
    if (!v.ok) throw new AwError('policy', v.reason);
    d.expect(url);
    await span('nav', () => d.navigate(url, undefined, deadline));
    await d.settle({ deadline: settleBy(deadline) });
    n.rehydrations++;
    d.note(RESTORED);
  }

  /** leave room after settling to read the page and sync state */
  const settleBy = (deadline: number) => deadline - Math.min(1500, Math.max(200, (deadline - Date.now()) * 0.15));

  async function finish(d: PageDriver, ctx: SessionCtx, t0: number, bytes0: number, deadline: number, image?: Loaded['image'], value?: string, passive = false, opened = false): Promise<Loaded> {
    await d.finishDownloads(deadline);
    if (d.policy) throw new AwError('policy', d.policy.reason);
    const mime = d.doc.mime || 'text/html';
    const out: Loaded = {
      url: d.url,
      status: d.doc.status || 200,
      method: d.doc.method,
      contentType: mime,
      bytes: 0,
      ms: 0,
    };
    // after a wait or a script that only looked: the page as the session has it is not read once more
    if (passive && !image && (await d.asRead(ctx.url))) {
      await span('sync', () => Promise.all([d.cookiesOut(ctx), d.storageOut(ctx)]));
      return { ...out, value, warn: d.takeWarnings(), ms: Math.round(performance.now() - t0) };
    }
    // what the page offers agents to call directly (WebMCP): asked while the page is read, so that a page without tools waits for nothing
    const offered = HTML_MIME.test(mime) ? span('webmcp', () => d.pageTools(opened)) : '';
    let isDoc = true;
    if (!HTML_MIME.test(mime) && /^https?:/i.test(d.url)) {
      // JSON, XML, plain text, an image: hand the bytes to a reader instead of Chromium's viewer DOM
      const body = await d.documentBody();
      if (body) {
        out.body = body;
        isDoc = false;
      }
    }
    if (isDoc) {
      const ex = await span('extract', () => d.extract(deadline));
      if (/^chrome-error:/i.test(ex.url)) {
        const why = d.navError ? d.navError.replace(/^net::/, '') : 'the page could not be loaded';
        throw new AwError('net', `navigation failed: ${why}`, 'use back to return to the previous page');
      }
      out.doc = { root: ex.root, meta: ex.meta };
      if (ex.url) out.url = ex.url;
      if (ex.truncated) d.note(`the page is very large; only the first ${ex.nodes} elements were read`);
    }
    // After every call the session record is brought up to date: this is what makes the context disposable.
    await span('sync', () => Promise.all([d.cookiesOut(ctx), d.storageOut(ctx)]));
    const late = d.refusal(); // a navigation refused while the page was being read
    if (late) throw new AwError('policy', late);
    if (Object.keys(d.doc.headers).length) out.headers = d.doc.headers;
    if (image) out.image = image;
    if (value !== undefined) out.value = value;
    const events = d.takeEvents();
    const tools = out.doc ? await offered : '';
    if (tools) events.unshift(tools);
    if (events.length) out.events = events;
    const warn = d.takeWarnings();
    if (warn.length) out.warn = warn;
    out.bytes = Math.max(0, Math.round(d.bytes - bytes0));
    out.ms = Math.round(performance.now() - t0);
    return out;
  }

  // ───────────────────────────── actions ─────────────────────────────

  async function mouseClick(d: PageDriver, x: number, y: number, o: { count?: number; button?: 'left' | 'right' | 'middle' } = {}): Promise<void> {
    const button = o.button ?? 'left';
    const mask = button === 'left' ? 1 : button === 'right' ? 2 : 4;
    await d.s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0, pointerType: 'mouse' });
    for (let i = 1; i <= (o.count ?? 1); i++) {
      if (d.ctx?.writes?.observing) await d.watchClickWrites().catch(() => {});
      await d.s.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons: mask, clickCount: i, pointerType: 'mouse' });
      await d.s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount: i, pointerType: 'mouse' });
    }
  }

  /** Press on one element, move in steps, release on the other. HTML5 drag and drop needs the browser's drag events replayed. */
  async function drag(d: PageDriver, from: number, to: number): Promise<void> {
    need('coords', 'dragging');
    const a = await d.call<any>('aim', from, false);
    const b = await d.call<any>('aim', to, false);
    if (!a.ok || !b.ok) throw new AwError('bad_request', 'cannot drag: the source or the destination is hidden or covered by something else');
    let data: any;
    const off = d.s.on('Input.dragIntercepted', (p) => {
      data = p.data;
    });
    await d.s.send('Input.setInterceptDrags', { enabled: true });
    try {
      const mv = (x: number, y: number) => d.s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1, pointerType: 'mouse' });
      await d.s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y, button: 'none', buttons: 0, pointerType: 'mouse' });
      await d.s.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' });
      const steps = 8;
      for (let i = 1; i <= steps; i++) {
        await mv(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps);
        if (i === 2) await sleep(30); // let the page see the drag begin
      }
      if (data) {
        await d.s.send('Input.dispatchDragEvent', { type: 'dragEnter', x: b.x, y: b.y, data });
        await d.s.send('Input.dispatchDragEvent', { type: 'dragOver', x: b.x, y: b.y, data });
        await d.s.send('Input.dispatchDragEvent', { type: 'drop', x: b.x, y: b.y, data });
      }
      await d.s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'mouse' });
    } finally {
      off();
      await d.s.send('Input.setInterceptDrags', { enabled: false }).catch(() => {});
    }
  }

  /** Real mouse events at the element's centre; a scripted click when something is in the way. */
  async function click(d: PageDriver, id: number, viaLabel = false, o: { count?: number; button?: 'left' | 'right' | 'middle' } = {}): Promise<void> {
    // scroll into view and let it come to rest (smooth scrolling, sliding panels), then aim at where it ended up
    await d.run(`__awh.settle(${JSON.stringify(id)})`, { awaitPromise: true, timeoutMs: 1500 }).catch(() => {});
    const a = await d.call<any>('aim', id, viaLabel);
    if (a.option) {
      const r = await d.call<any>('pickOption', id);
      d.note(`chose option "${clip(String(r.label ?? ''), 80)}"`);
      return;
    }
    if (a.tag === 'select') {
      // a native list opens outside the page, where nobody can see it
      await d.call('focus', id);
      d.note('that is a select; use select with the option you want');
      return;
    }
    if (a.ariaDisabled) d.note('that control is marked disabled (aria-disabled)');
    if (caps && !caps.coords) {
      // no real boxes to aim at: the press and release a person's click sends, then the click itself, by script
      if ((o.count ?? 1) > 1 || (o.button && o.button !== 'left')) need('coords', 'a double or right click');
      await d.run(`__awh.pressClick(${JSON.stringify(id)})`, { gesture: true }).then((r: any) => {
        if (r && r.err) throw new AwError(r.err, r.msg);
      });
      return;
    }
    if (outcome.has(d)) await beginPulse(d, d.eventCount());
    if (a.ok) {
      await mouseClick(d, a.x, a.y, o);
      return;
    }
    await d.run(`__awh.scriptClick(${JSON.stringify(id)})`, { gesture: true }).then((r: any) => {
      if (r && r.err) throw new AwError(r.err, r.msg);
    });
    d.note(`the target was covered by ${a.by || 'another element'}; used a scripted click`);
  }

  /** pages whose current action is an agent's: say what it set off (ActOptions.outcome) */
  const outcome = new WeakSet<PageDriver>();

  async function pressKeys(d: PageDriver, spec: string): Promise<void> {
    for (const ev of chordEvents(parseChord(spec))) await d.s.send('Input.dispatchKeyEvent', ev);
  }

  /** One real key press per character, as a person types: autocomplete widgets listen for these, not for pasted text. */
  async function typeKeys(d: PageDriver, text: string, field?: number): Promise<void> {
    let first = true;
    for (const ch of text) {
      // After a re-render the next key could land in an unrelated field.
      if (!first && field !== undefined && !(await d.call<boolean>('alive', field))) throw new AwError('stale', 'that element is no longer on the page');
      await pressKeys(d, ch === '\n' ? 'Enter' : ch);
      first = false;
    }
  }

  /** An option of a native list; `custom` when the control is no such list. */
  async function selectNative(d: PageDriver, id: number, wanted: string): Promise<{ custom?: boolean; tag: string }> {
    const r = await d.call<any>('select', id, wanted);
    if (r?.none) {
      const p = pickOption(r.names, wanted, r.values);
      const no = noOption(p, r.names, wanted);
      if (p.at === undefined) throw new AwError('bad_request', no.msg, no.hint);
      await d.call('select', id, wanted, p.at);
      if (p.loose) d.note(chose(r.names[p.at], wanted));
    }
    return r ?? { tag: '' };
  }

  /** Custom dropdown (ARIA combobox / listbox: Radix, Headless UI, MUI, React-Select): open, find the option by name, click it, check. */
  async function selectCustom(d: PageDriver, id: number, wanted: string, tag: string): Promise<void> {
    const c = await d.call<any>('comboInfo', id);
    if (c.disabled) throw new AwError('bad_request', 'that dropdown is disabled');
    if (c.leaves) throw new AwError('bad_request', 'that is a link to another page, not a drop-down', 'click it to follow it');
    if (!c.open) await click(d, id);
    const t0 = Date.now();
    let typed = 0;
    let f: any;
    let seen = '';
    let loose = false;
    let p: ReturnType<typeof pickOption> = {};
    for (;;) {
      f = await d.call<any>('findOptions', c.t, wanted).catch((e) => {
        // the click led away: said, and never tried again
        if (e instanceof AwError && e.code === 'stale') throw new AwError('bad_request', `that is a ${tag}, not a select, and clicking it changed the page`, 'read the page to see where it led');
        throw e;
      });
      if (f.n) break;
      // no option of that very name: one that can only be meant, once the list stands still (more may be on their way in)
      const names = f.names.join('\n');
      p = names && names === seen ? pickOption(f.names, wanted) : {};
      seen = names;
      const now = Date.now();
      if (p.at !== undefined && now - t0 > 200 && (!c.input || (typed && now - typed > 250))) {
        const exact = await d.call<any>('findOptions', c.t, f.names[p.at]);
        if (exact.n) {
          f = exact;
          loose = true;
          break;
        }
      }
      if (now - t0 > 1500) break;
      // a searchable box lists nothing (or the wrong things) until something is typed
      if (c.input && !typed && now - t0 > 250) {
        typed = now;
        await d.call('focus', c.t);
        await typeKeys(d, wanted);
        continue;
      }
      await sleep(60);
    }
    if (!f.n) {
      if (c.input && !f.count) {
        // no list came: a field to type in, and that is what is done
        await fill(d, c.t, wanted);
        d.note(`that is a text field, not a list: typed "${clip(wanted, 60)}"`);
        return;
      }
      // a step that fails leaves the field as it was
      if (typed) await fill(d, c.t, c.value).catch(() => {});
      if (!f.count) throw new AwError('bad_request', `that is a ${tag}, not a select, and clicking it opened no list of options`, 'click it and read the page to see what it does');
      const no = noOption(p, f.names, wanted);
      throw new AwError('bad_request', no.msg, no.hint);
    }
    if (f.disabled) throw new AwError('bad_request', `option "${clip(f.label, 60)}" is disabled`);
    await click(d, f.n);
    let v: any;
    for (let i = 0; i < 6; i++) {
      await sleep(i ? 60 : 30);
      v = await d.call<any>('comboShows', c.t, f.n, f.label).catch(() => ({ ok: true }));
      if (v.ok) break;
    }
    if (!v.ok) d.note(`clicked option "${clip(f.label, 60)}" but the control still reads "${clip(String(v.shows ?? ''), 60)}"; it may not have taken`);
    else d.note(loose ? chose(f.label, wanted) : `chose option "${clip(f.label, 80)}"`);
  }

  /** A slider or stepper made of divs (ARIA): moved with the arrow keys, the one way in they all share, until it stands at the value. */
  async function slide(d: PageDriver, id: number, wanted: string): Promise<void> {
    const to = parseFloat(wanted.replace(/[^\d.+-]/g, ''));
    let v = await d.call<any>('slideAt', id);
    if (to < v.min || to > v.max) throw new AwError('bad_request', `${clip(wanted, 40)} is outside what it takes`, `from ${v.min} to ${v.max}; it is at ${v.text}`);
    let keys = ['ArrowUp', 'ArrowDown'];
    let presses = 0;
    /** one key press or several towards the value; how far that moved it */
    const move = async (n: number): Promise<number> => {
      const was = v.now;
      for (let i = 0; i < n; i++) await pressKeys(d, keys[to > was ? 0 : 1]);
      presses += n;
      await sleep(25);
      v = await d.call<any>('slideAt', id);
      return (v.now - was) * Math.sign(to - was);
    };
    while (Number.isFinite(to) && Number.isFinite(v.now) && v.now !== to && presses < 2000) {
      const left = Math.abs(to - v.now);
      const step = await move(1);
      if (step <= 0) {
        // these keys do nothing to it, or it runs the other way
        if (keys[0] === 'ArrowRight') break;
        keys = step ? keys.reverse() : ['ArrowRight', 'ArrowLeft'];
        continue;
      }
      if (step >= left) break; // there, or as near as its steps let it
      await move(Math.min(1000, Math.floor((left - step) / step + 1e-6)));
      if (Math.abs(to - v.now) < step - 1e-6) break;
    }
    if (!presses && v.now !== to) {
      // it stands at no number yet (a part of a date field): the keys as a person types them
      await typeKeys(d, wanted.trim());
      await sleep(25);
      v = await d.call<any>('slideAt', id);
    }
    if (v.now !== to) d.note(`it now stands at ${clip(v.text, 60) || 'no value'}`);
  }

  async function fill(d: PageDriver, id: number, value: string, keys?: boolean, hops = 0): Promise<void> {
    const text = String(value ?? '');
    const p = await d.call<any>('prepFill', id, text);
    // the target only stands for a field: a wrapper or label around it, or a button that opens it
    if (p.to && hops < 2) return fill(d, p.to, value, keys, hops + 1);
    if (p.opens || p.to) {
      if (hops) throw new AwError('bad_request', 'that cannot be filled', 'click it and read the page to see what it opens');
      await click(d, id);
      let to = 0;
      for (const end = Date.now() + 1500; !to && Date.now() < end; ) {
        await sleep(80);
        to = (await d.call<any>('openedField', id).catch(() => ({ to: 0 }))).to;
      }
      if (!to) throw new AwError('bad_request', 'that is a button, and clicking it opened no field to type in', 'read the page to see what it did');
      d.note('clicked it and typed into the field it opened');
      return fill(d, to, value, keys, 2);
    }
    if (p.kind === 'select') {
      await selectNative(d, id, text);
      return;
    }
    if (p.kind === 'set') {
      if (p.value !== text && p.type !== 'range' && p.type !== 'color') d.note(`the ${p.type} field did not accept "${clip(text, 60)}"; it now reads "${clip(String(p.value), 60)}"`);
      return;
    }
    if (p.kind === 'slide') return slide(d, id, text);
    const want = p.multiline ? text.replace(/\r\n?/g, '\n') : text.replace(/[\r\n]+/g, '');
    if (p.sink) {
      // an editor (Monaco, CodeMirror, a terminal) with a text of its own: all of it is selected, then written over
      await pressKeys(d, process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
      await (want ? d.s.send('Input.insertText', { text: want }) : pressKeys(d, 'Backspace'));
      return;
    }
    // Typing replaces the selection made by prepFill, and fires the same events a keyboard would.
    // keys=1, or an autocomplete box (role=combobox / aria-autocomplete): one key event per character
    if (want && (keys || (keys === undefined && p.combo && !p.secret && want.length <= 80))) await typeKeys(d, want, id);
    else if (want) await d.s.send('Input.insertText', { text: want });
    else if (!p.empty) await pressKeys(d, 'Backspace');
    let got = String((await d.call<any>('fieldValue', id)).value ?? '');
    const same = (a: string, b: string) => a === b || a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
    if (!same(got, want)) {
      const limited = p.max > 0 && want.length > p.max && got === want.slice(0, p.max);
      // Nothing we typed is there at all (focus was stolen, or the field ignores typing): write it directly.
      if (!limited && want && !got.includes(want.slice(0, Math.min(3, want.length)))) {
        got = String((await d.call<any>('forceValue', id, want)).value ?? '');
        if (same(got, want)) {
          d.note('typing did not reach the field; its value was set directly');
          return;
        }
      }
      if (p.secret) d.note('the field did not keep exactly what was typed');
      else if (limited) d.note(`the field holds at most ${p.max} characters; it now reads "${clip(got, 80)}"`);
      else d.note(`the field now reads "${clip(got, 80)}"`);
    }
  }

  async function check(d: PageDriver, id: number, on: boolean): Promise<void> {
    const st = await d.call<any>('checkState', id);
    if (st.kind === 'none') {
      const b = await d.call<any>('boxIn', id);
      if (b.to && (await d.call<any>('checkState', b.to)).kind !== 'none') return check(d, b.to, on);
      // a filter drawn as a box that is really a link to the filtered page
      if (b.link && on) {
        await click(d, id, true);
        d.note('that is a link, not a check box: followed it');
        return;
      }
    }
    if (st.kind === 'none') throw new AwError('bad_request', 'that element cannot be checked', 'check works on checkboxes, radio buttons and switches');
    if (st.disabled) throw new AwError('bad_request', `that ${st.kind === 'aria' ? 'control' : st.kind} is disabled`);
    if (st.on === on) return;
    if (st.kind === 'radio' && !on) throw new AwError('bad_request', 'a radio button cannot be unchecked', 'check another option of the group instead');
    await click(d, id, true);
    const after = await d.call<any>('checkState', id);
    if (after.on === on) return;
    if (after.kind === 'aria') {
      // custom switches often update on the next frame
      await sleep(120);
      if ((await d.call<any>('checkState', id)).on === on) return;
      d.note('the control did not change state after the click');
      return;
    }
    const r = await d.call<any>('forceCheck', id, on);
    if (r.ok && r.on === on) d.note('the click did not change it; its state was set directly');
    else d.note('the control did not change state');
  }

  async function hover(d: PageDriver, id: number): Promise<void> {
    if (caps && !caps.coords) {
      await d.call('hoverSynth', id);
      return;
    }
    const a = await d.call<any>('aim', id, false).catch((e) => {
      // a disabled control can still be hovered (tooltips explain why it is disabled)
      if (e instanceof AwError && e.code === 'bad_request') return { ok: false, by: 'nothing' };
      throw e;
    });
    if (a.ok) {
      await d.s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y, button: 'none', buttons: 0, pointerType: 'mouse' });
      return;
    }
    await d.call('hoverSynth', id);
    if (a.by && a.by !== 'nothing') d.note(`the target was covered by ${a.by}; hover events were sent by script`);
  }

  /** A mouse-wheel turn at a point: what canvas UIs (maps, editors) listen to. Positive dy scrolls down. */
  async function wheel(d: PageDriver, dy: number, x?: number, y?: number): Promise<void> {
    need('coords', 'a mouse-wheel turn');
    const v = d.viewport;
    await d.s.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: x ?? Math.round(v.width / 2), y: y ?? Math.round(v.height / 2), deltaX: 0, deltaY: dy, pointerType: 'mouse' });
    await sleep(60); // let the page act on it (smooth scrolling, a zoom animation)
  }

  async function scroll(d: PageDriver, to: 'bottom' | 'top' | number, deadline: number, textMs?: number): Promise<void> {
    const before = await d.call<any>('scroll', to);
    if (to !== 'bottom') return;
    // lazy lists load when their end comes into view: let that happen, then see whether the page grew
    await d.settle({ deadline: settleBy(deadline), since: Date.now(), textMs });
    const after = await d.call<any>('scrollInfo').catch(() => undefined);
    if (after && after.h <= before.h + 2) d.note('reached the end of the page; nothing more loaded');
    else if (after) d.note(`more content loaded (page height ${Math.round(before.h)} → ${Math.round(after.h)} px)`);
  }

  /** The start of the page, for a timeout message: what is there instead of what was awaited. */
  async function glance(d: PageDriver): Promise<string> {
    const text = await d.run<string>('__awh.glance()', { timeoutMs: 2000 }).catch(() => '');
    return `The page shows ${d.url}: ${text ? `"${text}"` : '(no text)'}`;
  }

  /**
   * For waits on text: true once the page has been loaded, its network quiet and its DOM unchanged for `ms`. Text that
   * has not appeared by then is not coming (a wrong word, a page that needs a click), so the wait can stop early.
   */
  function idleWatch(d: PageDriver, ms: number | undefined): () => Promise<boolean> {
    if (!ms) return async () => false;
    let dom = -2;
    let changed = Date.now();
    return async () => {
      const n = await d.domCount();
      const now = Date.now();
      if (n !== dom) {
        changed = now;
        dom = n;
      }
      return now - changed >= ms && d.netQuietFor() >= ms;
    };
  }

  /**
   * For waits on text: true once what was waited for is not coming. The page is at rest, or has gone on for a while without
   * writing a new word, and nothing is under way that could: no answer due, no question to a socket open, no "Loading…".
   */
  function missWatch(d: PageDriver, ms: number | undefined): () => Promise<boolean> {
    if (!ms) return async () => false;
    const started = Date.now();
    const quiet = idleWatch(d, QUIET_MS);
    return async () => {
      const still = await d.wordsStill();
      const rest = await d.rested(ms);
      if (!(rest || (await quiet()) || (still >= CHATTER_MS && Date.now() - Math.max(started, d.actedAt) >= CHATTER_MS && !d.answerDue(1000, ANSWER_MS)))) return false;
      // something says it is still working on it: that is believed for a while
      const waited = Date.now() - Math.max(started, d.actedAt);
      return !(waited < ANSWER_MS && d.asksSocket()) && !(waited < WORKING_MS && (await d.saysWorking()));
    };
  }

  async function wait(d: PageDriver, a: Extract<Action, { do: 'wait' }>, deadline: number, out: Out): Promise<void> {
    const started = Date.now();
    const holds = d.holds;
    // a request of the step before is held for the user's approval: what is waited for will not come
    const stopped = () => {
      if (d.holds !== holds) throw new AwError('policy', 'held for approval');
    };
    const end = Math.min(settleBy(deadline), a.ms !== undefined ? started + Math.max(0, a.ms) : Infinity);
    const seconds = () => Math.max(1, Math.round((Date.now() - started) / 1000));
    if (a.any || a.gone || a.url || a.state) {
      // several conditions at once: look every 100 ms until all hold
      const urlOk = a.url ? urlMatcher(a.url) : () => true;
      const wantsPage = !!(a.any || a.gone || a.state);
      const idle = missWatch(d, a.idleMs);
      let st = '';
      for (let i = 0; ; i++) {
        let ok = urlOk(d.url);
        if (ok && wantsPage) {
          try {
            const r = await d.run<{ ok: boolean; hit?: string; st?: string }>(`__awh.probe(${JSON.stringify({ any: a.any, gone: a.gone, n: a.n, state: a.state })})`, { timeoutMs: 3000 });
            ok = !!r.ok;
            if (ok && r.hit !== undefined) out.value = r.hit;
            if (r.st) st = r.st;
          } catch (e) {
            if (e instanceof AwError && e.code === 'gone') throw e;
            ok = false; // the page navigated or was busy: look again
          }
        }
        if (ok) return;
        if (d.crashed) throw new AwError('gone', d.crashed);
        stopped();
        const left = end - Date.now();
        if (left <= 0) break;
        if (i % 5 === 4 && (await idle())) break;
        await sleep(Math.min(100, left));
      }
      const asked = [
        a.any ? (a.any.length === 1 ? `"${clip(a.any[0], 60)}" to appear` : `any of ${a.any.map((t) => `"${clip(t, 30)}"`).join(', ')} to appear`) : '',
        a.gone ? `"${clip(a.gone, 60)}" to go away` : '',
        a.url ? `the URL to match ${clip(a.url, 60)}` : '',
        a.state ? `[${a.n}] to be ${a.state}${st ? ` (it is ${st})` : ''}` : '',
      ].filter(Boolean).join(' and ');
      const quiet = a.idleMs && end - Date.now() > 0 ? '; nothing more is on its way' : '';
      const again = a.any?.length === 1 ? `wait(${quote(clip(a.any[0], 40))}, timeout=30)` : a.gone ? `wait(gone=${quote(clip(a.gone, 40))}, timeout=30)` : 'the same wait with timeout=30';
      // (a wait that ran its time is told how to go on by the runtime, which knows what the call has left: waitMissed)
      throw new AwError('timeout', `waited ${seconds()} s for ${asked}${quiet}. ${await glance(d)}`, quiet ? `read() shows the page; ${again} waits the full time` : 'read() shows the page');
    }
    if (!a.text) {
      if (!a.ms) return;
      for (let left = end - Date.now(); left > 0; left = end - Date.now()) {
        if (d.crashed) throw new AwError('gone', d.crashed);
        stopped();
        if (a.idleMs && (await d.rested(a.idleMs))) return;
        await sleep(Math.min(a.idleMs ? 100 : left, left));
      }
      return;
    }
    const idle = missWatch(d, a.idleMs);
    // with an idle limit, look in short slices so a page that has gone quiet is noticed
    const slice = a.idleMs ? 300 : 1000;
    for (;;) {
      const left = end - Date.now();
      if (left <= 0) break;
      stopped();
      try {
        if (await d.run<boolean>(`__awh.waitText(${JSON.stringify(a.text)},${Math.min(left, slice)})`, { awaitPromise: true, timeoutMs: Math.min(left, slice) + 2000 })) return;
      } catch (e) {
        if (!(e instanceof AwError) || (e.code !== 'internal' && e.code !== 'timeout')) throw e;
        await sleep(50); // the page navigated or was busy; keep looking until time is up
      }
      if (await idle()) {
        throw new AwError('timeout', `"${clip(a.text, 60)}" did not appear, and nothing more is on its way. ${await glance(d)}`, `read() shows what is there instead; wait(${quote(clip(a.text, 40))}, timeout=30) waits the full time`);
      }
    }
    throw new AwError('timeout', `"${clip(a.text, 60)}" did not appear within ${seconds()} s. ${await glance(d)}`, 'read the page to see what is there instead');
  }

  async function back(d: PageDriver): Promise<void> {
    const h = await d.s.send<{ currentIndex: number; entries: { id: number; url: string }[] }>('Page.getNavigationHistory');
    let i = h.currentIndex - 1;
    while (i >= 0 && /^about:blank$/i.test(h.entries[i].url)) i--;
    if (i < 0) throw new AwError('bad_request', 'there is no earlier page in this tab', 'open the URL you want instead');
    await d.s.send('Page.navigateToHistoryEntry', { entryId: h.entries[i].id });
  }

  async function forward(d: PageDriver): Promise<void> {
    const h = await d.s.send<{ currentIndex: number; entries: { id: number; url: string }[] }>('Page.getNavigationHistory');
    const e = h.entries[h.currentIndex + 1];
    if (!e) throw new AwError('bad_request', 'there is no later page in this tab', 'forward() only follows back()');
    await d.s.send('Page.navigateToHistoryEntry', { entryId: e.id });
  }

  async function upload(d: PageDriver, id: number, files: { name: string; mime: string; data: string }[]): Promise<void> {
    need('upload', 'uploading a file');
    if (!Array.isArray(files) || !files.length) throw new AwError('bad_request', 'upload needs at least one file');
    let total = 0;
    const dir = mkdtempSync(join(tmpdir(), 'agentsurf-upload-'));
    d.tmpDirs.push(dir); // kept until the context goes: the page reads the files when the form is sent
    const paths: string[] = [];
    const seen = new Set<string>();
    for (const f of files) {
      const bytes = Buffer.from(String(f.data ?? ''), 'base64');
      total += bytes.length;
      if (total > 64 * 1024 * 1024) throw new AwError('too_large', 'uploads are limited to 64 MB per call');
      let name = basename(String(f.name || 'file').replace(/\\/g, '/')).replace(/[\u0000-\u001f]/g, '') || 'file';
      while (seen.has(name)) name = '_' + name;
      seen.add(name);
      const p = join(dir, name);
      writeFileSync(p, bytes);
      paths.push(p);
    }
    if (!(await d.call<boolean>('alive', id))) throw new AwError('stale', 'that element is no longer on the page');
    const target = await d.run<any>(`__awh.fileInput(${JSON.stringify(id)})`, { byValue: false });
    if (target && target.objectId) {
      await d.s.send('DOM.setFileInputFiles', { files: paths, objectId: target.objectId });
      void d.s.send('Runtime.releaseObject', { objectId: target.objectId }).catch(() => {});
      return;
    }
    // Not a file input: it is probably the button that opens the chooser. Press it and answer the chooser.
    const opened = new Promise<any>((resolve) => {
      d.chooser = resolve;
      setTimeout(() => resolve(undefined), 2500);
    });
    await click(d, id);
    const ch = await opened;
    d.chooser = undefined;
    if (!ch || !ch.backendNodeId) throw new AwError('bad_request', 'that element is not a file input and did not open a file chooser', 'target the file input, or the button that opens it');
    await d.s.send('DOM.setFileInputFiles', { files: ch.mode === 'selectMultiple' ? paths : paths.slice(0, 1), backendNodeId: ch.backendNodeId });
  }

  /** Drop files on an element with the drag events a person's drop would send. */
  async function drop(d: PageDriver, id: number, files: { name: string; mime: string; data: string }[]): Promise<void> {
    if (!Array.isArray(files) || !files.length) throw new AwError('bad_request', 'drop needs at least one file');
    const r = await d.call<any>('drop', id, files);
    if (r && r.ok && !r.accepted) d.note(`the ${r.tag} did not cancel dragover, so it may not accept dropped files; the events were sent anyway`);
  }

  /** Write a file the agent asked to keep next to the session's downloads and say where it is. */
  function keep(d: PageDriver, bytes: Buffer, stem: string, ext: string): string {
    const dir = d.downloadDir || mkdtempSync(join(tmpdir(), 'agentsurf-files-'));
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${stem}-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}.${ext}`);
    writeFileSync(path, bytes);
    return `${path} (${bytes.length} bytes)`;
  }

  async function shot(d: PageDriver, a: Extract<Action, { do: 'shot' }>, out: Out): Promise<Loaded['image'] | undefined> {
    if (a.pdf) need('pdf', 'a PDF of the page');
    else need('pixels', 'a screenshot');
    if (a.pdf) {
      let r: { data: string };
      try {
        d.tellPictures(await d.showPictures({ css: true }));
        r = await d.s.send<{ data: string }>('Page.printToPDF', { printBackground: true, preferCSSPageSize: true }, 30_000);
      } finally {
        await d.restorePictures();
      }
      out.file = { mime: 'application/pdf', data: r.data };
      return undefined;
    }
    const MAX_W = 1024;
    if (a.w !== undefined) await relayout(d);
    const at = a.full ? await d.run<number[]>('[scrollX,scrollY]') : undefined;
    try {
      return await capture(d, a, out, MAX_W);
    } finally {
      await d.restorePictures();
      if (at && tallWindows.delete(d)) {
        await tallWindow(d, d.viewport.height);
        tallWindows.delete(d);
        await d.run(`scrollTo({left:${at[0]},top:${at[1]},behavior:'instant'})`);
      }
    }
  }

  /**
   * A page longer than this is captured whole in a window as tall as the picture: asked for what lies beyond the window, the
   * browser never answers on some long pages (Wikipedia's), and the page is lost.
   */
  const LONG_PAGE = 16_000;
  const tallWindows = new WeakSet<PageDriver>();
  async function tallWindow(d: PageDriver, height: number): Promise<void> {
    const e = d.ctx?.emulate;
    tallWindows.add(d);
    await d.s.send('Emulation.setDeviceMetricsOverride', { width: d.viewport.width, height, deviceScaleFactor: e?.dpr ?? 1, mobile: !!e?.mobile });
    await d.run("scrollTo({left:0,top:0,behavior:'instant'})");
    await relayout(d);
  }

  async function capture(d: PageDriver, a: Extract<Action, { do: 'shot' }>, out: Out, MAX_W: number): Promise<Loaded['image'] | undefined> {
    let clipRect: { x: number; y: number; width: number; height: number; scale: number } | undefined;
    // only for what reaches past the visible part: on some long pages (Wikipedia's) the browser never answers that request
    let beyond = false;
    const view = async (): Promise<{ pageX: number; pageY: number }> => {
      const m = await d.s.send<any>('Page.getLayoutMetrics');
      const v = m.cssVisualViewport ?? m.visualViewport;
      return { pageX: v?.pageX ?? 0, pageY: v?.pageY ?? 0 };
    };
    // the pictures this one shows come first: they decide where everything else is
    const see = async (box: { x: number; y: number; w: number; h: number }) => d.tellPictures(await d.showPictures({ box, css: true }));
    if (a.n !== undefined) {
      await see(await d.call<any>('rect', a.n));
      const r = await d.call<any>('rect', a.n);
      if (r.w < 1 || r.h < 1) throw new AwError('bad_request', 'that element has no visible box to capture');
      clipRect = { x: Math.max(0, r.x), y: Math.max(0, r.y), width: r.w, height: Math.min(r.h, 6000), scale: Math.min(1, MAX_W / r.w) };
      const at = await view();
      beyond = r.x < at.pageX || r.y < at.pageY || r.x + r.w > at.pageX + d.viewport.width || r.y + clipRect.height > at.pageY + d.viewport.height;
    } else if (a.full) {
      const content = async (): Promise<{ width: number; height: number }> => {
        const m = await d.s.send<any>('Page.getLayoutMetrics');
        return m.cssContentSize ?? m.contentSize;
      };
      const long = (await content()).height > LONG_PAGE;
      if (long) await tallWindow(d, 8000);
      await see({ x: 0, y: 0, w: 20_000, h: 8000 });
      const size = await content();
      const height = Math.min(size.height, 8000);
      if (size.height > height) d.note(`the page is ${Math.round(size.height)} px tall; the screenshot shows the first ${height} px`);
      clipRect = { x: 0, y: 0, width: size.width, height, scale: Math.min(1, MAX_W / size.width) };
      beyond = !long;
    } else {
      const v = d.viewport;
      const at = await view();
      await see({ x: at.pageX, y: at.pageY, w: v.width, h: v.height });
      const vv = await view();
      clipRect = { x: vv.pageX, y: vv.pageY, width: v.width, height: v.height, scale: Math.min(1, MAX_W / v.width) };
    }
    // a file is full size; so is a picture at a width of its own (shot(widths=…)) that is not also a file
    const small = a.w !== undefined && !a.file ? 1 : clipRect.scale;
    const take = (format: string, quality: number | undefined, scale: number) =>
      d.s.send<{ data: string }>('Page.captureScreenshot', { format, ...(format === 'png' ? {} : { quality: quality ?? 80 }), clip: { ...clipRect, scale }, captureBeyondViewport: beyond, optimizeForSpeed: true });
    let r: { data: string } | undefined;
    try {
      // element numbers are drawn for this picture only and taken off again before anything else happens
      if (a.labels?.length) await labelsOn(d, a.labels, { x: clipRect.x, y: clipRect.y, w: clipRect.width, h: clipRect.height });
      if (a.file) out.file = { mime: `image/${a.file.type}`, data: (await take(a.file.type, a.file.quality, 1)).data };
      if (!a.quiet) r = await take('jpeg', 60, small);
    } finally {
      if (a.labels?.length) await labelsOff(d);
    }
    return r && { mime: 'image/jpeg', data: r.data };
  }

  /** js() that reads a picture gets the real one; js() that measures is told when a picture has the blank one's size. */
  async function picturesForJs(d: PageDriver, code: string): Promise<void> {
    if (d.picturesBlocked && PICTURE_JS.test(code)) return void (await d.showPictures({ max: 100 }));
    const measure = MEASURE_JS.test(code);
    if (measure || FONT_JS.test(code)) await d.waitFonts();
    const n = measure && d.picturesBlocked ? await d.blankSized() : 0;
    if (n) d.warn(`${n} picture${n === 1 ? ' on this page is' : 's on this page are'} not loaded and measure${n === 1 ? 's' : ''} 24x24; shot() loads the ones in view, then measure again`);
  }

  async function perform(slot: Slot<PageDriver>, action: Action, deadline: number, out: Out): Promise<Loaded['image'] | undefined> {
    const d = slot.data;
    switch (action.do) {
      case 'click':
        slot.committed = true;
        await click(d, action.n, false, { count: action.count, button: action.button });
        return;
      case 'drag':
        slot.committed = true;
        await drag(d, action.n, action.to);
        return;
      case 'js':
        d.scripted = true;
        if (!action.ro) slot.committed = true;
        await picturesForJs(d, action.code);
        await d.watchPresses();
        // (a script that waits for its own request, held for approval, would wait for the user)
        out.value = await d.untilHeld(() => d.evalJs(action.code));
        return;
      case 'held':
        slot.committed = true;
        out.value = await d.sendHeld(deadline);
        return;
      case 'log':
        out.value = await d.readLog(action);
        return;
      case 'dialog':
        await d.setDialogAnswer({ accept: action.accept, text: action.text ?? '' });
        return;
      case 'handoff': {
        // Only the extension can bring the tab forward and notify; on a plain debugging port the person is told by the caller.
        await slot.browser.cdp.send('Agentsurf.handoff', { targetId: slot.targetId, message: action.message }, { timeoutMs: 8000 }).catch(() => {});
        const sig = () => d.run<string>('location.href+"|"+document.title+"|"+(document.body?document.body.innerText.length:0)', { timeoutMs: 3000 }).catch(() => '');
        const before = await sig();
        const end = Math.min(deadline - 2500, Date.now() + action.waitMs);
        let changed = false;
        let last = before;
        let stableAt = 0;
        while (Date.now() < end) {
          await sleep(400);
          const now = await sig();
          if (now && now !== before) changed = true;
          if (changed) {
            // wait for the page to stop moving: the person may still be mid-way (a redirect chain after signing in)
            if (now !== last) stableAt = Date.now();
            else if (Date.now() - stableAt > 1500) break;
          }
          last = now;
        }
        if (changed) await slot.browser.cdp.send('Agentsurf.handoffDone', { targetId: slot.targetId }, { timeoutMs: 3000 }).catch(() => {});
        out.value = changed ? 'changed' : 'unchanged';
        return;
      }
      case 'forward':
        slot.committed = true;
        await forward(d);
        return;
      case 'fill':
        slot.committed = true;
        await fill(d, action.n, action.value, action.keys);
        return;
      case 'point':
        need('coords', 'clicking at a point');
        slot.committed = true;
        await mouseClick(d, action.x, action.y, { count: action.count, button: action.button });
        return;
      case 'wheel':
        await wheel(d, action.dy, action.x, action.y);
        return;
      case 'select': {
        slot.committed = true;
        const r = await selectNative(d, action.n, String(action.value ?? ''));
        if (r.custom) await selectCustom(d, action.n, String(action.value ?? ''), r.tag);
        return;
      }
      case 'check':
        slot.committed = true;
        await check(d, action.n, !!action.on);
        return;
      case 'press':
        if (action.n !== undefined) await d.call('focus', action.n);
        parseChord(action.key); // reject a bad key before anything is sent
        slot.committed = true;
        if (outcome.has(d)) await beginPulse(d, d.eventCount());
        await pressKeys(d, action.key);
        return;
      case 'hover':
        await hover(d, action.n);
        return;
      case 'scroll':
        await scroll(d, action.to, deadline, d.ctx?.agent ? TEXT_STILL_MS : undefined);
        return;
      case 'wait':
        await wait(d, action, deadline, out);
        return;
      case 'drop':
        slot.committed = true;
        await drop(d, action.n, action.files);
        return;
      case 'har': {
        const h = await d.har(!!action.bodies);
        out.value = `saved HAR (${h.count} request${h.count === 1 ? '' : 's'}): ` + keep(d, Buffer.from(h.text, 'utf8'), fileStem(action.name), 'har');
        return;
      }
      case 'back':
        slot.committed = true;
        await back(d);
        return;
      case 'upload':
        slot.committed = true;
        await upload(d, action.n, action.files);
        return;
      case 'shot':
        return shot(d, action, out);
      case 'probe':
        if (action.what === 'overflow' || action.what === 'controls' || action.what === 'audit') need('layout', action.what === 'audit' ? 'an accessibility audit' : 'an overflow check');
        if (action.what === 'imgdiff') need('pixels', 'comparing images');
        // a layout without its pictures is another layout
        if (action.what === 'overflow' || action.what === 'audit' || action.what === 'controls' || (action.what === 'locate' && action.args?.measureOverflow)) {
          if (d.picturesBlocked) await d.showPictures();
          else await d.waitFonts();
        }
        out.value = await runCheck(d, action);
        return;
      case 'record':
        need('pixels', 'recording the screen');
        if (action.op === 'start' && d.picturesBlocked) await d.showPictures();
        out.value = action.op === 'start' ? await recordStart(d, action.name) : await recordStop(d);
        return;
      default:
        throw new AwError('bad_request', `unknown action "${(action as { do: string }).do}"`);
    }
  }

  // ───────────────────────────── engine ─────────────────────────────

  return {
    tier,
    caps,

    async available() {
      if (pool.current()) return true;
      if (opts.spawnServe) return true; // the owner of the server (src/engines/lightpanda) decides availability
      if (opts.endpoint) {
        // reachable means: something answers the DevTools handshake there right now
        try {
          const cdp = await connect(opts.endpoint, 3000);
          try {
            await cdp.send('Browser.getVersion', undefined, { timeoutMs: 3000 });
            return true;
          } finally {
            cdp.close('probe done');
          }
        } catch {
          return false;
        }
      }
      const exe = opts.executable ?? findBrowser(opts.env);
      if (!exe) return false;
      try {
        accessSync(exe, constants.X_OK);
        return statSync(exe).isFile();
      } catch {
        return false;
      }
    },

    async open(ctx: SessionCtx, req: NavRequest): Promise<Loaded> {
      const t0 = performance.now();
      const method = req.method === 'POST' ? 'POST' : 'GET';
      // Ask before a browser is even involved.
      const v = await ctx.guard.checkUrl(req.url, method === 'POST' ? 'submit' : 'open');
      if (!v.ok) throw new AwError('policy', v.reason);
      n.opens++;
      return serve(ctx, async (slot, fresh, deadline) => {
        const d = slot.data;
        const bytes0 = d.bytes;
        d.pending = undefined; // a new page: whatever a lazy action set off on the old one is over
        if (fresh) await hydrate(d, ctx);
        else {
          await span('sync', async () => {
            await d.begin(ctx);
            await Promise.all([d.cookiesIn(ctx), d.storageIn(ctx)]);
          });
        }
        if (v.warn) d.note(clip(v.warn, 200));
        const reshape = method === 'POST' || req.headers ? { method, body: req.body, contentType: req.contentType, headers: req.headers } as const : undefined;
        if (method === 'POST') slot.committed = true;
        // the page as plain HTTP just fetched it: not asked for again (the user's own profile has cookies that fetch did not)
        const have = !reshape && !driverOpts.shared && !driverOpts.lightpanda && !ctx.net ? req.have : undefined;
        d.expect(req.url, reshape, have);
        await span('nav', () => d.navigate(req.url, req.referer, deadline));
        if (req.enough && (await d.parsed(settleBy(deadline)))) {
          const early = await finish(d, ctx, t0, bytes0, deadline).catch(() => undefined);
          if (early?.doc && req.enough(early.doc)) return early;
        }
        const quick = ctx.agent && method === 'GET' && !driverOpts.shared && !driverOpts.lightpanda &&
          opts.netQuietMs === undefined && opts.domQuietMs === undefined;
        await d.settle({ deadline: settleBy(deadline), textMs: ctx.agent ? TEXT_STILL_MS : undefined,
          readyText: quick ? req.readyText : undefined, staticRead: quick && req.staticRead });
        return finish(d, ctx, t0, bytes0, deadline, undefined, undefined, false, true);
      });
    },

    async act(ctx: SessionCtx, action: Action, o?: ActOptions): Promise<Loaded> {
      const t0 = performance.now();
      if (!pool.live(ctx.id) && !ctx.url) throw new AwError('gone', 'this session has no live page', 'open a URL first');
      n.acts++;
      return serve(ctx, async (slot, fresh, deadline) => {
        const d = slot.data;
        const bytes0 = d.bytes;
        if (fresh) {
          if (!ctx.url) throw new AwError('gone', 'this session has no live page', 'open a URL first');
          await hydrate(d, ctx);
          await rehydrate(d, ctx, deadline);
        } else {
          await span('sync', async () => {
            await d.begin(ctx);
            await Promise.all([d.cookiesIn(ctx), d.storageIn(ctx)]);
          });
          // a navigation that failed left the browser's error page here; the agent was shown the page before it
          if (/^chrome-error:/i.test(d.url) && ctx.url && action.do !== 'back') await rehydrate(d, ctx, deadline);
        }
        if (action.do === 'signin') {
          if (opts.args?.includes('--ignore-certificate-errors') || fresh || tier !== 'chrome' || !driverOpts.endsWithUs || slot.browser.noSandbox || ctx.own)
            throw new AwError('unsupported', 'Sign-in needs a live tab in AgentSurf’s own sandboxed Chromium.');
          if (isRecording(d) || d.scripted || ctx.writes?.rehearsing)
            throw new AwError('policy', 'Use a clean tab without recording, routes, page scripts, HAR or rehearsal for sign-in.');
          if (!ctx.url || new URL(ctx.url).origin !== new URL(d.url).origin) throw new AwError('policy', 'The sign-in tab changed site.');
          const passwords = new Set<string>(), codes = new Set<string>();
          const step = new RunClock(Math.max(1, deadline - Date.now() - 4500));
          const timeout = step.signal;
          const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
          slot.committed = true; // never replay a sign-in on a replacement tab
          d.signingIn = true;
          const download = (behavior: string) => slot.browser.cdp.send('Browser.setDownloadBehavior', {
            behavior, browserContextId: d.contextId, ...(behavior === 'allow' ? { downloadPath: d.downloadDir, eventsEnabled: true } : {}),
          });
          try {
            await download('deny');
            let yggRevision: string | undefined;
            const value = await signIn(d.s, action.agent, ctx.url, signal, ({ password, code }) => {
              if (password) passwords.add(password);
              if (code) codes.add(code);
            }, revision => { yggRevision = revision; }, () => {
              const resumeStep = step.pause();
              const resumeRun = ctx.pauseForOwner?.();
              return () => { resumeStep(); resumeRun?.(); };
            });
            if (passwords.size || codes.size) {
              const [snapshot, history] = await Promise.all([
                d.s.send<FormSnapshot>('DOMSnapshot.captureSnapshot', { computedStyles: [] }),
                d.s.send<{ entries: { url: string; userTypedURL?: string }[] }>('Page.getNavigationHistory'),
              ]);
              if (passwords.size) {
                const cookies = await slot.browser.cdp.send('Storage.getCookies', { browserContextId: d.contextId });
                const text = JSON.stringify([snapshot, history, cookies, await d.call('storage')]);
                for (const v of passwords) {
                  if (text.includes(JSON.stringify(v).slice(1, -1)) || text.includes(encodeURIComponent(v))) throw new Error('reflected password');
                }
              }
              if (codes.size && codeRemains(snapshot, history.entries, codes)) throw new Error('reflected code');
              await d.s.send('Page.resetNavigationHistory');
            }
            await d.cookiesOut(ctx);
            await d.storageOut(ctx);
            return { url: d.url, status: d.doc.status || 200, method: d.doc.method, contentType: 'text/html', bytes: 0, ms: Date.now() - t0, value, yggRevision };
          } catch (e) {
            if (!passwords.size && !codes.size && e instanceof AwError) throw e;
            throw new AwError('gone', 'Sign-in stopped because the page could not be verified or cleared.');
          } finally {
            passwords.clear();
            codes.clear();
            if (d.downloadDir) await download('allow').catch(() => {});
            d.signingIn = false;
          }
        }
        if (!LOOKING[action.do]) {
          d.actDoc = d.docSeq;
          if (action.do !== 'held') d.forgetPresses();
        }
        if (action.do === 'held' && action.op !== 'send') {
          if (action.op === 'keep') d.keepHeld();
          else await d.dropHeld();
          return { url: d.url, status: d.doc.status || 200, method: d.doc.method, contentType: d.doc.mime || 'text/html', bytes: 0, ms: 0 };
        }
        // a read-only look (a check, the element search): no settling, no fresh read of the page
        if ((action.do === 'probe' || (action.do === 'js' && action.ro)) && !fresh) {
          const out: Out = {};
          // never look at the old document of a navigation a lazy action already started ('activity' asks only whether
          // anything happened, and must not wait)
          if (d.pending && !(action.do === 'probe' && action.what === 'activity')) await d.land(settleBy(deadline));
          await span(action.do === 'js' ? 'act' : action.what === 'locate' ? 'locate' : 'checks', () => perform(slot, action, deadline, out));
          return { url: d.url, status: d.doc.status || 200, method: d.doc.method, contentType: d.doc.mime || 'text/html', bytes: 0, ms: Math.round(performance.now() - t0), value: out.value, warn: d.takeWarnings() };
        }
        d.setActing(true);
        const since = Date.now();
        const out: Out = {};
        if (o?.lazy && LAZY[action.do]) {
          // Lazy: dispatch, wait only for a navigation it started to commit, and leave settling and reading to the
          // caller's next step (which catches up: RunCtx.catchUp in src/runtime.ts). Events stay queued for that read.
          const mark = d.mark();
          await d.markDom(mark);
          await span('act', () => perform(slot, action, deadline, out));
          d.actedAt = Date.now();
          await span('land', () => d.land(settleBy(deadline), mark));
          d.pending = mark;
          if (d.policy) {
            d.pending = undefined;
            throw new AwError('policy', d.policy.reason);
          }
          return { url: d.url, status: d.doc.status || 200, method: d.doc.method, contentType: d.doc.mime || 'text/html', bytes: Math.max(0, Math.round(d.bytes - bytes0)), ms: Math.round(performance.now() - t0), lazy: true };
        }
        d.pending = undefined;
        // a wait, or a script that only looks something up, changes nothing: a page that is quiet need not be quiet once more
        const passive = !!ctx.agent && !fresh && (action.do === 'wait' || (action.do === 'js' && !!action.reads));
        const before = d.mark();
        const watched = !!o?.outcome && (action.do === 'click' || (action.do === 'press' && action.key === 'Enter'));
        if (watched) outcome.add(d);
        const image = await span(action.do === 'probe' ? (action.what === 'locate' ? 'locate' : 'checks') : action.do === 'wait' ? 'wait' : 'act', () => perform(slot, action, deadline, out)).finally(() => outcome.delete(d));
        if (!passive) d.actedAt = Date.now();
        const light = LIGHT[action.do];
        await d.settle({
          deadline: settleBy(deadline),
          since: passive ? undefined : since,
          mark: { req: before.req, nav: before.nav },
          textMs: ctx.agent ? TEXT_STILL_MS : undefined,
          netQuietMs: light ? Math.min(100, driverOpts.netQuietMs) : undefined,
          domQuietMs: light ? Math.min(100, driverOpts.domQuietMs) : undefined,
        });
        d.setActing(false);
        const p = watched ? await readPulse(d, d.eventCount()) : {};
        if (p.refused) d.note(`the form was not sent, the browser asks for: ${p.refused}`);
        const done = await finish(d, ctx, t0, bytes0, deadline, image, out.value, passive);
        if (out.file) done.file = out.file;
        return p.idle ? { ...done, idle: true } : done;
      });
    },

    async pageData(ctx: SessionCtx, again?: { id: string; url: string }): Promise<PageData[]> {
      if (!pool.live(ctx.id)) return [];
      return serve(ctx, async (slot, fresh) => {
        if (fresh) return [];
        if (!again) return slot.data.pageData();
        await slot.data.begin(ctx);
        return [await slot.data.askAgain(again.id, again.url)];
      });
    },

    async snapshot(ctx: SessionCtx, o?: SnapshotOptions): Promise<Loaded> {
      const t0 = performance.now();
      if (!pool.live(ctx.id) && !ctx.url) throw new AwError('gone', 'this session has no live page', 'open a URL first');
      n.snapshots++;
      return serve(ctx, async (slot, fresh, deadline) => {
        const d = slot.data;
        const bytes0 = d.bytes;
        if (fresh) {
          if (!ctx.url) throw new AwError('gone', 'this session has no live page', 'open a URL first');
          await hydrate(d, ctx);
          await rehydrate(d, ctx, deadline);
        } else {
          await span('sync', async () => {
            await d.begin(ctx);
            await Promise.all([d.cookiesIn(ctx), d.storageIn(ctx)]);
          });
          if (o?.settle === false) {
            // the page as it is now; only a navigation already under way is waited for (it stays pending)
            await span('land', () => d.land(settleBy(deadline)));
          } else {
            // catching up with a lazy action settles as the action itself would have: quiet windows from its start,
            // popups it opened followed
            const lazy = !!d.pending;
            d.pending = undefined;
            if (lazy) d.setActing(true);
            await d.settle({ deadline: settleBy(deadline), since: o?.since, textMs: ctx.agent ? TEXT_STILL_MS : undefined });
            d.setActing(false);
          }
        }
        return finish(d, ctx, t0, bytes0, deadline);
      });
    },

    takeGone(sessionId: string): Problem[] {
      const out: Problem[] = [];
      for (const [id, list] of gone) {
        // this session's tabs are `sid~N`; as('name') users have their own ids (`sid~name`) and keep their own problems
        if (id !== sessionId && !(id.startsWith(sessionId + '~') && /^\d+$/.test(id.slice(sessionId.length + 1)))) continue;
        out.push(...list);
        gone.delete(id);
      }
      return out;
    },
    live(sessionId: string): boolean {
      return pool.live(sessionId);
    },

    problems(sessionId: string) {
      return pool.peek(sessionId)?.problems;
    },

    async targets(): Promise<{ id: string; title: string; url: string }[]> {
      if (!driverOpts.shared) return [];
      const b = await pool.browserNow();
      const r = await b.cdp.send<{ targetInfos: { targetId: string; type: string; title: string; url: string }[] }>('Target.getTargets', undefined, { timeoutMs: 10_000 });
      const mine = new Set(pool.targetIds());
      return (r.targetInfos ?? []).filter((t) => t.type === 'page' && !mine.has(t.targetId) && /^https?:/i.test(t.url)).map((t) => ({ id: t.targetId, title: t.title, url: t.url }));
    },

    async adopt(ctx: SessionCtx, targetId: string): Promise<Loaded> {
      const t0 = performance.now();
      if (!driverOpts.shared) throw new AwError('unsupported', "taking over a tab needs the user's own browser", "engine('mine') first");
      return serve(
        ctx,
        async (slot, fresh, deadline) => {
          const d = slot.data;
          if (!fresh) throw new AwError('bad_request', 'this tab already has a page');
          await hydrate(d, ctx);
          const url = String(await d.run<string>('location.href', { timeoutMs: 5000 }).catch(() => ''));
          // the same rule as opening it: a page the guard would not open is not taken over either
          const v = await ctx.guard.checkUrl(url, 'open');
          if (!v.ok) {
            pool.kill(slot, 'policy');
            throw new AwError('policy', v.reason);
          }
          d.url = url;
          d.note("this is a tab the user shared: it is theirs, and it stays open when you are done");
          await d.settle({ deadline: settleBy(deadline) });
          return finish(d, ctx, t0, d.bytes, deadline);
        },
        targetId,
      );
    },

    async release(sessionId: string): Promise<void> {
      const interactive = driverOpts.endsWithUs && !opts.pagePerConnection && !!pool.peek(sessionId)?.ctx?.agent;
      await pool.release(sessionId, interactive);
    },

    async close(): Promise<void> {
      await pool.close();
    },

    crowded: () => pool.crowded(),

    async prewarm(pages: number, keepMs?: number): Promise<void> {
      await pool.prewarm(pages, opts.prewarmVariant ?? '', keepMs);
    },

    stats(): Record<string, number> {
      return { ...pool.stats(), ...n };
    },

    browser(): Browser | undefined {
      return pool.current();
    },
  };
}
