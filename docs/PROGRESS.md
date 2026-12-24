# Agentsurf progress (formerly agentweb)

## 2026-12-24: speed, first-try targets, install everywhere, website

- **Sealed comparison**, 60 unseen tasks, six tools, plan pushed first: accuracy ties, fewest tokens and calls (p < 0.001), no tool shown to be
  faster ([report](../bench/reports/webvoyager-sealed-v2-2026-12-24/README.md)).
- **Against 0.1.2**, 70 development tasks, three runs each: 18.0 to 15.6 s per task (p < 0.001), tool time 9.8 to 7.2 s; passes, tokens and calls: no
  difference shown.
- **Where time goes:** research/TOOLTIME.md, research/FIRST-OPEN.md. agentsurf's own processor time is 7% of a call, so a rewrite in another language
  is not worth it for speed.
- **New:** `--builds` comparisons with append-only results (bench/public), names matched the way agents write them (src/names.ts), direct site
  search (src/sitesearch.ts), CI, the release workflow, plugins, registry file (DISTRIBUTION.md, INSTALL.md), site/.
- **Tried and not kept:** returning at the first match of the next find(); racing engines; leaving a front page early inside Chrome.
- **Next:** a click followed by a wait for text that does come (no faster than before); the first search on a site whose box needs its scripts (about 8 s); web
  search (up to 6 s). Both WebVoyager samples are now read: the next comparison needs new tasks.
- **Open:** test/xbrowser.runtime.test.ts fails on one NixOS machine with Playwright's WebKit, also on 0.1.2; it is skipped or passes elsewhere.

## 2026-12-22: accuracy, testing under bad conditions, six-tool comparison

- **Comparison** on 41 unseen tasks: accuracy ties with every competitor, fewest tokens and calls
  ([report](../bench/reports/webvoyager-sealed-2026-12-22/README.md)). The judge now sees a whole run's evidence and is Opus.
- **Reading and acting:** test/settle.live.test.ts, test/sites.read.test.ts and test/core.identity.test.ts hold one case per bug found.
- **New:** throttling, chaos, `perf()` and budgets, conditions matrix, HAR record and replay, `images()`, `download()`, `urls=` paging,
  `data()`, `cookies()`, `file:` pages, `run -f`, action outcomes (src/outcome.ts).
- **Tried and not kept:** an evidence check before answering (research/VERIFY-EVIDENCE.md). **Off by default:** site memory
  (research/SITE-DATA-AND-MEMORY.md).
- **Next for accuracy:** a new unseen sample; repeated runs instead of single ones; time per task (Lightpanda and Playwright MCP are faster).
- WebKit tests on NixOS: `npm run test:webkit`.

**2026-12-14: renamed agentweb → agentsurf** before the first npm release (npm refused "agentweb" as too close to the
existing "agent-web"). Everything below this note predates the rename and keeps the old name: read agentweb as
agentsurf, AGENTWEB_* as AGENTSURF_* and ~/.agentweb as ~/.agentsurf.

## 2026-12-13: Lightpanda push synced to GitHub main (PRs #1-#8, all merged)

Everything from `push/lightpanda` and its side branches is on `main` at github.com/mh-anwar/agentweb, merged as
stacked rebase PRs:
- #1 cleanups (33 behaviour-neutral commits), #2 area-sweep fixes (40), #3 `--from-playwright` fixtures and the
  converted suite, #4 Lightpanda as an optional light engine (plus a fix: `lightSlotOf` tolerates the test runner's
  stub runtimes, and the lint test lists lightpanda; these 18 failures showed up only in the full suite).
- #5 LICENSE (MIT, as package.json said) and bench/baselines finding the newest installed Chromium instead of the
  gone chromium-1248.
- #6 open bugs 2 and 3 below: a pin no longer sticks after `engine('auto')`; a wall on the light slot (lightpanda or
  ghost) escalates to chrome and marks the site, using the wire tier's `detectBotWall` on the rendered page; a page
  that defines shadow-root web components inline leaves wire (`/hard/shadow` shows its prices).
- #7 `wip/lightpanda-local-unverified` salvaged part by part (chrome pool/unixws adversarial tests and three unixws
  fixes; guard, server, compile, ghost module preload). Scratch probes dropped.
- #8 the four review-extract visibility patches plus two more (pictures under `font-size:0`; what is positioned out
  of a clipped box of no size).

