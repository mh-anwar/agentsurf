# Lazy actions in `agentsurf test` (AGENTSURF_TEST_LAZY=1)

Status: implemented behind a flag, **off by default, not yet measured**. `AGENTSURF_TEST_LAZY=1` or
`agentsurf test --lazy` turns it on. The next session decides with the test plan at the end of this file.

## Why

On the scoreboard fixture (bench/vs-playwright) a click takes 270–300 ms and a fill 130–165 ms; an expect takes 1–50 ms.
After every action the chrome engine settles (network quiet 80 ms counted from the action, then DOM quiet 50 ms;
docs/research/WALLTIME.md §2), then reads the page (`finish`: extract, cookie/storage sync, WebMCP list), and the
runtime compiles it and renders the view. In a test run the next step waits anyway: an expect retries up to its
timeout and an action waits up to 5 s for its target. So the settle and the read after an action mostly duplicate
work the next step does.

## The idea in one paragraph

A lazy action returns as soon as its input events are dispatched (and, if it started a main-frame navigation, as soon
as the new document has committed). It does not settle, extract, compile or render. The session record says a lazy
action is pending (`rec.lazy = { at, light, unread }`). The next step then either **catches up** (a settled read with
the quiet windows counted from the action's start: exactly what the action would have done itself, just later), or,
when it provably does not need that, works without it. Every run that is not explicitly allowed to leave the action
pending ends caught up, so nothing outside the runner's lazy steps ever sees a pending page.

## Who decides what

| Layer | File | What it decides |
|:--|:--|:--|
| Runner | src/test/runner.ts `lazyNext`, `LAZY_ON` | passes `lazy: true` to `rt.run` for a step only when the env is on, the step is not a `snapshot()`, and **the next step** is a plain runtime step that catches up itself: `expect` (not `same=`, not `download=`), `click`, `fill`, `select`, `check`, `uncheck`, `press`, `hover`. Never for the last step (nothing follows; `# console: clean` and teardown then see a settled page) |
| Runtime run | src/runtime.ts `runLocked` | `rc.lazyOk` only for a one-step program with `lazy`. At the end: if a lazy action is pending and the run failed or was not lazy, catch up (an error there fails the step). A run that ends pending renders no view (nobody reads it) |
| Runtime action | `RunCtx.live` | engine actions `click fill select check press hover` on the chrome tier go lazy when `lazyOk`. Any other action (and any lazy-capable action not cleared by the gate) catches up first. Probes never do |
| Runtime step gate | `lazyGate` (called at the top of `execStep`) | a positive expect: let it look for itself. A step in `LAZY_STEPS` after a *light* action (fill/select/check/hover) when the `activity` probe says nothing at all happened since: act on the page as last read. Everything else: catch up |
| Expect (text) | `lazyExpect` | see below |
| Expect (locator) | src/checks/expectloc.ts `expectLoc` | a pass while pending (first look or later) is accepted only after catching up and looking again |
| Engine | src/engines/chrome/engine.ts `act(…, {lazy})`, `snapshot(…, {settle:false} / {since})` | dispatch + `land`; reads with or without settling; probes `land` first while pending |
| Driver | src/engines/chrome/page.ts `mark`, `land`, `quietSince`, `pending` | counters at the action's start; waits for a started navigation to commit; "did anything happen since?" |

## What is skipped, per verb

| Verb (engine action) | Old path after dispatch | Lazy path | Next step pays |
|:--|:--|:--|:--|
| click, press (heavy) | settle (≥80 ms net from start + 50 ms DOM), extract, sync out, WebMCP, compile, render, store the page | one renderer round trip; if a main-frame navigation was asked for or started: wait for commit (or for it to end without one) | a positive expect: cheap witness looks + one unsettled read once it may hold. Anything else: the settle (minus the time already elapsed, since both quiet windows are measured retroactively) and one read |
| fill, select, check, hover (light) | the same settle with the light windows (80/50 in test mode), read, compile, render | the same as above | the next action after an `activity` probe that says nothing happened: **no settle, no read** (consecutive fills cost one read at the end). Otherwise as above |
| everything else (open, reload, scroll, wait, upload, drag, drop, js, shot, back, forward, dialog, emulate, …) | unchanged | not lazy, and catches up first if something is pending | — |

Also in this change (from WALLTIME.md §3a): `expect(same=, of=)` now runs as `peek('…')`, a new verb that is `js()` for
code that only reads: the engine evaluates it like a probe (no settle, no extract, no compile, no render; the page is
not marked committed). `js()` itself is unchanged, because the runtime cannot know whether arbitrary code changes the
page.

## Positive expects: when may a pass skip the settle?

The old path checks an assertion once the page is quiet after the action. Accepting the first moment it is true is
what Playwright does, but it has one real hole: an assertion that **already held before the action** passes at once,
before the action's effects arrive, so a bug that undoes it (a value reverting, a dialog that should stay, a URL that
should not change) would be missed. The rule here:

- **text / url= / title= / heading** (`lazyExpect`): the expectation is checked against the page the action was aimed on
  (`rt.prePages`, in memory). If it held there, or that page is unknown (another process), **catch up first and check
  as before**. If it did not hold there, any later pass means it became true after the action, so look without
  settling: a cheap `witness` probe (address, title, and whether the text occurs anywhere in the document's text,
  hidden text and shadow roots included: a superset of the page view) every 50 ms, and an unsettled read + the real
  check when the witness says it may hold (at most every 150 ms). After `LAZY_EXPECT_MS` (2 s) without a pass, catch
  up and continue with the normal loop until the expect's own timeout, so a witness that never fires (text only in
  an iframe) costs time, never a false alarm.
- **locator expects** (role=, label=, in=, state keys…; `expectLoc`): there is no "before" to evaluate a locator on,
  and the looks between are event-driven (each wakes at the next DOM change), so "failed, then passed" proves only
  that something changed, not that the action is done: an optimistic update that the server's 500 rolls back a moment
  later would pass. So a locator expect never accepts a pass while the action is pending: it catches up (settles and
  reads, quiet windows counted from the action) and looks again; only that look's pass stands. A failed look still
  waits for changes cheaply, so the saving is the settle the old path paid on every action, not on this expect.
- **not=, n=/count=, page checks** (console, requests, overflow, audit, axe), `same=`, `download=`, and locator expects
  combined with url=/title=: always catch up first (`lazyKind` returns undefined). Absence and counts can only be
  judged on a settled page.

A positive expect that passes this way leaves the action pending (when its own run is lazy): the next action still
catches up before it resolves its target.

## Risks and how each is handled

1. **Acting on the old page during a navigation.** (a) The lazy action itself waits for a navigation it started to
   commit (`land`: `Page.frameRequestedNavigation`, `frameStartedLoading`, `frameNavigated`, same-document
   navigations, a load that stops without a document, a navigation error or refusal; capped like settle). (b) After
   a heavy action (click, press) the next action always catches up with the full settle (quiet windows from the action,
   so a request the click sent, and a navigation that request leads to, are waited for as before). (c) After a light
   action the next action skips the catch-up only when **nothing** happened: no request since the action's start, no
   navigation asked/started/committed/same-document, not loading, no popup, refusal or download, and no DOM mutation
   since the action (`quietSince`: the page's MutationObserver record count, read just before the action is dispatched, must not have moved; counts, not the two processes' clocks, so a change the action made at once is never taken for one before it).
   (d) As a last line, live node ids are random per document (page.ts boot script), so an id from the old document
   can never act on the new one: it comes back `stale` and `liveOn` re-reads and re-aims.
2. **expect(url=) after a link click.** The click waits for the commit, so the new URL is already there; a JS
   navigation after a fetch is caught by the witness (url is checked from the driver) and the read. A url= that
   matched before the click (`expect(url='/login')` after a failed sign-in) settles first.
3. **Refs, fingerprints, `AwError('stale')`.** Reads after a lazy action go through the same `setPage` as before (push
   into history on the first read after the action, `lastField` kept). Acting on the page as last read (light
   chain) uses node ids of the same document; a re-rendered control answers `stale` and is re-aimed after a re-read;
   a control that appeared since makes the target missing, and the existing target wait re-reads.
4. **Ghost tier and its virtual time.** Not affected: only the chrome tier goes lazy (`p.tier === 'chrome'`). Ghost,
   wire, firefox and webkit pages take the old path. Steps on them catch up if something chrome-side is pending.
5. **Dialogs.** Answered by the driver's event handler whenever they open, with the answer set by the last `dialog()`
   (which is not lazy and catches up first). The note reaches the next read's page notes.
6. **Downloads.** `begin()` no longer clears the download state while a lazy action is pending; `finishDownloads`
   runs in the catching-up read, and download notes from lazy reads are copied into the run's own notes, so the
   runner's `downloaded X: path (n bytes)` match still sees them. `expect(download=)` is runner-handled, so the step
   before it is never lazy.
