# Lightpanda upstream reports — drafts

**Drafts only — not filed. The owner decides.**

Written 2026-12-10 from the recorded results in `bench/lightpanda/results/` (cdp-coverage, verbs) and
`docs/research/LIGHTPANDA.md`. No browser was run for this note. Target: `github.com/lightpanda-io/browser`, release
1.0.7 (x86_64-linux). Upstream was checked read-only with `gh issue list --search` and `gh pr list --search`, the
1.0.7 binary's own `help serve` text and embedded CDP schema, and the commit list `1.0.7...1.0.8-rc1` (298 commits; the
1.0.8-rc1 release page has no notes yet).

## Summary

Of the 15 candidates in the brief: **4 are worth filing** (A1, A2, A3, A6), **9 are already upstream, fixed, or by
design** (section B; 4 of those were our own misreading: flags we did not pass, a probe that sent the wrong download
behavior, a documented pre-answer protocol, computed styles that actually match), and **3 are not reproducible from
our records** (section C: createTarget sharing, redirect ids, replMode). Two more drafts came out of the coverage table
rather than the brief: A4 (`Page.getLayoutMetrics`) and A5 (emulation no-ops, best as a comment on #3076). Section C
also holds an intermittent iframe read that needs a repro.

Two things found while checking change our code, not Lightpanda's:

1. **Dialogs.** `Page.handleJavaScriptDialog` in 1.0.7 is documented as "sets in advance the answer to the next
   alert, confirm or prompt". Dialogs never stay open, so calling it after `Page.javascriptDialogOpening` always
   errors "No dialog is showing". Our engine answers from the event handler, which can never work. Calling it before
   the click would make `confirm()` return true. (Test this before relying on it: we did not run it.)
2. **Downloads.** 1.0.7 implements `Browser.setDownloadBehavior` with behaviors including `stream`
   (`LP.downloadData` chunks) and `Browser.downloadWillBegin`. Our probe sent `behavior: "deny"`, so "no download
   event" was probably our probe. Re-run it with `allow` and `stream` before counting downloads as unsupported.

## A. Drafts worth filing, by impact

### A1. `Page.captureScreenshot` rejects `format: "jpeg"`

- **Version:** 1.0.7. Not reported upstream (searched "jpeg", "captureScreenshot format"; only #1988 and #2140, unrelated).
  Screenshot work is active (#4734 merged, rc1 has screenshot clip and visibility fixes), so this may be cheap.
- **Repro** (raw CDP, any loaded page):
  ```json
  {"id":1,"method":"Page.captureScreenshot","params":{"format":"jpeg","quality":60}}
  ```
- **Expected (Chrome):** `{"data":"<base64 JPEG>"}`.
- **Actual:** error `unsupported screenshot format.`. `{"format":"png"}` works (10 KB for our fixture).
- **Why it matters:** many agent and test clients request JPEG by default because it is several times smaller than
  PNG (Playwright `type: 'jpeg'`, vision-model pipelines). The error is thrown, not downgraded, so the client fails
  instead of getting a PNG. Either support JPEG, or return PNG and say so; at minimum list the supported formats in
  the error text.

### A2. `Network.setBlockedURLs` fails with `MissingField`

- **Version:** 1.0.7. Not reported as an issue. PR #3004 ("add Network.setBlockedURLs and --block-urls") was closed
  unmerged on 2026-07-20, so this is a known gap with no tracking issue. The embedded protocol schema lists the
  method; the handler is the thing that fails.
- **Repro:**
  ```json
  {"id":1,"method":"Network.enable","sessionId":"<sid>"}
  {"id":2,"method":"Network.setBlockedURLs","sessionId":"<sid>","params":{"urls":["*/api"]}}
  ```
  Then `fetch('/api')` in the page.
- **Expected (Chrome):** `{}`; requests matching the pattern fail with `net::ERR_BLOCKED_BY_CLIENT`
  (`Network.loadingFailed`, `blockedReason: "inspector"`). Both `urls` (deprecated) and `urlPatterns` are optional
  in the protocol, and `{"urls":[]}` clears the list.
- **Actual:** error `MissingField`, for `urls` and for the clearing call `{"urls":[]}`. We did not try `urlPatterns`;
  worth a one-line check before filing, because the fix may be only "accept `urls` as well".
- **Why it matters:** clients call it once at page setup (ad and tracker blocking, "skip images"). A hard error on
  setup aborts the whole session start for clients that do not wrap it. `Fetch.enable` patterns work as a
  replacement, but only if the client knows to fall back. Quick options: implement it on the existing Fetch
  interception path, or answer "method not found" like other unimplemented methods, which clients already handle.

### A3. A proxy's credentials can only be passed on the command line

- **Version:** 1.0.7. Not reported (searched proxy, env var, "password command line").
- **Repro:**
  ```sh
  lightpanda serve --http-proxy http://user:s3cret@proxy.example:3128 &
  ps -eo args | grep lightpanda      # or: cat /proc/<pid>/cmdline
  ```
- **Expected:** a way to give the proxy credentials without putting them in argv: an environment variable
  (`LIGHTPANDA_HTTP_PROXY`), a file path (`--http-proxy-file`), or stdin. The same applies to `--proxy-bearer-token`.
- **Actual:** the only inputs are `--http-proxy <URL>` (credentials inline, per `help serve`) and
  `--proxy-bearer-token <TOKEN>`. Both show in `ps` and `/proc/<pid>/cmdline`, which is readable by every local user
  on a default Linux setup. Lightpanda does read some settings from the environment (`LIGHTPANDA_DISABLE_TELEMETRY`,
  `LIGHTPANDA_DECISION_PROVIDER`), so there is precedent.
- **Why it matters:** anyone running `lightpanda serve` behind an authenticated proxy on a shared host leaks the
  proxy password. We currently refuse to start the engine when the configured proxy has credentials
  (`src/engines/lightpanda/engine.ts:94`), so a fix here would let us support it.

### A4. `Page.getLayoutMetrics` reports the viewport as the content size

- **Version:** 1.0.7. Not reported. Layout work is moving quickly upstream (float, flex, margin commits in the range
  to 1.0.8-rc1), so re-check on 1.0.8-rc1 first.
- **Repro:** a page with a wide box, then call the method:
  ```html
  <div style="position:absolute;left:0;top:330px;width:3000px;height:10px"></div>
  ```
  ```json
  {"id":1,"method":"Page.getLayoutMetrics"}
  ```
- **Expected (Chrome):** `contentSize` / `cssContentSize` is the document's scrollable size (width 3000 or more).
- **Actual:** `contentSize` is `1280x800`, the viewport, for every page. In the same page,
  `document.documentElement.scrollWidth` does reflect the wide box (our `overflow()` found it: 2400 vs Chrome's 2408),
  so the layout knows the size and the CDP method does not use it.
- **Why it matters:** clients size a full-page screenshot or a scroll loop from this method (Puppeteer
  `fullPage: true`, Playwright). With the viewport as content size they capture or scroll one screen.
- **Same area, smaller:** an element with `font-size:0` and text has `offsetHeight` 5 (Chrome 0), so a client that
  treats a zero-height box as hidden misses it. Getting `getComputedStyle().fontSize` (`0px`) right does not help
  clients that read geometry. Optional second line in the same issue.

### A5. Emulation commands answer success or "not found" with no effect

- **Version:** 1.0.7. Best as a **comment on the umbrella issue #3076** ("Improve Playwright Test and CDP
  Compatibility", open), not a new issue: it already covers `setEmulatedMedia`, `setTimezoneOverride` and the
  "reports success without effect" problem, and a prototype for media is in review. Timezone is #4700, closed
  2026-11-23 (works only with `--cdp-allow-timezone-override`).
- **What we measured that #3076 may not list:**

  | call | 1.0.7 result | Chrome |
  |---|---|---|
  | `Emulation.setTouchEmulationEnabled {"enabled":true}` | `{}`, `'ontouchstart' in window` stays false | true |
  | `Emulation.setCPUThrottlingRate {"rate":4}` | `'Emulation.setCPUThrottlingRate' wasn't found` | `{}` |
  | `Page.setInterceptFileChooserDialog {"enabled":true}` then a click on `<input type=file>` | `{}`, no `Page.fileChooserOpened` event | event fires |
  | `Page.startScreencast` | not found (already #2140, open) | works |
  | `DOMStorage.enable` / `getDOMStorageItems` | domain missing | works |

- **Why it matters:** a client cannot tell "applied" from "ignored". `{}` answers for touch and file chooser
  look like success, and the client's own checks pass while the page behaves as if nothing was set. A one-line
  `Log.entryAdded` or a distinct error for an accepted-but-ignored call would let clients react; 1.0.8-rc1 already does
  this for the refused user agent ("cdp: emit logEntry on invalid user agent"), so the pattern exists.

### A6. `Browser.getVersion` describes a Chrome that the page does not see

- **Version:** 1.0.7. Not reported. Low priority; the maintainers may decline for Playwright and Puppeteer
  compatibility (a Chrome-looking product string gets past their version checks).
- **Repro:**
  ```json
  {"id":1,"method":"Browser.getVersion"}
  ```
- **Actual:** `product: "Chrome/124.0.6367.29"`, `userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)
  AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"`, on a Linux server. In the page,
  `navigator.userAgent` is `Lightpanda/1.0`, and `--user-agent` refuses any value containing "Mozilla".
- **Expected:** one identity. A client that reads `Browser.getVersion` to decide which Chrome features to use, or
  which user agent to claim, is told Chrome 124 on macOS while every request the server sees says Lightpanda.
- **Ask:** keep `product` as is if compatibility needs it, but add a field with the real build, for example
  `lightpandaVersion` next to `jsVersion`. (`LP.version` and `/json/version` `Lightpanda-Version` exist per #3861, but
  only the second is reachable without a cloud pool, so a field in `getVersion` makes the build visible to every
  client.)

## B. Already upstream, fixed, or by design (not worth filing)

| finding | status | reference |
|---|---|---|
| `Emulation.setUserAgentOverride` drops any UA containing "Mozilla" | **By design** (#2704, closed 2026-06-18, "intentionally don't allow"). Refusal is silent in 1.0.7; **fixed in 1.0.8-rc1**: it now emits `Log.entryAdded` ("cdp: emit logEntry on invalid user agent"). Maintainers rejected a strict-mode flag (#4834, closed 2026-12-04). | #2704, #4834 |
| Second `Target.createBrowserContext` on a connection errors | **Open**, known: #882 (one context per connection), #5034 (proposal: several connections drive one browser, `sharedbrowser` experimental flag in nightly), #5032 | #882, #5034 |
| `window.open` gives no `Page.windowOpen` and no target | **Open**: #4993; maintainers plan to make a popup a full Page, groundwork merged (#5070, #5087, #5088) | #4993 |
| `confirm()` already false before `Page.javascriptDialogOpening` can be answered | **By design, documented** in the 1.0.7 schema: `handleJavaScriptDialog` is a pre-answer. The interactive version (suspend the JS call) was asked for in #2260 (closed COMPLETED 2026-04-29, but the last comment re-asks for an opt-in and has no reply). See the dialogs note in the summary. | #2260, #2082 |
| iframes never loaded | **Our flags.** `serve` loads no sub-resources by default; `--load-resources iframe` loads them (#4179 maintainer reply). Our engine now passes it (`src/engines/lightpanda/engine.ts:61`). Open, related: #4179, #4848, #5103. | #4179 |
| No download events, file shown as a page | **Probably our probe.** Downloads over CDP merged 2026-10-26 (#4124, fixes #3861), with `allow` and `stream` behaviors; we sent `deny`. Re-test before counting it a gap. | #3861, #4124 |
| `Log.entryAdded` never fired | **Partly fixed.** Emitted for resources that fail to load (#4097, merged) and for a refused user agent (1.0.8-rc1). `console.log` goes through `Runtime.consoleAPICalled`, which fires. | #4097 |
| `getComputedStyle` ignoring stylesheet opacity, font-size, clip-path | **Not true with `--load-resources stylesheet`**: our own results show the computed values equal Chrome's (`docs/research/LIGHTPANDA.md` §1). What differs is geometry (see A4). Separately open: #4852 (stylesheet `color`/`background-color`); #4935 (cascaded stylesheet values, 1.0.8-rc1, behind `--experimental-features computedstyle`). | #4852, #4935 |
| Refused navigation leaves an error page | **By design**: PR #3843 ("frame: commit an error document when a root navigation fails"). | #3843 |

## C. Not drafted: not reproducible from our records

- **A second `Target.createTarget` silently shares the first context.** The only evidence is a comment in
  `src/engines/lightpanda/engine.ts:5`. Our coverage run shows a second page in the same context working, and in
  Chrome two targets in the default context also share cookies, so as written it is expected. If the claim is that
  a `createTarget` carrying a different `browserContextId` lands in the first context, we have no recording; it
  would need a two-line raw CDP probe.
- **Redirect hops without `redirectedRequestId`.** From the risk advisor (PROGRESS.md), not in our recorded
  results. Upstream has #3174 (`requestWillBeSent` without `redirectResponse`, closed 2026-08-12) and PR #3928
  (Fetch response stage); rc1 adds "http: report and intercept the redirect of a fulfilled 3xx". Re-test on
  1.0.8-rc1 with a 301 chain under `Fetch.enable` and check `redirectedRequestId` on each `requestPaused`; file only
  if it is still missing.
- **`replMode` returns the promise instead of awaiting it.** Probably not a Lightpanda bug: our own test marks the
  same case as a failure for real Chrome too (`test/lightpanda.runtime.test.ts:443`, "chrome's evalJs: replMode
  hands back the promise"). In Chrome, `replMode` does not honour `awaitPromise` for a top-level promise. Our
  `evalJs` already awaits it for both engines.
- **Intermittent same-origin iframe content** (with `--load-resources iframe`): `test/lightpanda.parity.test.ts:164`
  records "read in one run, shown as `[frame: Order status]` without content in another". Not enough to file;
  capture a failing run (page, timing, `Page.getFrameTree`) and add it to #4179 or #5103 if it recurs.