Gate: full `npm test` on sietchtabr before each merge round. Last run (with #5-#7): 1940 tests, 1897 pass, 0 fail,
15 skipped, 28 todo. #8 had its own full run before merging (see its PR).

### Still open
- **UA (bug 4): settled with an honest UA.** Lightpanda 1.0.7 and 1.0.8 refuse any UA containing "Mozilla" from every
  route (override, request headers, `--http-header`, `--user-agent`), so the engine now starts Lightpanda with
  `--user-agent-suffix agentweb/<version>`: pages see `Lightpanda/1.0 agentweb/0.1.0` in the header and in
  `navigator.userAgent` (test in test/lightpanda.engine.test.ts). Before, they saw a bare `Lightpanda/1.0`, so no site
  sees anything less browser-like than before. Sites that block non-browser UAs get a wall, which escalates to chrome.
  Not filing upstream. The pin stays 1.0.7 (1.0.8 doesn't change this); 1.0.8 sha256: x86_64-linux
  7352e539aa1e2f86355a1e29f07c93f39567302f183f0bc2ec36ffc6f1792eaa, aarch64-linux
  9f43f78b8737c4ac37b031a48b2943a9d81680a2c54bdca91d3db21517a981c8, x86_64-macos
  33569afbbd53eeea26f883abdc8e5de454620e2f84ed3fac43fcfd88dcf6ea00, aarch64-macos
  578eb55965017feace732b29dbdab4071cddaadb2b6c45e38a0b86421044f774.
- ~~Chrome pool: four todo tests~~: fixed in f74a661. Pages being opened and sessions are tracked per connection;
  the server is killed only when it is really gone, and a refused connect is retried (3 times, 50/100/200 ms). A
  server that turns a connection away (its connection cap) only does so while we hold others to it, and then it is
  left alone; ECONNREFUSED/ENOENT (nothing listens, TCP or unix) or an exit kill it. No known gap left.
- ~~Lightpanda visibility gaps~~: fixed in c501cc7 (html{font-size:0} inherited, :host rules, pictures under
  font-size:0, a stylesheet transform making the containing block, var(), margin/translate/inset off-screen, flex/grid
  children as blocks) and @import (the sheet Lightpanda does not expose is fetched once per page through the page, at
  most 16 a read). `.x{opacity:0;opacity:wrong}` fixed in dda3e33: values invalid for the
  watched properties are dropped and such a sheet is re-read from its source text, so the last valid one wins. Not
  validated (always taken as valid): clip, clip-path, transform, filter, font, animation, the flex shorthand.
- ~~Lightpanda redirect hops lack `redirectedRequestId`~~: the only effect was the guard's reason for a hop (`open`/
  `submit` instead of `redirect`); fixed in 9192648 by the response's networkId. ~~checks.test.ts "404 before boom
  one" flake~~: a race in the test page, made sequential in dcd36d1 (20/20).
- ~~`rt.tierHints` learns from pinned engines~~: fixed in ee43f05. The flaky Lightpanda frame todo and the Chrome `js()`
  promise todo were stale (fixed by 22463f6 and 02602da); the todos are now tests (f7aaf2c, d535233).
- ~~Amazon `bm-verify` wall~~: rechecked live on 2026-12-14. Amazon serves the search page with results and Add to
  cart to `Lightpanda/1.0 agentweb/0.1.0` and on the lightpanda engine. The check did find a gap: Akamai's
  interstitial (the bench/fixtures/amazon.html page) comes with a 200, and detectBotWall only knew it on 403/429/503,
  so a light slot that got it would not escalate. Now recognised at any status on a page with little visible text.
- Audit of the bugs named in older sections (2026-12-14): still real and fixed, each with a test: a SIGKILLed parent
  left the Lightpanda child running (e7e1c84, a detached watcher shell); Playwright `createSlot` went over
  `maxContexts` when sessions started together (bcb678d); a ghost poller that throws repeated its "script error" in
  every step (3a9647d); Ctrl-C left the `--server` command (and the prewarmed browser) running (60c4dff). Already
  fixed earlier: `# console: clean` after `profile()`, disabled controls on wire pages, popup/eviction console loss,
  converter cases, the rerun-line escape. Left by design: a control disabled on a POST result page fails at once
  (re-running a POST in a script engine is not safe); a user's `# setup: import` module can still exit the runner.
- ~~WebSockets skip the guard~~ (3520cfa, src/engines/chrome/wsgate.ts): an in-page gate asks the guard before
  `new WebSocket()` connects (Chrome and Lightpanda), and in Chrome every ws/wss URL not approved is cut off at the
  network (`Network.emulateNetworkConditionsByRule`, also in dedicated workers). Shared and service workers are
  auto-attached paused, given their session's Fetch interception and rules, then resumed; a worker with no live
  session is closed (22390a1). Left: a service worker's WebSocket only reaches origins the page already approved; the
  user's own browser (shared mode) still refuses shared/service workers. Also 69962f2: Chrome 158 rejects TextTrack
  and Prefetch in Fetch.enable filters, which broke every Chrome session with a permissive guard.
- Teardown 2026-12-14 (37 Haiku reviewers + Opus; report in the T3 thread "Teardown agentweb"). Fixed from it:
  purchase/transfer confirmation now runs on every live click/Enter/select in every engine (92ec301); the extension
  bridge needs a pairing code from ~/.agentweb/bridge-key (7f6b3fb); profiles per tenant, /v1/events per tenant and
  loopback-only without keys, store compare-and-set on every backend and a per-session lease (b85e631); the repeat
  view matches lines in order so a changed line is never masked (fca911d); titles and page lines can't forge
  agentweb's header or notes (301aacb, 1d02535); the DSL no longer silently misreads commas, Playwright `.not`
  chains, quotes, leading zeros, CSS selectors or deep nesting (ef45d80..8374d02); 429 is rate limiting, not a wall
  (1d8b42c); tiers are learned per route, not per origin (7ef9705); crash and engine-switch notes reach the agent
  (a330088); third-party notices ship (0bec7cb); the wire tier resolves inline, <style>, linked and @import CSS (src/style.ts, css-select; sheets fetched through the guard, cached) and hides what Chrome hides: 35/35 matrix cases, was 13/35; parse 1.5-2.6x slower with sheets cached, first visit +0-230 ms (6437ad5). Owner decisions open: allowPrivate default in local mode, the
  scale default (ghost collapses near 50 concurrent sessions), confirmation through the user (MCP elicitation)
  instead of a token the model can echo, and the unbacked README WebVoyager table / "a few hundred tokens" claim.
- Not done: the 24-task x 2 ablation and the farm task benchmark that decide whether `DEFAULT_LIGHT` flips; refresh
  LIGHTPANDA.md/ARCHITECTURE with the numbers; owner decision on filing docs/research/LIGHTPANDA-UPSTREAM.md (add
  the UA refusal to it).

## 2026-12-10: Lightpanda push (branch `push/lightpanda`, not pushed). TESTING PLAN for the next session

The push ended on 2026-12-10 at about 16:10 (owner's wrap-up after a usage limit). `push/lightpanda` has 127 commits on
top of 9df41df (`t3/finish-fable-advisors`). Everything unfinished is on side branches, listed under "Unmerged work".

What it is: [Lightpanda](https://github.com/lightpanda-io/browser) (Zig + V8, a DOM and JavaScript with no layout or
pixels, AGPL-3.0) is an optional engine for agentweb's **light slot**, the rung between wire (HTTP) and the real
browser. It is driven over CDP by the chrome engine code. "Lightpanda MCP" is a competitor column in the WebVoyager
harness. Rules that held throughout:
- the release binary is downloaded on request and run as a separate process (never bundled or linked);
- `LIGHTPANDA_DISABLE_TELEMETRY=true` is forced on every launch;
- `~/.local/share/agentweb` and every agent config were not touched;
- nothing was pushed to GitHub.

**Default unchanged:** `DEFAULT_LIGHT = 'ghost'` (src/runtime.ts). Users get Lightpanda only with
`AGENTWEB_LIGHT=lightpanda|auto` or `engine('lightpanda')`, after `agentweb lightpanda install`.

### Gate at wrap-up
Run on giedi-prime at 16:10 against `push/lightpanda` at 0a378b4 (no linter is configured):
- `tsc --noEmit --singleThreaded`: clean.
- Tests: the 24 test files this push touched plus test/checks.test.ts and test/chrome.netcontrol.test.ts. Result: 369
  tests, 358 pass, 9 todo (the known open bugs below), 2 fail.
- Both failures were in test/lightpanda.runtime.test.ts. Its helper looked up "Add to cart (<product>" and 667d3c0
  (pageview) now drops a hint that only repeats the control's own row (about 20% fewer tokens on feeds). This is a
  display change, so the test was fixed to take the "[Add to cart]N" on the product's line instead (wrap-up commit).
  Rerun of that file: 31 pass, 2 todo, 0 fail. The full gate is therefore green except for the 9 known todos.

How to rerun it (from the worktree; heavy work goes to another machine):
```sh
AW_HOST=giedi-prime ~/keep/agentweb-2026-12-10/remote-check.sh 'npx tsc --noEmit --singleThreaded'
AW_HOST=giedi-prime ~/keep/agentweb-2026-12-10/remote-check.sh 'AGENTWEB_LIGHTPANDA=$HOME/.cache/agentweb-lightpanda/1.0.7/lightpanda-x86_64-linux node --test --test-concurrency=2 test/lightpanda.*.test.ts test/runtime.lightslot.test.ts test/chrome.unixws.test.ts test/chrome.act.test.ts test/checks.test.ts test/chrome.netcontrol.test.ts test/testrunner.lightpanda.test.ts test/setup.test.ts test/sweep.*.test.ts test/convert.test.ts test/farm.tasks.test.ts'
```
`remote-check.sh` rsyncs the worktree to `~/fast-work/agentweb-check-<branch>` on the host, runs `npm ci` only when the
lockfile changed, runs the command under one of two lock slots and prints the tail. The project has no linter
configured, so there is no lint step. Then run `npm test` once as the full gate on a quiet machine (never on
sietchtabr while other pushes run). Lightpanda 1.0.7 is cached at `~/.cache/agentweb-lightpanda/1.0.7/` on
sietchtabr, nar-shaddaa, giedi-prime and minastirith.

### What landed, and how to test each part

**1. Binary, install, CLI** (79dc11f, 4bc07a7, 12edd94, 762bd5a, ca44398, 092ec0e)
- What: pinned 1.0.7 with a sha256 per asset. Discovery order is `AGENTWEB_LIGHTPANDA=<path>` (`0`/`off` disables),
  then the managed copy `~/.agentweb/engines/lightpanda/<ver>/`, then `PATH`. Commands:
  - `agentweb lightpanda install [--from FILE] [--sha256 H] | status | path | uninstall`;
  - `agentweb setup --with-lightpanda`;
  - `agentweb doctor` prints one line: version, where it came from, tested or not, and "(light slot)".
- Test: `node --test test/lightpanda.binary.test.ts test/lightpanda.process.test.ts test/setup.test.ts`. By hand:
  `AGENTWEB_HOME=$(mktemp -d) node src/cli.ts lightpanda install && … lightpanda status`; `node src/cli.ts doctor`
  with and without `AGENTWEB_LIGHT=lightpanda AGENTWEB_LIGHTPANDA=<bin>`.
- Risks:
  - `--sha256` lets a user trust any file (it is printed, never silent).
  - A proxy password would be visible in `ps`, because Lightpanda takes the proxy only as a flag. The engine refuses
    credentialed or SOCKS proxies.
  - A SIGKILLed parent leaves the Lightpanda child running (an exit hook covers normal exits).

**2. Engine** (1c4c31c, 32e919f, be75d27, 22463f6, b9ea7f2)
- What:
  - The chrome engine gained `tier` and `caps` (`EngineCaps` in src/types.ts: pixels, layout, coords, emulate and pdf
    are false on Lightpanda; upload, download and intercept are true).
  - Transport is a WebSocket over a 0700 unix socket (src/engines/chrome/unixws.ts).
  - There is one `lightpanda serve` per variant (normal; strict = `--block-private-networks`), always with
    `--load-resources stylesheet,iframe`, metadata CIDRs blocked, `--disable-metrics`, and
    `--cdp-max-connections max(64, 2·contexts+8)`. Each session gets one CDP connection, because Lightpanda allows one
    browser context per connection.
  - The guard runs as usual via Fetch interception.
  - Wave 2 (22463f6) brought these in line with Chrome: dialogs (a shim answers before the dialog opens), downloads
    (saved like Chrome saves them), 204 and refused navigations (the current page is kept), same-origin iframes,
    `window.open` (followed in the same page), and console errors in `problems()`.
  - b9ea7f2: `js()` awaits a promise the script ends with, in chrome and lightpanda.
- Test: `node --test test/lightpanda.engine.test.ts test/lightpanda.behaviour.test.ts test/chrome.unixws.test.ts
  test/chrome.act.test.ts test/checks.test.ts test/chrome.netcontrol.test.ts`. They need the binary and Chromium.
  `lightpanda.behaviour` runs every scenario on both engines and compares them.
- Risks:
  - WebSocket upgrades are not paused by Fetch, so the guard doesn't see them.
  - Redirect hops lack `redirectedRequestId`.
  - `getComputedStyle` and geometry are made up, so anything that reads layout must go to chrome.
  - The UA override is dropped for any UA containing "Mozilla" on 1.0.7, so sites see Lightpanda's own UA (open item 4).
  - The `checks.test.ts` "404 before boom one" ordering failed once and passed on rerun (timing).

**3. Runtime light slot** (9b6b252, cb7f556, 8d496f3, 9aeb1db, 5d0b788, d31e1d9)
- What:
  - `light` / `AGENTWEB_LIGHT=ghost|lightpanda|auto` gives one light rung, never two in a row. The ladder is
    `wire → (ghost|lightpanda) → browser`.
  - `needCap` moves shot/coords/pdf/emulate to chrome before dispatch, and typed values are put back.
  - js()/peek() stay in Lightpanda unless the code matches `LAYOUT_JS`.
  - Misfits are tracked per engine. `AGENTWEB_LIGHTPANDA_TRY_MS` (5 s) is how long Lightpanda gets.
  - Identity rule: sessions with a profile, typed secrets, emulation or `engine('mine')` never use Lightpanda
    automatically.
  - The test runner gets a `# engine: lightpanda` tier, and layout steps are refused there.
- Test: `node --test test/runtime.lightslot.test.ts test/lightpanda.runtime.test.ts test/testrunner.lightpanda.test.ts`.
  The runtime file takes about 40 s and has 31 pass and 2 todo at merge. By hand:
  `AGENTWEB_LIGHT=lightpanda AGENTWEB_LIGHTPANDA=<bin> node src/cli.ts run "open('https://news.ycombinator.com'); click('new')"`
  shows the `[lightpanda]` header; add `shot()` and it moves to `[chrome]`.
- Risks: the open runtime bugs below (items 2–3); a `js()` that reads layout through a name not in `LAYOUT_JS` gets
  invented numbers.

**4. Hidden text on Lightpanda** (1b5454b, then 4247a1f and 3a1e74c; the tests are e72c8b7 and 3a6c952)
- What: `styleRules` in src/inpage/extract.ts. It is used only on Lightpanda; chrome/page.ts passes it only when
  `opts.lightpanda` is set. It now resolves the cascade (specificity, order, `!important`, layers, `@media`,
  `@supports`, nesting, shadow roots). It also hides what layout would hide: off-screen offsets, negative text-indent,
  and zero-size clipped boxes and frames. The old first-match logic also hid visible text
  (`.fade{opacity:0}.fade.in{opacity:1}`).
- These came from Fable reviewer 4, which resumed on its own after the usage limit reset and landed them after the
  wrap-up. Their commits carry a Fable co-author line.
- Lead's check on giedi-prime: tsc clean. Across the extract, sweep.extract, lightpanda hidden/parity/runtime/
  behaviour/engine, review.extract-cleanup, chrome.act, checks, farm.tasks and sweep.pageview files: 361 tests,
  336 pass, 0 fail, 25 todo.
- Test: `node --test test/lightpanda.hidden.test.ts test/lightpanda.parity.test.ts test/review.extract-cleanup.test.ts`.
- Cost: on Lightpanda, 5,000 elements with 21,000 rules went from 56 to 245 ms per extraction. A budget of a million
  selector tests fails open (text shown).
- Lightpanda gaps left, as todo tests: `@import`, `var()`, `:host`, html-level rules, margin/transform/inset offsets,
  blockified flex children, and an invalid value written after a valid one.
- **Older bugs on every engine** (they predate the push; todo tests in test/review.extract-cleanup.test.ts; one patch
  each in `~/keep/agentweb-2026-12-10/review-extract/`, not applied because they change what Chrome reads):
  1. Chrome reads text in a `width=0 height=0` iframe, or a `height:0;overflow:hidden` box that has a border
     (extract.ts:719 compares the border box).
  2. Chrome drops a whole page when `body{overflow:hidden}` wraps a `position:fixed` root (line 720).
  3. Every engine loses content that descendants set back from `visibility:hidden` or `font-size:0` (lines 693/695;
     e.g. `.row{font-size:0} .cell{font-size:16px}` loses every cell).
  4. A `height:0;overflow:auto` box leaks its text (line 115). Apply this patch only after patch 2.
  With all four applied in a private copy, 33 test files gave 535 pass and 0 fail. Apply them one at a time and run
  the full gate.
- The same reviewer checked the cleanup commits: no behaviour change; the 78 dropped exports have no users; the public
  names of src/index.ts and src/types.ts are unchanged; `node scripts/build.mjs` builds. It found the Lightpanda MCP
  report fair; its one wrong number, agentweb's total wall time (157 s for 158 s), is fixed.

**5. Benchmarks and research**
| What | Where | Result | How to recheck |
|:--|:--|:--|:--|
| WebVoyager sample, Lightpanda MCP vs agentweb (6 tasks, Haiku, blind judge; b0cde45, 9becfc9) | bench/reports/webvoyager-lightpanda-2026-12-10 | passed 3/6 vs 4/6 (noise); median input tokens 225,625 vs 36,883; calls 10 vs 4.5; wall 28 vs 23 s | `node bench/public/run.ts --tools lightpanda-mcp,agentweb --limit 6` |
| Light-slot ablation: agentweb (ghost) / agentweb-lightpanda / lightpanda-mcp (1dfe133, c14d3d6) | bench/reports/webvoyager-lightpanda-ablation-2026-12-10 | passed 5/6, 4/6, 4/6; median input 42k, 58k, 125k; total 256k, 499k, 1.67M. The lightpanda arm lost Amazon to a `bm-verify` wall (251k tokens) | `node bench/public/run.ts --tools agentweb,agentweb-lightpanda,lightpanda-mcp --limit 6` |
| Placement on the farm and live pages (66df7de, 6261b69) | docs/research/LIGHTPANDA.md, bench/lightpanda/results | farm 22/22 on all three engines; engine CPU 210 / 40 / 440 ms and RSS 866 / 46 / 283 MB (chrome / lightpanda / ghost); live good pages 13 / 9 / 8 of 13 (Lightpanda lost 4 to bot walls) | `node bench/lightpanda/placement.ts` on a quiet machine |
| Fleet, light share 0.3 (f5229f4, 8f20c27, e777ec9, 81cbda9) | bench/fleet/reports/2026-12-10-giedi | N=200: ghost completed 0 sessions (hit the 8 GB cap); lightpanda completed 200 in 631 MB, 33 sessions/s, 1.4 cores. One serve held 400 CDP sessions at 2.5 MB each | `node bench/fleet/run.ts --light lightpanda …` (see bench/fleet/README.md) |
| Tool definition cost (tool-cost.ts) | bench/baselines | Lightpanda MCP: 40 tools, about 17.6k extra input tokens per turn; agentweb: one tool, about 1.5k | `node bench/baselines/tool-cost.ts` |
| CDP coverage, verb table, upstream drafts (65896fb) | bench/lightpanda/results, docs/research/LIGHTPANDA-UPSTREAM.md | 6 drafts worth filing (JPEG screenshots, setBlockedURLs MissingField, proxy only as argv, getVersion claims Chrome 124 on Mac, getLayoutMetrics, emulation no-ops); 9 already upstream. Drafts only, not filed: the owner decides | read the doc |
All live numbers are n=6 with one run each, on shared machines under load. Read pass counts as noise and trust only the
token and resource ratios.

**6. Docs:** ARCHITECTURE (light slot, EngineCaps, needCap, identity rule), GUIDE ("Lightpanda engine (optional)",
`--from`), NOTICE (AGPL), the README bullet and numbers line, research/DIFFERENTIATION (why an engine tier and not their
MCP), research/LIGHTPANDA.md, bench/RESULTS.md. To check: they still describe the default as ghost. The fleet and
ablation numbers are in this file, but not yet in LIGHTPANDA.md and ARCHITECTURE (a docs refresh was cut off).

**7. Area sweep fixes** (workflow wf_694eeb70-b5a; each commit has a test in test/sweep.<area>.test.ts)
| Area | Commits | Skeptic review |
|:--|:--|:--|
| wire | 5712ce7, 6fc8f97, 31941dd, 0527b98, 3f667ab | did not run (usage limit) |
| ghost | c280f05, 1c2d16c, 7619995; a script-navigation fix landed inside 5c8428b (shared index) | did not run |
| playwright (firefox/webkit) | 6ca20fc, 1223f0e, 7fb7cc6, 7cd514f, 1f27694, b5bc6d3 | did not run |
| extract, sitemap | 6a67233, 2eeaef6, d508da9, 5c8428b, 53e905b, 2662944 | ran: no regressions reported |
| readers | d8d83e1, 7185740, 15931ad, bd20aed, e193b16, 4e79520, aaa8f99, 0a378b4 | ran: no regressions reported |
| pageview | 667d3c0, 7a3f476, 39781b6, aaf665a | its fixer died mid-run; the committed slices are untested by a skeptic |
| search | 757e7bb, 747ef22, e2dd4c4, 47654aa, f3e5910 | its fixer died mid-run; same |
Test: `node --test test/sweep.*.test.ts`. The playwright tests use a scripted fake; also run
`test/xbrowser*.test.ts` with real browsers. Sweep notes worth a ticket:
- 7619995 serializes module linking across graphs, so parallel `import()` of independent graphs may be slower
  (not measured).
- Wire sends the redirecting URL as Referer to the next hop (src/net/http.ts:379), which can leak query tokens.
- `test/net.http.test.ts:243` ("non-HTML over the limit") failed twice when the net suite ran together; it may be
  load-flaky.
- Playwright `createSlot` can go over `maxContexts` when sessions start at the same moment (engine.ts:215).
- The ghost sweep found nothing to trim for tokens. Its best candidate: a poller that throws repeats
  "script error: X" in every step's notes (child.ts ~585).

**8. `--from-playwright`** (0cb8b77, 69cb3f5, 706ea18, a86c000, ad40b19). Finished after the wrap-up, once the
usage limit reset.
- What the converter now handles:
  - relative imports;
  - `test.extend` fixtures, which become `# setup: import file#fn`;
  - error watchers, which become `expect(console=0, requests=0, all=1)`;
  - Mailpit helpers, which become `mail(...)` with `${mail.code}`;
  - helpers written out when all of them convert;
  - an uncomputable const, which becomes `${name}` with one TODO.
- journeys.spec: TODOs went 31 → 16; the converted file has 83 steps, and the hand-filled lines are marked
  `# filled by hand`.
- On giedi-prime, converted vs hand-written `journeys.aw`:
  - clean run: 9/9 for both;
  - benign variants: 0/5 false alarms for both;
  - planted bugs caught with the cause named: 24/24 for both. The converted suite flags `tap-small` only at 390 px,
    as Playwright does.
- The converted file is about twice as long. Details are in bench/vs-playwright/README.md.
- Still not convertible: cookie helpers (`context.addCookies`: agentweb has no set-cookie step), composite checks
  (`page.evaluate`, AxeBuilder), `Date.now()`/`Math.random()` values, and anything only in playwright.config.ts.
- Test: `node --test test/convert.test.ts` (16/16). Rerun the comparison as in bench/vs-playwright/README.md.

**9. Cleanup** (about 40 small commits; behaviour unchanged, each reviewed by the lead)
- What: happy-dom removed; unused exports, params and helpers dropped; `squash` from tree.ts reused; test/farm.tasks
  silently skipped its chromium test on a hard-coded chromium-1248 path, fixed in 05f21ba.
- Test: the full gate, plus `node scripts/build.mjs` (the build externals changed).

### Where the light-slot decision stands
Flip `DEFAULT_LIGHT` to `'auto'` (lightpanda when installed, else ghost) only when all three hold:
1. **Engine gaps (dialogs, downloads, iframes, popups):** done, 22463f6.
2. **Bot walls:** a wall or verification page served to Lightpanda is a misfit that goes to chrome and marks the origin.
   Not done (open item 3). The ablation shows why: Amazon `bm-verify`.
3. **No loss in the agentweb ablation:** not met yet (5/6 → 4/6, median input tokens 42k → 58k at n=6). Re-run after 2,
   with more tasks (24+) and 2 repeats.
For the flip: the fleet (memory per session, 8 GB vs 631 MB at N=200), farm parity, and CPU. Against it: live bot walls
and the UA. The 1.0.8-rc1 release reportedly applies the UA override and emits `Log.entryAdded`; evaluating it was
started and cut off (see Unmerged work).

### Open bugs found by this push
1. ~~Hidden text leaks on Lightpanda~~: fixed in 4247a1f (see part 4), which also lists the older engine-wide visibility bugs and their patches.
2. **A pin sticks:** `engine('lightpanda'); open(a); engine('auto'); open(b)` still uses lightpanda, because the pin is
   saved in `rec.tiers`. `engine('ghost')` probably does the same. In src/runtime.ts.
3. **No escalation on walls.** A wall on the light slot doesn't escalate. Also `/hard/shadow` opened automatically
   stays on wire with no prices; wire should mark it a misfit.
4. **UA:** Lightpanda 1.0.7 sends its own UA. A workaround was planned and not started: set the agentweb UA on
   `Fetch.continueRequest` headers and match `navigator.*` with an init script.
5. **Frames:** same-origin frame text was read only some of the time before 22463f6 added `--load-resources iframe`.
   Recheck with test/lightpanda.behaviour.test.ts.

### Unmerged work (do not merge as is; all unverified)
| Branch or place | What | State |
|:--|:--|:--|
| `wip/lightpanda-local-unverified` (ccf0e43, local) | (a) guard: actions.ts/policy.ts changes + test/sweep.guard.test.ts; (b) server: mcp.ts + test/sweep.server.test.ts; (c) compile.ts and a ghost modules.ts tweak, with sweep.ghost/pageview test additions — all from sweep fixers that died mid-run; (d) test/review.chrome-engine.test.ts (481 lines) and test/review.unixws.test.ts (293 lines) from the cut-off Fable reviewers; (e) the scratch probes .review-extract-probe.ts and .sweep-search-cjk.ts | Auto-committed when the usage limit hit; never typechecked. Review each part: (d) is likely the most useful (adversarial tests, run them and keep the green ones). Drop (e). |
| `wip/nar-shaddaa-lightpanda` (37c788e; nar-shaddaa:~/fast-work/agentweb-push-lightpanda) | old bench checkout; its only new content is bench/lightpanda/results/placement-smoke.{json,md} | nothing needed |
| minastirith:~/agentweb-lp (untracked) | bench/lightpanda/results/cdp-coverage-lightpanda.{json,md}: the start of the 1.0.8-rc1 evaluation | partial; rc1 may be downloaded under ~/.cache/agentweb-lightpanda/1.0.8-rc1 there. Also registered as T3 project "agentweb-lp (minastirith)" |
| minastirith:~/fast-work/agentweb-farm-lp/bench/out/farm-lp-smoke | smoke run of the farm task benchmark (agentweb, agentweb-lightpanda, lightpanda-mcp; one task) | no report; the full `--tasks core` run never started |
| giedi-prime:~/fast-work/agentweb-fleet, agentweb-bench-lp | clones used for the fleet and ablation | everything is merged (files identical) |
Side refs fetched for reference: `side/minastirith-farm-lp`, `side/minastirith-agentweb-lp`, `side/giedi-bench-lp`,
`side/giedi-fleet`. None of them has commits that aren't in `push/lightpanda`.

### Next session, in order
1. Run the gate above, then `npm test` once on a quiet remote machine.
2. Fix open bugs 2–3 (each a small commit with the todo test turned green), then apply the four review-extract patches one at a time.
3. Do the UA workaround (open item 4) or evaluate 1.0.8-rc1 and bump the pin if it passes the lightpanda test files.
4. Re-run the ablation (24 tasks × 2 repeats) and the farm task benchmark (`node bench/run.ts --tools
   agentweb,agentweb-lightpanda,lightpanda-mcp --tasks core`). Flip `DEFAULT_LIGHT` only if the rule above is met.
5. Go through `wip/lightpanda-local-unverified` part by part.
6. Refresh LIGHTPANDA.md and ARCHITECTURE with the fleet and ablation numbers.
7. Owner decisions: file the upstream drafts or not; the missing LICENSE file (package.json says MIT and lists
   LICENSE); bench/baselines/tools.ts and five mcp-configs still hard-code chromium-1248, which is gone on sietchtabr
   but present on the remote machines.

### Advisor recommendations (Fable, round 1; kept)
- **Architecture:**
  - Reuse the chrome engine with a capability profile, and route steps needing a missing capability to chrome
    *before* dispatch, with an engine `unsupported` throw as a backstop.
  - Keep one light slot, and the default stays ghost until measured.
  - Use a unix socket, never a TCP CDP port, which any local user could read cookies through.
- **Agent experience:**
  - Never download inside a `web` call: an explicit install command, an opt-in setup flag, a pinned tag plus sha256.
  - Show `[lightpanda]` in the page header and add nothing to the tool description.
  - Escalate silently, and keep sign-in sessions off Lightpanda.
  - In benchmarks, run their MCP as shipped, interleaved, and claim no success wins at small n.
- **Risk and testing:**
  - Always `--load-resources stylesheet`; never `--cookie-jar`.
  - One connection per session (one context per connection; cookies are isolated between connections).
  - Hidden text is the main silent-wrong risk.
  - Decision rule: put Lightpanda between ghost and chrome only if it wins at least 15% of ghost's failures at no more
    than half of chrome's wall time and RSS, with zero silent wrong answers on the hidden-text and truth fixtures. It
    replaces ghost only if it also matches ghost on ghost's pages.

### Platform engineer findings (rounds 1–2) and machine lessons
- sietchtabr restarted at about 15:15 from overload: six pushes ran full tsc, eslint and vitest at once, at load 150 on
  8 cores. After that:
  - every agentweb heavy command ran under `flock /tmp/agentweb-heavy.lock`;
  - builders ran only targeted tests;
  - timed work moved to nar-shaddaa, giedi-prime and minastirith;
  - nothing was left orphaned or killed.
- `tsc` is TypeScript 7 native. `--singleThreaded` peaks at 311 MB in about 6 s, while the default multi-threaded run
  was killed under memory pressure. Keep `--singleThreaded`.
- Fixed after its reports:
  - sleep/poll loops (`while kill -0; sleep`) were replaced by one blocking background command with a notification;
  - test files run once and their output is grepped;
  - the lead stopped polling `task_status`.
- Late lessons:
  - Claude accounts on the remote machines have their own limits. minastirith hit its weekly limit and nar-shaddaa a
    usage limit, killing every delegate there. Then the sietchtabr account's 5-hour limit ended the push.
  - delegate_task on a linked machine cannot use worktree isolation: all agents share that project's checkout.
  - A shared git index across agents once swept one agent's staged fix into another agent's commit (5c8428b). Commit
    with `git commit -- <paths>` or a temporary `GIT_INDEX_FILE`.
- At wrap-up no Lightpanda, Chrome or benchmark process from this push was running on sietchtabr, nar-shaddaa,
  minastirith or giedi-prime. Checked by cwd and command line.

## 2026-12-05: the testing plan below was run (branch `t3/finish-fable-advisors`, not pushed)

Every step of the Dec 3 plan ran on sietchtabr. Timed blocks waited for load1 < 1.5. Untimed correctness checks ran on
minastirith, giedi-prime and nar-shaddaa (a copy in `~/aw-check`). The full numbers are in
bench/vs-playwright/RESULTS.md.

- **Official table** (5 runs, defaults): agentweb **4.6 s vs Playwright 6.0 s wall**, CPU 3.9 vs 11.7 s, memory 738 vs
  1790 MB. Both caught **24/24** bugs with 0/5 false alarms. The cause was named 23/24 (24/24 after 33c4f6a) vs
  22/24. Failure output was 1369 vs 2960 chars, and the tests are 64 vs 214 lines. On Nov 13 agentweb lost wall time
  (8.4 vs 6.6 s) and missed tap-small.
- **Old vs new on the unchanged old suite:** 7.28 → 4.72 s (8/8 rounds). The suite edits save 0.14 s more.
- **Per switch:** event waits +1.79 s and pinning +0.47 s are real (10/10 rounds each). Pinning also halves CPU.
  Prewarm (+0.03 s) and lookahead (+0.01 s; +0.17 s with spawned setups) are not, so **both are now opt-in**
  (25dc613). `--order longest` is slightly worse (+0.08 s) and stays opt-in. `--lazy` gains 0.31 s (10/10). It passes
  24/24 (all with the cause named) with 0/5 false alarms, 4.4 s wall on the full run, jitter is clean 5 out of 5 times, and `AGENTWEB_TEST_LAZY=1 npm test` is green. It
  **stays opt-in until Clockwork confirms it** (plan rule).
- **Tests:**
  - `npm test`: 1441 pass and 5 failures. All 5 were stale expectations of the Dec 3 changes; two of those tests could
    never fail (the `/b` page has "Alpha" in its menu). Fixed in 138f79b; minastirith is green after the default flips.
  - The two old test/checks.test.ts failures (`record()` GIF, console errors) did not reproduce.
- **Fleet** (minastirith, wire only, 3 runs):
  - 1 worker: 0 failures up to 1000 sessions, and memory per session falls from 4 MB to 0.6–0.7 MB. Throughput tops
    out at about 63 sessions/s, and p99 grows to 9–11 s at N=1000 (one process saturates).
  - `--workers 4|8`: about 120 sessions/s and p99 3–4.6 s at N=1000, 0 failures.
  - Mixed (10% ghost, 2% chrome) to N=200: 0 failures, 19–29 MB per session, p99 about 10 s at N=200.
  - The harness used to fail **every multi-worker step after open()** ("no page is open"). Its `memory:` store is per
    process, while sessions live in the store between steps. Fixed in 9d7a865: a shared sqlite store, fewer sessions
    per tenant (the 32-run cap is split across workers), and `serve` now warns about `--workers` with an in-memory
    store.
- **CI kit end to end** (giedi-prime):
  - Shards 1/2 and 2/2 cover 5 + 4 = 9 tests, and the JUnit files have 9 testcases.
  - `--server` leaves nothing running.
  - `--last-failed` reruns only the failed test.
- **New fix:** evidence falls back to errors earlier in the test (33c4f6a). This was the only cause not named.

**Waiting on the owner:**
- Push or merge.
- Ask Clockwork to try `--lazy` and send their numbers; lazy becomes the default only then.
- Optional work:
  - A sqlite-vs-redis fleet run.
  - Why multi-worker throughput plateaus at about 120 sessions/s: the generator or sqlite.
  - Converting the Playwright spec with `--from-playwright` and filling its TODOs.

## Ultra session 2026-12-03 (branch `t3/ultra-dec3`, not pushed): TESTING PLAN (run on 2026-12-05, see above)

Everything below was written while the machine was overloaded (load 50–100 on 8 cores), under the owner's order
"develop now, test in the next session". **Only `npx tsc --noEmit` and a few parser/unit tests ran. No browser test,
fixture run, build or scoreboard ran against these commits.** The next session's job is mostly to run this plan.

### Step 0: before anything
- `npm run build` (dist/ is stale), `npx tsc --noEmit`, then `npm test` (full suite, ~two workers; run in the
  background). Compare failures against `91509aa` (a frozen build of it is in `.bench-before/dist/`, untracked) to
  separate new breakage from old flakes. Agents reported `record()` GIF and a console-errors test failing in
  test/checks.test.ts on the *old* base too: confirm.
- `cd bench/vs-playwright && npm install` (node_modules was missing; without axe-core the design sweep fails with
  "axe-core is not installed here").

### Scoreboard plan (Fable benchmark advisor, second round; run.mjs already has the flags it needs)

Gate: load1 < 1.5 before every timed block (`cat /proc/loadavg`); redo a round if load1 > 3 or a run takes > 1.4× its
arm's median; never time while `npm test` runs. `run.mjs` now takes `--label NAME`, `--no-table` (no RESULTS.md
write) and env `AW_SUITE=<folder>`, and records the arm (CLI, suite, `AGENTWEB_*` env) and load averages in the raw JSON.

1. **Setup (5 min):** `npm run build && npx tsc --noEmit`; `(cd bench/vs-playwright && npm install)`.
2. **Tests (25 min, background):** `npm test`; rerun failing files once; check the two old failures in test/checks.test.ts.
3. **Smoke (5 min):** `node dist/agentweb.mjs test --check bench/vs-playwright/agentweb`;
   `node run.mjs --runs 1 --mutants tap-small --benign jitter --no-table` (9/9, caught and named, no false alarm);
   one `AGENTWEB_TEST_TRACE=1` run: a `prewarm` line, every first `open` < 1 s.
4. **Old suite:** committed as `bench/vs-playwright/agentweb-91509aa/journeys.aw`. Check one run resolves `app/…` paths.
5. **Ablation (25 min):** new build + new suite, 11 arms × 10 rounds, arm order shuffled per round
   (`--only aw --runs 1 --mutants none --benign none --no-table --label r$r-$arm`):
   `def`; leave-one-out `-P` (`AGENTWEB_TEST_PREWARM=0`), `-L` (`AGENTWEB_TEST_LOOKAHEAD=0`), `-E`
   (`AGENTWEB_TEST_EVENTWAIT=0`), `-S` (`AGENTWEB_TEST_PIN=off`); `off` (all four off); add-one-in `+P`, `+L`, `+E`; opt-ins on `def`: `lazy`
   (`AGENTWEB_TEST_LAZY=1`), `order` (`AGENTWEB_TEST_ORDER=longest`, after one fill run), `lazy+order`.
   Leave-one-out is primary (paired `def − arm` per round); add-one-in shows overlap.
   `jq -r '[.label,.clean.aw[0].wall,.clean.aw[0].cpu,.clean.aw[0].peakMB,.clean.aw[0].ok]|@tsv' results/raw/*-r*.json`
6. **Old vs new (8 min), 8 shuffled rounds:** A0 `AGENTWEB_CLI=$PWD/../../.bench-before/dist/agentweb.mjs
   AW_SUITE=agentweb-91509aa`; A2 new build `AW_SUITE=agentweb-91509aa`; A3 new build new suite; `--only pw`.
   A0→A2 = product gain on an unchanged suite; A2→A3 = suite edits. The old build never runs the new suite.
7. **Official table (25 min):** `rm -f node_modules/.cache/agentweb/durations.json; cat /proc/loadavg; node run.mjs;
   cat /proc/loadavg`. Pure defaults: no `--lazy`, no `--order`.
8. **Lazy check (12 min, only if lazy won step 5):** `AGENTWEB_TEST_LAZY=1 node run.mjs --only aw --runs 3 --no-table
   --label lazy-full`, then `--benign jitter` ×5.
9. **Write RESULTS.md.**

**Decision rules (fixed in advance):** an effect is real if it has the same sign in ≥ 9 of 10 rounds and a median
paired difference ≥ 0.2 s. A switch stays default-on with a real leave-one-out cost, 9/9 in every round, and peak memory
and CPU within +10%. No real effect → opt-in or dropped (prewarm goes opt-in if > 10% memory for < 3% wall). Lazy
becomes default only with ≥ 5% wall, 24/24, 0/5 false alarms, jitter clean ×5, `AGENTWEB_TEST_LAZY=1 npm test` green
and Clockwork confirming; < 2% → delete it. Any switch tied to a lost catch or a false alarm reproducing 2 in 3 → off
until fixed. One rerun for a failure with no cause named; report both.

**Disclose in RESULTS.md:** suite edits (`target` → `target24`, added because of the tap-small miss and slightly
stricter than the harness on crowded inline links; `# after-open:` → the code-size drop; in-process `# setup: import`,
as Playwright already did); Playwright suite and config unchanged (incl. `trace: retain-on-failure`); the A0/A2/A3 split;
the per-switch table with null results and n/10 signs; defaults in force, `AGENTWEB_TEST_MEMORY=0`, 2 workers; opt-in
numbers (`--lazy`, `--order longest`, which reads a durations file from an earlier run) in a separate table, never the
headline; load before/after; the sampler under-counting spawned setups (A0/A2 CPU); failure output now includes
`rerun:` and evidence lines.

### Changes and how to test each

| Commit | Change | Test |
|:--|:--|:--|
| c3dba98 | `--grep-test` matches the written title **or** the expanded `# each:` name; no match lists up to 20 names | `node --test test/testrunner.sweep.test.ts` (new test: `--grep-test 'page [/a]'` selects one; a miss prints `available: "page [/a]", "page [/b]"`). Edge: the older grep test (`employee`, `widths`, `widths [390]`) may now match more. |
| 41e020e | One `rerun: agentweb test <file> --grep-test "<name>"` line under each failure (skipped for names > 80 chars) | Same sweep test (exactly one `rerun:` line). Check quoting with `"`/`$` in names. Adds ~100 chars per failure to the scored failure-output size: compare the scoreboard's "failure output" median before/after; drop it if it costs the win. |
| 5942a84 | Disabled control on a wire-tier (no JS) page: no `<script>` → fails at once with `[Send] is disabled and this page has no script to enable it`; with scripts → climbs to a script engine and uses the existing 5 s hydration wait in `liveOn` | Sweep test `/dis-plain` (fails at once, that message) and `/dis-script` (enabled after 700 ms, `click('Send'); expect('sent')` passes). Risk: escalation on a POST-result page throws `unsupported`. The wire `fill` path for a disabled input is unchanged. (The agent's own duplicate 250 ms wait in liveOn was dropped in favour of 7dafa57's.) |
| 1475d15 | Opt-in strict tap-target rule `audit='target24'` (alias `tap`): anything under 24×24 px fails, exempting only inline links and controls inside a ≥24 px label (same as playwright/harness.ts); not in the default set or `all`. Plain `target` now says how many controls pass only on spacing. Suite uses it. | `node --test test/checks.test.ts` (new assertions; one assertion was loosened unrun; agent saw "groups violations by rule…" fail and did not find out why: look first). Fixture: `MUTANT=tap-small node app/server.mjs <port>` + `node ../../dist/agentweb.mjs test agentweb --base … --workers 2` → design sweep fails naming the 18 px control; without MUTANT all 9 pass. Risk: 23.5 vs 24 px threshold difference from the harness. |
| 3f14e22 | `# console: clean` keeps console errors/failed requests of pages that `profile()`/`engine()` closed (stored on the session as `earlier`, read once at the switch) and checks every `as('name')` user too (lines prefixed `as('bob'):`) | `node --test --test-name-pattern=console test/testrunner.checks.test.ts`: con7 (error before profile() is caught), con8 (plain `console=0` ignores closed pages), con10/11 (other users), con12 (clean). Regexes in con10/11 may need adjusting. Not covered: pages closed by pool eviction or closeTab; `engine('mine')` path. Scoreboard: a copy of the console journey with only an end-of-test `# console: clean` must catch `console-error`. |
| aa803cf | `# after-open: <steps>` runs steps after every top-level `open()`/`reload()` (expanded at parse time; failures report the open's line); `# each:` with different names is a cross product | `node --test test/testrunner.parse.test.ts` (passes). Then the design sweep end to end; plant an overflow on `/students` and check the reported line. Edge: `open()` inside `as('x', …)` or `js()` gets no hook; hooks count as steps; `--record` includes them; NEEDS_BROWSER sees hook text (axe/audit → chrome, intended). |
| 8d00f18 | axe-core source read once per process (was: resolve + 500 KB read per expect); check bundle stringified once | `node --test --test-name-pattern="axeSource cache\|AGENTWEB_AXE names" test/checks.test.ts`. Trace the design sweep before/after (`AGENTWEB_TEST_TRACE=1`). Per-document injection of axe is unchanged. |
| 34bc82e | journeys.aw design sweep uses `# after-open:` and `target24` | Covered by the scoreboard run. |
| e95f49d, 8eb36d0 | Console problems survive pool eviction, closeTab and crashes (stashed by the engine per session, taken back by `keepGone()` before any `all=1` check; replaces 3f14e22's probe); repeats merged (`error ×N`, a noisy page drops its own oldest first); `all=1` lines say `(during line 12: click('Pay'))`. 8eb36d0: the stash only goes to this session's tabs (`sid~N`), not `as('name')` users | `node --test test/problems.test.ts` (4 pass). Browser: `test/checks.test.ts` console/`all=1` tests (expectations changed to `error ×2: boom one [/noisy]`). By hand: `# console: clean` with open('/noisy') then open('/ok') names `[/noisy] (during line N: open(…))`; closeTab() on an erroring tab; a tiny pool idle timeout. Risk: a problem logged between steps is stamped with the previous step; popups' own errors still lost. |
| e8c83ac, 6011cff, 7475c06 | Setup lookahead: with ≥2 workers the next test's own `# setup:` starts while the current test runs (same worker and file, no teardown either side, no `${worker}`/`AW_WORKER`; `AGENTWEB_TEST_LOOKAHEAD=0` off, `=1` on with one worker). In-process hooks: `# setup: import path.mjs[#export]` calls `fn(base, {file,name,vars,worker})` once-loaded (also for file-level and `--setup`) | `node --test test/testrunner.lookahead.test.ts` (13 pass after merge). Then `node --test test/testrunner.hooks.test.ts test/testrunner.test.ts test/testrunner.journeys.test.ts`. By hand: `--bail` with a failing first test, `--workers 1`, a test with `# teardown:`, a failing looked-ahead setup. Risk: a looked-ahead setup isn't counted in the test's time limit; claim order changes worker assignment; an in-process module can crash the runner. |
| f249a88, 8bdf105, 445b3d5 | Prewarm: `Engine.prewarm()`; the runner starts the browser + one blank context per worker and ghost page processes in the background before `--setup`. Same-site rule: an automatic test starts in chrome when another test of the run on that origin needs a browser or climbed to one (shared across workers). `AGENTWEB_TEST_PREWARM=0` disables both. (445b3d5: merge fix for stub runtimes) | `node --test test/testrunner.prewarm.test.ts` (3 pass). Trace pairs `AGENTWEB_TEST_PREWARM=0` vs `1` with `AGENTWEB_TEST_TRACE=1 AGENTWEB_TEST_MEMORY=0`: each test's first `open` should drop from 4–7 s (the wire→ghost→chrome climb) to < 1 s; check the `prewarm` trace line and engine counts. Risks: engine label changes (ghost → chrome); a ghost-only-passing test may fail in chrome; spare contexts idle in memory if browser tests run late; Ctrl-C can leave the early browser; spare-context code paths never ran in a real browser. |
| 8e6e045 | Scoreboard suite: `# setup: import app/world.mjs#makeWorld` (the Playwright suite already imports makeWorld in-process; like for like) | Scoreboard. Disclose in RESULTS.md. |
| c821faf | CI kit: `--reporter junit[=FILE]\|github`, `--shard i/n` (file-setup files stay whole), `--last-failed` (store beside engines.json), `--server CMD --wait-url URL` (own process group, reuse if already up unless `--no-reuse-server`) | `node --test test/testrunner.ci.test.ts` (17 pass). Then `test/testrunner.hooks.test.ts test/testrunner.test.ts` for the cli.ts hook-ins. E2E on the fixture: `--server 'node app/server.mjs PORT' --wait-url … --reporter junit=/tmp/j.xml,github --shard 1/2` and `2/2` cover all tests; `--last-failed` after a planted failure; Ctrl-C leaves no server. |
| 2661aed, d6b9970 | Fixes from two Fable reviews: `--grep-test` miss exits 1 and an exact name wins over substrings; rerun line is `rerun: --grep-test "<name>"` and only with several tests; after-open failures show `step: after-open: …`; a test's own `# each:` merges with the file's by name (same name replaces, new name crosses); console prefix `first user:` / `as('bob'):` once per user, lines indented; `tap` alias dropped; spacing note only when `target` passes; disabled-control escalation rethrows the plain `[X] is disabled` and drops the ghost tier hint if it stayed disabled; no 5 s wait in liveOn without scripts; other users' closed-page console read from memory (no re-open); closed-page problems capped at 40 outside tests (300 in tests); `# each:` values reach `# viewport:`/`# engine:`; empty `# each: x in` is a parse error | `node --test test/testrunner.parse.test.ts` (passes). Browser: `test/testrunner.sweep.test.ts` (exit 1 on miss; one `rerun:`; add cases for exact-name preference and no `rerun:` on a single-test run), `test/testrunner.checks.test.ts` con10/con11 (regexes guessed for the new layout; add a test for a user with no live chrome page), `test/checks.test.ts` (`parseRules('target24')`). Untested: a permanently disabled button on a page with a script fails with the plain message and later opens of that origin don't start in ghost; POST-result page message. |
| 9ef006a | `target24` = the Playwright harness's strict rule (anything under 24 px except inline `<a>`, or inside a ≥24 px label) **plus** whatever `target` flags (a crowded inline link not in a sentence). d6b9970 had made it flag every standalone inline link (ordinary nav links), which would false-alarm on most pages and was stricter than the harness | Browser: a page with plain nav links passes `audit='target24'`; a crowded footer "Privacy Terms" pair fails both rules; the fixture's `tap-small` 18 px button fails; clean fixture 0 false alarms. Fairness: the harness exempts all inline links, crowded or not, so agentweb is slightly stricter there (could only cost agentweb false alarms, not gain catches, on this fixture: check no planted bug is a crowded inline link). |
| 000fabc | `bench/fleet/`: real-runtime fleet harness (`agentweb serve` under N concurrent sessions on the farm; tree RSS/PSS per session, step p50/p95/p99 per tier, origin requests vs fetches, failures, memory cap, `--compare playwright-mcp`) | Only smoked at N=2 wire (≈10 MB/session, 0 failures). Machine quiet, ≥20 GB free: `node bench/fleet/run.ts --ramp 2 --steps 4 --ghost 0 --chrome 0 --think-ms 0`, then `--ramp 10,50,200,1000 --ghost 0 --chrome 0 --mem-cap-gb 12`, then mixed `--ghost 0.1 --chrome 0.02`, then `--compare playwright-mcp` after `(cd bench/baselines && npm install)`. Evidence = flat or falling RSS/session N=200→1000, no p99 blow-up, 0 failures over 3 runs. See bench/fleet/README.md. |
| dd6d731 | Static check before any engine starts: unknown verbs and expect()/exec/request/as/mail option keys with did-you-mean (one key list in `src/checks/keys.ts`, drift-tested), `${vars}` nothing can set (silenced when any setup exists), malformed/misplaced `#` headers; exits 2 listing all; `agentweb test --check` lints only | `node --test test/lint.test.ts test/testrunner.parse.test.ts test/core.dsl.test.ts` (pass). Then `agentweb test --check bench/vs-playwright/agentweb` → `1 file ok`; `expect(rol='heading')` fails instantly with a suggestion; the scoreboard suite is not blocked. Risk: a false positive blocks a whole run — every repo .aw file is linted in a unit test, but users' files may use forms we don't know. |
| 1e20013 | Narrower request interception (`src/engines/chrome/intercept.ts`): with a permissive guard and no `route()`/`auth()`, only documents and dropped resource types are paused; tracker hosts are refused by the browser (`Network.setBlockedURLs`) instead of in Node. **With a real guard every request is still paused** (the subresource SSRF check needs DNS before the request), so the production saving is only the tracker part. Behaviour change: a top-level navigation to a tracker host now fails with `ERR_BLOCKED_BY_CLIENT` in route-less sessions (fails closed) | `node --test test/chrome.intercept.test.ts` (pass). Must still pass: `test/guard.ssrf.test.ts guard.policy guard.actions guard.flow guard.secrets guard.inject guard.botauth`, and browser `test/chrome.netcontrol.test.ts`. Fixture: tracker refused; `route()` on a tracker URL still answers; `route(off=1)` restores blocking. `agentweb test` uses the real guard (src/index.ts createGuard), which even with allowPrivate refuses cloud-metadata addresses per request, so **test runs do not benefit** beyond tracker blocking; that is deliberate (not weakened). Count `Fetch.requestPaused` before/after. Unverified: whether `Fetch.authRequired` fires outside the patterns (auth forces full interception to be safe). |
| df074fd | `--order longest\|file` (`AGENTWEB_TEST_ORDER`): longest known test first from `durations.json` beside engines.json; unknown = median; files with file-level hooks stay one block; applied after `--shard`; reports stay in file order. Default `longest` with memory on, `file` with `AGENTWEB_TEST_MEMORY=0` (the scoreboard) — opting in there must be disclosed. (Merge change: a test's own `# setup:` no longer ties its file into a block, else the scoreboard suite could not be reordered at all) | `node --test test/testrunner.order.test.ts` (7 pass). A/B on bench/vs-playwright: one fill run with `--order longest`, then 8 alternating rounds `--order file` vs `--order longest` with `AGENTWEB_TEST_MEMORY=0`; compare paired wall times and per-worker finish times. Expect a shorter tail, ≤ half the longest test. Check results identical across arms. Lookahead only looks ahead within a file, so interleaved files may lose some lookahead. |
| 4ca29aa | `AGENTWEB_TEST_TRACE=1` splits each step's ms by phase (`[sync 3 act 6 settle 131(net) extract 22 … | poll:target×1]`), covers setup spawn/import, setup-ahead/setup-wait, prewarm-wait, cleanup; prints run totals per phase and per verb. `AGENTWEB_SETTLE_NET_MS` / `AGENTWEB_SETTLE_DOM_MS` override the quiet windows for experiments. docs/research/WALLTIME.md ranks every fixed wait on a step's path (code read) with status and a measurement plan | Trace a scoreboard run: per-phase totals should add up to each step's ms (`other` small). Then WALLTIME.md's plan: 5 baseline traced runs, `AGENTWEB_TEST_PREWARM=0 AGENTWEB_TEST_LOOKAHEAD=0`, 30 ms vs 300/200 ms quiet windows. Do **not** use `AGENTWEB_SETTLE=default` for comparison (it also turns off the 5 s target wait). Check overhead with tracing off (one boolean per phase). |
| a9f507e | Evidence under a failure: up to two lines of failed/4xx/5xx requests and console errors since the last acting step (`since click('Add student'): POST /api/students → 500`), read from the live chrome page's problems buffer only when a step fails; drops anything the error/excerpt already shows; `failure.evidence` in `--json` and the HTML report. Chrome pages only | `node --test test/testrunner.evidence.test.ts` (9 pass). Scoreboard: compare "cause named" and failure-output chars vs before (expect more causes named, +60–150 chars per affected failure; cut to one line if size costs the win); benign variants show no evidence lines. By hand: a button whose fetch gets a 500, then `expect('Saved')` → the line appears exactly once, no duplicate console line. Risk: an error that started before the action and repeats after it shows as new. |
| 0d112a8 | `--retries N` (failed test reruns in a fresh session, its own `# setup:` again), `--repeat N` (flake hunting, runs merged per test), `--fail-on-flaky`; `~ name … flaky (passed on attempt 2): <first error>`; summary counts flaky apart; `--json` has attempts/flaky/firstFailure/runs/failedRuns; bad values exit 2 | `node --test test/testrunner.retry.test.ts` (18 pass, includes a stub-runtime runAll). By hand: a wire server that 500s its first request: `--retries 1` → flaky, exit 0; plus `--fail-on-flaky` → exit 1; `--repeat 3` → `failed 1 of 3 runs`; with 2 workers check setup reruns on retry with lookahead on/off; `--bail --retries` stops after the last attempt. Loose ends: JUnit/GitHub reporters treat flaky as passed; failed attempts' screenshots left in `--report`; progress counter counts runs. |
| 02540a9, 90c6163, 0532e55 | Event-driven waits (chrome): text expect, target wait, disabled wait, `expect(role=/in=)`, locateTarget wake at the first DOM/navigation/input/animation-end change since the last read (in-page `__awc`, 20 ms quiet, ≤60 ms after first change), capped at the old 100–250 ms interval; back-off on churning pages; a plain text expect skips the full read while the text cannot be on the page (≤1 s, always a full read at the deadline). Ghost/wire/Firefox/WebKit keep timers. `AGENTWEB_TEST_EVENTWAIT=0` restores timers. The code read (WALLTIME.md) says the fixed timers were ~2.5–3 s of the 1.8 s gap | `node --test test/eventwait.test.ts` (22 pass). Then browser tests listed in docs/research/WALLTIME-EVENTWAIT.md (8 checks worth writing), 5-run A/B on the fixture `AGENTWEB_TEST_EVENTWAIT=0` vs `1` with the trace, and benign variants `slow`, `jitter` ×10, `animations`, `restyle`, `toast-quick` with the switch on and off: must stay 0 false alarms. Watch CPU on `animations`. Risks: cross-origin iframe changes not seen (timer fallback); in-page text hint can miss `::before` text (≤1 s cost, never a false failure). |
| cb1e310 | eventwait unit test: timing bounds loosened (failed 1 in 3 at load ~70) | — |
| 757e9c3, da73b90, 6eeffc5, 175fae0 | Lazy actions, **off by default** (`AGENTWEB_TEST_LAZY=1` or `agentweb test --lazy`): click/fill/select/check/press/hover return once dispatched (plus a navigation's commit) when the next step is an expect or an action; the next step catches up with the settle it would have had. A positive text/url/title/heading expect accepts a state only if it was false before the action; a positive locator expect that passes on its first look settles and looks again; absence/counts/page checks always settle first; field edit → next action skips the read only if nothing happened (no request, navigation, popup, download, DOM change). New `peek('code')` (read-only js, no settle) used by `expect(same=)` — this part is on for everyone. Merged on top of event-driven waits | `node --test test/lazy.test.ts` (10 pass, fake chrome engine). docs/research/LAZY-ACTIONS.md has the plan: `npm test`; traced fixture runs flag off/on; 5 A/B pairs `node run.mjs --only aw --runs 1 --mutants none --benign none` alternating the flag (win only if wall drops and CPU/memory/output don't rise); full mutants + benign each way: 0/5 false alarms and 24/24 must hold; if a verb misbehaves, drop that verb from the lazy set. Risks: a state that becomes true then is rolled back could pass (as in Playwright); React fill-after-fill still catches up (correct, not faster). Interaction with event waits (lazy leaves the read mark old, so the next wait returns at once) untested. |
| 769690d, 0663c50, f2c82f9 | Wire fill/select/check on a disabled control behave like click (`escalateDisabled`: no scripts → fail at once; scripts → escalate, undo the tier hint if it stays disabled). JUnit: flaky = passed testcase with `<flakyFailure>` (failure with `--fail-on-flaky`); GitHub: `::warning` (or `::error`). README test-runner section refreshed (no speed claims) | `node --test test/testrunner.ci.test.ts` (19 pass). Wire fixture with a disabled input: no-script → message for fill/select/check/uncheck; script-enabled → passes after escalation; never enabled → plain message and later opens still start on wire. `--retries 2 --reporter junit,github` on a flaky test. |
| 3295b9f…daa4173 (4 commits) | `agentweb test --from-playwright spec.ts [-o out.aw]`: own tokenizer/parser (no TS dependency); goto, getByRole/Label/TestId/Text/Placeholder/locator, actions, common `toBe*`/`toHave*`, `toHaveURL/Title`, `test.use`, parametrised loops → `# each:`; anything else becomes `# TODO: <source>`; prints `converted N steps, M TODO`. On the scoreboard spec: 70 steps in 9 tests, 31 TODO (fixtures, helpers, mail) | `node --test test/convert.test.ts` (11 pass). Next: convert `bench/vs-playwright/playwright/journeys.spec.ts`, `--check` it, fill the TODOs as journeys.aw does (setup, profile, mail, after-open), run against the fixture and through the mutants, diff catches with the hand-written suite. Look closely at scoped `fill(…, in='dialog:…')`, `expect(css='body', text='/re/')`, `click(…, role='radio')`. |
| 8c91d16…8d5ff48 (11 commits) | Fixes from the final two Fable reviews (correctness + interplay): `--bail` no longer crashes the report (runAll returns index-aligned results; `inFileOrder()`); `--repeat` reports every run (`expandRepeats()` copies); the chrome wrapper in src/index.ts forwards `problems()`/`takeGone()` (**before this, evidence lines and closed-page console never reached real runs**); lazy `quietSince` compares mutation counts, not clocks (one extra in-page read per lazy action); a retry drops the next test's looked-ahead setup; lazy locator expects always catch up before a pass; problems during a pending lazy action are stamped with that action; in-step polls go through `reread()`; **new `AGENTWEB_TEST_PIN=static\|dynamic\|off`** (default static, deterministic across order/workers; PREWARM now only prewarms); tracker block list only in narrowed mode, anchored to the exact host, permissive guards marked by identity (`markPermissive`/`isPermissive`, `Guard.permissive` removed); no lookahead when `--order longest` reordered tests with ≥2 workers | Unit: all 14 non-browser files pass (lazy 16, retry 20, lookahead 16, prewarm 5, intercept 8, problems 5, …). Browser: `--bail --workers 2` with an early failure; `--repeat 3` on a flaky test; a POST 500 failure shows `since click(…)`; console from a closed tab reported; `AGENTWEB_TEST_LAZY=1` fill that changes the DOM triggers catch-up; trace shows the same tests pinned with `--order file/longest` and `--workers 1/2`; INTERCEPTION.md steps 3–5 plus `https://site/r?u=https://tracker/` loads and `x.googletagmanager.com` refused. Note: with memory on, `--order longest` is the default from the second run, which turns lookahead off with ≥2 workers; the scoreboard (memory off → file order) keeps it. Measure what that costs. |

### Still unverified / open
- **Advisor defaults for testing (interplay review):** event waits ON, prewarm ON, in-process setup ON, lookahead ON
  (off with `--retries` until fixed), interception as is, pinning static ON / dynamic OFF (now `AGENTWEB_TEST_PIN`, default static), `--order longest` OFF on
  the scoreboard, lazy OFF and measured last (event waits alone may close the gap).
- Everything above that needs a browser.
- Wall time: prewarm/same-site pinning and setup lookahead/in-process setup are merged (rows above). Per-phase trace merged (4ca29aa). Event-driven waits merged
  (90c6163). Lazy actions merged, off by default (`--lazy` / `AGENTWEB_TEST_LAZY=1`).
- For the A/B, each speed switch can be turned off on its own: `AGENTWEB_TEST_PREWARM=0`, `AGENTWEB_TEST_LOOKAHEAD=0`, `AGENTWEB_TEST_EVENTWAIT=0`, `AGENTWEB_TEST_PIN=off|static|dynamic`,
  `--lazy` on/off, `--order file|longest`
  (and the suite's `# setup: import` vs `node app/world.mjs`). Measure each one's share; report each.


## Beat Playwright (from 2026-11-12, branch `t3/beat-playwright`)

Owner's goal: Clockwork moves its browser tests to agentweb only once agentweb is measurably better than
Playwright. The scoreboard is [bench/vs-playwright](../bench/vs-playwright/README.md) (`node run.mjs`; results in
its RESULTS.md): the same 9 journeys in both tools against a fixture app with 24 switchable planted bugs and 5
benign variants, measuring wall/CPU/memory, pass and flake rate, false alarms, bugs caught, whether the output
names the cause, and test code size. Clockwork's own journeys are the real-world half (their thread runs
`scripts/agentweb/compare.mjs`).

Built for it: assertions and step targets by role, accessible name, label, test id, CSS and state, with scopes
(`src/checks/locate.ts` in the page, `src/checks/expectloc.ts`), `within()`, `as('user')` for a second browser
context, `expect(download=)`, waiting step targets and short settling in test runs, read-only probes that skip
settling, ghost clock limited to 1 s ahead after actions, `upload(t, path)`, `exec(expect=)`, readable command
failures, `${base}`, `${today+N}`. Next: close the remaining wall-time gap, then move Clockwork journeys.

### Handoff (2026-11-12 ~20:00 local; next thread continues in this worktree)

**Scoreboard so far** (bench/vs-playwright/RESULTS.md, 2 workers, 5 clean runs, 24 planted bugs, 5 benign variants):
agentweb wall 8.4 s vs Playwright 6.6 s (**loss**); CPU 11.8 vs 14.0 s; peak memory 861 vs 1801 MB; flaky 0 vs 0;
false alarms 0/5 vs 0/5; bugs caught 23/24 vs 24/24 (agentweb misses the 18 px tap target, see below); failure output
1274 vs 2967 chars; test code 63 vs 212 lines.
**Clockwork's real suite** (their numbers, build c8d73f6, before this branch's speedups): 46-page sweep 84 s vs 137 s
(38% faster), CPU 118 vs 205 s, memory 1081 vs 1918 MiB, 0 flaky both, code 1456 vs 2664 chars; planted bugs 8/8
both, failure output 599 vs 2046 chars.

**Open Clockwork items:** (5) a cookie set by a Next server action missing on a later open(): not reproduced with
a fixture (bench/vs-playwright/app/server.mjs `/cookie-lab`); they retest on the preview build with --verbose.
Their journey ports (report-problem, settings-groups, sign-in) are moving to the new locator syntax.

**Next, in priority order:**
1. Wall time on the fixture (the only lost metric). Run `AGENTWEB_TEST_TRACE=1 node dist/agentweb.mjs test
   bench/vs-playwright/agentweb --base …` for per-step ms. Suspects: page extract + compile + render after every
   action, cookie/storage sync over CDP per step, browser context creation per test, a node process per `# setup:`.
   Per-phase trace and code-read ranking: docs/research/WALLTIME.md.
2. Strict tap-target rule (any control under 24 px, no WCAG spacing exception), as Clockwork's checkDesign does:
   e.g. `audit='target24'`; then the fixture's `tap-small` bug is caught.
3. Bug: `# console: clean` (expect(console=0, all=1) at the end of a test) loses earlier pages' errors after a
   mid-test `profile()`.
4. `--grep-test` matches titles before `# each:` values (documented; `--grep` matches the expanded name).
5. Rerun `node run.mjs` for a clean table after each win; ask the Clockwork thread for compare.sh numbers on the
   newest build; then move the next Clockwork journeys (forms + db checks via exec(expect=), mail(), as()).

### Takeover (2026-11-12 ~20:00 local, third thread, same worktree)

Clockwork's first journey run on preview 037b68c (sign-in, settings-groups) reported 4 bugs. Fixed here:
1. Actions wait up to 5 s for a control that is disabled until hydration (`liveOn` in src/runtime.ts re-reads the
   page every 100 ms), then fail with "still disabled after 5 s". Not covered: a disabled control on a wire-tier
   page (click at `if (act.dis)` in the click verb, fill on a plain HTML form) still fails at once.
2. `fill(label='Password', 'value')`: with a keyword locator (label=, testid=, css=, role=+name=) the one positional
   argument is the value (`keyedTarget` in src/checks/expectloc.ts). css= steps now go through the locator too.
3. `expect(url='/path?q#frag')` compares the fragment when the pattern has one; the failure message shows it.
Released as 7dafa57 (installed). Clockwork confirmed 1-3 on the real app: 4 of 5 journey ports pass (were 0 of 5); the
47.9 s slow failure was the #hash expect waiting and is gone (settings-groups passes in 13-16 s).

Second round (same day):
- `expect('/Bug Reports/', role='heading', level=1)` takes a pattern (checkExpect in src/runtime.ts).
- fill/select/check/uncheck narrow several locator matches to controls that fit the verb (`FITS` in
  src/checks/expectloc.ts): fill(label='Password') no longer trips on a "Show password" button.
- `js('…', as='name')` keeps the value as `${name}` and prints it with --verbose or AGENTWEB_TEST_TRACE=1
  (src/test/runner.ts; js() keeps its arguments as code, so as= is read the way exec()'s is).
- Regression test for all of the above and for fixes 1-2: test/testrunner.test.ts, "a form that is disabled until its
  script runs".
- Clockwork item 5 / A (cookie missing after a sign-in link) is **not agentweb**: their dev server on 3989 runs
  `next dev -H 0.0.0.0`, so the app redirects to http://0.0.0.0:3989 and the localhost cookie is not sent. Told them.
- Clockwork's first journeys comparison (preview 7dafa57, 2 workers, 2 runs; Playwright ran 7 tests vs 5 ports, so wall
  time is not like-for-like): agentweb 31.3 s 4/5 and 56.1 s 1/5; Playwright 43.0 s 6/7 and 40.0 s 5/7; CPU 36 vs 71 s;
  peak memory 1306 vs 3355 MiB; code 5036 vs 11248 chars; **flaky 3 vs 1 (loss)**. Their table:
  clockwork worktree docs/knowledge/agentweb-vs-playwright/2026-11-13-journeys.md. The 1/5 run was not reproduced: three
  back-to-back agentweb runs here gave 4/5 each in ~30 s (the failure is A). Suspect: local Supabase sign-in rate limit
  when alternating with Playwright; waiting for their captured errors.

**Open:** flaky count on Clockwork journeys (needs their error output); a disabled control on a wire-tier page still
fails at once; then the "Next, in priority order" list above, fixture wall time first (8.4 s vs 6.6 s).

Updated 2026-11-11. This iteration was developed on `t3/agent-browser-differentiation` and
integrates the owner’s logging and auto-release commits through `3de280b`. Green work lands on
`build/agentweb-v0`, the box’s live release branch. Branches are preserved in the local bare git
repository `/home/pippin/git/agentweb.git`; there is no external backup or public release yet.

## Recovered state

The November 8 progress thread started a three-way 61-task baseline and stopped before delivering
it. Its saved run contains 157 of 183 cells. The recovered report compares the 52 tasks completed
by all three tools, preserves raw rows, and labels browser startup errors and harness limitations.
See [the historical report](../bench/reports/recovered-2026-11-08/README.md).

## This hill-climb iteration

- Ordinary HTTP navigation now sends conditional requests and reports 304 revalidation while
  retaining the document body. Navigations still reach the origin individually, even when they
  overlap, so GET action links are not silently skipped by cache hits or request coalescing.
- Private, no-store and otherwise uncacheable replacement responses invalidate an old public
  cache entry, including a private 304 response.
- Multi-page record extraction recognizes new content when engines regroup rows or virtualized
  feeds replace rows without increasing DOM size. Global menu links before the collection no
  longer masquerade as its pagination; legitimate pagers above the list remain supported.
- Benchmarks support repeated trials, rotating tool order, immutable source/version manifests,
  permission-denial counts, and matched-cell summaries. The native CLI is checked directly;
  a missing execute permission cannot silently select a different binary on PATH.
- Each CLI trial namespaces explicit session names and closes all sessions it created, including
  names chosen by the model. An initial batch affected by the old launcher was invalidated.
- Answer-format graders accept explanatory prose about an excluded runner-up and an entry
  number stated outside the quoted content. They still reject a sixth recommended product,
  incorrect ordering, a neighboring entry or an incorrect verification suffix. Both corrections
  are applied equally to every tool; raw verdicts remain available.

Final combined verification: `npm test` ran 892 tests, with 878 passed, 14 skipped and zero
failed. Public-provider checks are opt-in; the normal suite uses two workers. The typecheck,
build, and packaged JavaScript/PDF smoke checks also passed. Two existing timing flakes were
fixed by testing VM interruption behavior and waiting for Chromium child exits with a deadline.
The [54-trial comparison](../bench/reports/hill-2026-11-11/README.md) preserves raw and corrected
scores: agentweb 18/18 corrected (17/18 raw), Playwright MCP 18/18, agent-browser 16/18.
Aggregate input was 633,193 / 2,506,543 / 3,348,364 tokens respectively.

## Competitive direction

[Research and ranked opportunities](research/DIFFERENTIATION.md) favor complete structured
collection, shared work across sessions, drift-aware reusable recipes, and traceable actions.
Current competitor documentation already covers many attractive individual features. The
advantage must be demonstrated in task outcomes and resource cost, not inferred from features.

## Still unproven or unfinished

The farm has been inspected and is development data. It is not a fresh held-out evaluation.
Fleet-scale capacity, end-to-end resource efficiency, durable watches and the inspector remain
unproven or unfinished. A fake-runtime server throughput result would not prove browser scale.
A real-runtime fleet harness now exists ([bench/fleet](../bench/fleet/README.md)). On 2026-12-05 it ran on the real
runtime up to N=1000 wire sessions and N=200 mixed sessions, with 0 failures (numbers at the top of this file). That is
evidence for wire-tier scale on one machine, not yet for browser-heavy fleets.
A later evaluation should include optimized CLI/batch/read paths, alternate engines, fresh task
variants and independent task authorship.

The installed dogfood build logged one successful HTTP-tier documentation lookup, zero failures
and zero fallbacks during this handoff. No recurring usage failures exist yet. The
[dogfood-to-benchmark loop](research/DOGFOOD-LOOP.md) describes how to turn them into tasks.
No independent edits were made to `src/cli.ts`; the owner’s CLI changes were merged intact.
