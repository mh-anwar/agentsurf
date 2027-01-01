// Everything the engine knows about one live page: where it is in a navigation, which requests
// are in flight, the isolated world the extractor runs in, the policy decisions made for it, and
// what happened that the agent should hear about.

import { downloadName } from '../../net/download-name.ts';
export { downloadName } from '../../net/download-name.ts';
import { SkippedAssets } from './assets.ts';
import { blankImage } from './blank.ts';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { release as osRelease } from 'node:os';
import { join } from 'node:path';
import { extractPage, nodeById, type Extracted } from '../../inpage/extract.ts';
import { registrable } from '../../net/psl.ts';
import { hash } from '../../tree.ts';
import { AwError, type CookieData, type Emulation, type EngineCaps, type ErrCode, type FetchedDoc, type SessionCtx, type Verdict } from '../../types.ts';
import { VERSION } from '../../version.ts';
import { isContextLost, type Cdp, type CdpSession } from './cdp.ts';
import { ALL_REQUESTS, ALL_RESPONSES, blockedUrls, DOCUMENT_RESPONSES, fetchPatterns, guardChecksSubresources, hasExoticHosts, sameLocalMediaOrigin } from './intercept.ts';
import { fencedRules, wsGateSource, wsHttpUrl, wsOriginPattern, wsRules, type NetCond } from './wsgate.ts';
import { failureOf, harBody, harCovers, lookup, maskRow, maskUrl, MAX_HAR_BODY, missText, record, track, type HarAnswer } from '../../har.ts';
import { basicFor, buildHar, cdpPermissions, mayAnswer, matchRoute, mockResponse, rememberChallenge, takeRoute, untakeRoute, wouldTake, type HarRow } from '../../netcontrol.ts';
import { actsNotReads, ASK_MS, headersAgain, isPageData, MAX_ANSWERS, MAX_BODY, MAX_TOTAL, sameEndpoint, type PageData } from '../../pagedata/source.ts';
import { typeWord, watchInteractions, type Traffic } from '../../perf.ts';
import { isOffline, netProfile, slowFactor } from '../../conditions.ts';
import { addProblem, type Problem } from './problems.ts';
import { book, span, tag, tracing } from '../../trace.ts';
import { dialogShim, installHelpers, listenerProbe, seedStorage } from './inpage.ts';
import { LOOK_OPEN_MS, lookExpr, webmcpAdapter } from './webmcp.ts';
import { toolsEvent } from '../../webmcpline.ts';
import { retryFonts } from './fonts.ts';
import { installWaiter } from './waiter.ts';
import { isWrite, riskyGet, type Leaving } from '../../writes/index.ts';
import { CANVAS_NOTE, blankSized, fontNote, picturesExprForCapture, waitForFonts, localHost, missingNote, PICTURES_MS, unmarkPicture, type PicturesReport, type PicturesWanted } from '../pictures.ts';

export const WORLD = 'agentsurf';
/** a request waits this long for the user's approval, then it is given up */
const HOLD_MS = 10 * 60_000;

export interface DriverOptions {
  localMedia?: boolean;
  viewport: { width: number; height: number };
  images: boolean;
  /** pages on this machine and private addresses have their pictures from the start */
  localPictures?: boolean;
  /** requests go through a proxy: names are not looked up here */
  proxied?: boolean;
  isTracker: (host: string) => boolean;
  /** the tracker host list isTracker was built from (also given to the browser as a block list) */
  trackerHosts?: readonly string[];
  /** main-world probe for click listeners */
  probe: boolean;
  netQuietMs: number;
  domQuietMs: number;
  /** after the page has loaded, wait at most this long for it to go quiet */
  settleCapMs: number;
  /**
   * fast settle (AGENTSURF_FAST_SETTLE, src/index.ts fastSettle): `noisyMs` > 0 calls a page noisy once its DOM has
   * changed without a pause for that long while the network is idle, instead of after the whole cap; `gateMs` > 0 ends an
   * action's settle after a short DOM-quiet check once the action has started no request or navigation for that long
   */
  fastSettle?: { noisyMs: number; gateMs: number };
  defaultUserAgent: string;
  /** the browser's real full version ("156.0.8078.4"), for the client hints that go with the user agent */
  browserVersion?: string;
  /** the pages live in the user's own browser profile: leave its cookies, storage and download settings alone */
  shared?: boolean;
  /** we started this browser and it ends with us: only there may a request stay paused (see PageDriver.leaves) */
  endsWithUs?: boolean;
  /** where downloads are kept (one folder per session); false refuses them */
  downloadDir?: string | false;
  /** how a dialog is answered until the agent says otherwise */
  maxDownloadBytes?: number;
  /** what the browser lacks (src/types.ts EngineCaps); undefined = a real browser that has everything */
  caps?: EngineCaps;
  /**
   * Lightpanda's protocol differences (docs/research/LIGHTPANDA.md): it refuses a user agent containing "Mozilla" and
   * ignores most Emulation calls, so neither is sent; it has no Network.setBlockedURLs, so tracker hosts are refused in
   * Node on every paused request; a 204 or a blocked navigation commits an empty or error page, so documents are
   * aborted instead (only an aborted navigation leaves the page standing); it never downloads, so document responses
   * are paused and downloads saved here (onResponse); its confirm() has returned before Page.javascriptDialogOpening
   * fires, so dialogs are answered in the page (dialogShim); and a new window (target=_blank, window.open) never
   * attaches or sends Page.windowOpen: it shows up as a Document request from a frame that never attached, which is
   * refused and followed in this page like any popup.
   */
  lightpanda?: boolean;
}

/** Where the page stood when a lazy action began (PageDriver.mark). */
export interface LazyMark {
  at: number;
  nav: number;
  asked: number;
  doc: number;
  within: number;
  req: number;
  /**
   * The page's own count of DOM mutation records (`__awq.n`, inpage.ts) read before the action was dispatched
   * (PageDriver.markDom); -1 when it could not be read. quietSince compares counts, never the two processes' clocks.
   */
  dom?: number;
}

export interface SettleOptions {
  /** On a read-only navigation the caller provided its own positive readiness condition. */
  readyText?: string;
  /** Allow a fully loaded inert document to satisfy a read or inspection. */
  staticRead?: boolean;
  /** absolute time (ms) by which we must return whatever is there */
  deadline: number;
  /** quiet windows start here: activity before the action does not count as "after it" */
  since?: number;
  netQuietMs?: number;
  domQuietMs?: number;
  capMs?: number;
  /** request and navigation counters before the action (PageDriver.mark): lets an action that started neither end early */
  mark?: { req: number; nav: number };
  /**
   * > 0: a loaded page is done once its visible text has not changed for this long and the site itself has nothing under
   * way, though other hosts (ad exchanges, trackers) keep asking and the DOM keeps changing where nothing is to be read
   */
  textMs?: number;
}

interface NavOverride {
  method: 'GET' | 'POST';
  body?: string | Uint8Array;
  contentType?: string;
  headers?: Record<string, string>;
}

/** a request seen by the Network domain: what network() prints and network(har=) saves */
interface NetRow {
  method: string;
  url: string;
  type: string;
  status: number;
  failed: string;
  wall?: number;
  ts?: number;
  ms?: number;
  reqHeaders?: Record<string, string>;
  resHeaders?: Record<string, string>;
  mime?: string;
  statusText?: string;
  protocol?: string;
  size?: number;
  post?: string;
  /** redirects on the way to the answer above (network() shows one line; a HAR file has them all) */
  hops?: { url: string; status: number; headers?: Record<string, string> }[];
  /** the address after them */
  final?: string;
  /** agentsurf refused it (fonts, trackers, images off, the policy) */
  ours?: boolean;
}

interface DocInfo {
  securityOrigin?: string;
  status: number;
  mime: string;
  headers: Record<string, string>;
  method: 'GET' | 'POST';
  requestId: string;
}

const noop = () => {};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const oneLine = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();

const BLOCKED_TYPES = new Set(['Ping', 'CSPViolationReport', 'Prefetch']);
/** request kinds that never stop on their own and so cannot hold up "network quiet" */
const STREAMING = new Set(['EventSource', 'WebSocket', 'Ping', 'Media']);
/** requests whose answer adds nothing to read (PageDriver.textDue) */
const TEXTLESS = new Set(['Ping', 'Media', 'Font', 'CSPViolationReport', 'Prefetch', 'FedCM']);
const MAX_EVENTS = 20;
const MAX_PDF = 50 * 1024 * 1024;
const PDF_MIME = /^\s*application\/(?:x-)?pdf\b/i;
/** a look at the page that had to wait this long for its scripts found it busy (PageDriver.look) */
const BUSY_MS = 150;
/** what a page is given to draw an answer that has just come (PageDriver.textDue) */
const DRAW_MS = 300;

function originOf(url: string): string {
  try {
    const u = new URL(url);
    return u.origin === 'null' ? '' : u.origin;
  } catch {
    return '';
  }
}

const cookieKey = (c: CookieData) => `${c.name}\n${c.domain.replace(/^\./, '').toLowerCase()}\n${c.path || '/'}`;
const cookieSig = (c: CookieData) => `${c.value}\n${c.expires === undefined ? '' : Math.round(c.expires)}\n${c.secure ? 1 : 0}${c.httpOnly ? 1 : 0}`;
const isIpOrBare = (host: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':') || !host.includes('.');

export function cookieToCdp(c: CookieData): Record<string, unknown> {
  const host = c.domain.replace(/^\./, '');
  const out: Record<string, unknown> = {
    name: c.name,
    value: c.value,
    // CDP: a leading dot makes a domain cookie, none makes it host-only
    domain: c.hostOnly || isIpOrBare(host) ? host : '.' + host,
    path: c.path || '/',
    secure: !!c.secure,
    httpOnly: !!c.httpOnly,
  };
  if (c.expires !== undefined) out.expires = c.expires;
  if (c.sameSite && (c.sameSite !== 'None' || c.secure)) out.sameSite = c.sameSite;
  return out;
}

export function cookieFromCdp(c: any): CookieData {
  const domain = String(c.domain ?? '');
  const out: CookieData = {
    name: String(c.name ?? ''),
    value: String(c.value ?? ''),
    domain: domain.replace(/^\./, ''),
    path: String(c.path ?? '/'),
    hostOnly: !domain.startsWith('.'),
  };
  if (!c.session && typeof c.expires === 'number' && c.expires > 0) out.expires = Math.round(c.expires);
  if (c.secure) out.secure = true;
  if (c.httpOnly) out.httpOnly = true;
  if (c.sameSite === 'Strict' || c.sameSite === 'Lax' || c.sameSite === 'None') out.sameSite = c.sameSite;
  return out;
}

/** hot-reload / live-reload sockets of development servers */
export function isDevSocket(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (/\/_next\/(webpack-hmr|hmr)|\/__webpack_hmr|\/sockjs-node|\/__vite|\/@vite|\/__turbopack|\/livereload|\/browser-sync\/|\/__parcel|\/_nuxt\/|\/__hmr|\/_hmr/i.test(u.pathname)) return true;
  // generic paths (webpack-dev-server's /ws, Vite's /?token=…) only count on a local address
  const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0|.*\.localhost|.*\.local)$/i.test(u.hostname);
  return local && (/^\/(ws|hmr)?$/.test(u.pathname) || u.searchParams.has('token'));
}

export type { Problem };

/** resource types this browser refuses in a Fetch filter (Chrome 158: TextTrack, Prefetch): left out of the patterns */
const unknownFetchTypes = new Set<string>();

/** What agentsurf itself blocks (trackers, fonts, images, policy) fails like any other request: that is not the page's fault. */
/** The browser's own request for a tab icon: a full Chrome makes it, the headless shell does not. No page asked for it. */
const tabIcon = (type: string, url: string): boolean => type === 'Other' && /^https?:\/\/[^/]+\/favicon\.ico$/i.test(url);

const OUR_BLOCK = /ERR_BLOCKED_BY_CLIENT/;

/** The page's count of DOM mutation records so far (-1 before the helpers are in): LazyMark.dom, quietSince */
const DOM_COUNT = '(self.__awq?self.__awq.n:-1)';
/** the same with what a mutation observer does not see (waiter.ts): typed values, a stylesheet or picture that arrived */
const CHANGES = '(self.__awq&&self.__awc?self.__awq.n+(self.__awq.ev||0):-1)';

export class PageDriver {
  signingIn = false;
  // Injected scripts and synthetic documents can outlive the step that installed them.
  scripted = false;
  readonly cdp: Cdp;
  readonly s: CdpSession;
  readonly contextId: string;
  readonly targetId: string;
  readonly opts: DriverOptions;
  mainFrame: string;

  /** the session currently (or last) served; its guard answers for requests made between calls too */
  ctx: SessionCtx | undefined;

  // navigation of the main frame
  url = 'about:blank';
  loading = false;
  navSeq = 0;
  docSeq = 0;
  /** main-frame navigations asked for (Page.frameRequestedNavigation) and same-document navigations */
  navAsked = 0;
  withinSeq = 0;
  /** navSeq of the load that stopped last */
  private stoppedNav = -1;
  /** a lazy action was dispatched and the page has not settled since (see docs/research/LAZY-ACTIONS.md) */
  pending: LazyMark | undefined;
  dclAt = 0;
  loadAt = 0;
  doc: DocInfo = { status: 0, mime: '', headers: {}, method: 'GET', requestId: '' };

  // network
  private inflight = new Map<string, { t: number; type: string; loader: string; url: string; action?: number }>();
  private lastNet = 0;
  /** the same without what frames of other sites asked for (foreign) */
  private lastOwnNet = 0;
  /** loaders of documents in frames of other sites: the page view names such a frame and never reads into it */
  private foreignLoaders = new Set<string>();
  /** last WebSocket activity (created, frame in or out) */
  private wsLast = 0;
  /** the same for sockets to the page's own site */
  private wsOwn = 0;
  bytes = 0;
  private responses = new Map<string, { status: number; mime: string; headers: Record<string, string> }>();
  /** the PDF this page is, as the server sent it (keepPdf) */
  private pdf?: { id: string; bytes: Uint8Array };
  private docMethods = new Map<string, 'GET' | 'POST'>();
  /** navigations we turned into a POST ourselves (the Network domain may still report the original GET) */
  private forcedPost = new Set<string>();

  // isolated world
  private isoCtx = 0;
  private boot: string;
  private probeName: string;
  /** lightpanda: the CDP binding dialogShim reports dialogs through */
  private dialogBinding: string;

  // WebSockets under the guard (wsgate.ts)
  /** the secret same-origin path the in-page gate asks: answered here, never sent to the site */
  private gatePath: string;
  /** Chrome: this browser has per-URL network rules (Network.emulateNetworkConditionsByRule), the backstop */
  private backstop = false;
  /** Chrome: the guard enforces, so WebSockets are cut off at the network except the origins it approved */
  private wsEnforce = false;
  /** URLPatterns of the WebSocket origins the guard approved */
  private wsApproved = new Set<string>();
  /** shared and service workers and the ones they start: their web requests are offline until approved (fencedRules) */
  private fenced = new Set<string>();
  private webApproved = new Set<string>();
  /** approved, and on its way to the workers' rules */
  private opening = new Map<string, Promise<void>>();
  /** the session's emulated network (emulate()), kept by the rules */
  private netCond: NetCond | undefined;
  /** the network rules this page and its workers have ('' = none of ours) */
  private rulesSig = '';
  /**
   * Chrome: the page's workers, attached paused so the rules and the gate are in before their scripts run: dedicated
   * ones through the page, shared and service workers of the page's context through the pool (adoptWorker)
   */
  private workers = new Map<string, CdpSession>();
  /** the gate's requests, kept out of the network log */
  private gateIds = new Set<string>();
  /** addresses askAgain() is asking right now */
  private asked = new Set<string>();
  /** steps waiting for the page to change (waitChange): woken by navigations the page itself cannot report */
  private changeWaiters = new Set<() => void>();

  // per-call state
  events: string[] = [];
  private pageErrors = 0;
  policy: { url: string; reason: string } | undefined;
  download: { url: string; name: string } | undefined;
  navError = '';
  crashed = '';
  popupUrl = '';
  /** lightpanda: frames that attached to the page (iframes); a document request from any other frame is a new window */
  private frames = new Set<string>();
  private acting = false;
  private preapproved = '';
  private navOverride: NavOverride | undefined;
  /** the next main document, already fetched for this navigation (NavRequest.have): answered from here, once */
  private have: FetchedDoc | undefined;
  /** the request that was answered with it */
  private haveId = '';
  /** lightpanda: the networkId of the main document whose response was a redirect (its next request is the hop) */
  private redirectNet = '';
  private noisyDoc = -1;
  private subVerdicts = new Map<string, Promise<Verdict>>();
  private blockedOrigins = new Set<string>();
  chooser: ((p: any) => void) | undefined;

  // what the page said and did, for console() and network(): reset when a new document loads
  private consoleLog: { type: string; text: string }[] = [];
  /** errors and warnings of every document this page showed (the console log above starts over with each) */
  problems: Problem[] = [];
  /** the step the runtime is running (set per call by the engine; stamped on problems as they are logged) */
  step = '';
  private netLog = new Map<string, NetRow>();
  /** requests of this document past the log's 400 rows, and their bytes */
  private unlogged = { n: 0, bytes: 0 };
  private authTried = new Set<string>();
  /** origin of the last main-frame request: a credentials prompt from it is the page's own */
  private navOrigin = '';

  /** pictures of this document answered with the blank one: address -> the frame that asked */
  private skipped = new SkippedAssets();
  private blanked = this.skipped.pictures;
  /** pictures asked for while it is still being looked up whether the site is on this machine */
  private undecided = 0;
  /** a screenshot or a layout check wants this document's pictures: from now on they are fetched */
  private picturesOn = false;
  private fontsOn = false;
  private skippedFonts = this.skipped.fonts;
  /** frames a background was put on for a screenshot (restorePictures takes it off) */
  private styledFrames: string[] = [];
  /** backgrounds asked for under a marked address (unmarkPicture): request id -> address, address -> did it come */
  private markedAsks = new Map<string, string>();
  private markedCame = new Map<string, boolean>();
  private markedSeq = 0;
  /** how JS dialogs are answered (the agent changes it with dialog()) */
  dialogAnswer: { accept: boolean; text: string } = { accept: true, text: '' };
  private downloads = new Map<string, { name: string; url: string; state: 'running' | 'done' | 'failed'; path: string; bytes: number }>();
  private downloadWaiters: (() => void)[] = [];
  private offDownloads: (() => void) | undefined;
  private downloadPath = '';
  private emuSig = '{}';
  /** the emulated network and CPU stretch what counts as loading, and the settle cap, by this much (conditions.ts) */
  private slow = 1;
  private granted = false;
  private langSig = '';
  /** the viewport in effect (the default, or what emulate() set) */
  viewport: { width: number; height: number };

  // state mirrored from the session
  private cookieState: Map<string, { sig: string; c: CookieData }> | undefined;
  /** jar cookies the browser would not take (key -> signature), so they are not retried on every call */
  private refused = new Map<string, string>();
  private storageSigs = new Map<string, string>();
  private seeds: Record<string, Record<string, string>> = {};
  private seedScript = '';
  private seedOp: Promise<void> = Promise.resolve();
  private userAgent = '';
  tmpDirs: string[] = [];
  counters = { trackers: 0, blocked: 0, requests: 0 };
  /** the document the agent's last action was aimed at (docSeq): what that one sends is the agent's doing */
  actDoc = -1;
  /** open sockets to the page's own site */
  private ownSockets = new Set<string>();
  /** requests in the session's ledger of writes (src/writes), by the Network domain's id */
  private writeIds = new Map<string, number | undefined>();

  constructor(cdp: Cdp, session: CdpSession, contextId: string, targetId: string, opts: DriverOptions) {
    this.cdp = cdp;
    this.s = session;
    this.contextId = contextId;
    this.targetId = targetId;
    this.mainFrame = targetId;
    this.opts = opts;
    this.viewport = opts.viewport;
    this.probeName = 'aw' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    this.dialogBinding = this.probeName + 'd';
    this.gatePath = `/__agentsurf_gate_${this.probeName}`;
    this.icpSig = JSON.stringify(this.withResponses(ALL_REQUESTS));
    // Node ids start at a random multiple of a million in every document, so an id from an earlier
    // page (or from before an eviction) can never resolve to an element of this one.
    this.boot =
      `(()=>{var __name=(f)=>f;` +
      `if(!self.__aw)self.__aw={ids:new WeakMap(),nodes:new Map(),next:(1+Math.floor(Math.random()*4e6))*1e6+1};` +
      `(${installHelpers.toString()})(self);` +
      `(${installWaiter.toString()})(self);` +
      `self.__awx=${extractPage.toString()};` +
      `self.__awn=${nodeById.toString()};` +
      // our own work on the page's main thread, when it is long enough to be mistaken for the page's (perf())
      `self.__awt=(f)=>{const t=performance.now();try{return f()}finally{const e=performance.now();if(e-t>20){const b=self.__aw.busy||(self.__aw.busy=[]);b.push([t,e]);if(b.length>300)b.shift()}}};` +
      `${opts.lightpanda ? '' : `(${watchInteractions.toString()})(self);`}})()`;
    this.wire();
  }

