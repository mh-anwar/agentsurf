# Lightpanda as an engine tier

Lightpanda 1.0.7 (Zig + V8, no rendering, CDP server) sits between ghost (jsdom, src/engines/ghost) and chrome
(src/engines/chrome). This note says what it can and cannot do for agentsurf, measured three ways:

1. **CDP coverage**: every CDP method the chrome engine sends, tried over a raw WebSocket against lightpanda and Chrome
   (bench/lightpanda/cdp-coverage.ts, results/cdp-coverage.{json,md}).
2. **Verbs**: one agentsurf program per verb class through lightpanda and through chrome on the local farm and fixtures
   (bench/lightpanda/verbs.ts, results/verbs.{json,md}).
3. **Placement**: farm and live pages through ghost, lightpanda and chrome, one engine at a time
   (bench/lightpanda/placement.ts, results/placement.{json,md}).

Lightpanda was run as `lightpanda serve --load-resources stylesheet --disable-metrics --log-level warn` with
`LIGHTPANDA_DISABLE_TELEMETRY=true`, the configuration we would ship. Lightpanda was reached through the existing chrome engine
(`engine('chrome')` with `AGENTSURF_CDP=ws://…`), so every gap below is what the current chrome engine code meets.

## Short version

- **Speed and cost.** On pages it can read, lightpanda is the cheapest engine by far: about 46 MB RSS per page
  against ~870 MB for chrome (full Chromium, summed per-process RSS) and ~283 MB for ghost. Engine CPU per page is
  ~40 ms (farm) against 210 ms (chrome) and 440 ms (ghost). The server starts in 25 ms and idles at 14 MB.
  Wall time is a bit lower than chrome (median 363 vs 521 ms on the farm, 1.7 vs 2.8 s live).
- **Text matches chrome.** On all 22 farm pages but one, lightpanda's page text was identical to chrome's
  (line and word similarity 1.0). The exception is iframes, which it does not load.
- **Fetch interception is complete.** The SSRF guard, route() mocks and auth() work unchanged.
- **It must not be used for:** iframes (silently missing), dialogs (confirm() silently false), downloads (file shown
  as a page), popups (open in the same tab), emulate() (silently ignored), screenshots and record() (errors),
  layout-based checks (audit() reports false target-size failures), more than one session or tab per connection
  (error), and sites that check the user agent (arXiv 403, Google Flights "unsupported", Reddit walls).
- **Recommendation:** use lightpanda as the default light engine in place of ghost for reading and plain
  interaction, with a fixed list of verbs and signals that send the page to chrome. Keep ghost only as the
  fallback when the lightpanda binary is missing. Details in section 4.

## 1. CDP coverage

Status: **ok** works like Chrome; **error** the call fails; **ignored** accepted with no effect (or the event never
comes); **wrong** a result, but not Chrome's. Chrome passed every probe. In the final run one Chrome Fetch probe timed out (load average 140 after the
15:15 reboot); it passed in the run before.

### What fails or differs