7. **Popups.** `Page.windowOpen` is followed while a lazy action is pending (the old path followed it while the
   action was settling); `land` and the catching-up settle follow it.
8. **Policy refusals.** A main-frame navigation refused during the lazy action throws from the action as before. One
   refused later (after a fetch) is kept across `begin()` and thrown by the read that catches up, so the failure is
   reported on the next step rather than the click (both fail the test). `open()` clears it.
9. **`# console: clean`, `requests=0`, `console=0`.** These are page checks: the step catches up first, so requests
   the action set off are finished (or still counted in flight) exactly as before. Errors are recorded by the
   driver's event handlers whenever they happen, so nothing is lost by reading later. The final `# console: clean`
   check runs after the last step, which is never lazy.
10. **`exec()`, `request()`, `mail()`, `as()`, `screenshot()`, `snapshot()`, `shot(attach=)`.** Runner-handled steps
    read the server, the cookie jar or files directly. `lazyNext` refuses them as the next step, so the action before
    them settles and syncs cookies as before (a `request()` after a lazy sign-in would otherwise send stale cookies).
11. **Cookies and storage.** A lazy action skips `cookiesOut/storageOut`. The next call's `cookiesIn` compares the
    jar with `cookieState`, both from before the action, so it pushes nothing and cannot resurrect a cookie the
    response deleted. The catching-up read syncs out. Only if the browser context dies while pending is the
    record's state from before the action (the old path would have synced it): then `ensureLive` re-opens the old
    URL from the old cookies. Same class as any crash mid-test.
12. **Transient states.** A positive expect accepted at the first moment it is true after the action can pass on a
    state that a later effect undoes (optimistic UI rolled back after a 500). The old path checked after the page
    was quiet and could see the rollback. Playwright has the same semantics. Measured by the planted bugs
    (`api-500-swallowed` is also caught by `requests=0`); if a bug is lost, drop `lazyExpect` and keep the rest.
    Locator expects no longer take this risk (they always catch up before a pass stands); text expects
    (`lazyExpect`) still do: its witness looks are also driven by changes, so an optimistic text that a later
    answer rolls back can pass the same way. Kept for now because it is where the lazy saving is; the next
    scoreboard run should check the rollback bugs with it on and off.
13. **A first look that is unrepresentative.** The "held before" test uses the page the action was aimed on; in a
    light chain (fill, fill, click without reads) that page is from before the first fill. Something a fill made
    true counts as "did not hold before", so a later expect of it passes without settling the click. It is true at
    that moment, and the old path would have seen it too unless the click removed it.
14. **React and the light chain.** React rewrites the `value` attribute of a controlled input on every keystroke,
    which is a DOM mutation, so on React apps a fill → fill chain will usually catch up (correct, just not faster).
    The light chain pays off on plain forms. Measure before refining (for example ignoring attribute mutations of
    the edited control itself).
15. **Old document mid-read.** Unsettled reads and probes call `land` first, so a navigation that has started is
    waited for; `extract` keeps its own retry for a context destroyed mid-read.
16. **CPU.** Witness looks are one evaluate of the page text every 50 ms, only while an expect waits for something
    that was not there; full reads only when the witness fires (at most one per 150 ms). Catching up costs the same
    as the old settle. Expected effect on CPU: lower (no render or read after most actions).
17. **Whose problem is it.** A console error or failed request the lazy action sets off arrives while a later step
    runs. Problems are stamped with the pending action's step (`rec.lazy.step`; `ctx.step` names it until the next
    step dispatches its own action or the action is caught up with), and a failure's evidence ("since click(…)")
    stays measured from the lazy action (`actionFrom` in src/test/evidence.ts) until an acting step runs without
    lazy=. A chain of lazy actions is measured from its first action: a wider window, never a missed one.

## The in-page locator for step targets (looked at, not changed)

`click('Save')` resolves against the compiled page (`resolveTarget`: text matching, ranking, `near=`, `nth=`, the
quoted-number rule, ambiguity errors). The in-page locator (src/checks/locate.ts) answers role/name/label/test id
queries with live node ids and is already used for `in=`, `label=`, `css=` and for controls named only by aria-label.
Using it for every step target would avoid the read entirely, but its matching differs from `resolveTarget`, so
targets that resolve today could become ambiguous or resolve elsewhere: a source of false alarms, which is the one
thing this work must not add. Cheaper and safe: (1) in `aimedStep`, when the locator has found node `n` on the chrome
tier, act on `n` directly instead of snapshotting first to route through the verb handler (the handler's extra rules
for chrome are: `fill` sets `lastField`, `select` options, the disabled wait, which the locator already filters); (2)
a "light chain" already resolves on the page as last read with no read. Left for after the measurement.

