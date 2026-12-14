# Where `agentsurf test` loses wall time (fixture suite, read from the code)

The scoreboard (bench/vs-playwright/RESULTS.md) has agentsurf at 8.4 s against Playwright's 6.6 s (2 workers, 9
journeys, 10 tests), while it uses 16% less CPU. Less CPU but more wall time means agentsurf spends that time
**waiting**, not working. This note lists every fixed or minimum wait on the path of a test step, with file:line
(at t3/ultra-dec3 c821faf plus the trace commit), and what each should cost per step. The ranking comes from reading the code. It
has **not been measured**: the machine was overloaded, so this session ran no browser or fixture runs. The
measurement plan at the end uses the new trace to confirm or overturn it.

All ms below are estimates for an idle machine with a local app. "RTT" means one CDP round trip between Node and
Chromium, under 1 ms when idle and much more under load. The fixture's numbers come from
bench/vs-playwright/app/server.mjs: pages render a skeleton and fill it **120 ms** after the script runs
(`hydrateDelay`, line 18), and API calls take **30 ms** (`apiDelay`, line 17).

## The trace (instrumentation, kept)

`AGENTSURF_TEST_TRACE=1 agentsurf test …` now prints, for every step, where its ms went:

```
trace 412ms chrome add a student :: click('Add student')  [sync 3 act 6 settle 131(net) extract 22 webmcp 2 compile 4 render 1 store 1×2 other 9 | poll:target×1]
```

- Each phase is **self time**: a span inside another is counted only under its own name, so the phases add up to at
  most the step's time, and `other` is the remainder (runtime logic, verb code, locks, Node event-loop delay).
  `name ms×N` means the phase ran N times in the step.
- `settle 131(net)` shows what each settle waited on longest: `load` (the load event), `net` (the network-quiet
  window), `dom` (the DOM-quiet window). `cap` means it hit the 3 s cap (or 600 ms on a page known to be noisy), and
  `deadline` means it ran out of the call's time.
- After `|`: how many times the step polled. `poll:expect` is a text expect re-reading the page (250 ms),
  `poll:target` an action waiting for its control (200 ms), `poll:expectloc` / `poll:locate` the role/label locator
  (200 ms), and `poll:enabled` an action waiting for a disabled control (100 ms).
- Setup hooks, exec(), the end-of-test `# console: clean` check, `expect(same=)` and per-test cleanup get lines
  of their own: `setup` (phase `spawn` for a shell command, `import` for an in-process `import file#export`),
  `setup-ahead` (a lookahead setup, run while the test before it ran), `setup-wait` (what the test still waited for
  it), `file-setup`, `run-setup`, `exec`, `cleanup`. The run's prewarm prints `trace <ms>ms prewarm (…)` when it is done. `trace <ms>ms test <name>` gives the test's total time, so the gaps
  between steps show up.
- At the end of the run: `trace phases:` gives each phase's total over the suite, ranked, and `trace <verb> (N steps, ms):`
  gives the same split for each verb. These are sums of step time over both workers, so they add up to more than
  the wall time.

Phases: `launch` (browser start), `context` (browser context + page + driver init), `ghost-spawn` (a jsdom page
process), `sync` (cookies/localStorage/emulation into and out of the browser), `store` (the session record loaded
and saved), `nav` (Page.navigate up to commit), `fetch` (wire and ghost document fetches), `ghost` (the ghost page
process's own run), `act` (the action's CDP calls), `settle`, `extract` (in-page `__awx`), `webmcp` (the page-tools
probe), `compile`, `render`, `locate` (role/label probes), `checks` (overflow, audit, axe, console, requests),
`wait` (the sleeps of the polls above, and a lookahead setup's wait), `spawn` (shell commands), `import` (in-process
hooks), `release` (end-of-test cleanup), `prewarm-wait` (taking a context the prewarm made).