| method / feature | used by | lightpanda | what we saw |
|---|---|---|---|
| Target.createBrowserContext, two at once | pool.ts:504, a context per session | **error** | `Cannot have more than one browser context at a time` (per CDP connection). One context created and disposed after another works: 20 in a row, ~25 ms each. |
| Network.setBlockedURLs | page.ts:790, tracker block list | **error** | `MissingField`. The engine calls it when it narrows interception, so this throws in the chrome engine. |
| Emulation.setUserAgentOverride | page.ts:740 | **ignored** | Any UA containing "Mozilla" is dropped with a log warning; a UA without it is applied. agentsurf's default UA contains Mozilla, so the page sees lightpanda's own UA. |
| Emulation.setEmulatedMedia | emulate(dark=1), print | **ignored** | `prefers-color-scheme: dark` and `print` stay false. |
| Emulation.setLocaleOverride / setTimezoneOverride | emulate(locale, tz) | **ignored** | Intl locale and time zone unchanged. The time zone works only with `--cdp-allow-timezone-override`, and then it is one zone per process (every connection sees it). |
| Emulation.setTouchEmulationEnabled | emulate(device) | **ignored** | `ontouchstart in window` stays false. |
| Emulation.setCPUThrottlingRate | emulate(cpu) | **error** | method not found |
| Page.captureScreenshot (jpeg) | shot(), record() | **error** | `unsupported screenshot format`. PNG works, but per lightpanda's own docs it is a synthetic text/box drawing ("no images, fonts or CSS colours"), not a picture of the page. |
| Page.startScreencast | record() gif | **error** | method not found |
| Page.getLayoutMetrics | shot(full=1), page size | **wrong** | contentSize is always the viewport (1280x800 for a 3000 px wide page; Chrome 3000x785). |
| getBoundingClientRect in normal flow | every click target (inpage aim/rect), overflow, visibility | **wrong (close)** | Absolutely positioned boxes with explicit sizes are exact. In normal flow the geometry is approximate: no 8 px body margin, a wrapped paragraph 135 px tall vs 120, a button 19x20 vs 34x21. elementFromPoint and the mouse hit test agree with these boxes, so clicks land. |
| offsetHeight of hidden-ish text | visibility checks | **wrong** | `font-size:0` text reads 5 px tall (Chrome 0); line heights 20 vs 18. Computed values themselves (display:none from an external sheet, opacity 0, font-size 0px, clip-path) match Chrome when stylesheets are loaded. |
| Page.javascriptDialogOpening + handleJavaScriptDialog | dialogs | **wrong** | The event fires, but `confirm()` has already returned **false**; accepting does nothing. |
| Page.windowOpen / popup target | page.ts:417, pool.ts closePopup | **ignored** | `window.open()` returns a window object, but no event and no new target. The popup's page never loads. |
| iframes | inpage extract, aim into frames | **wrong** | No frame loads: `window.frames.length` 0, `contentDocument` null even same-origin, empty frame tree. Frame content is silently missing. |
| Page.fileChooserOpened | upload() through a button | **ignored** | no event. DOM.setFileInputFiles on the input itself works. |
| downloads (Browser.setDownloadBehavior + Page.downloadWillBegin) | download() | **ignored** | No download event; the page navigates to the file URL and shows an empty body. |
| DOMStorage.* | (not used) | error | domain missing. localStorage/sessionStorage through the page work. |
| Page.setDownloadBehavior | (not used) | error | method not found (Browser.setDownloadBehavior is accepted) |
| Log.entryAdded | page.ts:453 | ignored | no event; Runtime.consoleAPICalled does fire. |

### What works like Chrome