## Coordination

The wait/poll loops (expect retries, target waits, liveOn's disabled wait, expectloc polls) belong to the
event-driven waits work (AGENTSURF_TEST_EVENTWAIT). This change only adds: a lazy branch before the expect retry loop
(`lazyExpect`), a catch-up on the first pass in `expectLoc`, and the gate at the top of `execStep`. The loops'
timers are untouched; if they become event-driven, `lazyExpect`'s 50 ms witness timer can use the same wake-up.

## TEST PLAN (next session)

Check the load first (`box running`, `uptime`); compare only proportions if the machine is busy.

1. Types and unit tests:

```bash
cd ~/.t3/projects/agentweb/<worktree>
npx tsc --noEmit
node --test test/lazy.test.ts           # the protocol with a fake chrome engine (no browser)
npm test                                # the full unit suite (needs Chrome for the chrome.* and e2e files)
```

2. Build and one traced run each way on the fixture (port: pick a free one with `ss -ltn`):

```bash
npm run build
cd bench/vs-playwright && ([ -d node_modules ] || npm install)
node app/server.mjs 4790 & echo $! > /tmp/vsp.pid
AGENTSURF_TEST_MEMORY=0 AGENTSURF_TEST_TRACE=1 node ../../dist/agentsurf.mjs test agentsurf --base http://127.0.0.1:4790 --workers 2 2> trace-eager.log | tail -3
AGENTSURF_TEST_LAZY=1 AGENTSURF_TEST_MEMORY=0 AGENTSURF_TEST_TRACE=1 node ../../dist/agentsurf.mjs test agentsurf --base http://127.0.0.1:4790 --workers 2 2> trace-lazy.log | tail -3
kill $(cat /tmp/vsp.pid)
```

   Read: the per-verb totals for click and fill should drop by about their settle + extract + compile + render share;
   the new `land` phase should be near 0 except on clicks that navigate; `settle` moves from click/fill lines to the
   step after them, and shrinks there (the quiet windows count from the action, so time already spent counts) or
   disappears (an expect that saw its text arrive). Expect lines show a `checks` phase (the witness looks) and one
   `extract` instead of several polls.

3. Paired A/B on the scoreboard, agentsurf only, alternating the two settings run by run so that machine load hits
   both equally (run.mjs alternates tools, not settings, so pair by hand). Five pairs, clean runs only:

```bash
cd bench/vs-playwright
for i in 1 2 3 4 5; do
  node run.mjs --only aw --runs 1 --mutants none --benign none && cp "$(ls -t results/raw/*.json | head -1)" ab-eager-$i.json
  AGENTSURF_TEST_LAZY=1 node run.mjs --only aw --runs 1 --mutants none --benign none && cp "$(ls -t results/raw/*.json | head -1)" ab-lazy-$i.json
done
```

   Compare the medians and ranges of wall time, CPU seconds and peak memory between `ab-eager-*` and `ab-lazy-*`
   (each raw file has the measured numbers), and the failure output size. It counts as a win only if wall time drops
   and CPU, memory and output do not rise.

4. False alarms and bugs, lazy on (all 5 benign variants must stay 0 false alarms, bugs caught must stay 23/24):

```bash
AGENTSURF_TEST_LAZY=1 node run.mjs --only aw --runs 1      # every benign variant and every planted bug (no --benign/--mutants = all)
node run.mjs --only aw --runs 1                            # the same, eager, for comparison
```

   Watch especially
   `slow` and `jitter` (late responses: the catch-up must still wait for them), `toast-quick` (a positive expect
   must catch the toast before it goes), `report-dialog-stays`, `api-500-swallowed`, `student-count-off` and
   `settings-not-persisted` (states that settle after a request). A false alarm or a lost bug: rerun that one with
   `AGENTSURF_TEST_TRACE=1` and the matching `MUTANT=`/benign server to see which step went lazy, then tighten that
   verb (remove it from `LAZY_DO` in src/runtime.ts) rather than the whole mode.

5. If all of that holds, make it the default in test runs (`LAZY_ON` in src/test/runner.ts) and rerun the full
   `node run.mjs` for RESULTS.md.