Code: src/trace.ts (AsyncLocalStorage carries each step's bucket, so the two workers' steps don't mix). When
tracing is off, `span()` costs one boolean test and no clock read. The spans are in src/engines/chrome/{pool,engine,page}.ts,
src/engines/ghost/engine.ts, src/runtime.ts, src/checks/expectloc.ts and src/test/{runner,cli}.ts.

For experiments, `AGENTSURF_SETTLE_NET_MS` / `AGENTSURF_SETTLE_DOM_MS` set the two quiet windows directly
(src/index.ts:117–119). Without them, behaviour is unchanged.

## Every fixed or minimum wait on a step's path

### 1. Polls that wake on a timer, not on the page (the likely main loss)

| Where | Wait | What one poll costs |
|:--|:--|:--|
| src/runtime.ts:1171 (text `expect`) | `sleep(250)`, then a full snapshot (settle + extract + compile) | 250 ms + about 30–100 ms |
| src/runtime.ts:2117 (`execStep`: an action whose target is not on the page yet; `targetWaitMs` 5 s from src/index.ts:203) | `sleep(200)`, snapshot, retry; on chrome also a `locate` probe | 200 ms + about 30–100 ms |
| src/checks/expectloc.ts:207 (`expect` with role/label/state) | `sleep(200)`, then one `locate` probe (no extract) | 200 ms + 1–3 RTT |
| src/checks/expectloc.ts:308 (`locateTarget`, `in=`/`label=` actions) | `sleep(200)` | 200 ms + 1–3 RTT |
| src/runtime.ts:566 (`liveOn`, a control disabled until hydration; new in 7dafa57) | `sleep(100)`, then a snapshot | 100 ms + about 30–100 ms |
| src/test/runner.ts:467, :827 (`exec(retry=)`, `mail()`) | 500 ms | only when the value isn't there yet |

**Why this dominates on the fixture.** In test mode settling is 80 ms of network quiet plus 50 ms of DOM quiet
(src/index.ts:116). After a navigation the document response is the last network event, so `settle` returns about
80 ms after it (src/engines/chrome/page.ts:1003 `settleLoop`; `netIdle`, :984). The fixture's app fills the page
**120 ms** after its script runs. Settle therefore usually returns **about 40 ms before the content exists**. The
next step (`expect('…')`, `fill('Email')`, `expect(role='heading')`) misses on its first look and sleeps 200–250 ms,
when the content arrived about 40 ms later. Every `open()`, `reload()` and navigating click in the suite pays this
once: roughly 25 navigations, each wasting about 200–260 ms including the extra snapshot. That is about
**5–6.5 s of step time, or 2.5–3 s of wall time over 2 workers**, more than the whole 1.8 s gap. Playwright's
locators retry on animation frames and its `expect` polls at 100 ms first, so it reacts within about a frame.

### 2. The settle floor after every action, open and snapshot

| Where | Wait |
|:--|:--|
| src/engines/chrome/engine.ts:715 (`act`) | settle with `since` = action start: at least **80 ms** of network quiet counted from the start of the action, even when the action sent no request, then a DOM-quiet check (1 RTT, **50 ms** since the last mutation). Light actions (fill, check, select, hover, :58) use min(100, window), which in test mode is the same 80/50 |
| src/engines/chrome/engine.ts:682 (`open`), :742 (`snapshot`), :146 (`rehydrate`) | settle with `since` = 0: the load event, then 80 ms after the last network event, then DOM quiet |
| src/engines/chrome/page.ts:984–994 (`netIdle`) | any non-streaming request younger than **2 s** counts as busy, and a WebSocket message in the last **1.2 s** counts as busy |
| src/engines/chrome/page.ts:976–981 (`loaded`) | without a load event, waits until **3 s** after DOMContentLoaded |
| src/engines/chrome/page.ts:1040 / :1044–1051 | cap: 3 s (600 ms on a page already known to be noisy) |
| src/engines/chrome/page.ts:1170 (`extract` retry) | a document that changed mid-read gets another settle (cap 1.5 s) |
| src/engines/chrome/inpage.ts:321 (`__awh.quiet`) | every call runs `watchDeep()`, a `querySelectorAll('*')` over the document and its shadow roots. Cheap on the fixture, but CPU proportional to DOM size on every settle |

Expected cost per step: a click or fill that sends no request waits **about 80 ms + 2 RTT** that Playwright doesn't
spend at all (Playwright doesn't settle after actions; its next assertion waits instead). A click that calls the API
waits 30 ms + 80 ms + 2 RTT. Across about 40 actions and 25 navigations, that is about **3–4 s of step time, or
1.5–2 s of wall time**. Part of it overlaps with section 1: a shorter window without event-driven polls would just
turn the wait into more polls.

### 3. Reading the whole page after every action (work, but on the critical path)

The order of `finish()` (src/engines/chrome/engine.ts:154) for every `open`, `act` (not `probe`) and `snapshot`:

1. `finishDownloads` (:155). A no-op unless a download is running, in which case it polls every 200 ms (page.ts:814).
2. `extract` (:176). `__awx` walks the whole DOM with layout (bounding boxes, visibility), 1 RTT + DOM-sized work
   in the page + JSON over CDP. About 5–30 ms on the fixture.
3. `sync` out (:186). `Storage.getCookies` (browser-level) and `__awh.storage`, in parallel: 1 RTT.
4. `webmcp` (:194). One `Runtime.evaluate`: 1 RTT.
5. Back in the runtime: `compile` (src/runtime.ts:262), about 1–10 ms, and `render` (src/runtime.ts:2183), about
   1–5 ms. In a test run the rendered view is read only for failures, `snapshot()`, `js()` values and page notes
   (downloads are reported as a page note inside the view, so render can't simply be skipped).
6. `store` (src/runtime.ts:2152, :2215). The memory store keeps JSON text (src/store/memory.ts:3), so every step
   parses and re-serialises the whole session record, **including the compiled page**: about 1–3 ms.

Steady-state `sync` in (cookiesIn/storageIn/begin, engine.ts:699) is free: every part compares a signature and
skips the CDP call when nothing changed.

Expected cost: **about 4 RTT + 10–40 ms per call**, about 90 calls (actions, opens, poll snapshots), so **1–3.5 s of
step time**, much of it CPU. The next step usually does read the page (targets resolve against it, text expects
check it), so skipping the read is only a clear win for fills followed by more fills, for `js()` reads, and for
snapshots taken only to re-check one condition.

`expect(same='menu', of='nav [data-menu]')` (src/test/runner.ts:848) runs as `js()`, which is a full action:
settle (80 ms floor, js isn't light), extract, compile and render, about 100–150 ms each. The design sweep has 10 of
them, so **about 1–1.5 s of step time** for what is a read.

### 4. Every request goes through Node

src/engines/chrome/page.ts:267ff (`init`, :275) enables `Fetch.enable` with `urlPattern: '*'`, so every request (document,
API, asset) pauses in Chromium until Node answers `Fetch.continueRequest` (page.ts:511 `onPaused`). That adds 1 RTT
plus Node event-loop delay to every request. On a loaded machine that delay grows, and it also pushes back
`lastNet`, which delays settling. Playwright intercepts only when a route is set. It is needed for the guard (policy
on navigations and subrequests), tracker blocking and `route()`, so it can't just be switched off. It would have to
become conditional (for example `Network.setBlockedURLs` for trackers, interception only when routes or a policy
that checks subrequests are active). Cost: 1 RTT per request, about 60–100 requests per suite.

### 5. Startup and per-test fixed costs

Several of these are already addressed on t3/ultra-dec3 (merged after this analysis began). The status column
says which.

| Where | Cost | Per | Status on t3/ultra-dec3 |
|:--|:--|:--|:--|
| A test's `# setup:` → src/test/runner.ts:294 `runCaseHooks` → :239 `runHook` | a shell command: 60–200 ms idle (sh + Node boot + one POST); `import file#export`: a function call (ms) | every test (10) | **addressed**: the fixture suite now uses `# setup: import app/world.mjs#makeWorld` (in-process, as Playwright's harness.ts:11 does), and the *lookahead* (:313 `prepareSetup`, `AGENTSURF_TEST_LOOKAHEAD`) runs the next test's setup while the current test runs. The trace shows `setup-ahead` (off the critical path) and `setup-wait` (what the test still waited for) |
| Browser launch: src/engines/chrome/pool.ts:246 `start` (span `launch`) | 300–1000 ms | once, on the first chrome step | **addressed**: `planRun` + `prewarmEngines` (runner.ts:1019, :1052) start the browser and make blank contexts at run start, alongside the run's own setup. Taking a prewarmed context is span `prewarm-wait` (pool.ts:453 `createSlot` → `takeSpare`) |
| Context: pool.ts:453 `createSlot` (createBrowserContext, createTarget, attach) + page.ts:267 `init` (about 12 CDP calls, in parallel) + the first `begin` (emulation: 9 parallel calls, page.ts:724; downloads: mkdir + CDP, :767) | 20–80 ms | every test (Playwright pays a similar newContext + newPage) | partly: the first `workers` contexts come from the prewarm; later tests still make their own |
| Ghost page process: src/engines/ghost/engine.ts:461 `takeProc` | 300–800 ms idle (fork + jsdom import; 7.5–10.8 s was seen on this overloaded box in unit tests) | the first ghost page of the run | **addressed** when the plan expects ghost pages (`prewarm`, ghost engine.ts:454) |
| The climb from wire to ghost to browser: src/runtime.ts:331 `pickTier`, hints per path (`hintKey`, :115) | 1 wire fetch + compile, then a ghost run, maybe then chrome | each new path in tests without browser-only steps (sign-in, staff-cannot-open, parent sign-up); the benchmark runs with `AGENTSURF_TEST_MEMORY=0` (bench/vs-playwright/run.mjs:128) | **addressed for the fixture**: same-site pinning (runner.ts:416). An automatic test on a site where another test of the run needs a real browser starts in that browser |
| Cleanup: src/test/runner.ts:785, release of the test's contexts, awaited | 5–30 ms | every test | open |
| `axeSource()` (src/checks/index.ts:124) | 1–3 ms per read of axe-core (about 550 KB) | each axe check (10) | **addressed**: read once per process (`axeCache`). The axe injection per page costs the same as Playwright's AxeBuilder |

## Ranked (estimates from the code, to be confirmed by the trace)

The 8.4 s vs 6.6 s scoreboard predates rows 5 and 6 being addressed. Rerun it before taking the gap as current.

| # | Phase / cause | Step time over the suite (est.) | Wall time (est., 2 workers) | Playwright pays it? | Status on t3/ultra-dec3 |
|--:|:--|--:|--:|:--|:--|
| 1 | Polls wake on a 200–250 ms timer, and settle ends before the fixture's 120 ms hydration (§1) | 5–6.5 s | 2.5–3 s | no (frame-level retries, 100 ms first poll) | open |
| 2 | Settle floor: 80 ms net quiet from action start + DOM-quiet check (§2) | 3–4 s | 1.5–2 s | no | open |
| 3 | Page read after every call: extract + webmcp + cookie/storage out + compile + render + store JSON (§3) | 1–3.5 s | 0.5–1.7 s | partly (it reads only what a locator asks for) | open |
| 4 | `expect(same=)` runs as a full `js()` action (§3) | 1–1.5 s | 0.5–0.7 s | no (one evaluate) | open |
| 5 | A shell + Node process per test for `# setup:` (§5) | 0.6–2 s | 0.3–1 s | no (in-process fixture) | **addressed**: in-process `# setup: import …#makeWorld` + setup lookahead |
| 6 | Browser launch, cold ghost child and the tier climb, all serial on the critical path (§5) | 0.3–1.5 s | 0.3–1.5 s | launch yes; climb no | **addressed**: prewarm at run start + same-site browser pinning |
| 7 | Every request paused in Node via Fetch interception (§4) | 0.1–0.5 s (more under load) | 0.05–0.25 s | no | open |
| 8 | Context creation and init per test; awaited cleanup (§5) | 0.3–1 s | 0.15–0.5 s | yes, similar | partly (prewarmed first contexts) |
| – | axe-core read from disk per check (§5) | 10–30 ms | – | – | **addressed**: cached per process |

Rows 1 and 2 alone explain more than the 1.8 s gap. Both are waits with the CPU idle, which fits "less CPU, more
wall time". The merged work doesn't touch them.

## The three changes that should remove the most wall time (without more CPU, memory or output)

1. **Wake polls on page events instead of timers.** Replace `sleep(250)` / `sleep(200)` + snapshot
   (runtime.ts:1171, :2117, :566; expectloc.ts:207, :308) with one in-page wait: resolve on the next DOM mutation
   (the MutationObserver `__awq` that `__awh.quiet` already keeps, inpage.ts:274) or network event, plus a short
   quiet window (about 20–30 ms), capped at the old interval. Then re-read the page. For a text `expect`, check
   `innerText` in the page first and only extract once it holds, so a waiting expect costs one evaluate per change
   instead of a full extract + compile per 250 ms. Saves about 2.5–3 s of wall time on the fixture. CPU should drop,
   because it does fewer full snapshots, and output is the same.
2. **Smaller, event-driven quiet windows in test mode, after (1) is in place.** For actions:
   return when no request started within about 2 frames of the action and the DOM has been quiet for about 2 frames,
   instead of a flat 80 ms counted from the action's start. A request that does start is still waited for, and late
   content is then caught by (1) at event speed. A first try needs no code: `AGENTSURF_SETTLE_NET_MS=30
   AGENTSURF_SETTLE_DOM_MS=30` (see the plan). Saves about 1–1.5 s of wall time. CPU is the same or lower (fewer
   settle loop iterations).
3. **Don't read the page when nothing will read it.** (a) Run `expect(same=)` (runner.ts:848) and other read-only
   `js()` as a `probe` (no settle, no extract). (b) In test mode, make the post-action extract lazy: mark the page
   stale after `fill`/`check`/`select`/`hover`, and extract on the next step that resolves a target or checks text,
   once (consecutive fills then cost one read). (c) Move page notes the runner parses (downloads, the profile
   warning) into the run's head lines so that test runs can skip `renderView`. Saves about 0.7–1.5 s of wall time
   and cuts CPU and per-step store JSON.

Next after those (smaller, each clearly safe):
- Release contexts at test end without awaiting.
- Make Fetch interception conditional.

Already done on t3/ultra-dec3: prewarming the browser and a ghost spare at run start, in-process setup with the
setup lookahead, same-site browser pinning, and the axe-core cache.

Change 3 (a) and (b) are implemented behind `AGENTSURF_TEST_LAZY=1` (off by default; `expect(same=)` uses the new read-only `peek()` always): see [LAZY-ACTIONS.md](LAZY-ACTIONS.md). Otherwise nothing from the three changes or the list above is implemented yet. The only behaviour-neutral addition is the `AGENTSURF_SETTLE_NET_MS` /
`AGENTSURF_SETTLE_DOM_MS` knob, and it only acts when it is set.

## Measurement plan (next session, when the machine is quiet)

Check first that the load is low (`box running`, `uptime`). Otherwise compare only proportions and sums.

```bash
cd ~/.t3/projects/agentweb/<worktree>
npm run build                                   # dist/agentsurf.mjs with the trace
cd bench/vs-playwright
[ -d node_modules ] || npm install
ss -ltn | grep -q ':4790 ' && echo busy         # pick a free port; 4790 here
node app/server.mjs 4790 &  echo $! > /tmp/vsp.pid      # (stop it with: kill $(cat /tmp/vsp.pid))
for i in 1 2 3 4 5; do
  AGENTSURF_TEST_MEMORY=0 AGENTSURF_TEST_TRACE=1 node ../../dist/agentsurf.mjs test agentsurf \
    --base http://127.0.0.1:4790 --workers 2 2> trace-base-$i.log | tail -1
done
```

What to read in each `trace-base-*.log`:
1. `trace phases:` gives the suite-wide ranking. Check the prediction: `wait` + `settle` should be the two biggest,
   above `extract` + `compile` + `render` + `store`.
2. `trace counts:` gives `poll:expect`, `poll:target`, `poll:expectloc` against the number of `open`/`reload`
   steps. If polls are about equal to navigations, §1 is confirmed (settle ends before hydration). Also look at
   `settle:net` vs `settle:dom` vs `settle:load` / `cap`.
3. `grep 'trace .* open(' trace-base-1.log` should show `settle …(net)` of about 80–100 ms, with the step that
   follows carrying `| poll:…×1` and `wait 200` or `wait 250`.
4. `trace test` lines per test, against the sum of that test's step lines: the gap is runner overhead and setup.
5. Lines tagged `setup` / `setup-wait`, the `prewarm` line, and the phases `launch`, `prewarm-wait`, `context`,
   `ghost-spawn`: one-off and per-test fixed costs. With prewarm and lookahead working, `launch` should be about 0 on
   test steps and `setup-wait` near 0.
6. The tier column (`chrome` / `ghost` / `wire`) of the three tests without browser-only steps shows whether the
   climb ends in ghost or chrome.

Experiments, five runs each, compared on the median wall time (the summary line), CPU (`--json` gives `resources`)
and the phase sums:

```bash
# A: the quiet windows (no code change): does a smaller window cut settle without adding polls?
AGENTSURF_SETTLE_NET_MS=30 AGENTSURF_SETTLE_DOM_MS=30 AGENTSURF_TEST_MEMORY=0 AGENTSURF_TEST_TRACE=1 node ../../dist/agentsurf.mjs test agentsurf --base http://127.0.0.1:4790 --workers 2 2> trace-q30-$i.log
# B: the agent-mode windows (300/200) with test-mode target waits kept: if they *reduce* wall time, the polls of
#    §1 cost more than the settle they replace (don't use AGENTSURF_SETTLE=default: that also turns the 5 s target wait off)
AGENTSURF_SETTLE_NET_MS=300 AGENTSURF_SETTLE_DOM_MS=200 AGENTSURF_TEST_MEMORY=0 AGENTSURF_TEST_TRACE=1 node ../../dist/agentsurf.mjs test agentsurf --base http://127.0.0.1:4790 --workers 2 2> trace-default-$i.log
# D: what prewarm and lookahead save (rows 5 and 6): switch them off
AGENTSURF_TEST_PREWARM=0 AGENTSURF_TEST_LOOKAHEAD=0 AGENTSURF_TEST_MEMORY=0 AGENTSURF_TEST_TRACE=1 node ../../dist/agentsurf.mjs test agentsurf --base http://127.0.0.1:4790 --workers 2 2> trace-cold-$i.log
# C: engine memory on (second run onward): the cost of the tier climb
AGENTSURF_TEST_TRACE=1 node ../../dist/agentsurf.mjs test agentsurf --base http://127.0.0.1:4790 --workers 2 2> trace-mem-$i.log
```

How to decide: if A lowers wall time but `poll:*` counts go up, change 2 needs change 1 first (as predicted). If B
is close to the baseline, settle and polling trade off one-for-one and change 1 is the lever. After each change is
implemented, rerun the baseline loop and then `node run.mjs --runs 5` for the scoreboard. A change counts only if
the median wall time drops and CPU, peak memory and failure output don't rise. Stop the app server by its PID when done.