Browser.getVersion; Target.setAutoAttach (attaches pages, but `waitingForDebugger` is false: pages are not paused, so
the engine's "set up before anything loads" holds only because Lightpanda runs nothing before navigation);
createTarget/closeTarget/disposeBrowserContext/detachFromTarget/getTargets; a second page in the same context;
Page.addScriptToEvaluateOnNewDocument (main world and named world, runs before page scripts) and its removal;
Page.createIsolatedWorld (page globals invisible, DOM shared); Runtime.evaluate (awaitPromise, returnByValue,
userGesture), callFunctionOn, releaseObject(Group), addBinding; console and exception events; execution-context
events; all five page lifecycle events, navigatedWithinDocument, frameRequestedNavigation, navigation history and
back; Network events, loadingFailed, getResponseBody, setExtraHTTPHeaders, emulateNetworkConditions (accepted);
**the whole Fetch domain** (requestPaused for documents and subresources, failRequest on a subresource and on a
navigation with no request reaching the server, fulfillRequest mocks, continueRequest with changed headers,
authRequired + continueWithAuth, resourceType patterns); Storage.get/setCookies with a browserContextId,
Network.set/get/deleteCookies, localStorage across navigations; Emulation.setDeviceMetricsOverride (innerWidth/Height
follow it); geolocation override with Browser.grantPermissions; DOM.getBoxModel; Page.printToPDF (a PDF comes back);
Input.dispatchMouseEvent at coordinates (trusted click at the right clientX/Y, a miss misses, wheel scrolls);
Input.insertText; Input.dispatchKeyEvent (keydown seen, character typed, Enter submits a form); drag interception
calls accepted; DOM.setFileInputFiles by objectId (file name and contents readable); a real page (HN, 30 stories).

So the SSRF guard and route() can stay as they are: Fetch interception is complete.

## 2. Verbs through lightpanda

bench/lightpanda/verbs.ts, results/verbs.{json,md}. Each case runs once through lightpanda and once through chrome.
**LOUD** means the run reports an error; **SILENT** means normal-looking output that is wrong. The first full run was
on sietchtabr under heavy load, and seven cases were rerun on nar-shaddaa after their checks were fixed. The ms columns
in verbs.md are not meaningful; use section 3 for time.

| verb class | lightpanda | what happens |
|---|---|---|
| open (news, docs, React SPA + client route) | works | text identical to chrome |
| click (load more, shadow DOM button, script tabs + wait) | works | identical |
| fill + click (login, cookie session) | works | identical; the server saw the login |
| fill, select, check, radio, submit (registration form) | works | the server got the same submission |
| upload (DOM.setFileInputFiles) | works | file name and bytes reach the input |
| press('Enter'), search, find, records, js, back, expect('text') | works | identical |
| hidden text (external CSS, opacity 0, font-size 0, clip-path, off-screen, visibility, hidden attr, clip rect, zero-size box) | works | same as chrome: 6 hidden blocks dropped; aria-hidden text shown by both |
| hidden text **without** `--load-resources stylesheet` | **SILENT** | `EXTCSS-HIDDEN` text leaks into the page (results/verbs-no-stylesheets.json). The flag is required. |
| overflow(), expect(overflow=0) | works, slightly off | finds the right offender; page width 2400 vs chrome 2408 px (no default body margin) |
| audit(), expect(audit=0) | **SILENT (extra findings)** | reports a target-size failure (2.5.8) chrome does not: controls measured 5x5 px. Approximate layout makes size and position rules wrong. |
| pdf() | works | a PDF is saved (43 KB vs chrome 101 KB). There is no renderer, so it is not a picture of the page. |
| shot() | **LOUD** | `Page.captureScreenshot: unsupported screenshot format` |
| iframes (/hard/frames) | **SILENT** | the frame shows as `[frame: Order status]` with no content; the verification code inside it is missing |
| confirm() dialog | **SILENT** | the page gets `false` though agentsurf accepts dialogs; the agent sees `answer:false` |
| download link | **SILENT** | no file is saved; the page navigates to the file and shows its bytes as text (`hello — …/file.bin`) |
| window.open popup | works, differently | the popup URL replaces the current page; no new tab, no note, so back() goes elsewhere |
| emulate(dark, locale, tz) | **SILENT** | accepted, nothing changes: `[false,"America/Toronto"]` vs `[true,"Europe/Paris"]` |
| tab('new', url) | **LOUD** | `Target.createBrowserContext: Cannot have more than one browser context at a time` |
| two sessions on one runtime | **LOUD** | the second session's open fails with the same error |

Silent wrong output is the risk. Five cases: iframes, dialogs, downloads, emulate() and layout-based audit rules
(plus external-CSS hidden text when stylesheets are not loaded). All five can be avoided by routing, because the
trigger is visible before or during the action (see section 4).

## 3. Placement

bench/lightpanda/placement.ts, results/placement.{json,md}. Run on nar-shaddaa (4 cores), one engine at a time,
22 farm pages and 13 live pages, with a fresh runtime per page (the engine is started by an untimed open first).
Cold is the first open of the page, warm an immediate re-open. RSS is the engine processes after the page: the
lightpanda server; the chrome tree (full Chromium 1255 via AGENTSURF_CHROME, RSS summed per process, so shared pages
are counted more than once); ghost's child processes. **Caveat:** a WebVoyager agent ran on the same machine, and load1 was
6.3-11 during farm pages and up to 15 during ghost's live pages. Every row records its load. Ratios between engines are
more reliable than absolute times.

| set | engine | good / pages | median cold ms | median warm ms | node CPU ms | engine CPU ms | engine RSS MB (max) | word similarity to chrome |
|---|---|---|---|---|---|---|---|---|
| farm | chrome | 22/22 | 521 | 476 | 26 | 210 | 866 (876) | - |
| farm | lightpanda | 22/22 | 363 | 387 | 14 | 40 | 46 (49) | 1.0 |
| farm | ghost | 22/22 | 541 | 391 | 18 | 440 | 283 (298) | 0.99 |
| live | chrome | 13/13 | 2811 | 2404 | 83 | 2220 | 1188 (1380) | - |
| live | lightpanda | 9/13 | 1728 | 1621 | 33 | 640 | 88 (159) | 0.85 |
| live | ghost | 8/13 | 10624 | 8309 | 263 | 5370 | 290 (471) | 0.32 |

Engine start: lightpanda server 25 ms, 14 MB idle, first page 361 ms; chrome first page 1292 ms; ghost first page 3225 ms.

Farm: lightpanda's text equals chrome's on 21 of 22 pages. /hard/frames differs (iframe content missing). Ghost's
words match (0.99) but its lines differ more (0.57-1.0, e.g. /hard/infinite 804 vs 524 tokens).

Live pages:

| page | lightpanda | ghost |
|---|---|---|
| HN, Wikipedia, GitHub repo, MDN, react.dev, BBC News, eBay, Python docs | ok, word similarity 0.67-0.99 | HN, MDN, eBay, Python docs ok; Wikipedia, GitHub, react.dev, BBC: "the page is too large to read in time" (~14 s, under load 11-15) |
| arXiv | **hollow**: `403 Forbidden` (bot block), reported as ok | ok |
| Google Flights | **hollow**: redirected to `/travel/flights/unsupported` | fails (too large) |
| old Reddit | **hollow**: sent to a login wall (`reason=lor2`) | ok, but thin (170 tokens vs chrome 210) |
| new Reddit | **hollow**: JS challenge, `reCAPTCHA SDK load timeout` | partial (1359 vs 1992 tokens) |
| G2 (Cloudflare) | challenge page, same as chrome and ghost | challenge page |

The four hollow live pages are all bot or browser detection. Lightpanda drops any user agent containing "Mozilla",
so sites see its own UA. The runtime reports these pages as ok, so detection needs the existing hollow/shell check
plus a status check (a 403 on a page chrome would load).

## 4. Recommendation

**Order: lightpanda → chrome, with ghost only as a fallback when the lightpanda binary is missing.** Not a per-site
list as the main mechanism: the failures are tied to features (frames, dialogs, downloads, emulation, layout,
UA checks), not to sites, so route by feature and keep the per-site misfit memory as a backstop.

Why it replaces ghost rather than sitting under it: on the farm lightpanda gives chrome's exact text at a sixth of
ghost's RSS and a tenth of its CPU. On the live web it read 9 of 13 pages against ghost's 8, at a sixth of the wall time.
Ghost's live failures were size and time failures, and lightpanda's were bot walls that chrome also needs a real
UA to pass. Putting ghost in front of lightpanda would add a slower engine that fails more often.

What the integration must do (changes in src/, not made here):

1. **One CDP connection per session.** Lightpanda allows one browser context per connection
   (`Cannot have more than one browser context at a time`). The pool (pool.ts:504) must open a WebSocket per
   session (lightpanda allows 16 by default, `--cdp-max-connections`), or keep lightpanda to one session.
   tab('new') must escalate to chrome, or open as a second page in the same context (that works).
2. **Do not call Network.setBlockedURLs** (page.ts:790): it throws `MissingField`. Block trackers with Fetch
   patterns instead (they work), or start lightpanda with `--adblock-lists`.
3. **Start flags:** `--load-resources stylesheet` is required, or CSS-hidden text leaks. Also
   `--disable-metrics --log-level warn` and `LIGHTPANDA_DISABLE_TELEMETRY=true`.
4. **Escalate to chrome before the action** for: shot(), record(), emulate() (any field), audit(),
   expect(audit=…), overflow(widths=…) and other pixel or layout checks, download-like clicks (links with
   `download`, or a response with `Content-Disposition: attachment`), and pages with `<iframe>` content the agent
   needs. A page that has iframes should be read in chrome; lightpanda shows only `[frame: title]`.
5. **Escalate on these signals after the fact:** a `Page.javascriptDialogOpening` event (lightpanda has already
   answered it with false: redo the step in chrome); a `window.open` (lightpanda reuses the tab); a 403/429 or a
   challenge page on lightpanda (UA blocking); the existing hollow/shell check.
6. **Keep sessions with a sign-in or emulation off lightpanda.** The UA cannot be set to a browser one, and
   emulation is ignored.
7. **Ignore Target.setAutoAttach's pause.** Lightpanda attaches pages with `waitingForDebugger=false`. That is safe
   today because nothing runs before Page.navigate, but the engine must not rely on the pause.

Layout: getBoundingClientRect is exact for absolutely positioned boxes with explicit sizes and approximate in normal
flow (no body margin, estimated text heights, buttons too narrow). Mouse clicks at those coordinates land on the
right element, so click() works. Anything that judges size or position (target size, overflow amounts, visibility
by box) belongs in chrome.

Reproduce: `flock /tmp/agentsurf-heavy.lock node bench/lightpanda/cdp-coverage.ts` (then verbs.ts, placement.ts),
on an idle machine for placement.