  // ───────────────────────────── setup ─────────────────────────────

  /** Runs while the page is still paused: nothing has loaded, so every hook is in place first. */
  async init(): Promise<void> {
    const s = this.s;
    const v = this.opts.viewport;
    const emulates = this.opts.caps?.emulate !== false;
    const tasks: (Promise<unknown> | undefined)[] = [
      s.send('Page.enable'),
      s.send('Runtime.enable'),
      // keep the response buffers small: bodies are only read for non-HTML documents
      s.send('Network.enable', { maxTotalBufferSize: 6_000_000, maxResourceBufferSize: 3_000_000 }),
      // everything is paused until begin() knows the session's guard and routes and narrows the patterns
      s.send('Fetch.enable', { patterns: this.withResponses(ALL_REQUESTS), handleAuthRequests: true }),
      emulates ? s.send('Emulation.setDeviceMetricsOverride', { width: v.width, height: v.height, deviceScaleFactor: 1, mobile: false }) : undefined,
      emulates ? s.send('Emulation.setFocusEmulationEnabled', { enabled: true }) : undefined,
      s.send('Page.setInterceptFileChooserDialog', { enabled: true }).catch(noop),
      s.send('Page.addScriptToEvaluateOnNewDocument', { source: this.boot, worldName: WORLD }),
      s.send('Log.enable').catch(noop),
    ];
    if (!this.opts.shared && this.opts.caps?.download !== false) tasks.push(this.cdp.send('Browser.setDownloadBehavior', { behavior: 'deny', browserContextId: this.contextId, eventsEnabled: true }).catch(noop));
    if (this.opts.lightpanda) tasks.push(s.send('Runtime.addBinding', { name: this.dialogBinding }).then(() => this.installDialogShim()));
    if (this.opts.lightpanda) {
      // no per-URL network control in Lightpanda: the gate alone keeps refused WebSockets from connecting
      tasks.push(s.send('Page.addScriptToEvaluateOnNewDocument', { source: wsGateSource(this.gatePath, false, false) }));
    } else {
      // every WebSocket is cut off until begin() knows the guard (Network.enable above is sent first); where this
      // Chrome has no per-URL rules the gate alone decides, refusing whatever it cannot ask about
      this.wsEnforce = true;
      const rules = wsRules([]);
      tasks.push(
        s.send('Network.emulateNetworkConditionsByRule', { matchedNetworkConditions: rules }).then(
          () => {
            this.backstop = true;
            this.rulesSig = JSON.stringify(rules);
          },
          () => {
            this.wsEnforce = false;
          },
        ).then(() => s.send('Page.addScriptToEvaluateOnNewDocument', { source: wsGateSource(this.gatePath, this.backstop, this.refusesWorkers) })),
      );
      tasks.push(s.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'worker', exclude: false }] }).catch(noop));
    }
    if (this.opts.probe) {
      tasks.push(s.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${listenerProbe.toString()})(self,${JSON.stringify(this.probeName)})` }));
      tasks.push(s.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${webmcpAdapter.toString()})(self)` }));
    }
    await Promise.all(tasks);
  }

  dispose(): void {
    void this.dropHeld();
    for (const sid of [...this.workers.keys()]) this.dropWorker(sid);
    for (const d of this.tmpDirs.splice(0)) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {}
    }
    this.chooser = undefined;
    this.offDownloads?.();
    this.offDownloads = undefined;
  }

  private wire(): void {
    const s = this.s;
    const main = (frameId: string) => frameId === this.mainFrame;

    s.on('Page.frameStartedLoading', (p) => {
      if (!main(p.frameId)) return;
      this.loading = true;
      this.navSeq++;
      this.pokeChange();
      this.dclAt = 0;
      this.loadAt = 0;
    });
    s.on('Page.frameStoppedLoading', (p) => {
      if (!main(p.frameId)) return;
      this.loading = false;
      this.stoppedNav = this.navSeq;
    });
    s.on('Page.frameRequestedNavigation', (p) => {
      if (main(p.frameId)) this.navAsked++;
    });
    if (this.opts.lightpanda) {
      s.on('Page.frameAttached', (p) => {
        this.frames.add(String(p.frameId));
      });
    }
    s.on('Page.frameNavigated', (p) => {
      const f = p.frame;
      if (!f || f.parentId) return;
      this.mainFrame = f.id;
      this.frames.clear();
      this.url = String(f.url ?? '') + String(f.urlFragment ?? '');
      this.docSeq++;
      this.ownSockets.clear();
      for (const h of this.held) if (!h.nav) h.dead = true;
      this.consoleLog = [];
      this.skipped.navigated(f.id, f.loaderId);
      this.markedAsks.clear();
      this.markedCame.clear();
      this.picturesOn = false;
      this.fontsOn = false;
      this.harMissed = 0;
      for (const [id, r] of this.netLog) if (r.type !== 'Document' || id !== f.loaderId) this.netLog.delete(id);
      this.unlogged = { n: 0, bytes: 0 };
      this.isoCtx = 0;
      this.dclAt = 0;
      this.loadAt = 0;
      const res = this.responses.get(f.loaderId);
      this.doc = {
        securityOrigin: f.securityOrigin,
        status: res ? res.status : 0,
        mime: this.pdf?.id === f.loaderId ? 'application/pdf' : (res ? res.mime : String(f.mimeType ?? '')).toLowerCase(),
        headers: res ? res.headers : {},
        method: this.forcedPost.has(f.loaderId) ? 'POST' : (this.docMethods.get(f.loaderId) ?? 'GET'),
        requestId: f.loaderId,
      };
      this.responses.clear();
      this.docMethods.clear();
      this.forcedPost.clear();
      if (this.pdf?.id !== f.loaderId) this.pdf = undefined;
      for (const [id, r] of this.inflight) if (r.loader !== f.loaderId) this.inflight.delete(id);
      this.lastNet = this.lastOwnNet = Date.now();
      this.foreignLoaders.clear();
      this.pokeChange();
      // this origin's saved localStorage has just been put back by the seed script: once is enough
      const origin = originOf(this.url);
      if (origin && this.seeds[origin]) {
        delete this.seeds[origin];
        this.installSeeds();
      }
    });
    s.on('Page.navigatedWithinDocument', (p) => {
      if (!main(p.frameId)) return;
      this.url = String(p.url ?? this.url);
      this.withinSeq++;
      this.pokeChange(); // pushState / a #fragment: no mutation needs to come with it
    });
    s.on('Page.domContentEventFired', () => {
      this.dclAt = Date.now();
    });
    s.on('Page.loadEventFired', () => {
      this.loadAt = Date.now();
    });
    s.on('Page.javascriptDialogOpening', (p) => {
      const type = String(p.type ?? 'alert');
      // Nobody is there to read a dialog. Answer it the way the agent asked (default: the way that lets the page carry on).
      const { accept, text } = this.dialogAnswer;
      // (Lightpanda's page has already been answered by dialogShim, which reported it: only let its dialog go)
      void s.send('Page.handleJavaScriptDialog', { accept, promptText: type === 'prompt' ? (text || String(p.defaultPrompt ?? '')) : '' }).catch(noop);
      if (!this.opts.lightpanda) this.dialogSeen(type, p.message, p.defaultPrompt);
    });
    if (this.opts.lightpanda) {
      s.on('Runtime.bindingCalled', (p) => {
        if (p.name !== this.dialogBinding) return;
        try {
          const d = JSON.parse(String(p.payload ?? '{}'));
          this.dialogSeen(String(d.type ?? 'alert'), d.message, d.defaultPrompt);
        } catch {}
      });
    }
    s.on('Page.windowOpen', (p) => {
      if (this.signingIn) return;
      const url = String(p.url ?? '');
      if (!/^https?:/i.test(url)) return;
      // Popups opened by the agent's own action are followed in this page; others are just reported.
      // (a lazy action's popup may open after the call returned: it is followed by the read that catches up)
      if (p.userGesture || this.acting || this.pending) this.popupUrl = url;
      else this.note(`the page tried to open a new window: ${clip(url, 160)}`);
    });
    s.on('Page.downloadWillBegin', (p) => {
      if (this.signingIn) return;
      const name = clip(oneLine(p.suggestedFilename) || 'file', 80);
      this.download = { url: String(p.url ?? ''), name };
      if (!this.downloadPath) this.note(`download blocked: ${name} (${clip(String(p.url ?? ''), 160)})`);
      else this.downloads.set(String(p.guid ?? name), { name, url: String(p.url ?? ''), state: 'running', path: '', bytes: 0 });
    });
    s.on('Page.fileChooserOpened', (p) => {
      const waiter = this.chooser;
      if (waiter) {
        this.chooser = undefined;
        waiter(p);
      } else this.note('a file chooser opened and was dismissed; use upload on that control');
    });
    s.on('Runtime.executionContextCreated', (p) => {
      const c = p.context;
      if (c && c.name === WORLD && c.auxData && c.auxData.frameId === this.mainFrame) this.isoCtx = c.id;
    });
    s.on('Runtime.executionContextDestroyed', (p) => {
      if (p.executionContextId === this.isoCtx) this.isoCtx = 0;
    });
    s.on('Runtime.executionContextsCleared', () => {
      this.isoCtx = 0;
    });
    s.on('Runtime.consoleAPICalled', (p) => {
      const args: any[] = Array.isArray(p.args) ? p.args : [];
      const text = args.map((a) => (a.value !== undefined ? (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)) : String(a.unserializableValue ?? a.description ?? a.type))).join(' ');
      this.pushConsole(String(p.type ?? 'log'), text);
    });
    s.on('Log.entryAdded', (p) => {
      const e = p.entry ?? {};
      if (e.source === 'javascript') return; // already seen as console or exception
      if (e.source === 'network' && tabIcon('Other', String(e.url ?? ''))) return;
      this.pushConsole(String(e.level ?? 'info') === 'warning' ? 'warning' : String(e.level ?? 'info'), `${oneLine(e.text)}${e.url ? ` (${clip(unmarkPicture(String(e.url)), 100)})` : ''}`);
    });
    s.on('Runtime.exceptionThrown', (p) => {
      {
        const d = p.exceptionDetails ?? {};
        this.pushConsole('error', oneLine(d.exception?.description ?? d.text ?? 'error').split('\n')[0]);
      }
      if (this.pageErrors >= 5) return;
      const d = p.exceptionDetails ?? {};
      const text = oneLine(d.exception?.description ?? d.text ?? 'error').split(' at ')[0];
      this.pageErrors++;
      this.note(`page error: ${clip(text, 160)}`);
    });
    s.on('Inspector.targetCrashed', () => {
      this.crashed = 'the page crashed';
      this.note('the page crashed');
    });

    // Sites that answer over a socket (computations, live search) are silent on HTTP while the
    // answer streams in over a WebSocket; socket traffic shortly after load counts as loading.
    // A dev server's hot-reload socket (Next.js, Vite, webpack) chatters for as long as the page is open
    // and says nothing about the page being ready: it must not hold a test back for seconds per page.
    const devSockets = new Set<string>();
    const ownSockets = this.ownSockets;
    const sock = (p: any) => {
      if (p && typeof p.url === 'string' && isDevSocket(p.url)) devSockets.add(String(p.requestId));
      if (p && devSockets.has(String(p.requestId))) return;
      this.wsLast = Date.now();
      if (p && typeof p.url === 'string' && this.ownSite(p.url)) ownSockets.add(String(p.requestId));
      if (p && ownSockets.has(String(p.requestId))) this.wsOwn = this.wsLast;
    };
    s.on('Network.webSocketCreated', sock);
    s.on('Network.webSocketFrameSent', (p) => {
      sock(p);
      if (p && ownSockets.has(String(p.requestId))) this.wsAsked = Date.now();
    });
    s.on('Network.webSocketFrameReceived', (p) => {
      sock(p);
      if (p && ownSockets.has(String(p.requestId))) this.wsTold = Date.now();
    });
    s.on('Network.webSocketClosed', (p) => {
      devSockets.delete(String(p.requestId));
      ownSockets.delete(String(p.requestId));
    });
    if (!this.opts.lightpanda) {
      s.on('Target.attachedToTarget', (p) => void this.onWorker(p));
      s.on('Target.detachedFromTarget', (p) => this.dropWorker(String(p.sessionId ?? '')));
    }
    s.on('Network.requestWillBeSent', (p) => {
      // (nor is what askAgain() asks part of what the page did)
      if (this.isGate(String(p.request?.url ?? '')) || (p.type === 'Fetch' && this.asked.has(String(p.request?.url ?? '')))) {
        if (this.gateIds.size > 500) this.gateIds.clear();
        this.gateIds.add(String(p.requestId));
        return;
      }
      const now = Date.now();
      this.counters.requests++;
      const type = String(p.type ?? 'Other');
      if (type === 'Image' || type === 'Font') this.skipped.request(p.requestId, p.loaderId);
      if (type === 'Image' && p.request) {
        const real = unmarkPicture(String(p.request.url ?? ''));
        if (real !== p.request.url) {
          this.markedAsks.set(String(p.requestId), p.request.url);
          p.request.url = real;
        }
      }
      if (type === 'Document' && p.frameId !== this.mainFrame) this.foreignLoaders[this.ownSite(String(p.request?.url ?? '')) ? 'delete' : 'add'](String(p.loaderId ?? ''));
      this.lastNet = now;
      if (!this.foreignLoaders.has(String(p.loaderId ?? ''))) this.lastOwnNet = now;
      this.inflight.set(p.requestId, { t: now, type, loader: String(p.loaderId ?? ''), url: String(p.request?.url ?? '') });
      const click = this.clickWrites;
      if (click && click.action === this.ctx?.writes?.lastAction && click.ids.length < 200 && main(p.frameId) && !p.redirectResponse && isWrite(p.request?.method ?? 'GET')) click.ids.push(p.requestId);
      if (this.netLog.size >= 400 && !p.redirectResponse) this.unlogged.n++;
      if (!this.signingIn && this.netLog.size < 400 && !p.redirectResponse) {
        this.netLog.set(p.requestId, {
          method: String(p.request?.method ?? 'GET'),
          url: String(p.request?.url ?? ''),
          type,
          status: 0,
          failed: '',
          wall: Number(p.wallTime) * 1000 || Date.now(),
          ts: Number(p.timestamp) || undefined,
          reqHeaders: p.request?.headers,
          post: typeof p.request?.postData === 'string' ? clip(p.request.postData, 4000) : undefined,
        });
      }
      const hopped = p.redirectResponse ? this.netLog.get(p.requestId) : undefined;
      if (p.redirectResponse) {
        this.wrote(p.requestId, Number(p.redirectResponse.status));
        // the page it leads to is read, not written
        if (this.writeIds.has(String(p.requestId)) && !isWrite(String(p.request?.method ?? 'GET'))) this.writeIds.set(String(p.requestId), undefined);
      }
      if (hopped) {
        (hopped.hops ??= []).push({ url: String(p.redirectResponse.url ?? hopped.final ?? hopped.url), status: Number(p.redirectResponse.status) || 0, headers: p.redirectResponse.headers });
        hopped.final = String(p.request?.url ?? '');
      }
      if (type === 'Document' && p.frameId === this.mainFrame && p.requestId === p.loaderId) {
        this.docMethods.set(p.requestId, p.request?.method === 'POST' ? 'POST' : 'GET');
        if (p.redirectResponse) this.forcedPost.delete(p.requestId); // a redirect after our POST is followed with whatever the browser chose
      }
    });
    s.on('Network.responseReceived', (p) => {
      if (this.gateIds.has(String(p.requestId))) return;
      const type = String(p.type ?? '');
      this.wrote(p.requestId, Number(p.response?.status));
      const rec = this.netLog.get(p.requestId);
      if (rec) {
        rec.status = Number(p.response?.status) || 0;
        rec.statusText = String(p.response?.statusText ?? '');
        rec.resHeaders = p.response?.headers;
        rec.mime = String(p.response?.mimeType ?? '');
        rec.protocol = String(p.response?.protocol ?? '');
      }
      if (p.response && this.markedAsks.has(String(p.requestId))) {
        p.response.url = unmarkPicture(String(p.response.url ?? ''));
        if (Number(p.response.status) >= 400 && !/^image\//i.test(String(p.response.mimeType ?? ''))) this.markedCame.set(this.markedAsks.get(String(p.requestId))!, false);
      }
      if (Number(p.response?.status) >= 400 && !tabIcon(type, rec?.url ?? String(p.response?.url ?? ''))) this.problem('request', 'error', `${rec?.method ?? 'GET'} ${p.response.status} ${p.response.url ?? rec?.url ?? ''}`, type === 'Document' && p.frameId === this.mainFrame);
      if (type === 'EventSource') this.inflight.delete(p.requestId);
      if (type === 'Document' && p.frameId === this.mainFrame && p.requestId === p.loaderId) {
        const r = p.response ?? {};
        const headers: Record<string, string> = {};
        if (!this.signingIn) for (const k in r.headers ?? {}) headers[k.toLowerCase()] = String(r.headers[k]);
        this.responses.set(p.requestId, { status: Number(r.status) || 0, mime: String(r.mimeType ?? ''), headers });
      }
    });
    s.on('Network.loadingFinished', (p) => {
      if (this.gateIds.delete(String(p.requestId))) return;
      this.markedDone(String(p.requestId), true);
      const row = this.netLog.get(p.requestId);
      if (row) {
        row.size = Number(p.encodedDataLength) || 0;
        if (row.ts && p.timestamp) row.ms = (Number(p.timestamp) - row.ts) * 1000;
      } else this.unlogged.bytes += Number(p.encodedDataLength) || 0;
      this.answered(String(p.requestId));
      this.bytes += Number(p.encodedDataLength) || 0;
    });
    s.on('Network.loadingFailed', (p) => {
      if (this.gateIds.delete(String(p.requestId))) return;
      this.wrote(p.requestId, String(p.blockedReason ? 'BLOCKED' : p.errorText ?? 'failed'));
      // (a form submission ends here by our own answer: it is kept, see leaves)
      for (const h of this.held) if (!h.nav && h.p.networkId === p.requestId) h.dead = true;
      this.markedDone(String(p.requestId), false);
      const rec = this.netLog.get(p.requestId);
      if (rec && !p.canceled) rec.failed = String(p.blockedReason ? 'blocked' : p.errorText ?? 'failed').replace(/^net::/, '');
      if (rec && (p.blockedReason === 'inspector' || OUR_BLOCK.test(String(p.errorText ?? '')))) rec.ours = true;
      if (rec && rec.ts && p.timestamp) rec.ms = (Number(p.timestamp) - rec.ts) * 1000;
      if (!p.canceled && !OUR_BLOCK.test(String(p.errorText ?? '')) && !tabIcon(String(p.type ?? ''), rec?.url ?? '')) this.problem('request', 'error', `${rec?.method ?? 'GET'} FAILED ${String(p.errorText ?? 'failed').replace(/^net::/, '')} ${rec?.url ?? ''}`, p.type === 'Document');
      this.answered(String(p.requestId));
      if (p.type === 'Document' && !p.canceled && p.errorText && this.docMethods.has(p.requestId)) this.navError = String(p.errorText);
    });

    s.on('Fetch.requestPaused', (p) => void this.onPaused(p, s));
    s.on('Fetch.authRequired', (p) => void this.onAuth(p, s));
  }

  /** What the agent hears of a dialog the page opened (answered with dialogAnswer). */
  private dialogSeen(type: string, message: unknown, _defaultPrompt: unknown): void {
    const { accept, text } = this.dialogAnswer;
    const msg = clip(oneLine(message), 200);
    if (type === 'beforeunload') this.note(`the page asked to confirm leaving; ${accept ? 'accepted' : 'dismissed'}`);
    else if (type === 'prompt') this.note(accept ? `prompt "${msg}" answered with ${text ? `"${clip(text, 60)}"` : 'an empty string'}` : `prompt "${msg}" dismissed`);
    else if (type === 'confirm') this.note(`confirm "${msg}" ${accept ? 'accepted' : 'dismissed'}`);
    else this.note(`alert "${msg}"`);
  }

  /** The agent's dialog() choice; on Lightpanda it is also put into the page's dialogShim (and every later document's). */
  async setDialogAnswer(a: { accept: boolean; text: string }): Promise<void> {
    this.dialogAnswer = a;
    if (!this.opts.lightpanda) return;
    await this.installDialogShim();
    await this.s.send('Runtime.evaluate', { expression: `self.__awDialogs&&self.__awDialogs.set(${JSON.stringify(a)})`, returnByValue: true }).catch(noop);
  }

  private dialogScript = '';
  private async installDialogShim(): Promise<void> {
    const old = this.dialogScript;
    this.dialogScript = '';
    if (old) await this.s.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: old }).catch(noop);
    const source = `(${dialogShim.toString()})(self,${JSON.stringify(this.dialogBinding)},${JSON.stringify(this.dialogAnswer)})`;
    this.dialogScript = (await this.s.send<{ identifier: string }>('Page.addScriptToEvaluateOnNewDocument', { source })).identifier;
  }

  note(text: string): void {
    if (this.signingIn) return;
    if (this.events.length >= MAX_EVENTS) return;
    if (this.events[this.events.length - 1] === text) return;
    this.events.push(text);
  }

  // ───────────────────────────── policy ─────────────────────────────

  /** A paused request of the page, or of one of its workers that has interception of its own (`s` answers it). */
  private async onPaused(p: any, s: CdpSession): Promise<void> {
    const id = p.requestId;
    const asked: string = p.request?.url ?? '';
    const url = p.resourceType === 'Image' ? unmarkPicture(asked) : asked;
    // a background loaded for a screenshot: everything below, and the site, sees its real address
    if (url !== asked) p.request.url = url;
    const goOn = url !== asked ? { requestId: p.requestId, url } : { requestId: p.requestId };
    const fail = () => s.send('Fetch.failRequest', { requestId: id, errorReason: 'BlockedByClient' }).catch(noop);
    try {
      const type: string = p.resourceType ?? 'Other';
      if (p.responseStatusCode === undefined && type !== 'Document' && this.isGate(url)) {
        await this.onGate(id, url, s);
        return;
      }
      const mainDoc = type === 'Document' && p.frameId === this.mainFrame;
      if (!this.opts.lightpanda && (p.responseStatusCode !== undefined || p.responseErrorReason)) {
        const bare = mainDoc && (await this.keepPdf(p, s)) && !(await this.hasPdfViewer());
        const go = () => (bare ? this.standIn(id, s) : s.send('Fetch.continueRequest', { requestId: id }).catch(noop));
        if (this.ctx?.net?.har?.update) await track(this.recordHar(p, s, go));
        else await go();
        return;
      }
      if (this.opts.lightpanda && p.responseStatusCode !== undefined) {
        await this.onResponse(p, mainDoc);
        return;
      }
      if (this.opts.lightpanda && type === 'Document' && !mainDoc && !this.frames.has(String(p.frameId)) && this.frames.size < 5000) {
        // a new window: never loaded on its own (nobody would see it); followed here like Chrome's popups
        await fail();
        if (/^https?:/i.test(url)) {
          if (this.acting || this.pending) this.popupUrl = url;
          else this.note(`the page tried to open a new window: ${clip(url, 160)}`);
        }
        return;
      }
      if (!/^https?:/i.test(url)) {
        await s.send('Fetch.continueRequest', { requestId: id }).catch(noop);
        return;
      }
      // a request the agent routed is answered (or failed) on purpose: the speed-ups below must not pre-empt it,
      // but the guard still decides whether the request may happen at all
      const route = this.routeFor(p);
      // (a route that only delays is not an answer: the request goes its usual way, later)
      const routed = route?.pass ? undefined : route;
      const har = routed ? undefined : this.harFor(p, mainDoc);
      if (!mainDoc && !routed && !har?.answer) {
        if (type === 'Image' && !this.opts.lightpanda && !(await this.pictureWanted())) {
          this.counters.blocked++;
          this.skipped.skip(type, url, p.frameId, p.networkId, this.inflight.get(p.networkId)?.loader);
          await s.send('Fetch.fulfillRequest', { requestId: id, ...blankImage(p.request?.headers?.Origin) }).catch(noop);
          return;
        }
        if (type === 'Font' && (this.opts.lightpanda || (!this.ctx?.fonts && !(await this.pictureWanted()) && !this.fontsOn))) {
          this.skipped.skip(type, url, p.frameId, p.networkId, this.inflight.get(p.networkId)?.loader);
          this.counters.blocked++;
          await fail();
          return;
        }
        const blockMedia = (type === 'Media' || type === 'TextTrack') && (!this.opts.localMedia || !(await this.localMediaRequest(p, s)));
        if (blockMedia || BLOCKED_TYPES.has(type) || (type === 'Image' && this.opts.lightpanda && !this.opts.images)) {
          this.counters.blocked++;
          await fail();
          return;
        }
        let host = '';
        try {
          host = new URL(url).hostname;
        } catch {}
        // (an ad company's own site needs what it is made of)
        if (host && this.opts.isTracker(host) && !(this.navOrigin && registrable(host) === registrable(new URL(this.navOrigin).hostname))) {
          this.counters.trackers++;
          await fail();
          return;
        }
      }
      const guard = this.ctx?.guard;
      if (mainDoc) {
        const o0 = originOf(url);
        if (o0) this.navOrigin = o0;
        // (Lightpanda leaves redirectedRequestId out: there a hop is the next request of the document whose response
        // was a redirect, which keeps its networkId)
        const redirect = !!p.redirectedRequestId || (!!this.redirectNet && String(p.networkId ?? '') === this.redirectNet);
        this.redirectNet = '';
        const why = redirect ? 'redirect' : p.request?.method === 'POST' ? 'submit' : 'open';
        let v: Verdict = { ok: true };
        if (!redirect && this.preapproved && sameUrl(this.preapproved, url)) this.preapproved = '';
        else if (guard) v = await guard.checkUrl(url, why);
        if (!v.ok) {
          if (route) untakeRoute(route);
          // Answer "204 No Content": the navigation is dropped and the page the agent was on stays intact.
          // (Lightpanda commits an empty document for a 204: there an aborted request is what leaves the page standing.)
          this.policy = { url, reason: v.reason };
          this.navOverride = undefined;
          if (this.opts.lightpanda) await s.send('Fetch.failRequest', { requestId: id, errorReason: 'Aborted' }).catch(noop);
          else await s.send('Fetch.fulfillRequest', { requestId: id, responseCode: 204 }).catch(noop);
          return;
        }
        if (v.warn) this.note(clip(v.warn, 200));
        const origin = originOf(url);
        if (origin) this.subVerdicts.set(origin, Promise.resolve({ ok: true }));
        if (routed) {
          this.navOverride = undefined; // a mocked answer needs no reshaped request
          await this.serveRoute(p, routed, s);
          return;
        }
        if (route?.delay) await sleep(route.delay);
        if (har && (await this.serveHar(p, har, s, mainDoc))) return;
        const o = this.navOverride;
        if ((await this.leaves(p, s, redirect ? undefined : o)) !== 'go') {
          this.navOverride = undefined;
          // the page stays as it is (Lightpanda: see above)
          if (this.opts.lightpanda) await s.send('Fetch.failRequest', { requestId: id, errorReason: 'Aborted' }).catch(noop);
          else await s.send('Fetch.fulfillRequest', { requestId: id, responseCode: 204 }).catch(noop);
          return;
        }
        if (o && !redirect) {
          this.navOverride = undefined;
          const headers: Record<string, string> = { ...(p.request?.headers ?? {}) };
          if (o.headers) for (const k in o.headers) setHeader(headers, k, o.headers[k]);
          const params: Record<string, unknown> = { requestId: id };
          if (o.method === 'POST') {
            params.method = 'POST';
            const body = typeof o.body === 'string' ? Buffer.from(o.body, 'utf8') : Buffer.from(o.body ?? new Uint8Array());
            params.postData = body.toString('base64');
            setHeader(headers, 'Content-Type', o.contentType ?? 'application/x-www-form-urlencoded');
            if (p.networkId) this.forcedPost.add(String(p.networkId));
            if (this.ctx?.net?.har?.update && p.networkId) this.harPosts.set(String(p.networkId), { post: body.toString('utf8'), mime: String(headers['Content-Type']) });
          }
          params.headers = Object.entries(headers).map(([name, value]) => ({ name, value: String(value) }));
          await s.send('Fetch.continueRequest', params).catch(noop);
          return;
        }
        const have = this.have;
        this.have = undefined;
        if (have && !redirect && p.request?.method === 'GET' && sameUrl(have.url, url)) {
          const responseHeaders = Object.entries(have.headers).filter(([k]) => !NOT_REPLAYED.test(k)).map(([name, value]) => ({ name, value }));
          const done = await s.send('Fetch.fulfillRequest', { requestId: id, responseCode: have.status, responseHeaders, body: Buffer.from(have.bytes.buffer, have.bytes.byteOffset, have.bytes.byteLength).toString('base64') }).then(() => true, () => false);
          if (done) return void (this.haveId = String(p.networkId ?? '')); // (headers the browser would not take: it asks the site itself)
        }
        await s.send('Fetch.continueRequest', { requestId: id }).catch(noop);
        return;
      }
      // Everything else the page loads: one verdict per origin.
      const v = await this.subVerdict(url);
      if (!v.ok) {
        if (route) untakeRoute(route);
        await fail();
        return;
      }
      if (routed) {
        await this.serveRoute(p, routed, s);
        return;
      }
      if (route?.delay) await sleep(route.delay);
      if (har && (await this.serveHar(p, har, s, mainDoc))) return;
      const go = await this.leaves(p, s);
      if (go === 'hold') return;
      if (go === 'stop') {
        // (a form sent into a frame: the frame stays as it is)
        if (type === 'Document' && !this.opts.lightpanda) await s.send('Fetch.fulfillRequest', { requestId: id, responseCode: 204 }).catch(noop);
        else await fail();
        return;
      }
      if (this.fenced.has(s.id)) await this.letThrough(url, s);
      await s.send('Fetch.continueRequest', goOn).catch(noop);
    } catch (e) {
      // A guard that throws has not said yes.
      if (p.resourceType === 'Document' && p.frameId === this.mainFrame) this.policy = { url, reason: `policy check failed: ${(e as Error).message}` };
      await fail();
    }
  }

  /**
   * A paused request is about to go to the site: one that changes something is entered in the session's ledger, which
   * may say no. 'hold': it is kept until sendHeld(). A script's request stays paused in the browser, but only in one that
   * ends with us: a paused request is sent when the debugging session goes away. A form submission would freeze the page
   * while paused, so it is answered with 204 (the page stays) and sent later just as it was. docs/research/SAFE-WRITES.md
   */
  private async leaves(p: any, s: CdpSession, o?: NavOverride): Promise<'go' | 'stop' | 'hold'> {
    const q = p.request ?? {};
    const method = o?.method ?? String(q.method ?? 'GET');
    const net = String(p.networkId ?? '');
    // (a redirect that repeats the request keeps its id: it is the same write, answered again)
    if (this.signingIn) return 'go'; // the surface handles the approved form, never retain or replay its body
    if (!this.ctx?.writes || !(isWrite(method) || ((riskyGet(String(q.url)) || (this.ctx.writes.strict && /^(?:Document|XHR|Fetch)$/.test(String(p.resourceType)))) && !p.redirectedRequestId)) || this.writeIds.has(net)) return 'go';
    const w: Leaving = { method, url: String(q.url ?? ''), contentType: o ? o.contentType : headerOf(q.headers ?? {}, 'Content-Type'), nav: p.resourceType === 'Document', frame: p.resourceType === 'Document' && p.frameId !== this.mainFrame, own: p.resourceType === 'Document' || this.docSeq === this.actDoc, beacon: p.resourceType === 'Ping' };
    if (o) {
      w.body = o.body;
      w.direct = true;
    } else Object.assign(w, await this.bodyOf(p, s));
    const nav = p.resourceType === 'Document';
    if (this.pressed && w.own) {
      if (!this.pressed.label) await sleep(20); // told over another way than the request: it may be a moment behind
      w.label = this.pressed?.label || undefined;
    }
    const canHold = nav ? p.frameId === this.mainFrame && !w.opaque && !this.opts.lightpanda : !!this.opts.endsWithUs;
    const id = await this.ctx.writes.leaving(w, this.ctx.id, canHold);
    if (id === 'stop') return 'stop';
    if (id === 'hold') {
      const headers = Object.fromEntries(Object.entries((q.headers ?? {}) as Record<string, string>).filter(([k]) => !/^(?:cookie|content-length|host)$/i.test(k)));
      this.held.push({ p, s, ...(nav ? { nav: { url: w.url, method: method === 'POST' ? 'POST' : 'GET', body: w.body, contentType: w.contentType, headers } } : { row: this.inflight.get(net) }) });
      this.inflight.delete(net); // nothing to wait for
      this.holds++;
      this.heldTimer ??= setTimeout(() => void this.dropHeld(), HOLD_MS).unref();
      for (const f of this.onHold) f();
      return 'hold';
    }
    if (net) {
      // Keep pending responses across bookkeeping rollover. Retain recent completed IDs
      // until their click markers have had a chance to arrive, even on a busy page.
      if (this.writeIds.size >= 200) {
        for (const old of this.writeIds.keys()) {
          if (!this.inflight.has(old)) this.writeIds.delete(old);
          if (this.writeIds.size < 200) break;
        }
      }
      this.writeIds.set(net, id);
      const action = this.inflight.get(net)?.action;
      if (action !== undefined) this.ctx.writes.attribute(id, action);
    }
    return 'go';
  }

  /** requests waiting for the user's approval; `dead`: the page gave up on it */
  private held: { p: any; s: CdpSession; dead?: boolean; nav?: NavOverride & { url: string }; row?: { t: number; type: string; loader: string; url: string } }[] = [];
  private heldTimer: NodeJS.Timeout | undefined;
  private onHold = new Set<() => void>();
  /** requests held so far: a wait that sees it grow ends */
  holds = 0;

  /** Runs `f`, but no longer than until a request is held: a script that awaits its own fetch would wait for the user. */
  async untilHeld<T>(f: () => Promise<T>): Promise<T> {
    let stop!: () => void;
    const held = new Promise<never>((_, reject) => (stop = () => reject(new AwError('policy', 'held for approval'))));
    this.onHold.add(stop);
    try {
      return await Promise.race([f(), held]);
    } finally {
      this.onHold.delete(stop);
    }
  }

  /** The user approved: the held request goes out, that very one. 'gone': the page no longer waits for it. */
  async sendHeld(deadline: number): Promise<'sent' | 'gone'> {
    const list = this.held.splice(0);
    clearTimeout(this.heldTimer);
    this.heldTimer = undefined;
    const first = list[0];
    if (!first || first.dead) {
      this.held = list;
      await this.dropHeld();
      return 'gone';
    }
    if (first.nav) {
      const { url, ...as } = first.nav;
      this.expect(url, as);
      this.actDoc = this.docSeq;
      await this.navigate(url, undefined, deadline);
    }
    for (const h of first.nav ? list.slice(1) : list) {
      if (h.dead || h.nav) continue;
      // (in the ledger now; one that belongs to something else is held again)
      const go = await this.leaves(h.p, h.s);
      if (go === 'go') {
        // The current confirmation explicitly released this request.
        const ledger = this.ctx?.writes;
        if (ledger?.observing) ledger.attribute(this.writeIds.get(String(h.p.networkId)), ledger.lastAction);
        // (its answer is waited for again)
        if (h.row) this.inflight.set(String(h.p.networkId), { ...h.row, t: Date.now() });
        await h.s.send('Fetch.continueRequest', { requestId: h.p.requestId }).catch(() => {
          this.wrote(h.p.networkId, 'BLOCKED');
          this.inflight.delete(String(h.p.networkId));
        });
      }
      else if (go === 'stop') await h.s.send('Fetch.failRequest', { requestId: h.p.requestId, errorReason: 'BlockedByClient' }).catch(noop);
    }
    return 'sent';
  }

  /** The person is being asked: the request waits as long as they need (within the hour), not until the timer runs out. */
  keepHeld(): void {
    clearTimeout(this.heldTimer);
    this.heldTimer = setTimeout(() => void this.dropHeld(), 60 * 60_000).unref();
  }

  /** Give the held requests up: the page sees them fail. Also before the page goes away, see leaves(). */
  async dropHeld(): Promise<void> {
    clearTimeout(this.heldTimer);
    this.heldTimer = undefined;
    await Promise.all(this.held.splice(0).filter((h) => !h.nav && !h.dead).map((h) => h.s.send('Fetch.failRequest', { requestId: h.p.requestId, errorReason: 'Aborted' }).catch(noop)));
  }

  private clickBinding = '';
  private clickWrites?: { action: number; ids: string[] };

  /** Bracket the next trusted click in the isolated world. A timer can still have user activation
   * after a different step starts. Only attribute requests between capture and bubble, and only
   * if both markers arrive. Missing markers (e.g. stopPropagation) leave the receipt unnumbered. */
  async watchClickWrites(): Promise<void> {
    const ledger = this.ctx?.writes;
    if (!ledger?.observing || this.opts.lightpanda || this.opts.shared) return;
    if (!this.clickBinding) {
      const name = this.probeName + 'w';
      await this.s.send('Runtime.addBinding', { name, executionContextName: WORLD }, 1000);
      this.clickBinding = name;
      this.s.on('Runtime.bindingCalled', (p) => {
        if (p.name !== this.clickBinding || p.executionContextId !== this.isoCtx) return;
        const l = this.ctx?.writes;
        const click = this.clickWrites;
        this.clickWrites = undefined;
        if (!l?.observing) return;
        if (p.payload === String(l.lastAction)) this.clickWrites = { action: l.lastAction, ids: [] };
        if (p.payload !== 'end' || click?.action !== l.lastAction) return;
        // Fetch.requestPaused and the marker can arrive in either order.
        for (const net of click.ids) {
          const row = this.inflight.get(net);
          if (row) row.action = click.action;
          l.attribute(this.writeIds.get(net), click.action);
        }
      });
    }
    await this.run(`(()=>{
      self.__awClick?.abort();
      const signal=(self.__awClick=new AbortController()).signal;
      const mark=self[${JSON.stringify(this.clickBinding)}];
      addEventListener('click',e=>{
        if(!e.isTrusted)return;
        mark('${ledger.lastAction}');
        addEventListener('click',end=>{if(end===e)mark('end')},{once:true,signal});
      },{capture:true,once:true,signal});
    })()`, { timeoutMs: 1000 });
  }

  /** the control a script of the agent pressed last, by name; undefined outside a js() step */
  private pressed: { label: string } | undefined;
  private pressBinding = '';

  /** Before js(): from here on the page's clicks are named (told by a binding: a page that is leaving answers no question). */
  async watchPresses(): Promise<void> {
    if (this.opts.lightpanda) return;
    if (!this.pressBinding) {
      this.pressBinding = this.probeName + 'p';
      this.s.on('Runtime.bindingCalled', (p) => {
        if (p.name === this.pressBinding && this.pressed) this.pressed.label = clip(oneLine(p.payload), 80);
      });
      await this.s.send('Runtime.addBinding', { name: this.pressBinding, executionContextName: WORLD });
    }
    this.pressed = { label: '' };
    await this.run(`(()=>{if(self.__awpr)return;self.__awpr=1;addEventListener('click',(e)=>{const el=(e.composedPath()[0]||e.target);const b=el&&el.closest&&el.closest('button,a,input,[role=button],[onclick]')||el;self[${JSON.stringify(this.pressBinding)}](String(b&&(b.getAttribute&&b.getAttribute('aria-label')||b.innerText||b.value||b.title)||'').slice(0,200))},true)})()`, { timeoutMs: 2000 }).catch(noop);
  }

  /** what is sent after another kind of step is not named by the script's press */
  forgetPresses(): void {
    this.pressed = undefined;
  }

  /** The body of a paused request; `opaque` when part of it is a file, or it was not handed over. */
  private async bodyOf(p: any, s: CdpSession): Promise<{ body?: string | Uint8Array; opaque?: boolean }> {
    const q = p.request ?? {};
    const rows: { bytes?: string }[] | undefined = q.postDataEntries;
    if (rows?.length) {
      const whole = rows.every((r) => r.bytes !== undefined);
      return { body: Buffer.concat(rows.map((r) => Buffer.from(r.bytes ?? '', 'base64'))), ...(whole ? {} : { opaque: true }) };
    }
    if (typeof q.postData === 'string') return { body: q.postData };
    if (!q.hasPostData) return {};
    const r = await s.send<{ postData: string }>('Network.getRequestPostData', { requestId: p.networkId }, 1000).catch(() => undefined);
    return r ? { body: r.postData } : { opaque: true };
  }

  /** What came of a request in the ledger: its status, or why there is none. */
  private wrote(net: unknown, end: number | string): void {
    const id = this.writeIds.get(String(net));
    if (id === undefined) return;
    if (typeof end === 'number') this.ctx?.writes?.answered(id, end);
    else this.ctx?.writes?.failed(id, end);
  }

  /** Only the committed main document, never a worker, subframe or a request left over from another navigation. */
  private async localMediaRequest(p: any, s: CdpSession): Promise<boolean> {
    if (s !== this.s || !p.frameId || p.frameId !== this.mainFrame || !p.networkId || p.request?.method !== 'GET') return false;
    const url = p.request.url;
    // Fetch can pause before Network supplies the loader or Page reports the commit. Redirects reuse the network id.
    if (this.inflight.get(p.networkId)?.url !== url) {
      await s.once('Network.requestWillBeSent', { timeoutMs: 500, where: q => q.requestId === p.networkId && q.request?.url === url }).catch(noop);
    }
    const row = this.inflight.get(p.networkId);
    if (!row?.loader || row.url !== url) return false;
    if (row.loader !== this.doc.requestId) {
      await s.once('Page.frameNavigated', { timeoutMs: 500, where: q => q.frame?.id === p.frameId && q.frame.loaderId === row.loader }).catch(noop);
    }
    return p.frameId === this.mainFrame && row.loader === this.doc.requestId && sameLocalMediaOrigin(this.url, this.doc.securityOrigin, url);
  }

  /** Are this document's pictures fetched? On this machine and private addresses always; elsewhere when a step needs them. */
  private wantsPictures(): boolean | Promise<boolean> {
    if (this.opts.images || this.picturesOn || this.ctx?.pictures) return true;
    if (!this.opts.localPictures) return false;
    try {
      return localHost(new URL(this.navOrigin || this.url).hostname, !this.opts.proxied);
    } catch {
      return false;
    }
  }

  /** The same for one picture on its way. Finding out can take a while, and a step may need the pictures by then. */
  private async pictureWanted(): Promise<boolean> {
    this.undecided++;
    try {
      return (await this.wantsPictures()) || this.picturesOn;
    } finally {
      this.undecided--;
    }
  }

  /** The guard's verdict on something the page loads: one per origin, a refusal counted and noted once. */
  private async subVerdict(url: string): Promise<Verdict> {
    const guard = this.ctx?.guard;
    const origin = originOf(url);
    let pending = this.subVerdicts.get(origin);
    if (!pending) {
      pending = guard ? guard.checkUrl(url, 'sub').catch((e) => ({ ok: false as const, reason: `guard failed: ${(e as Error).message}` })) : Promise.resolve({ ok: true as const });
      if (this.subVerdicts.size > 2000) this.subVerdicts.clear();
      this.subVerdicts.set(origin, pending);
    }
    const v = await pending;
    if (!v.ok) {
      this.counters.blocked++;
      if (!this.blockedOrigins.has(origin) && this.blockedOrigins.size < 50) {
        this.blockedOrigins.add(origin);
        this.note(`requests to ${origin} refused by policy: ${clip(v.reason, 120)}`);
      }
    }
    return v;
  }

  // ───────────────────────────── pictures (../pictures.ts) ─────────────────────────────

  /** Recover skipped faces once in the live document, then wait for the active face on each measurement. */
  private async visual<T extends Pick<PicturesReport, 'fonts'>>(expression: string): Promise<T | undefined> {
    const seq = this.docSeq;
    const retry = !this.fontsOn && this.skippedFonts.size > 0;
    this.fontsOn = true;
    const wrapped = retry ? `(async()=>{
      const retried = (${retryFonts.toString()})(self,${JSON.stringify([...this.skippedFonts])});
      const report = await ${expression};
      report.retried = retried;
      return report;
    })()` : expression;
    const r = await this.inFrame<T & { retried?: boolean }>(this.mainFrame, wrapped).catch(() => undefined);
    if (r?.retried && seq === this.docSeq) this.skippedFonts.clear();
    const note = fontNote(r?.fonts, this.skippedFonts.size > 0);
    if (note) this.warn(note);
    return r;
  }

  async waitFonts(): Promise<void> {
    if (this.opts.lightpanda) return;
    await this.visual(`(async()=>({fonts: await (${waitForFonts.toString()})(self,${PICTURES_MS})}))()`);
  }

  /**
   * Fetch the blocked pictures in `box` (page coordinates; none: the whole page) and wait for them and for the ones still
   * on their way. Backgrounds (css) stay on the page until restorePictures().
   */
  async showPictures(o: Pick<PicturesWanted, 'box' | 'max'> & { css?: boolean } = {}): Promise<PicturesReport> {
    const none: PicturesReport = { missing: [], canvas: false, styled: [] };
    if (this.opts.lightpanda) return none;
    this.picturesOn = true;
    const failed: string[] = [];
    for (const r of this.netLog.values()) if (r.type === 'Image' && !r.ours && (r.failed || (r.status >= 400 && !/^image\//i.test(r.mime ?? '')))) failed.push(r.url);
    // the browser remembers the blank answers: an empty memory cache makes it ask again
    if (this.blanked.size) await this.s.send('Network.setCacheDisabled', { cacheDisabled: true }).then(() => this.s.send('Network.setCacheDisabled', { cacheDisabled: false })).catch(noop);
    const end = Date.now() + PICTURES_MS;
    const css = o.css ? `aw-pic=${++this.markedSeq}` : undefined;
    const byFrame = new Map<string, string[]>([[this.mainFrame, []]]);
    for (const [url, frame] of this.blanked) byFrame.has(frame) ? byFrame.get(frame)!.push(url) : byFrame.set(frame, [url]);
    const reports = await Promise.all(
      [...byFrame].slice(0, 12).map(async ([frame, blank]) => {
        const main = frame === this.mainFrame;
        const box = main ? o.box : await this.frameView(frame, o.box);
        if (!main && !box) return none;
        const want: PicturesWanted = { ...o, css, box, blank, failed, ms: PICTURES_MS };
        const load = picturesExprForCapture(want);
        const r = main ? (await this.visual<PicturesReport>(load)) ?? none : await this.inFrame<PicturesReport>(frame, load).catch(() => none);
        if (r.styled.length) this.styledFrames.push(frame);
        return r;
      }),
    );
    const styled = reports.flatMap((r) => r.styled);
    while (styled.some((u) => !this.markedCame.has(u)) && Date.now() < end) await sleep(20);
    if (styled.length) await this.run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(1))))', { awaitPromise: true, timeoutMs: 1000 }).catch(noop);
    const late = styled.filter((u) => !this.markedCame.get(u)).map(unmarkPicture);
    const missing = [...new Set([...reports.flatMap((r) => r.missing), ...late])].filter((u) => {
      try {
        return !this.opts.isTracker(new URL(u).hostname);
      } catch {
        return true;
      }
    });
    return { missing, canvas: reports.some((r) => r.canvas), styled };
  }

  private markedDone(id: string, ok: boolean): void {
    const url = this.markedAsks.get(id);
    if (url === undefined) return;
    this.markedAsks.delete(id);
    if (!this.markedCame.has(url)) this.markedCame.set(url, ok);
  }

  /** What to say of a screenshot whose pictures are not all there. */
  tellPictures(r: PicturesReport): void {
    if (r.missing.length) this.warn(missingNote(r.missing));
    if (r.canvas) this.warn(CANVAS_NOTE);
  }

  async restorePictures(): Promise<void> {
    for (const frame of this.styledFrames.splice(0)) await this.inFrame(frame, 'self.__awPicsOff&&self.__awPicsOff()').catch(noop);
  }

  /** Pictures were blocked on this document, or may be in a moment, and none have been asked for since. */
  get picturesBlocked(): boolean {
    return (this.blanked.size > 0 || this.skippedFonts.size > 0 || this.undecided > 0) && !this.picturesOn;
  }

  /** How many pictures on the page have the blank one's size. */
  async blankSized(): Promise<number> {
    return this.run<number>(`(()=>{var __name=(f)=>f;return (${blankSized.toString()})(self,${JSON.stringify([...this.blanked.keys()])})})()`, { timeoutMs: 3000 }).catch(() => 0);
  }

  /** The part of a frame that shows on the page, in the frame's own page coordinates; undefined when it is outside `box`. */
  private async frameView(frame: string, box: PicturesWanted['box']): Promise<PicturesWanted['box']> {
    const view = await this.inFrame<{ x: number; y: number; w: number; h: number }>(frame, '({x:scrollX,y:scrollY,w:innerWidth,h:innerHeight})').catch(() => undefined);
    if (!view?.w || !view.h) return undefined;
    if (!box) return view;
    try {
      const { backendNodeId } = await this.s.send<{ backendNodeId: number }>('DOM.getFrameOwner', { frameId: frame });
      const { model } = await this.s.send<{ model: { border: number[] } }>('DOM.getBoxModel', { backendNodeId });
      const at = await this.run<{ x: number; y: number }>('({x:scrollX,y:scrollY})');
      const q = model.border;
      const [x, y, r, b] = [Math.min(q[0], q[6]) + at.x, Math.min(q[1], q[3]) + at.y, Math.max(q[2], q[4]) + at.x, Math.max(q[5], q[7]) + at.y];
      if (r < box.x || x > box.x + box.w || b < box.y || y > box.y + box.h) return undefined;
    } catch {
      // a frame inside a frame, or gone: load what it shows
    }
    return view;
  }

  /** Evaluate in the engine's isolated world of one frame. */
  private async inFrame<T>(frame: string, expression: string): Promise<T> {
    const contextId = frame === this.mainFrame ? await this.world() : (await this.s.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId: frame, worldName: WORLD })).executionContextId;
    const r = await this.s.send<any>('Runtime.evaluate', { expression: `(()=>{var __name=(f)=>f;return ${expression}})()`, contextId, awaitPromise: true, returnByValue: true }, PICTURES_MS + 5000);
    if (r.exceptionDetails) throw new AwError('internal', `page script failed: ${clip(oneLine(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text), 300)}`);
    return r.result?.value;
  }

  // ───────────────────────────── WebSockets (wsgate.ts) ─────────────────────────────

  /** a request of the in-page gate (its secret path on any origin) */
  private isGate(url: string): boolean {
    if (!url.includes(this.gatePath)) return false;
    try {
      return new URL(url).pathname === this.gatePath;
    } catch {
      return false;
    }
  }

  /**
   * The gate asks whether the page may open a WebSocket to `u` (k=ws), or (in the user's own browser, see
   * refusesWorkers) start a shared or service worker (k=worker).
   * A socket is put to the guard as the http(s) request its handshake is, one verdict per origin like everything else
   * the page loads; once approved, its origin passes the network rules before the answer goes back. Answered here,
   * never sent to the site.
   */
  private async onGate(id: string, url: string, s: CdpSession): Promise<void> {
    let ok = false;
    try {
      const q = new URL(url).searchParams;
      const guard = this.ctx?.guard;
      if (q.get('k') === 'worker') {
        ok = !guardChecksSubresources(guard);
        if (!ok) this.note('the page tried to start a shared or service worker: refused, its requests could not be checked against the policy');
      } else if (q.get('k') === 'ws') {
        const u = q.get('u') ?? '';
        const http = wsHttpUrl(u);
        const har = this.ctx?.net?.har;
        if (http && har && !har.update && har.missing !== 'pass' && harCovers(har, http)) this.note(`WebSocket to ${clip(u, 120)} refused: a HAR file cannot answer it (missing='pass' lets it through)`);
        else if (http && (await this.subVerdict(http)).ok) {
          ok = true;
          if (this.backstop && this.wsEnforce) {
            this.wsApproved.add(wsOriginPattern(u));
            await this.applyRules();
          }
        }
      }
    } catch {
      ok = false; // rules that could not be put in place: the socket would be cut off anyway
    }
    await s
      .send('Fetch.fulfillRequest', {
        requestId: id,
        responseCode: 200,
        responseHeaders: [
          { name: 'Content-Type', value: 'text/plain' },
          { name: 'Cache-Control', value: 'no-store' },
        ],
        body: Buffer.from(ok ? 'ok' : 'no').toString('base64'),
      })
      .catch(noop);
  }

  /** the network rules for this page now, or null when the session's guard enforces nothing */
  private currentRules(): import('./wsgate.ts').NetRule[] | null {
    return this.wsEnforce ? wsRules(this.wsApproved, this.netCond) : null;
  }


  private rulesFor(t: CdpSession, rules: import('./wsgate.ts').NetRule[]): import('./wsgate.ts').NetRule[] {
    return this.fenced.has(t.id) ? fencedRules(rules, this.webApproved, this.netCond) : rules;
  }

  /** The guard approved this address for a fenced worker: its origin is reachable before the request goes on. */
  private letThrough(url: string, w: CdpSession): Promise<void> | void {
    const origin = originOf(url);
    if (!origin) return;
    const now = this.opening.get(origin);
    if (now || this.webApproved.has(origin)) return now;
    this.webApproved.add(origin);
    const done = Promise.all([...this.fenced].map((id) => this.workers.get(id)).map((t) => t && this.workerNet(t).catch((e) => {
      if (t.id === w.id) throw e;
    }))).then(noop, (e) => {
      this.webApproved.delete(origin);
      throw e;
    }).finally(() => this.opening.delete(origin));
    this.opening.set(origin, done);
    return done;
  }

  /**
   * Chrome: the WebSocket rules of the page and its workers follow the guard and the approved origins. Without an
   * enforcing guard the page has no rules of ours and Network.emulateNetworkConditions alone sets its network.
   */
  private async applyRules(): Promise<void> {
    if (!this.backstop) return;
    const rules = this.currentRules();
    const sig = rules ? JSON.stringify(rules) : '';
    if (sig === this.rulesSig) return;
    const s = this.s;
    try {
      if (rules) {
        await Promise.all([s, ...this.workers.values()].map((t) => t.send('Network.emulateNetworkConditionsByRule', { matchedNetworkConditions: this.rulesFor(t, rules) }).catch((e) => {
          if (t === s) throw e;
        })));
      } else {
        const c = this.netCond;
        await Promise.all([
          s.send('Network.emulateNetworkConditions', { offline: !!c?.offline, latency: c?.latency ?? 0, downloadThroughput: c?.down ?? -1, uploadThroughput: c?.up ?? -1 }),
          ...[...this.workers.values()].map((t) => t.send('Network.emulateNetworkConditionsByRule', { matchedNetworkConditions: [] }).then(() => this.workerNet(t)).catch(noop)),
        ]);
      }
      this.rulesSig = sig;
    } catch (e) {
      this.rulesSig = '';
      throw e;
    }
  }

  /**
   * Chrome: a dedicated worker of the page (or of one of its workers), attached paused. Before its script runs it gets
   * the network rules and the gate; then its own workers are attached the same way. One whose rules could not be put
   * in place while the guard enforces is left paused: it never runs. The page's request interception covers the
   * dedicated workers of its documents; one started by a shared or service worker (`own`) gets interception of its own.
   */
  private async onWorker(p: any, own = false): Promise<void> {
    const sid = String(p.sessionId ?? '');
    const info = p.targetInfo ?? {};
    if (!sid) return;
    const w = this.cdp.session(sid);
    if (info.type !== 'worker') {
      void w.send('Runtime.runIfWaitingForDebugger').catch(noop);
      return;
    }
    this.workers.set(sid, w);
    // the page announces the request for the worker's script, the worker reports its end: without it the page never goes quiet
    const ended = (q: any) => {
      const row = this.netLog.get(String(q.requestId));
      if (row && q.encodedDataLength) row.size = Number(q.encodedDataLength);
      if (this.inflight.has(String(q.requestId))) this.answered(String(q.requestId));
    };
    w.on('Network.loadingFinished', ended);
    w.on('Network.loadingFailed', ended);
    this.answers(w);
    w.on('Target.attachedToTarget', (q) => void this.onWorker(q, own));
    w.on('Target.detachedFromTarget', (q) => this.dropWorker(String(q.sessionId ?? '')));
    try {
      if (own) {
        this.fenced.add(sid);
        this.intercept(w);
        await w.send('Fetch.enable', { patterns: this.withResponses(ALL_REQUESTS), handleAuthRequests: true }, 5000);
      }
      await w.send('Network.enable', undefined, 5000);
      await Promise.all([
        this.workerNet(w),
        w.send('Runtime.evaluate', { expression: wsGateSource(this.gatePath, this.backstop, this.refusesWorkers) }, 5000),
        w.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'worker', exclude: false }] }, 5000).catch(noop),
      ]);
    } catch {
      if ((this.backstop && this.wsEnforce) || (own && guardChecksSubresources(this.ctx?.guard))) {
        this.note('a worker of the page was stopped: its connections could not be checked against the policy');
        return;
      }
    }
    await w.send('Runtime.runIfWaitingForDebugger').catch(noop);
  }

  /** a worker's session tells how the writes it sent ended */
  private answers(w: CdpSession): void {
    w.on('Network.responseReceived', (q) => this.wrote(q.requestId, Number(q.response?.status)));
    w.on('Network.loadingFailed', (q) => this.wrote(q.requestId, String(q.errorText ?? 'failed')));
  }

  /** a worker's own paused requests (and auth prompts) go through the page's checks, answered on the worker's session */
  private intercept(w: CdpSession): void {
    w.on('Fetch.requestPaused', (q) => void this.onPaused(q, w));
    w.on('Fetch.authRequired', (q) => void this.onAuth(q, w));
  }

  /**
   * Chrome: a shared or service worker started in this page's context (the pool attached it at the browser, paused).
   * The page's request interception does not reach it, so it gets the same checks as the page before its script runs:
   * every request it makes is paused and put to the session's guard (onPaused, as a subresource of the page), its
   * WebSockets are under the network rules, a shared worker gets the gate, and workers it starts are attached the same
   * way. Rejects when that could not be done: the pool then closes the worker, which never runs. Its script was
   * fetched by the browser before it existed: it is same-origin with the page that registered it.
   */
  async adoptWorker(w: CdpSession, type: string): Promise<void> {
    const sid = w.id;
    const enforce = guardChecksSubresources(this.ctx?.guard);
    const kind = type === 'service_worker' ? 'service' : 'shared';
    // before the session's first call there is no guard to ask; a Chrome without per-URL network rules cannot keep a
    // service worker's WebSockets (it has no gate: no synchronous XHR there) from a refused host
    if (!this.ctx || (enforce && !this.backstop && type === 'service_worker')) {
      this.note(`a ${kind} worker of the page was stopped: its requests could not be checked against the policy`);
      throw new AwError('unsupported', `${kind} worker refused`);
    }
    this.workers.set(sid, w);
    this.fenced.add(sid);
    // what the page itself may load needs no second question
    for (const [origin, verdict] of this.subVerdicts) if (/^https?:/.test(origin) && (await verdict).ok) this.webApproved.add(origin);
    this.intercept(w);
    this.answers(w);
    w.on('Target.attachedToTarget', (q) => void this.onWorker(q, true));
    w.on('Target.detachedFromTarget', (q) => this.dropWorker(String(q.sessionId ?? '')));
    try {
      // (Fetch first: a shared worker whose Network domain is already on when Fetch.enable arrives is not intercepted)
      await w.send('Fetch.enable', { patterns: this.withResponses(ALL_REQUESTS), handleAuthRequests: true }, 5000);
      await w.send('Network.enable', undefined, 5000);
      await Promise.all([
        this.workerNet(w),
        type === 'shared_worker' ? w.send('Runtime.evaluate', { expression: wsGateSource(this.gatePath, this.backstop, false) }, 5000) : undefined,
        w.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'worker', exclude: false }] }, 5000).catch(noop),
      ]);
    } catch (e) {
      if (enforce || (this.backstop && this.wsEnforce)) {
        this.workers.delete(sid);
        this.note(`a ${kind} worker of the page was stopped: its requests could not be checked against the policy`);
        throw e;
      }
    }
    await w.send('Runtime.runIfWaitingForDebugger');
  }

  /** a worker is gone: its session is forgotten */
  dropWorker(sid: string): void {
    this.fenced.delete(sid);
    if (!sid || !this.workers.delete(sid)) return;
    this.cdp.dropSession(sid, 'worker gone');
  }

  /**
   * The page's documents refuse shared and service workers (wsgate.ts) only in the user's own browser: there they run
   * in the user's profile, shared with the user's own tabs, so no worker can be told to belong to this session. In a
   * context of ours the pool attaches them and adoptWorker puts them under the guard; Lightpanda runs no worker scripts.
   */
  private get refusesWorkers(): boolean {
    return !this.opts.lightpanda && !!this.opts.shared;
  }

  /**
   * Lightpanda: a document's response headers are in. What Chrome would not show (an attachment, a type it cannot
   * display) is saved as a download in the session's folder, as Chrome saves it, and a 204/205 leaves the page as it
   * is; both by aborting the navigation, which in Lightpanda keeps the current page.
   */
  private async onResponse(p: any, mainDoc: boolean): Promise<void> {
    const s = this.s;
    const id = p.requestId;
    const url: string = p.request?.url ?? '';
    const abort = () => s.send('Fetch.failRequest', { requestId: id, errorReason: 'Aborted' }).catch(noop);
    const pass = () => s.send('Fetch.continueRequest', { requestId: id }).catch(noop);
    const headers: Record<string, string> = {};
    for (const h of p.responseHeaders ?? []) headers[String(h.name).toLowerCase()] = String(h.value);
    const status = Number(p.responseStatusCode) || 0;
    if (mainDoc && (status === 204 || status === 205)) return void (await abort());
    if (status >= 300 && status < 400) {
      if (mainDoc && headers.location && p.networkId) this.redirectNet = String(p.networkId);
      return void (await pass());
    }
    const disposition = headers['content-disposition'] ?? '';
    const mime = (headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (!/^\s*attachment/i.test(disposition) && displayable(mime)) return void (await pass());
    const name = withExtension(clip(oneLine(downloadName(disposition, url)) || 'file', 80), mime);
    this.download = { url, name };
    if (!this.downloadPath) {
      this.note(`download blocked: ${name} (${clip(url, 160)})`);
      return void (await abort());
    }
    const cap = this.opts.maxDownloadBytes ?? 250 * 1024 * 1024;
    const key = `lp-${id}`;
    try {
      if (Number(headers['content-length']) > cap) throw new Error('too large');
      const r = await s.send<{ body: string; base64Encoded: boolean }>('Fetch.getResponseBody', { requestId: id }, 60_000);
      const bytes = Buffer.from(r.body ?? '', r.base64Encoded ? 'base64' : 'utf8');
      if (bytes.length > cap) throw new Error('too large');
      const path = uniquePath(this.downloadPath, name);
      writeFileSync(path, bytes);
      this.downloads.set(key, { name, url, state: 'done', path, bytes: bytes.length });
    } catch {
      this.downloads.set(key, { name, url, state: 'failed', path: '', bytes: 0 });
    }
    await abort();
  }

  /**
   * The session's route for this paused request, counted (times=, rate=). A CORS preflight is matched by the method it
   * asks about and counts for nothing: it goes with the request behind it, answered while the route still applies; a
   * route that only delays leaves it alone.
   */
  private routeFor(p: any): import('../../types.ts').NetRoute | undefined {
    const routes = this.ctx?.net?.routes;
    if (!routes || !routes.length) return undefined;
    const url = String(p.request?.url ?? '');
    const method = String(p.request?.method ?? 'GET');
    const asked = method === 'OPTIONS' ? headerOf(p.request?.headers, 'Access-Control-Request-Method') : undefined;
    if (asked) return matchRoute(routes, url, String(asked), wouldTake);
    return matchRoute(routes, url, method, takeRoute);
  }

  // ── a HAR file in place of the network (src/har.ts) ──

  /** bodies of the POSTs begin() was asked to make: the browser reports the navigation it was told to do, a GET */
  private harPosts = new Map<string, { post: string; mime: string }>();
  private harMissed = 0;

  /** What the session's HAR file says to a paused request; undefined when there is none to ask. A preflight counts for nothing. */
  private harFor(p: any, mainDoc: boolean): { answer?: HarAnswer; miss?: string; preflight?: boolean } | undefined {
    const ctx = this.ctx;
    const ctl = ctx?.net?.har;
    const url = String(p.request?.url ?? '');
    if (!ctx || ctl?.update || !harCovers(ctl, url) || isOffline(ctx.emulate)) return undefined;
    const redact = (t: string) => ctx.guard.redact(t);
    const req = p.request ?? {};
    const asked = req.method === 'OPTIONS' ? headerOf(req.headers, 'Access-Control-Request-Method') : undefined;
    if (asked) return { ...lookup(ctl, { url, method: asked }, redact, true), preflight: true };
    const o = mainDoc && !p.redirectedRequestId ? this.navOverride : undefined;
    if (o?.method === 'POST') return lookup(ctl, { url, method: 'POST', post: typeof o.body === 'string' ? o.body : Buffer.from(o.body ?? new Uint8Array()).toString('utf8'), mime: o.contentType ?? 'application/x-www-form-urlencoded' }, redact);
    return lookup(ctl, { url, method: String(req.method ?? 'GET'), post: postOf(req), mime: headerOf(req.headers, 'content-type') }, redact);
  }

  /** Answer from the file, or refuse what is not in it; false: let it through (missing='pass'). */
  private async serveHar(p: any, har: { answer?: HarAnswer; miss?: string; preflight?: boolean }, s: CdpSession, mainDoc: boolean): Promise<boolean> {
    const id = p.requestId;
    const url = String(p.request?.url ?? '');
    const a = har.answer;
    if (!a) {
      if (this.ctx?.net?.har?.missing === 'pass') return false;
      if (mainDoc) {
        // as for a navigation the guard refuses: dropped, and the page the agent was on stays
        this.navOverride = undefined;
        this.policy = { url, reason: missText(har.miss!) };
        await s.send('Fetch.fulfillRequest', { requestId: id, responseCode: 204 }).catch(noop);
        return true;
      }
      if (++this.harMissed <= 3) this.note(this.harMissed === 1 ? missText(har.miss!) : har.miss!);
      this.problem('request', 'error', har.miss!);
      await s.send('Fetch.failRequest', { requestId: id, errorReason: 'BlockedByClient' }).catch(noop);
      return true;
    }
    if (mainDoc) this.navOverride = undefined;
    if (har.preflight) {
      const m = mockResponse({ pattern: '', hits: 0 }, p.request?.headers ?? {}, 'OPTIONS');
      await s.send('Fetch.fulfillRequest', { requestId: id, responseCode: m.code, responseHeaders: m.headers }).catch(noop);
      return true;
    }
    if (a.failed) {
      await s.send('Fetch.failRequest', { requestId: id, errorReason: failureOf(a) }).catch(noop);
      return true;
    }
    if (await this.keepOwnPdf(p, a.headers.map(([name, value]) => ({ name, value })), a.body.toString('base64'), s)) return true;
    await s
      .send('Fetch.fulfillRequest', { requestId: id, responseCode: a.status, responseHeaders: a.headers.map(([name, value]) => ({ name, value })), ...(a.body.length ? { body: a.body.toString('base64') } : {}) })
      .catch(() => s.send('Fetch.failRequest', { requestId: id, errorReason: 'Failed' }).catch(noop));
    return true;
  }

  /**
   * The page's own answer is a PDF: its bytes are kept as they came in, because Chrome only shows them in a viewer whose
   * HTML is what it later gives as the body. Never fetched again: a second request would go round the guard, the
   * session's routes and its proxy, and a link that works once would be spent.
   */
  private async keepPdf(p: any, s: CdpSession): Promise<boolean> {
    const get = (n: string) => String((p.responseHeaders ?? []).find((h: any) => String(h.name).toLowerCase() === n)?.value ?? '');
    const status = Number(p.responseStatusCode) || 0;
    if (!p.networkId || status < 200 || status >= 300 || !PDF_MIME.test(get('content-type')) || /^\s*attachment/i.test(get('content-disposition'))) return false;
    if (Number(get('content-length')) > MAX_PDF) {
      this.note(`the PDF is over ${MAX_PDF >> 20} MB and was not read; download() saves it`);
      return false;
    }
    const r = await s.send<{ body: string; base64Encoded: boolean }>('Fetch.getResponseBody', { requestId: p.requestId }, 60_000).catch(() => undefined);
    if (r) this.pdf = { id: String(p.networkId), bytes: new Uint8Array(Buffer.from(r.body ?? '', r.base64Encoded ? 'base64' : 'latin1')) };
    return !!r;
  }

  /**
   * Chromium's headless shell has no PDF viewer: it makes a download of the PDF and stays on the page before it.
   * Asked once, ahead of the first navigation (navigate): a page whose navigation is paused does not answer.
   */
  private hasPdfViewer(): Promise<boolean> {
    return (this.pdfViewer ??= this.s.send<any>('Runtime.evaluate', { expression: 'navigator.pdfViewerEnabled', returnByValue: true }, 2000).then((r) => r?.result?.value !== false, () => true));
  }
  private pdfViewer?: Promise<boolean>;

  /** Without a viewer the page at the PDF's address is an empty one; what is read of it are the bytes kept. */
  private async standIn(requestId: string, s: CdpSession): Promise<void> {
    await s
      .send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }, { name: 'Cache-Control', value: 'no-store' }], body: Buffer.from('<!doctype html><title>PDF</title>').toString('base64') })
      .catch(noop);
  }

  /** The same for an answer that is ours (a route, a HAR file), which is not paused a second time. True: it was answered here. */
  private async keepOwnPdf(p: any, headers: { name: string; value: string }[], body: string | undefined, s: CdpSession): Promise<boolean> {
    if (!body || !p.networkId || p.resourceType !== 'Document' || p.frameId !== this.mainFrame || !headers.some((h) => /^content-type$/i.test(h.name) && PDF_MIME.test(h.value))) return false;
    this.pdf = { id: String(p.networkId), bytes: new Uint8Array(Buffer.from(body, 'base64')) };
    if (await this.hasPdfViewer()) return false;
    await this.standIn(p.requestId, s);
    return true;
  }

  /** route(har=…, update=1): a response whose headers are in is written down with its body, then handed to the page. */
  private async recordHar(p: any, s: CdpSession, go: () => Promise<unknown>): Promise<void> {
    const id = p.requestId;
    try {
      const ctx = this.ctx;
      const ctl = ctx?.net?.har;
      const url = String(p.request?.url ?? '');
      if (!ctx || !ctl?.update || !harCovers(ctl, url)) return;
      const req = p.request ?? {};
      if (req.method === 'OPTIONS' && headerOf(req.headers, 'Access-Control-Request-Method')) return;
      const headers = (p.responseHeaders ?? []).map((h: any) => [String(h.name), String(h.value)] as [string, string]);
      const get = (n: string) => headers.find(([k]: [string, string]) => k.toLowerCase() === n)?.[1] ?? '';
      const status = Number(p.responseStatusCode) || 0;
      const mime = get('content-type').split(';')[0].trim().toLowerCase();
      const forced = this.harPosts.get(String(p.networkId));
      this.harPosts.delete(String(p.networkId));
      let post = forced?.post ?? postOf(req);
      if (post === undefined && p.networkId) post = await s.send<{ postData: string }>('Network.getRequestPostData', { requestId: p.networkId }, 5000).then((r) => r.postData, () => undefined);
      const row: HarRow = {
        method: forced ? 'POST' : String(req.method ?? 'GET'), url, type: String(p.resourceType ?? 'Other'), status, statusText: p.responseStatusText, failed: '', wall: Date.now(), mime,
        reqHeaders: { ...req.headers, ...(forced ? { 'Content-Type': forced.mime } : {}) }, resHeaders: headers,
        ...(post === undefined || post.length > 256 * 1024 ? { postNote: 'body left out' } : post ? { post } : {}),
      };
      if (p.responseErrorReason) row.failed = String(p.responseErrorReason);
      else if (!(status >= 300 && status < 400)) {
        // a stream never ends, and a large file would be held in memory whole
        const skip = mime === 'text/event-stream' || Number(get('content-length')) > MAX_HAR_BODY;
        const r = skip ? undefined : await s.send<{ body: string; base64Encoded: boolean }>('Fetch.getResponseBody', { requestId: id }, 15_000).catch(() => undefined);
        const bytes = r && Buffer.from(r.body ?? '', r.base64Encoded ? 'base64' : 'utf8');
        row.size = bytes?.length;
        Object.assign(row, harBody(bytes, mime));
      }
      record(ctx, ctl, row);
    } finally {
      await go();
    }
  }

  private async serveRoute(p: any, route: import('../../types.ts').NetRoute, s: CdpSession): Promise<void> {
    const reqHeaders: Record<string, string> = p.request?.headers ?? {};
    const preflight = p.request?.method === 'OPTIONS' && !!headerOf(reqHeaders, 'Access-Control-Request-Method');
    if (route.delay) await sleep(route.delay);
    if (route.abort && !preflight) {
      await s.send('Fetch.failRequest', { requestId: p.requestId, errorReason: route.abort }).catch(noop);
      return;
    }
    const m = mockResponse(route, reqHeaders, String(p.request?.method ?? 'GET'));
    if (await this.keepOwnPdf(p, m.headers, m.body, s)) return;
    await s.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: m.code, responseHeaders: m.headers, ...(m.body ? { body: m.body } : {}) }).catch(noop);
  }

  /** A basic-auth prompt: answered with the session's credentials for the page's own origin (or the origins auth() named). */
  private async onAuth(p: any, s: CdpSession): Promise<void> {
    const id = String(p.requestId);
    const ch = p.authChallenge ?? {};
    const answer = (response: string, extra: Record<string, unknown> = {}) => s.send('Fetch.continueWithAuth', { requestId: id, authChallengeResponse: { response, ...extra } }).catch(noop);
    const ctx = this.ctx;
    const net = ctx?.net;
    const origin = String(ch.origin ?? '');
    if (!ctx || !net?.auth || ch.source === 'Proxy' || !/basic/i.test(String(ch.scheme ?? '')) || !mayAnswer(net, origin, originOf(this.url)) && !mayAnswer(net, origin, this.navOrigin)) return void (await answer('Default'));
    if (this.authTried.has(id)) {
      // the server said no to what we sent: stop instead of asking again
      this.note(`${origin} rejected the credentials from auth()`);
      return void (await answer('CancelAuth'));
    }
    try {
      const header = basicFor(ctx, origin);
      const [user, pass] = splitBasic(header);
      if (this.authTried.size > 200) this.authTried.clear();
      this.authTried.add(id);
      rememberChallenge(net, origin);
      await answer('ProvideCredentials', { username: user, password: pass });
    } catch (e) {
      // a secret handle that may not go to this origin, for instance
      this.note(`auth: ${clip((e as Error).message, 160)}`);
      await answer('CancelAuth');
    }
  }

  // ───────────────────────────── calls ─────────────────────────────

  /** Start serving one engine call. */
  async begin(ctx: SessionCtx): Promise<void> {
    this.ctx = ctx;
    if (ctx.net?.init?.length || ctx.net?.routes?.length || ctx.net?.har) this.scripted = true;
    if (ctx.writes) ctx.writes.socket = this.ownSockets.size > 0;
    // what a lazy action set off belongs to the call that catches up with it: a refused navigation, a popup to follow
    if (!this.pending) {
      this.policy = undefined;
      this.download = undefined;
      this.navError = '';
      this.popupUrl = '';
    }
    this.pageErrors = 0;
    // headers('Accept-Language: …') of the session wins: the user-agent override below would otherwise overrule the header
    const asked = Object.entries(ctx.net?.headers ?? {}).find(([k]) => k.toLowerCase() === 'accept-language')?.[1];
    const lang = asked ?? (ctx.emulate?.locale ? `${ctx.emulate.locale},${ctx.emulate.locale.split('-')[0]};q=0.9` : 'en-US,en;q=0.9');
    // a browser that cannot emulate keeps its own user agent (Lightpanda refuses any that says "Mozilla")
    const ua = this.opts.caps?.emulate === false ? '' : consistentUa(ctx.userAgent, this.opts.defaultUserAgent);
    if (ua && (ua !== this.userAgent || lang !== this.langSig)) {
      this.userAgent = ua;
      this.langSig = lang;
      await this.s.send('Emulation.setUserAgentOverride', { userAgent: ua, acceptLanguage: lang, userAgentMetadata: uaMetadata(ua, this.opts.browserVersion) });
    }
    await this.emulate(ctx.emulate ?? {});
    await this.applyNet(ctx);
    await this.syncInterception(ctx);
    await this.allowDownloads(ctx.id);
  }

  private headerSig = '{}';
  private initSig = '[]';
  private initIds: string[] = [];

  /** The session's extra request headers and init scripts, put on this page when they differ from what it has. */
  private async applyNet(ctx: SessionCtx): Promise<void> {
    const headers = ctx.net?.headers ?? {};
    const hsig = JSON.stringify(headers);
    if (hsig !== this.headerSig) {
      await this.s.send('Network.setExtraHTTPHeaders', { headers });
      this.headerSig = hsig;
    }
    const init = ctx.net?.init ?? [];
    const isig = JSON.stringify(init);
    if (isig !== this.initSig) {
      for (const id of this.initIds.splice(0)) await this.s.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: id }).catch(noop);
      // main world, every frame, before the page's own scripts
      for (const source of init) this.initIds.push((await this.s.send<{ identifier: string }>('Page.addScriptToEvaluateOnNewDocument', { source })).identifier);
      this.initSig = isig;
    }
  }

  // what init() set: full interception, no block list (so the first begin() re-sends only what differs)
  // (set in the constructor: a field initialiser would run before opts is set)
  private icpSig: string;
  private blockSig = '[]';

  /**
   * Pause only what must be paused (see intercept.ts): re-issued when the session's routes, auth or guard change.
   * Tracker hosts go to the browser's block list only in the narrowed mode; under full interception Node refuses them.
   */
  private async syncInterception(ctx: SessionCtx): Promise<void> {
    const hosts = this.opts.trackerHosts ?? [];
    // (Lightpanda has no Network.setBlockedURLs: trackers are refused in Node on every paused request, as for odd host names)
    const needs = { guard: ctx.guard, images: this.opts.images, net: ctx.net, exoticTrackers: !!this.opts.lightpanda || hasExoticHosts(hosts), trackers: hosts };
    const patterns = this.withResponses(fetchPatterns(needs));
    // the gate's questions are always paused (they must never reach the site)
    if (!patterns.some((x) => x.urlPattern === '*')) patterns.push({ urlPattern: `*${this.gatePath}?*`, requestStage: 'Request' });
    const sig = JSON.stringify(patterns);
    if (sig !== this.icpSig) {
      await this.enableFetch(patterns);
      this.icpSig = sig;
    }
    const urls = blockedUrls(needs, hosts);
    const bsig = JSON.stringify(urls);
    if (bsig !== this.blockSig) {
      await this.s.send('Network.setBlockedURLs', { urls });
      this.blockSig = bsig;
    }
    if (this.backstop) {
      this.wsEnforce = guardChecksSubresources(ctx.guard);
      await this.applyRules();
    }
  }

  /**
   * Fetch.enable with the patterns this browser takes. A resource type it does not know in a filter fails the whole
   * call (Chrome 158 refuses TextTrack and Prefetch), so that type is left out from then on: such requests are then
   * not paused, which only matters in the narrowed mode (no enforcing guard), where they were merely dropped to save
   * bandwidth.
   */
  private async enableFetch(patterns: import('./intercept.ts').FetchPattern[]): Promise<void> {
    for (;;) {
      const use = patterns.filter((x) => !x.resourceType || !unknownFetchTypes.has(x.resourceType));
      try {
        await this.s.send('Fetch.enable', { patterns: use, handleAuthRequests: true });
        return;
      } catch (e) {
        const m = /Unknown resource type in fetch filter: '([^']+)'/.exec(String((e as Error).message));
        if (!m || unknownFetchTypes.has(m[1])) throw e;
        unknownFetchTypes.add(m[1]);
      }
    }
  }

  /** Documents are paused at the response too: for a PDF's bytes (keepPdf); in Lightpanda for downloads and a 204 (onResponse) */
  private withResponses(patterns: readonly import('./intercept.ts').FetchPattern[]): import('./intercept.ts').FetchPattern[] {
    return [...patterns, !this.opts.lightpanda && this.ctx?.net?.har?.update ? ALL_RESPONSES : DOCUMENT_RESPONSES];
  }

  /**
   * The network log as a HAR 1.2 document (the requests since this page loaded), credentials masked; `bodies`: with what
   * the browser still has of the answers.
   */
  async har(bodies = false): Promise<{ text: string; count: number }> {
    const redact = (t: string) => this.ctx?.guard.redact(t) ?? t;
    const rows: HarRow[] = [];
    for (const [id, r] of this.netLog) {
      const row: HarRow = {
        method: r.method, url: r.final ?? r.url, type: r.type, status: r.status, failed: r.failed, wall: r.wall, ms: r.ms,
        reqHeaders: r.reqHeaders, resHeaders: r.resHeaders, mime: r.mime, statusText: r.statusText, protocol: r.protocol, size: r.size, post: r.post,
      };
      for (const h of r.hops ?? []) rows.push(maskRow({ ...row, url: h.url, status: h.status, statusText: '', failed: '', resHeaders: h.headers, mime: '', size: 0 }, redact));
      if (bodies && r.status && !r.failed && /^https?:/i.test(r.url)) {
        const b = await this.s.send<{ body: string; base64Encoded: boolean }>('Network.getResponseBody', { requestId: id }, 5000).catch(() => undefined);
        Object.assign(row, b ? harBody(Buffer.from(b.body, b.base64Encoded ? 'base64' : 'utf8'), r.mime ?? '') : { note: 'body left out: the browser no longer had it' });
      }
      rows.push(maskRow(row, redact));
    }
    return { text: buildHar(maskUrl(this.url), '', rows, VERSION), count: rows.length };
  }

  /** What the open document has asked the network for, for perf(): requests and bytes by type. */
  traffic(): Traffic {
    const out: Traffic = { types: [], skipped: [], images: this.opts.images || !this.blanked.size };
    const types = new Map<string, { type: string; n: number; bytes: number }>();
    const skipped = new Map<string, number>();
    let largest: NetRow | undefined;
    const add = (type: string, n: number, bytes: number) => {
      const t = types.get(type) ?? { type, n: 0, bytes: 0 };
      t.n += n;
      t.bytes += bytes;
      types.set(type, t);
    };
    for (const r of this.netLog.values()) {
      if (!/^https?:/i.test(r.url)) continue;
      if (tabIcon(r.type, r.url)) continue;
      const type = typeWord(r.type);
      if (r.ours) {
        skipped.set(type, (skipped.get(type) ?? 0) + 1);
        continue;
      }
      add(type, 1, r.size ?? 0);
      if (r.size && r.size > (largest?.size ?? 0)) largest = r;
    }
    if (this.unlogged.n) add('other', this.unlogged.n, this.unlogged.bytes);
    out.skipped = [...skipped].map(([type, n]) => ({ type, n }));
    // no row for the document itself: it loaded before this driver listened, and so did an unknown part of the rest
    if (![...this.netLog.values()].some((r) => r.type === 'Document' && /^https?:/i.test(r.url))) return out;
    out.types = [...types.values()];
    out.requests = out.types.reduce((n, t) => n + t.n, 0);
    out.bytes = out.types.reduce((n, t) => n + t.bytes, 0);
    if (largest) out.largest = { url: clip(largest.url.replace(/^https?:\/\/[^/]+/, '').replace(/[?#].*$/, '') || '/', 60), bytes: largest.size! };
    return out;
  }

  /** Put the session's emulation (viewport, device, locale, timezone, location, dark mode, offline) on this page. */
  private async emulate(e: Emulation): Promise<void> {
    const sig = JSON.stringify(e);
    if (sig === this.emuSig) return;
    if (this.opts.caps?.emulate === false) {
      // the runtime keeps emulating sessions off such a browser; if one gets here, say so instead of ignoring it
      if (Object.values(e).some((v) => v !== undefined && v !== false && v !== '')) throw new AwError('unsupported', 'this engine cannot emulate a device, viewport, locale, time zone or location', "engine('chrome') can");
      this.emuSig = sig;
      return;
    }
    const s = this.s;
    const w = e.width ?? this.opts.viewport.width;
    const h = e.height ?? this.opts.viewport.height;
    const bad = (what: string, v: string) => (err: unknown) => {
      if (err instanceof AwError && /invalid|unknown|not supported|Invalid/i.test(err.message)) throw new AwError('bad_request', `unknown ${what} '${v}'`);
      throw err;
    };
    const features = [
      { name: 'prefers-color-scheme', value: e.dark ? 'dark' : '' },
      { name: 'prefers-reduced-motion', value: e.motion ? 'reduce' : '' },
      { name: 'prefers-contrast', value: e.contrast ? 'more' : '' },
      { name: 'forced-colors', value: e.forcedColors ? 'active' : '' },
    ];
    const net = netProfile(e);
    this.slow = slowFactor(e);
    const perms = cdpPermissions(e.permissions, !!e.geo);
    await Promise.all([
      s.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: e.dpr ?? 1, mobile: !!e.mobile }),
      s.send('Emulation.setTouchEmulationEnabled', { enabled: !!e.mobile }),
      s.send('Emulation.setLocaleOverride', e.locale ? { locale: e.locale } : {}).catch(e.locale ? bad('locale', e.locale) : noop),
      s.send('Emulation.setTimezoneOverride', { timezoneId: e.tz ?? '' }).catch(bad('timezone', e.tz ?? '')),
      s.send('Emulation.setEmulatedMedia', { features }).catch(noop),
      this.emulateNetwork({ offline: isOffline(e), latency: net?.latency ?? 0, down: net?.down ?? -1, up: net?.up ?? -1 }),
      s.send('Emulation.setCPUThrottlingRate', { rate: e.cpu ?? 1 }).catch(noop),
      // permissions are a browser-context setting: in the user's own profile they are not ours to change
      this.opts.shared
        ? undefined
        : perms.length
          ? this.cdp.send('Browser.grantPermissions', { permissions: perms, browserContextId: this.contextId }).then(() => void (this.granted = true)).catch(noop)
          : this.granted
            ? this.cdp.send('Browser.resetPermissions', { browserContextId: this.contextId }).then(() => void (this.granted = false)).catch(noop)
            : undefined,
      e.geo ? s.send('Emulation.setGeolocationOverride', { latitude: e.geo.lat, longitude: e.geo.lon, accuracy: 50 }) : s.send('Emulation.setGeolocationOverride', {}).catch(noop),
    ]);
    this.viewport = { width: w, height: h };
    this.emuSig = sig;
  }

  /**
   * The session's network emulation. Network.emulateNetworkConditions also clears the WebSocket rules, so where the
   * page has them they are sent again right behind it, with the emulation folded in (to its workers too).
   */
  private emulateNetwork(c: NetCond): Promise<unknown> {
    this.netCond = c;
    const s = this.s;
    const sent = s.send('Network.emulateNetworkConditions', { offline: c.offline, latency: c.latency, downloadThroughput: c.down, uploadThroughput: c.up }).catch(noop);
    const rules = this.backstop && this.rulesSig ? this.currentRules() : null;
    // a worker makes its requests on its own account: the page's network does not reach them
    if (!rules) return Promise.all([sent, ...[...this.workers.values()].map((w) => this.workerNet(w).catch(noop))]);
    this.rulesSig = JSON.stringify(rules);
    return Promise.all([
      sent,
      s.send('Network.emulateNetworkConditionsByRule', { matchedNetworkConditions: rules }).catch(() => void (this.rulesSig = '')),
      ...[...this.workers.values()].map((w) => w.send('Network.emulateNetworkConditionsByRule', { matchedNetworkConditions: rules }).catch(noop)),
    ]);
  }

  /** The page's network rules on one of its workers; without rules, the emulated network alone. */
  private async workerNet(w: CdpSession): Promise<void> {
    const rules = this.backstop ? this.currentRules() : null;
    if (rules) return void (await w.send('Network.emulateNetworkConditionsByRule', { matchedNetworkConditions: this.rulesFor(w, rules) }, 5000));
    const c = this.netCond;
    if (c) await w.send('Network.emulateNetworkConditions', { offline: c.offline, latency: c.latency, downloadThroughput: c.down, uploadThroughput: c.up }, 5000).catch(noop);
  }

  // ───────────────────────────── downloads, logs, scripts ─────────────────────────────

  /** Files the page saves land in a folder of this session instead of being refused. */
  private async allowDownloads(session: string): Promise<void> {
    const root = this.opts.downloadDir;
    if (!root || this.downloadPath || this.opts.shared || this.opts.caps?.download === false) return;
    const dir = join(root, session.replace(/[^\w.-]+/g, '_').slice(0, 64) || 'session');
    try {
      // Chrome makes the session's folder when a file arrives; made here, every session that saves nothing left an empty one
      mkdirSync(this.opts.lightpanda ? dir : root, { recursive: true });
    } catch {
      return;
    }
    this.downloadPath = dir;
    if (this.opts.lightpanda) return; // it never downloads by itself: onResponse saves the files
    await this.cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir, browserContextId: this.contextId, eventsEnabled: true }).catch(() => {
      this.downloadPath = '';
    });
    this.offDownloads = this.cdp.on('Browser.downloadProgress', (p) => {
      const d = this.downloads.get(String(p.guid));
      if (!d) return;
      d.bytes = Number(p.receivedBytes) || d.bytes;
      const cap = this.opts.maxDownloadBytes ?? 250 * 1024 * 1024;
      if (p.state === 'inProgress' && d.bytes > cap) {
        void this.cdp.send('Browser.cancelDownload', { guid: p.guid, browserContextId: this.contextId }).catch(noop);
        return;
      }
      if (p.state === 'completed') {
        d.state = 'done';
        d.path = typeof p.filePath === 'string' && p.filePath ? p.filePath : this.guessPath(d.name);
        try {
          d.bytes = statSync(d.path).size;
        } catch {}
      } else if (p.state === 'canceled') d.state = 'failed';
      if (d.state !== 'running') for (const w of this.downloadWaiters.splice(0)) w();
    });
  }

  private guessPath(name: string): string {
    const base = join(this.downloadPath, name);
    try {
      statSync(base);
      return base;
    } catch {}
    try {
      const m = readdirSync(this.downloadPath).filter((f) => f.startsWith(name.replace(/\.[^.]*$/, '')));
      if (m.length) return join(this.downloadPath, m[m.length - 1]);
    } catch {}
    return base;
  }

  /** Wait (briefly) for downloads this call started, and tell the agent where the files are. */
  async finishDownloads(deadline: number): Promise<void> {
    if (!this.downloads.size) return;
    const end = Math.min(deadline, Date.now() + 20_000);
    while ([...this.downloads.values()].some((d) => d.state === 'running') && Date.now() < end) {
      await new Promise<void>((r) => {
        this.downloadWaiters.push(r);
        setTimeout(r, 200);
      });
    }
    for (const d of this.downloads.values()) {
      if (d.state === 'done') this.note(`downloaded ${clip(d.name, 60)}: ${d.path} (${d.bytes} bytes)`);
      else if (d.state === 'failed') this.note(`download of ${clip(d.name, 60)} failed or was cancelled`);
      else this.note(`download of ${clip(d.name, 60)} is still running`);
    }
    for (const [k, d] of this.downloads) if (d.state !== 'running') this.downloads.delete(k);
  }

  get downloadDir(): string {
    return this.downloadPath;
  }

  private pushConsole(type: string, text: string): void {
    if (this.signingIn) return;
    if (this.consoleLog.length >= 200) this.consoleLog.shift();
    this.consoleLog.push({ type, text: clip(oneLine(text), 400) });
    if (type === 'error' || type === 'assert' || type === 'warning') this.problem('console', type === 'warning' ? 'warning' : 'error', text);
  }

  private problem(kind: Problem['kind'], level: Problem['level'], text: string, nextDoc = false): void {
    if (this.signingIn) return;
    if (OUR_BLOCK.test(text)) return;
    addProblem(this.problems, { doc: this.docSeq + (nextDoc ? 1 : 0), page: this.url, kind, level, text: clip(oneLine(text), 400), at: Date.now(), ...(this.step ? { step: this.step } : {}) });
  }

  /** JSON answers the open document's scripts got with GET, newest first, one per address path */
  async pageData(): Promise<PageData[]> {
    const out: PageData[] = [];
    const seen = new Set<string>();
    let total = 0;
    for (const [id, r] of [...this.netLog].reverse()) {
      if (out.length >= MAX_ANSWERS) break;
      const url = r.final ?? r.url;
      if ((r.type !== 'XHR' && r.type !== 'Fetch') || r.failed || r.ours || !isPageData({ ...r, url })) continue;
      const path = url.replace(/[?#].*$/, '');
      if (seen.has(path)) continue;
      seen.add(path);
      let text: string | undefined;
      if ((r.size ?? 0) <= MAX_BODY && total < MAX_TOTAL) {
        const b = await this.s.send<{ body: string; base64Encoded: boolean }>('Network.getResponseBody', { requestId: id }, 5000).catch(() => undefined);
        text = b && (b.base64Encoded ? Buffer.from(b.body, 'base64').toString('utf8') : b.body);
        if (text && text.length > MAX_BODY) text = undefined;
        total += text?.length ?? 0;
      }
      out.push({ id, url, status: r.status, text });
    }
    return out;
  }

  /**
   * Ask one of those addresses again with another query. The request is made in the page's document, from the isolated
   * world (the page cannot have replaced fetch there), so cookies, CORS, the guard's check of every request and route()
   * apply as to the page's own. Redirects are refused: they could lead anywhere, with the page's headers.
   */
  async askAgain(id: string, url: string): Promise<PageData> {
    const r = this.netLog.get(id);
    const from = r?.final ?? r?.url;
    if (!r || !from || !isPageData({ ...r, url: from })) throw new AwError('stale', 'the page has moved on since', 'data() lists what it has loaded now');
    if (!sameEndpoint(from, url) || actsNotReads(url)) throw new AwError('policy', 'only the query of an address the page has read may change');
    const cors = Object.entries(r.resHeaders ?? {}).find(([k]) => k.toLowerCase() === 'access-control-allow-credentials')?.[1];
    const init = { method: 'GET', headers: headersAgain(r.reqHeaders), credentials: String(cors).trim() === 'true' ? 'include' : 'same-origin', redirect: 'error' };
    this.asked.add(url);
    try {
      const got = await this.run<{ status: number; text?: string; big?: boolean; error?: string }>(
        `fetch(${JSON.stringify(url)},{...${JSON.stringify(init)},signal:AbortSignal.timeout(${ASK_MS})}).then(async r=>{const text=await r.text();return text.length>${MAX_BODY}?{status:r.status,big:true}:{status:r.status,text}}).catch(e=>({status:0,error:String(e&&e.message||e)}))`,
        { awaitPromise: true, timeoutMs: ASK_MS + 2000 },
      );
      if (got.error) throw new AwError('net', `the page could not load it: ${clip(oneLine(got.error), 120)}`);
      if (got.big) throw new AwError('too_large', `the answer is over ${MAX_BODY / 1e6} MB`, 'ask for fewer rows (a limit= or page size parameter)');
      return { id, url, status: got.status, text: got.text };
    } finally {
      this.asked.delete(url);
    }
  }

  /** console() and network() */
  async readLog(a: { kind: 'console' | 'network'; match?: string; failed?: boolean; body?: boolean; n?: number }): Promise<string> {
    const n = Math.min(Math.max(a.n ?? 30, 1), 200);
    const needle = (a.match ?? '').toLowerCase();
    if (a.kind === 'console') {
      let rows = this.consoleLog;
      if (a.failed) rows = rows.filter((r) => r.type === 'error' || r.type === 'warning' || r.type === 'assert');
      if (needle) rows = rows.filter((r) => r.text.toLowerCase().includes(needle));
      if (!rows.length) return `(console: nothing logged${a.failed ? ' as an error or warning' : ''}${needle ? ` matching '${a.match}'` : ''} since this page loaded)`;
      const shown = rows.slice(-n);
      return `console, ${rows.length} message${rows.length === 1 ? '' : 's'}${rows.length > shown.length ? ` (last ${shown.length})` : ''}:\n` + shown.map((r) => `${r.type === 'log' ? 'log' : r.type}: ${r.text}`).join('\n');
    }
    let rows = [...this.netLog.entries()].map(([id, r]) => ({ id, ...r }));
    if (a.failed) rows = rows.filter((r) => r.failed || r.status >= 400);
    if (needle) rows = rows.filter((r) => (r.method + ' ' + r.url).toLowerCase().includes(needle));
    if (!rows.length) return `(network: no requests${a.failed ? ' that failed' : ''}${needle ? ` matching '${a.match}'` : ''} since this page loaded)`;
    if (a.body) {
      const r = rows[rows.length - 1];
      let text = '';
      try {
        const b = await this.s.send<{ body: string; base64Encoded: boolean }>('Network.getResponseBody', { requestId: r.id });
        text = b.base64Encoded ? `(binary, ${Math.round((b.body.length * 3) / 4)} bytes)` : b.body;
      } catch {
        text = '(the browser no longer has this response body)';
      }
      return `${r.method} ${r.status || r.failed} ${clip(r.url, 160)}\n${text}`;
    }
    const shown = rows.slice(-n);
    const refused = a.failed ? shown.findLast((r) => r.status >= 400 && /^(?:fetch|xhr)$/i.test(r.type) && URL.canParse(r.url)) : undefined;
    return `network, ${rows.length} request${rows.length === 1 ? '' : 's'}${rows.length > shown.length ? ` (last ${shown.length})` : ''}:\n` + shown.map((r) => `${r.method} ${r.failed ? 'FAILED ' + r.failed : r.status || '...'} ${r.type.toLowerCase()} ${clip(r.url, 140)}`).join('\n') + (refused ? `\nnetwork('${clip(new URL(refused.url).pathname, 60).replace(/'/g, '')}', body=1) shows what it answered` : '');
  }

  /**
   * Run JavaScript in the page's own world. An expression gives its value; statements give the last
   * value (REPL rules); a body with `return` is run as a function; an arrow function is called.
   */
  async evalJs(code: string): Promise<string> {
    const send = (expression: string, repl = true) =>
      this.s.send<any>('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: false, objectGroup: 'aw-eval', userGesture: true, replMode: repl, timeout: 15_000, allowUnsafeEvalBlockedByCSP: true }, 20_000);
    let r = await send(code);
    if (r.exceptionDetails && /^SyntaxError/.test(String(r.exceptionDetails.exception?.description ?? ''))) {
      const r2 = await send(`(async()=>{\n${code}\n})()`, false);
      if (!r2.exceptionDetails || !/^SyntaxError/.test(String(r2.exceptionDetails.exception?.description ?? ''))) r = r2;
    }
    if (!r.exceptionDetails && r.result?.type === 'function') r = await send(`(${code.replace(/;\s*$/, '')})()`);
    // replMode awaits a top-level await, but a promise the script ends with comes back as the promise itself (in Chrome
    // and in Lightpanda): js('Promise.resolve(42)') or js('fetch(u).then(r => r.status)') means its value
    if (!r.exceptionDetails && r.result?.subtype === 'promise' && r.result.objectId) {
      r = await this.s.send<any>('Runtime.callFunctionOn', { objectId: r.result.objectId, functionDeclaration: 'function(){return this}', awaitPromise: true, returnByValue: false, objectGroup: 'aw-eval' }, 20_000);
    }
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      const msg = oneLine(d.exception?.description ?? d.exception?.value ?? d.text ?? 'error').split(' at ')[0];
      throw new AwError('bad_request', `the script failed: ${clip(msg, 300)}`);
    }
    const res = r.result ?? {};
    if (res.objectId) {
      try {
        const o = await this.s.send<any>('Runtime.callFunctionOn', {
          objectId: res.objectId,
          returnByValue: true,
          functionDeclaration: `function(){try{if(this&&this.nodeType)return this.nodeType===1?this.outerHTML.slice(0,600):String(this.textContent).slice(0,600);var seen=new WeakSet();var j=JSON.stringify(this,function(k,v){if(typeof v==='object'&&v){if(seen.has(v))return '[circular]';seen.add(v)}if(typeof v==='function')return '[function]';if(typeof v==='bigint')return v+'n';return v});return j===undefined?String(this):j}catch(e){return String(this)}}`,
        });
        return String(o.result?.value ?? res.description ?? res.type);
      } finally {
        void this.s.send('Runtime.releaseObjectGroup', { objectGroup: 'aw-eval' }).catch(noop);
      }
    }
    if (res.type === 'undefined') return 'undefined';
    if (res.unserializableValue !== undefined) return String(res.unserializableValue);
    return JSON.stringify(res.value) ?? String(res.description ?? res.type);
  }

  /** reason of the main-frame navigation the guard refused during this call, if any */
  refusal(): string | undefined {
    return this.policy?.reason;
  }

  setActing(on: boolean): void {
    this.acting = on;
  }

  /** The line that says which tools the page publishes for agents (WebMCP); '' when it has none. `fresh`: it just loaded, so a page that is about to register some gets a moment. */
  async pageTools(fresh: boolean): Promise<string> {
    if (!this.opts.probe) return '';
    try {
      const r = await this.s.send<any>('Runtime.evaluate', { expression: lookExpr(fresh ? LOOK_OPEN_MS : 0), returnByValue: true, awaitPromise: true }, 3500);
      return toolsEvent(r?.result?.value);
    } catch {
      // a page too busy to answer is not waited for: the next read asks again
      return '';
    }
  }

  /** How many events wait to be told (a dialog answered, a download): one more after an action is an effect of it. */
  eventCount(): number {
    return this.events.length;
  }

  /** Said with the call's own result, not with the page (Loaded.warn). */
  warn(text: string): void {
    if (!this.warnings.includes(text)) this.warnings.push(text);
  }
  private warnings: string[] = [];
  takeWarnings(): string[] {
    return this.warnings.splice(0);
  }

  takeEvents(): string[] {
    return this.events.splice(0);
  }

  /** This document came from `have`: how long the site takes to send it is not known. */
  replayed(): boolean {
    return !!this.haveId && this.doc.requestId === this.haveId;
  }

  /** The next main-frame request for `url` was already approved by the caller; optionally reshape it, or answer it with `have`. */
  expect(url: string, override?: NavOverride, have?: FetchedDoc): void {
    this.preapproved = url;
    this.navOverride = override;
    this.have = have;
  }

  async navigate(url: string, referer: string | undefined, deadline: number): Promise<void> {
    const left = Math.max(500, deadline - Date.now());
    let r: any;
    try {
      const params: Record<string, unknown> = { url };
      if (referer) params.referrer = referer;
      if (!this.opts.lightpanda) void this.hasPdfViewer();
      r = await this.s.send('Page.navigate', params, left);
    } catch (e) {
      if (e instanceof AwError && e.code === 'timeout') {
        void this.s.send('Page.stopLoading').catch(noop);
        throw new AwError('timeout', `${hostOf(url)} did not answer in ${Math.round(left / 1000)} s`);
      }
      if (e instanceof AwError && /Cannot navigate to invalid URL/i.test(e.message)) throw new AwError('bad_request', `not a URL the browser can open: ${clip(url, 120)}`);
      throw e;
    } finally {
      this.preapproved = '';
      this.navOverride = undefined;
      this.have = undefined;
    }
    if (this.policy) throw new AwError('policy', this.policy.reason);
    if (r && r.errorText) {
      if (r.isDownload || this.download) {
        throw new AwError('unsupported', `that URL is a file download (${this.download?.name ?? 'file'}), which the browser tier does not keep`, 'open it without the browser tier');
      }
      const code = String(r.errorText).replace(/^net::/, '');
      if (code === 'ERR_ABORTED') throw new AwError('net', `${hostOf(url)} answered without a document (navigation aborted)`);
      throw new AwError('net', `could not load ${clip(url, 120)}: ${code}`);
    }
  }

  // ───────────────────────────── lazy actions ─────────────────────────────

  /** Counters at the start of an action, to tell later what it set off. */
  mark(): LazyMark {
    return { at: Date.now(), nav: this.navSeq, asked: this.navAsked, doc: this.docSeq, within: this.withinSeq, req: this.counters.requests };
  }

  /**
   * Read the page's mutation count into the mark, before the action is dispatched: a DOM change the action causes
   * synchronously then counts as after it, however soon it comes (a clock comparison could not tell).
   */
  async markDom(m: LazyMark): Promise<void> {
    try {
      m.dom = Number(await this.run<number>(DOM_COUNT, { timeoutMs: 2000 }));
    } catch {
      m.dom = -1;
    }
  }

  /** Did a navigation start (or get asked for) since the mark? */
  navSince(m: LazyMark): boolean {
    return this.navAsked !== m.asked || this.navSeq !== m.nav || this.docSeq !== m.doc;
  }

  /**
   * After a lazy action: make sure what it set off has been reported, follow a popup it opened, and if it started a
   * main-frame navigation wait until the new document commits (or the navigation ends without one). Never waits past
   * `deadline`. Reading or acting after this never sees the old document of a navigation that had already started.
   */
  async land(deadline: number, m: LazyMark | undefined = this.pending): Promise<void> {
    // one round trip to the renderer: events the action caused (a navigation asked for, a request) arrive before its answer
    await this.s.send('Runtime.evaluate', { expression: '0', returnByValue: true }, 2000).catch(noop);
    if (this.popupUrl) await this.followPopup(deadline);
    if (!m || !this.navSince(m)) return;
    const t0 = Date.now();
    while (Date.now() < deadline) {
      if (this.crashed) throw new AwError('gone', this.crashed);
      if (this.cdp.closed) throw new AwError('gone', 'the browser went away');
      if (this.docSeq !== m.doc) return; // the new document is in
      if (this.withinSeq !== m.within) return; // pushState or a #fragment: the document stays
      // a load that began after the action ended without a new document (204, a download, cancelled)
      if (this.navSeq !== m.nav && this.stoppedNav === this.navSeq && !this.loading) return;
      if (this.navError || this.policy) return;
      // asked for but never started (cancelled before it began): a load starts within milliseconds of being asked for
      if (this.navSeq === m.nav && Date.now() - t0 > 1000) return;
      await sleep(10);
    }
  }

  /**
   * Has anything happened since the lazy action other than what it did to its own control? Nothing means: no request,
   * no navigation (asked, started or same-document), no popup, no refusal, no download, the page is not loading, and
   * the DOM has not changed since the action. Then the page as read before the action still describes this document.
   */
  /** How long the network has been quiet (0 while the page is loading or a request is young). */
  netQuietFor(): number {
    return this.loading ? 0 : this.netIdle(Date.now(), 0);
  }

  /**
   * Something the page asked for is still to come: a request without its answer, however old (netIdle stops counting one
   * after 2 s), or a socket that spoke in the last few seconds (answers streamed in pieces have gaps).
   */
  awaitsAnswer(): boolean {
    const now = Date.now();
    if (this.wsLast && now - this.wsLast < 3000) return true;
    for (const r of this.inflight.values()) if (!STREAMING.has(r.type) && !this.beside(r) && now - r.t <= 30_000) return true;
    return false;
  }

  /** The page's count of DOM mutations so far (-1 when it cannot be read). */
  async domCount(): Promise<number> {
    try {
      return Number(await this.run<number>(DOM_COUNT, { timeoutMs: 2000 }));
    } catch {
      return -1;
    }
  }

  async quietSince(m: LazyMark | undefined = this.pending): Promise<{ quiet: boolean; why?: string }> {
    if (!m) return { quiet: true };
    if (this.counters.requests !== m.req) return { quiet: false, why: 'request' };
    if (this.navSince(m) || this.withinSeq !== m.within || this.loading) return { quiet: false, why: 'navigation' };
    if (this.popupUrl || this.policy || this.download || this.crashed) return { quiet: false, why: 'event' };
    let n = -1;
    try {
      n = Number(await this.run<number>(DOM_COUNT, { timeoutMs: 2000 }));
    } catch {
      return { quiet: false, why: 'page' };
    }
    // a mutation since the mark (counted in the page: no clocks, so a change the action made at once counts too)
    if (!(m.dom !== undefined && m.dom >= 0) || n !== m.dom) return { quiet: false, why: 'dom' };
    return { quiet: true };
  }

  // ───────────────────────────── settling ─────────────────────────────

  private loaded(now: number): boolean {
    if (!this.loading) return true;
    if (this.loadAt) return true;
    // A hung subresource can hold the load event back for a very long time. Once the DOM is parsed
    // and a few seconds have passed, what is there is what the agent gets.
    return this.dclAt > 0 && now - this.dclAt > 3000 * this.slow;
  }

  /** when the site last answered a request that may bring text */
  private siteAnswered = 0;

  /** a request is over, answered or not */
  private answered(id: string): void {
    this.lastNet = Date.now();
    const r = this.inflight.get(id);
    if (!this.foreignLoaders.has(r?.loader ?? '')) this.lastOwnNet = this.lastNet;
    if (r && !STREAMING.has(r.type) && !TEXTLESS.has(r.type) && r.type !== 'Image' && !this.beside(r) && this.ownSite(r.url)) this.siteAnswered = this.lastNet;
    this.inflight.delete(id);
  }

  /**
   * A request that cannot bring an agent's page anything to read, or not later than now: what a frame of another site
   * loads, and a blob: or data: address, which comes from memory (the browser never reports a worker's as finished).
   */
  private beside(r: { loader: string; url: string }): boolean {
    return this.foreignLoaders.has(r.loader) || /^(?:blob|data):/i.test(r.url);
  }

  private ownSite(url: string): boolean {
    try {
      return registrable(new URL(url).hostname) === registrable(new URL(this.url).hostname);
    } catch {
      return true;
    }
  }

  /**
   * SettleOptions.textMs: is something under way that may still bring text? The site's own requests and sockets are; so is
   * another host's request made before the text last changed (an API on another domain, a script the page is built by).
   */
  private textDue(now: number, changed: number, maxAge = 5000 * this.slow): boolean {
    if (this.wsOwn && now - this.wsOwn < 3000) return true;
    // an answer that has just come is not on the page yet
    if (now - this.siteAnswered < DRAW_MS) return true;
    for (const r of this.inflight.values()) {
      if (STREAMING.has(r.type) || TEXTLESS.has(r.type) || this.beside(r) || now - r.t > maxAge) continue;
      if (r.t <= changed || this.ownSite(r.url)) return true;
    }
    return false;
  }

  /** when something was last done to the page (engine.ts act), other than waiting and looking */
  actedAt = 0;

  /** when a look at the page last found its scripts busy */
  private busyAt = 0;

  /** Evaluate something short, and notice when the page's scripts kept it waiting: a page still computing is not at rest. */
  private async look<T>(expr: string): Promise<T | undefined> {
    const asked = Date.now();
    const r = await this.run<[T, number]>(`((t)=>[${expr},performance.now()-t])(performance.now())`, { timeoutMs: 1000 }).catch(() => undefined);
    const now = Date.now();
    if (now - asked - (r?.[1] ?? 0) > BUSY_MS) this.busyAt = now;
    return r?.[0];
  }

  /** the visible text as last looked at: its signature, the document it is of, when that was, and since when it has been so */
  private seenText = { sig: '', doc: -1, at: 0, since: 0 };

  /**
   * Since when the visible text has been as it is (0: not known, or next to nothing there). It is looked at five times a
   * second at most, and what was seen counts across calls: a wait(3) after an open goes on from where the open stopped.
   */
  private async textSince(): Promise<number> {
    const was = this.seenText;
    if (was.doc === this.docSeq && Date.now() - was.at < 200) return was.sig ? was.since : 0;
    const doc = this.docSeq;
    const sig = (await this.look<string>('__awh.textSig()')) ?? '';
    const at = Date.now();
    this.seenText = { sig, doc, at, since: sig && sig === was.sig && doc === was.doc && this.busyAt <= was.at ? was.since : at };
    return sig ? this.seenText.since : 0;
  }

  /**
   * For an agent's plain pause: has the page been at rest for `ms`, also before the pause began? Either nothing at all has
   * been loading or changing, or its text has stood still and nothing is due that could change it. The time before the last
   * action does not count: what was typed a moment ago may still be about to filter a list.
   */
  async rested(ms: number): Promise<boolean> {
    if (Date.now() - this.actedAt < ms) return false;
    if (this.loading && !this.dclAt) return false;
    if (!this.awaitsAnswer() && this.netQuietFor() >= ms) {
      const idle = (await this.look<number>('(__awh.watchDeep(),performance.now()-__awq.last)')) ?? 0;
      if (idle >= ms && this.netQuietFor() >= ms && Date.now() - this.busyAt >= ms) return true;
    }
    const doc = this.docSeq;
    const since = await this.textSince();
    return since > 0 && this.seenText.at - Math.max(since, this.loadAt || this.dclAt) >= ms && doc === this.docSeq && (!this.loading || this.dclAt > 0) && !this.textDue(Date.now(), since, 30_000);
  }

  /** How long no new word has been written on the page (0: just now, or not known). Numbers that tick are not words. */
  async wordsStill(): Promise<number> {
    if (Date.now() - this.words.at < 400) return this.words.at - this.words.since;
    const doc = this.docSeq;
    const n = (await this.look<number>('__awh.vocabulary()')) ?? -1;
    const at = Date.now();
    this.words = { n, doc, at, since: n >= 0 && n === this.words.n && doc === this.words.doc && this.busyAt <= this.words.at ? this.words.since : at };
    return at - this.words.since;
  }
  private words = { n: -1, doc: -1, at: 0, since: 0 };

  /** Has the site itself left a request unanswered for longer than `ms`, but not than `maxMs`? (Polling asks and is answered at once.) */
  answerDue(ms: number, maxMs: number): boolean {
    const now = Date.now();
    for (const r of this.inflight.values()) if (!STREAMING.has(r.type) && !TEXTLESS.has(r.type) && !this.beside(r) && this.ownSite(r.url) && now - r.t > ms && now - r.t < maxMs) return true;
    return false;
  }

  /** The page sent something over a socket of its own site after the last thing it was told there, since the last action. */
  asksSocket(): boolean {
    return this.wsAsked > Math.max(this.wsTold, this.actedAt - 2000);
  }
  private wsAsked = 0;
  private wsTold = 0;

  /** Does the page itself say that it is working on something? */
  async saysWorking(): Promise<boolean> {
    return !!(await this.look<boolean>('__awh.working()'));
  }

  private netIdle(now: number, since: number): number {
    if (this.wsLast && now - this.wsLast < 1200) return 0;
    // (a test step waits for all of it, as before)
    const agent = !!this.ctx?.agent;
    for (const [id, r] of this.inflight) {
      if (STREAMING.has(r.type) || (agent && this.beside(r))) continue;
      const age = now - r.t;
      if (age > 30_000) this.inflight.delete(id); // we missed its end
      else if (age <= 2000 * this.slow) return 0; // a young request is still in flight
    }
    return now - Math.max(agent ? this.lastOwnNet : this.lastNet, since);
  }

  /** Wait until the document is parsed (DOMContentLoaded); false when it is not by `deadline`, or the page is gone. */
  async parsed(deadline: number): Promise<boolean> {
    while (!this.dclAt && !this.loaded(Date.now())) {
      if (Date.now() >= deadline || this.crashed || this.cdp.closed) return false;
      await sleep(10);
    }
    return true;
  }

  /**
   * Wait until the page has loaded and both the network and the DOM have been quiet for a moment.
   * Never waits past `deadline`. Says so in `events` when it had to give up.
   */
  settle(o: SettleOptions): Promise<void> {
    return span('settle', () => this.settleLoop(o));
  }

  private async settleLoop(o: SettleOptions): Promise<void> {
    // AGENTSURF_TEST_TRACE: what the settle waited on longest (load, net quiet, DOM quiet), or that it hit the cap or deadline
    const tr = tracing();
    let waitLoad = 0;
    let waitNet = 0;
    let waitDom = 0;
    const ended = (why: string) => {
      if (!tr) return;
      book('settle-load', waitLoad);
      book('settle-net', waitNet);
      book('settle-dom', waitDom);
      if (why === 'quiet') why = waitLoad >= waitNet && waitLoad >= waitDom && waitLoad > 0 ? 'load' : waitNet >= waitDom ? 'net' : 'dom';
      tag('settle:' + why);
    };
    const netQuiet = o.netQuietMs ?? this.opts.netQuietMs;
    const domQuiet = o.domQuietMs ?? this.opts.domQuietMs;
    const since = o.since ?? 0;
    let cap = o.capMs ?? this.opts.settleCapMs * this.slow;
    let loadedAt = 0;
    let loadedSeq = -1;
    const started = Date.now();
    const fast = this.opts.fastSettle;
    const noisyMs = fast?.noisyMs ?? 0;
    const gateMs = fast?.gateMs ?? 0;
    // since when the DOM has kept changing with the network idle (0: it has not, or the network was busy since)
    let domBusyFrom = 0;
    // readySample independently requires 16 ms without DOM mutations. Probe
    // after one frame of network quiet, keeping the later checks for slow renders.
    const probes = [17, 24, 45, 85];
    let probe = 0;
    let goalAt = o.readyText ? probes[0] : o.staticRead ? 1 : Infinity;
    // the action started no request and no navigation: past the gate, only a short DOM-quiet check is left
    const untouched = () => !!o.mark && this.counters.requests === o.mark.req && this.navSeq === o.mark.nav && !this.loading && !this.popupUrl;
    const textStill = async (): Promise<boolean> => {
      if (!o.textMs) return false;
      const doc = this.docSeq;
      const text = await this.textSince();
      const from = Math.max(text, this.loadAt || loadedAt || this.dclAt, since);
      return text > 0 && this.seenText.at - from >= o.textMs * this.slow && (!this.loading || this.dclAt > 0) && !this.popupUrl && doc === this.docSeq && !this.textDue(Date.now(), text);
    };
    for (;;) {
      const now = Date.now();
      if (this.crashed) throw new AwError('gone', this.crashed);
      if (this.cdp.closed) throw new AwError('gone', 'the browser went away');
      if (this.popupUrl) await this.followPopup(o.deadline);
      if (now >= o.deadline) {
        this.note(`the page had not settled after ${Math.max(1, Math.round((now - started) / 1000))} s; this may be incomplete`);
        ended('deadline');
        return;
      }
      if (!this.loaded(now)) {
        // parsed, and only other hosts' late requests (an ad's frame) hold the load event back: the text is there
        if (this.dclAt && (await textStill())) {
          ended('text');
          return;
        }
        const tick = Math.min(20, o.deadline - now);
        if ((o.staticRead || o.readyText) && now - started < 100) {
          // A renderer round trip for text may have already covered the rest of the load.
          if (!this.loaded(Date.now())) {
            await this.s.once('Page.frameStoppedLoading', { timeoutMs: tick, where: (p) => p.frameId === this.mainFrame }).catch(noop);
          }
        } else await sleep(tick);
        if (tr) waitLoad += Date.now() - now;
        continue;
      }
      if (loadedSeq !== this.navSeq) {
        // (re)start the quiet budget every time a new document finishes loading
        loadedSeq = this.navSeq;
        loadedAt = now;
        domBusyFrom = 0;
        if (this.noisyDoc === this.docSeq) cap = Math.min(cap, 600);
      }
      // answers streamed over a socket can take several seconds; allow them, within the deadline
      const end = Math.min(o.deadline, loadedAt + (this.wsLast > loadedAt ? Math.max(cap, 9000) : cap));
      if (now >= end) {
        if (now >= o.deadline) continue; // report it as a hard timeout above
        if (this.noisyDoc !== this.docSeq) {
          // Tickers, carousels and polling never go quiet. Remember it so later steps on this page stay fast.
          this.noisyDoc = this.docSeq;
          this.note('the page keeps changing on its own; read it as a snapshot in time');
        }
        ended('cap');
        return;
      }
      // Stay in the same browser identity for cookie-bound reads. A small document
      // with no active content can pass before even walking the DOM for a text signature.
      const staticIdle = o.staticRead ? this.netIdle(now, since) : 0;
      if (o.staticRead && staticIdle >= goalAt && staticIdle < netQuiet && this.loadAt && !this.popupUrl) {
        goalAt = Infinity;
        const seq = this.navSeq;
        const plain = await this.look<boolean>(`document.readyState === 'complete' && document.body && !__awq.active &&
          !document.querySelector('script,iframe,frame,embed,object,svg,meta[http-equiv],[aria-busy="true"]') &&
          document.getElementsByTagName('*').length < 2500 &&
          !document.querySelector('video,audio,[loading="lazy"],[autofocus]') &&
          !document.getAnimations().length && document.fonts.status === 'loaded' &&
          !/\\son[a-z]+\\s*=/i.test(document.documentElement.outerHTML) && !__awh.working()`);
        if (plain && seq === this.navSeq && !this.loading && !this.popupUrl && this.netIdle(Date.now(), since) > 0) {
          ended('static');
          return;
        }
      }
      if (await textStill()) {
        ended('text');
        return;
      }
      const gated = gateMs > 0 && now - since >= gateMs && untouched();
      // Count time spent reading the text towards network quiet.
      const idle = this.netIdle(o.readyText || o.staticRead ? Date.now() : now, since);
      if (o.readyText && idle >= goalAt && idle < netQuiet && this.loadAt && !this.popupUrl && !this.awaitsAnswer()) {
        const seq = this.navSeq;
        const sample = await this.look<string>('__awh.readySample()');
        // An empty sample can mean a busy region or a pending render. Give it one more
        // chance after a short client-side delay, without rescanning a settled text page.
        goalAt = probes[++probe] ?? (probe === probes.length && sample === '' ? 165 : Infinity);
        const ready = typeof sample === 'string' && sample.includes(o.readyText.toLowerCase().replace(/\s+/g, ' '));
        if (ready && seq === this.navSeq && !this.loading && !this.popupUrl && this.netIdle(Date.now(), since) >= probes[0] && !this.awaitsAnswer()) {
          ended('goal');
          return;
        }
      }
      // The text probe can cover the last millisecond needed for the static check.
      if (o.staticRead && idle >= goalAt && staticIdle < goalAt && this.loadAt && !this.popupUrl) continue;
      if (idle < netQuiet && !gated) {
        domBusyFrom = 0;
        await sleep(Math.max(5, Math.min(netQuiet - idle, goalAt > idle ? goalAt - idle : 50, 50, end - now)));
        if (tr) waitNet += Date.now() - now;
        continue;
      }
      const seq = this.navSeq;
      let quiet = false;
      const domWin = gated ? Math.min(domQuiet, 100) : domQuiet;
      // a never-quiet DOM is found out within noisyMs, not at the cap
      if (noisyMs > 0 && !domBusyFrom) domBusyFrom = now;
      let probeEnd = noisyMs > 0 ? Math.min(end, domBusyFrom + noisyMs) : end;
      if (o.textMs) probeEnd = Math.min(probeEnd, now + 250); // look at the text in between
      try {
        quiet = await this.run<boolean>(`__awh.quiet(${domWin},${Math.max(10, probeEnd - now)})`, { awaitPromise: true, timeoutMs: probeEnd - now + 2000 });
        if (tr) waitDom += Date.now() - now;
      } catch (e) {
        if (isContextLost(e)) {
          await sleep(15); // the document changed under us: look again
          continue;
        }
        if (e instanceof AwError && e.code === 'timeout') continue; // main thread busy; the loop bounds it
        throw e;
      }
      if (!quiet) {
        const t = Date.now();
        // changing without a pause for noisyMs while nothing was loading: a ticker, a clock, an animation driven from script
        if (noisyMs > 0 && domBusyFrom && t - domBusyFrom >= noisyMs && t < end && this.netIdle(t, since) >= netQuiet && seq === this.navSeq) {
          if (this.noisyDoc !== this.docSeq) {
            this.noisyDoc = this.docSeq;
            this.note('the page keeps changing on its own; read it as a snapshot in time');
          }
          ended('noisy');
          return;
        }
        continue;
      }
      domBusyFrom = 0;
      const after = Date.now();
      if (seq === this.navSeq && this.loaded(after) && (this.netIdle(after, since) >= netQuiet || (gated && untouched())) && !this.popupUrl) {
        ended(gated ? 'gate' : 'quiet');
        return;
      }
    }
  }

  /** window.open / target=_blank: the popup was closed; go there in this page instead. */
  private async followPopup(deadline: number): Promise<void> {
    const url = this.popupUrl;
    this.popupUrl = '';
    if (!url) return;
    this.note(`a new tab was opened; following it here: ${clip(url, 160)}`);
    try {
      await this.navigate(url, undefined, deadline);
    } catch (e) {
      if (e instanceof AwError && e.code === 'policy') throw e;
      this.note(`could not open it: ${clip((e as Error).message, 160)}`);
    }
  }

  // ───────────────────────────── isolated world ─────────────────────────────

  async world(): Promise<number> {
    if (this.isoCtx) return this.isoCtx;
    const r = await this.s.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId: this.mainFrame, worldName: WORLD });
    this.isoCtx = r.executionContextId;
    return this.isoCtx;
  }

  /** Evaluate an expression in the engine's isolated world of the main frame. */
  async run<T = any>(expr: string, o: { awaitPromise?: boolean; timeoutMs?: number; byValue?: boolean; gesture?: boolean } = {}): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const contextId = await this.world();
      let r: any;
      try {
        r = await this.s.send(
          'Runtime.evaluate',
          {
            expression: `typeof __awh==="undefined"?"\\u0001boot":__awt(()=>(${expr}))`,
            contextId,
            returnByValue: o.byValue !== false,
            awaitPromise: !!o.awaitPromise,
            userGesture: !!o.gesture,
          },
          o.timeoutMs,
        );
      } catch (e) {
        if (isContextLost(e) && this.isoCtx === contextId) this.isoCtx = 0;
        throw e;
      }
      if (r.exceptionDetails) {
        const d = r.exceptionDetails;
        throw new AwError('internal', `page script failed: ${clip(oneLine(d.exception?.description ?? d.text), 300)}`);
      }
      if (r.result && r.result.value === '\u0001boot' && attempt < 2) {
        // a world made before our document-start script was registered (about:blank)
        await this.s.send('Runtime.evaluate', { expression: this.boot, contextId });
        continue;
      }
      return o.byValue === false ? r.result : r.result?.value;
    }
  }

  private pokeChange(): void {
    for (const f of [...this.changeWaiters]) f();
  }

  /**
   * Evaluate a waiting expression (`__awc.changed(…)`, waiter.ts) that resolves when the page changes or after
   * `maxMs`. A navigation of the main frame ends the wait at once ('nav'): it destroys the document the wait runs
   * in, or (pushState) changes the address without a mutation. 'lost': the document went away mid-wait. 'busy':
   * the page's main thread did not answer in time. All three mean "look again".
   */
  async waitChange<T>(expr: string, maxMs: number): Promise<T | 'nav' | 'lost' | 'busy'> {
    let off = (): void => {};
    const nav = new Promise<'nav'>((res) => {
      const f = () => res('nav');
      this.changeWaiters.add(f);
      off = () => void this.changeWaiters.delete(f);
    });
    const inPage = this.run<T>(expr, { awaitPromise: true, timeoutMs: maxMs + 2000 }).catch((e): 'lost' | 'busy' => {
      if (isContextLost(e)) return 'lost';
      if (e instanceof AwError && e.code === 'timeout') return 'busy';
      throw e;
    });
    try {
      return await Promise.race([inPage, nav]);
    } finally {
      off();
    }
  }

  /** Call a helper from `__awh`. `{ err }` results become AwErrors. Retries when the document changes. */
  async call<T = any>(name: string, ...args: unknown[]): Promise<T> {
    const expr = `__awh.${name}(${args.map((a) => JSON.stringify(a ?? null)).join(',')})`;
    let last: unknown;
    for (let i = 0; i < 3; i++) {
      try {
        const r = await this.run<any>(expr);
        if (r && typeof r === 'object' && typeof r.err === 'string') throw new AwError(r.err as ErrCode, String(r.msg ?? r.err), r.hint ? String(r.hint) : undefined);
        return r as T;
      } catch (e) {
        if (!isContextLost(e)) throw e;
        last = e;
        await sleep(30);
      }
    }
    throw last;
  }

  /** the page at its last full read (extract): document, address, requests and changes counted until then */
  read?: { doc: number; within: number; req: number; at: number; tok: number; url: string };

  /**
   * Is the page still what the last full read saw, and is that what the session holds (`url`)? Only when nothing was asked
   * for or answered since and nothing in the page changed: what is not certain is read again.
   */
  async asRead(url: string | undefined): Promise<boolean> {
    const r = this.read;
    if (!r || r.url !== url || r.doc !== this.docSeq || r.within !== this.withinSeq || r.req !== this.counters.requests || this.lastNet >= r.at || this.events.length) return false;
    return (await this.run<number>(`(__awh.watchDeep(),${CHANGES})`, { timeoutMs: 2000 }).catch(() => -1)) === r.tok;
  }

  async extract(deadline: number): Promise<Extracted> {
    // without real boxes (Lightpanda invents them) visibility comes from styles alone, as in the ghost engine
    const opts = JSON.stringify({ layout: this.opts.caps?.layout !== false, styleRules: this.opts.lightpanda || undefined, probe: this.opts.probe ? this.probeName : undefined });
    let last: unknown;
    for (let i = 0; i < 4; i++) {
      try {
        const state = { doc: this.docSeq, within: this.withinSeq, req: this.counters.requests, at: Date.now() };
        const got = await this.run<{ r: Extracted; tok: number }>(`(self.__awc&&__awc.mark(),{tok:${CHANGES},r:__awx(window,${opts})})`, { timeoutMs: Math.max(3000, deadline - Date.now() + 3000) });
        const r = got?.r;
        this.read = r?.root && got.tok >= 0 ? { ...state, tok: got.tok, url: r.url } : undefined;
        if (r && r.root) return r;
        last = new AwError('internal', 'the page returned no document');
      } catch (e) {
        if (!isContextLost(e)) throw e;
        last = e;
      }
      // the page navigated while we were reading it: let it land, then read again
      await this.settle({ deadline: Math.max(deadline, Date.now() + 1500), capMs: 1500 });
    }
    throw last instanceof AwError ? last : new AwError('internal', 'could not read the page');
  }

  /** The body of a non-HTML main document, as the server sent it. */
  async documentBody(): Promise<{ text?: string; bytes?: Uint8Array } | undefined> {
    if (!this.doc.requestId) return undefined;
    // (asked for a PDF's body, Chrome gives the HTML of its viewer)
    if (this.pdf?.id === this.doc.requestId) return { bytes: this.pdf.bytes };
    try {
      const r = await this.s.send<{ body: string; base64Encoded: boolean }>('Network.getResponseBody', { requestId: this.doc.requestId }, 10_000);
      if (r.base64Encoded) return { bytes: new Uint8Array(Buffer.from(r.body, 'base64')) };
      return { text: r.body };
    } catch {
      return undefined;
    }
  }

  // ───────────────────────────── cookies ─────────────────────────────

  private async readCookies(): Promise<{ map: Map<string, { sig: string; c: CookieData }>; list: CookieData[] }> {
    const r = await this.cdp.send<{ cookies: any[] }>('Storage.getCookies', { browserContextId: this.contextId });
    const map = new Map<string, { sig: string; c: CookieData }>();
    const list: CookieData[] = [];
    for (const raw of r.cookies ?? []) {
      const c = cookieFromCdp(raw);
      if (!c.name && !c.value) continue;
      list.push(c);
      map.set(cookieKey(c), { sig: cookieSig(c), c });
    }
    return { map, list };
  }

  /**
   * Jar -> browser. The jar is the truth: what it added or changed is set, what it dropped is
   * deleted. `cookieState` always mirrors what the browser really holds, so a cookie the browser
   * refuses is never mistaken for one the site deleted.
   */
  async cookiesIn(ctx: SessionCtx): Promise<void> {
    if (this.opts.shared) return; // the profile's own cookies are the truth; never copied into or out of the session
    const nowSec = Date.now() / 1000;
    const want = new Map<string, { sig: string; c: CookieData }>();
    for (const c of ctx.jar.all()) {
      if (!c || !c.name || !c.domain) continue;
      if (c.expires !== undefined && c.expires <= nowSec) continue;
      want.set(cookieKey(c), { sig: cookieSig(c), c });
    }
    const have = this.cookieState ?? new Map<string, { sig: string; c: CookieData }>();
    const toSet: { k: string; sig: string; c: CookieData }[] = [];
    for (const [k, w] of want) if (have.get(k)?.sig !== w.sig && this.refused.get(k) !== w.sig) toSet.push({ k, sig: w.sig, c: w.c });
    const toDelete: CookieData[] = [];
    for (const [k, h] of have) if (!want.has(k)) toDelete.push(h.c);
    if (!toSet.length && !toDelete.length) {
      this.cookieState = have;
      return;
    }
    for (const c of toDelete) {
      await this.s.send('Network.deleteCookies', { name: c.name, domain: c.domain.replace(/^\./, ''), path: c.path || '/' }).catch(noop);
    }
    if (toSet.length) {
      const params = toSet.map((x) => cookieToCdp(x.c));
      try {
        await this.cdp.send('Storage.setCookies', { cookies: params, browserContextId: this.contextId });
      } catch {
        // one malformed cookie fails the whole batch: set them one by one and skip the bad ones
        for (const p of params) await this.cdp.send('Storage.setCookies', { cookies: [p], browserContextId: this.contextId }).catch(noop);
      }
    }
    const now = (await this.readCookies()).map;
    for (const x of toSet) if (!now.has(x.k)) this.refused.set(x.k, x.sig);
    this.cookieState = now;
  }

  /** Browser -> jar. Cookies the site removed are expired in the jar so they do not come back. */
  async cookiesOut(ctx: SessionCtx): Promise<void> {
    if (this.opts.shared) return;
    const { map, list } = await this.readCookies();
    if (this.cookieState) {
      for (const [k, h] of this.cookieState) {
        if (map.has(k)) continue;
        try {
          ctx.jar.set({ ...h.c, value: '', expires: 1 });
        } catch {}
      }
    }
    if (list.length) ctx.jar.merge(list);
    this.cookieState = map;
  }

  // ───────────────────────────── localStorage ─────────────────────────────

  private static sigOf(items: Record<string, string>): string {
    const keys = Object.keys(items).sort();
    let s = '';
    for (const k of keys) s += k + '\u0001' + items[k] + '\u0002';
    return keys.length + ':' + s.length + ':' + hash(s);
  }

  private installSeeds(): void {
    // serialised: remove the previous seed script, then register the current set (if any)
    this.seedOp = this.seedOp
      .then(async () => {
        const old = this.seedScript;
        this.seedScript = '';
        if (old) await this.s.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: old }).catch(noop);
        if (!Object.keys(this.seeds).length) return;
        const source = `(${seedStorage.toString()})(self,${JSON.stringify(this.seeds)})`;
        const r = await this.s.send<{ identifier: string }>('Page.addScriptToEvaluateOnNewDocument', { source, worldName: WORLD });
        this.seedScript = r.identifier;
      })
      .catch(noop);
  }

  /**
   * Session -> browser. Origins whose snapshot differs from what this context last saw are written
   * now (the origin on screen) or when the page next lands there (all others), before any page script.
   */
  async storageIn(ctx: SessionCtx): Promise<void> {
    if (this.opts.shared) return;
    const here = originOf(this.url);
    let seedsChanged = false;
    for (const origin of Object.keys(ctx.storage ?? {})) {
      const items = ctx.storage[origin];
      if (!items || typeof items !== 'object') continue;
      const sig = PageDriver.sigOf(items);
      if (this.storageSigs.get(origin) === sig) continue;
      this.storageSigs.set(origin, sig);
      if (origin === here) {
        await this.call('setStorage', items).catch(noop);
      } else {
        this.seeds[origin] = { ...items };
        seedsChanged = true;
      }
    }
    if (seedsChanged) this.installSeeds();
    await this.seedOp;
  }

  /** Browser -> session, for the origin on screen. */
  async storageOut(ctx: SessionCtx): Promise<void> {
    if (this.opts.shared) return;
    let r: { origin: string; items: Record<string, string> | null } | undefined;
    try {
      r = await this.call('storage');
    } catch {
      return;
    }
    if (!r || !r.origin || r.origin === 'null' || !r.items) return;
    if (!/^https?:/i.test(r.origin)) return;
    if (Object.keys(r.items).length) ctx.storage[r.origin] = r.items;
    else delete ctx.storage[r.origin];
    this.storageSigs.set(r.origin, PageDriver.sigOf(r.items));
  }
}

/** types Chrome shows instead of downloading (Lightpanda is told the rest are downloads) */
function displayable(mime: string): boolean {
  if (!mime) return true;
  if (/^(text|image|audio|video)\//.test(mime)) return true;
  return /^application\/(xhtml\+xml|xml|json|javascript|ecmascript|x-javascript|[\w.+-]+\+(xml|json))$/.test(mime);
}

const MIME_EXT: Record<string, string> = {
  'application/zip': '.zip', 'application/x-zip-compressed': '.zip', 'application/pdf': '.pdf', 'application/gzip': '.gz',
  'application/x-gzip': '.gz', 'application/x-tar': '.tar', 'application/x-7z-compressed': '.7z', 'application/x-rar-compressed': '.rar',
  'application/msword': '.doc', 'application/vnd.ms-excel': '.xls', 'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/rtf': '.rtf', 'application/epub+zip': '.epub', 'application/wasm': '.wasm', 'application/x-msdownload': '.exe',
  'application/vnd.android.package-archive': '.apk', 'application/x-apple-diskimage': '.dmg',
};

/** a name without an extension gets the one its type has, as Chrome names it (`zip` sent as application/zip → `zip.zip`) */
function withExtension(name: string, mime: string): string {
  if (name.lastIndexOf('.') > 0) return name;
  const ext = MIME_EXT[mime];
  return ext ? name + ext : name;
}

/** `dir/name`, or `dir/name (1).ext` and so on when it is taken (as Chrome names a second download) */
function uniquePath(dir: string, name: string): string {
  let p = join(dir, name);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 1; existsSync(p) && i < 1000; i++) p = join(dir, `${stem} (${i})${ext}`);
  return p;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return clip(url, 80);
  }
}

/** Headers of a fetched document that do not go with it into the browser: its bytes are decoded, its cookies are in the jar. */
const NOT_REPLAYED = /^(?:content-encoding|content-length|transfer-encoding|connection|keep-alive|set-cookie|clear-site-data)$/i;

function sameUrl(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    const x = new URL(a);
    const y = new URL(b);
    x.hash = '';
    y.hash = '';
    return x.href === y.href;
  } catch {
    return false;
  }
}

function setHeader(headers: Record<string, string>, name: string, value: string): void {
  const lower = name.toLowerCase();
  for (const k of Object.keys(headers)) if (k.toLowerCase() === lower) delete headers[k];
  headers[name] = value;
}

/**
 * The user agent the session asked for, with its Chrome version replaced by the real browser's:
 * a header that disagrees with the browser's client hints and behaviour is what bot filters look for.
 */
export function consistentUa(wanted: string | undefined, real: string): string {
  if (!wanted) return real;
  const v = /(?:Headless)?Chrome\/([\d.]+)/.exec(real)?.[1];
  return v ? wanted.replace(/Chrome\/[\d.]+/, 'Chrome/' + v) : wanted;
}

/**
 * Client hints (`navigator.userAgentData`, Sec-CH-UA-*) that agree with a user agent string, so
 * the header and the script-visible brands tell one story. Only Chrome-family UAs get them; for
 * anything else the browser's own hints are left alone.
 */
export function uaMetadata(ua: string, fullVersion?: string): Record<string, unknown> | undefined {
  const m = /Chrome\/([\d.]+)/.exec(ua);
  if (!m) return undefined;
  const full = fullVersion && fullVersion.split('.')[0] === m[1].split('.')[0] ? fullVersion : m[1];
  const major = full.split('.')[0];
  const android = /Android/.test(ua);
  const platform = android ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Macintosh|Mac OS X/.test(ua) ? 'macOS' : /CrOS/.test(ua) ? 'Chrome OS' : 'Linux';
  const mobile = android && /Mobile/.test(ua);
  const arm = /aarch64|arm/i.test(ua) || (platform === 'Linux' && process.arch === 'arm64');
  const brands = (v: string) => [
    { brand: 'Not=A?Brand', version: v === major ? '24' : '24.0.0.0' },
    { brand: 'Chromium', version: v },
    { brand: 'Google Chrome', version: v },
  ];
  return {
    brands: brands(major),
    fullVersionList: brands(full),
    fullVersion: full,
    platform,
    platformVersion: platform === 'Linux' ? release() : platform === 'Android' ? (/Android ([\d.]+)/.exec(ua)?.[1] ?? '') : '',
    architecture: mobile ? '' : arm ? 'arm' : 'x86',
    model: '',
    mobile,
    bitness: mobile ? '' : '64',
    wow64: false,
  };
}

const release = (): string => osRelease().split('-')[0];

/** The body a paused request carries: '' for none, undefined when it has one the browser did not hand over (a file, a large one). */
function postOf(req: any): string | undefined {
  if (typeof req?.postData === 'string') return req.postData;
  return req?.hasPostData ? undefined : '';
}

function headerOf(h: Record<string, string> | undefined, name: string): string | undefined {
  if (!h) return undefined;
  const want = name.toLowerCase();
  for (const k in h) if (k.toLowerCase() === want) return h[k];
  return undefined;
}

function splitBasic(header: string | undefined): [string, string] {
  const raw = Buffer.from(String(header ?? '').replace(/^Basic\s+/i, ''), 'base64').toString('utf8');
  const i = raw.indexOf(':');
  return [raw.slice(0, i), raw.slice(i + 1)];
}
