# Polls that wake on page change (event waits)

Follow-up to WALLTIME.md §1 (in the worktree of the wall-time agent: `docs/research/WALLTIME.md`). That note found
that, in test mode, settling after a navigation ends about 80 ms after the page arrives, while apps such as the
scoreboard fixture (bench/vs-playwright/app/server.mjs, `hydrateDelay` 120 ms) fill their content later. The next step
then misses its target, sleeps a fixed 200–250 ms and re-reads the whole page: about 25 times per suite, 2.5–3 s of
wall time with 2 workers, the whole gap to Playwright.

This change makes those waits end when the page changes. **Status: implemented, type-checked and unit-tested only.**
No browser, fixture or scoreboard run was done (the machine was overloaded). The test plan at the end is for the next
session.

## Design

### One in-page primitive: `__awc` (src/engines/chrome/waiter.ts)

Installed in the engine's isolated world next to `__awh` (the boot script in src/engines/chrome/page.ts), injected
with `toString()`.

- **A change counter.** The MutationObserver that `__awh.quiet` already keeps (`__awq`, src/engines/chrome/inpage.ts;
  it watches the document, open shadow roots and same-origin frames) counts mutations. The waiter adds a second count
  for events a mutation observer does not see: `input`, `change`, `focusin`, `focusout`, `transitionend`,
  `animationend`, `load` (an image that loaded changes layout, so visibility) and `toggle`, all as capture listeners on
  the document. No second observer, no timers while nobody waits.
- **`__awc.mark()`** records "the page as last read". Every full read marks (`extract` in page.ts runs
  `__awc.mark()` in the same evaluate as `__awx`), and so does every `locate` probe.
- **`__awc.changed({minMs, maxMs, quietMs, capMs, text?})`** resolves:
  - with `c=1` at the first change *since the mark* (so a change that landed between the failed check and the wait
    is not missed: it resolves at once), once the page has been quiet for `quietMs` (20 ms), at most `capMs` (60 ms)
    after the first change, and never before `minMs` (the back-off, below);
  - with `c=0` at `maxMs` when nothing changed;
  - in a document that was never read (no mark in this world: a navigation happened) at once.

  It marks again when it resolves, so the next wait waits for something newer. With `text` it also returns `h`: can
  that text be on the page now? (`hasText`, below.)
- **`__awc.hasText(s)`**: a *superset* of what a full read can match: all text (hidden too) of the document, its open
  shadow roots and same-origin frames, field values, `alt` / `aria-label` / `title` / `placeholder` / `value` /
  `aria-valuetext` / `label` attributes, the title and the address (raw and decoded). Case and all whitespace are
  ignored on both sides, so text split across elements (`<p>Ada</p><p>Lovelace</p>` against "Ada Lovelace") still
  matches. `false` therefore means a full read cannot find it either (with the exceptions listed under risks).

### The driver: `waitChange` (src/engines/chrome/page.ts)

`waitChange(expr, maxMs)` evaluates the waiting expression (`awaitPromise`, CDP timeout `maxMs + 2 s`) and races it
against Node-side navigation signals: `Page.frameStartedLoading`, `Page.frameNavigated` and
`Page.navigatedWithinDocument` of the main frame (a `pushState` changes the address without having to mutate the
DOM). Outcomes:

| result | meaning | caller does |
|:--|:--|:--|
| `{c:1, why:'dom'}` | the page changed | read again |
| `{c:0, why:'time'}` | nothing changed within `maxMs` (the old interval) | read again, exactly as today |
| `'nav'` | the main frame navigated | read again (the read settles on the new document) |
| `'lost'` | the execution context was destroyed mid-wait | read again |
| `'busy'` | the page's main thread did not answer in `maxMs + 2 s` | read again |

The probe `{do:'probe', what:'changed', args}` (src/engines/chrome/checks.ts) wraps it. With `args.locate` it runs the
role/label locator (src/checks/locate.ts) right after the wake **in the same evaluate**, so an `expect(role=…)` wake
costs one CDP round trip. A `nav`/`lost` wake drops the text hint and the element search (they would describe the old
document).

### The runtime: `waitForChange` (src/eventwait.ts)

`waitForChange(rc, {intervalMs, attempt, end, text?, locate?})` replaces each `sleep(…)`. It takes the event path only
when `canEventWait(rc)`: `AGENTSURF_TEST_EVENTWAIT` is not `0`, the run is not aborted, the page is on the chrome tier
and its slot is still live (an evicted page would be rebuilt by the probe: the caller's snapshot does that anyway).
Otherwise it sleeps `intervalMs` as before. When the probe itself fails it sleeps out the rest of the interval (no busy
loop) and lets the caller's read report the error.

`pollPlan(attempt, intervalMs, leftMs)` (pure, unit-tested): `maxMs = min(old interval, time left)`, so **the worst
case is exactly today's**; `quietMs` 20, `capMs` 60; `minMs` backs off over the wakes of one poll
(0, 0, 0, 50, 100, 150, 200 ms, never above 80% of the interval) so a page that never stops changing is not re-read
every 60 ms.

### The poll sites

| Site | Before | Now |
|:--|:--|:--|
| text `expect` (src/runtime.ts, `expect` verb) | `sleep(250)` + full snapshot | wait for change (cap 250) + full snapshot. For a plain `expect('text')` (no `not=`, `url=`, `title=`, `n=`, heading) the wait carries the text: while `hasText` says no, the full read is **skipped**, but never for more than `FULL_READ_MS` (1 s) since the last full read, and a full read always happens at the deadline before failing (so the failure excerpt is fresh) |
| action target not on the page (src/runtime.ts, `targetWaitMs` loop) | `sleep(200)` + snapshot + retry (+ locate) | wait for change (cap 200) + snapshot + retry |
| control disabled until hydration (src/runtime.ts `liveOn`) | `sleep(100)` + snapshot | wait for change (cap 100) + snapshot |
| `expect(role=/label=/in=/…)` (src/checks/expectloc.ts `expectLoc`) | `sleep(200)` + locate | one round trip: wait for change (cap 200) and locate |
| `locateTarget(must)` (src/checks/expectloc.ts) | `sleep(200)` | wait for change (cap 200) |

Not changed: `exec(retry=)` and `mail()` in src/test/runner.ts (500 ms; they poll a shell command or a mailbox, not
the page), the settle loop itself (the other agent's lazy post-action read path, `AGENTSURF_TEST_LAZY=1`, owns what
happens after actions; this change only owns the waits *after a check failed*). The two are orthogonal: if a lazy
action skips the read, the mark stays at the previous read, so the next wait sees the action's mutations as a change
and returns at once.

Off switch: `AGENTSURF_TEST_EVENTWAIT=0` restores every timer (checked per wait, so it also works per run).

### Tiers

- **chrome**: event path.
- **ghost**: keeps the timer. Ghost runs on virtual time: its page only moves when the runtime calls into it (a
  snapshot advances its clock), so there is nothing to wait on between calls.
- **wire**: no live page; the text expect escalates or fails as before.
- **firefox / webkit** (Playwright engines): keep the timer (the probe is chrome-only).

## What it should save (estimate, not measured)

On the fixture: each of the ~25 post-navigation misses waited 200–250 ms for content that arrived ~40 ms later. Now
the wait ends ~40 + 20 ms (quiet) after the read, then one read: about **150–190 ms saved per miss**, ~4–4.5 s of step
time, ~2–2.3 s of wall time with 2 workers. `expect(role=…)` misses save one more round trip each (the locate rides
on the wake). CPU should be flat or lower: no busy loop, one evaluate per wake, and for text expects fewer full
snapshots (the hint skips reads that cannot succeed).

## Risks

1. **Missed wake-ups** (a change the waiter cannot see): CSS-only changes (`:hover`, media queries, a stylesheet that
   finishes loading), canvas, cross-origin iframes (OOPIFs are other targets), layout changes with no event, closed
   shadow roots. All of these fall back to `maxMs`, which is the old interval, so the step still re-reads at the old
   pace and **times out exactly as before**. A missed wake-up can cost time, never correctness.
2. **`hasText` false negatives** (the full read could match, the in-page superset says no). Possible only for text the
   extractor makes up: CSS `::before/::after` content, text in cross-origin frames the extractor reads through
   another session, labels the compiler synthesises. Bounded: a full read still happens every `FULL_READ_MS` (1 s) and
   at the deadline, so the worst case is ≤1 s of extra latency on that expect, never a false failure. The hint is
   only used for a plain `expect('text')`; `not=` (absence) never skips a read, because hidden text would make the
   superset say "present".
3. **Mutation storms** (animations, tickers, spinners, carousels): every wait would resolve on the first mutation.
   Bounded by the debounce (`quietMs` 20, cap 60 ms after the first change) and the back-off (`minMs` grows to 200 ms
   after six fruitless wakes), so a churning page converges to about the old pace. Each wake costs one evaluate
   (plus a full snapshot on the snapshot-based sites), so on such a page CPU can be up to ~2× today's for the first
   ~0.5 s of a wait, then the same. The scoreboard's `animations` benign variant (dialog fades in over 0.4 s) is the
   case to watch.
4. **Flakiness / the 0/5 false-alarm record.** The decision logic of every check is unchanged; only *when* it looks
   again changes. Waking earlier means looking at a page **mid-update** more often (e.g. a list half re-rendered).
   That is the same exposure as a timer that happens to land at that moment, and it can only cause a false alarm if
   the deadline expires right then; the final look is always a full read at or after the deadline. Things to watch:
   `expect(n=)` counts during a re-render (no hint, re-reads at change speed: it could now *pass* on an intermediate
   count that equals the expected one, which a 250 ms timer would also have caught only by luck), and
   `expect(not=…)` checks, which now pass sooner after the text disappears (same semantics as today, just faster).
   Also `slow` (hydrate 1 s, API 1.2 s) and `jitter` (random 0–0.7 s): there the content arrives long after settle;
   the waits are capped at the old intervals and the deadlines are unchanged, so these must stay green.
5. **Navigation mid-wait.** Handled three ways: the driver's Node-side race on main-frame navigation events, the
   evaluate rejecting with a lost context, and a fresh world having no mark. The caller then does a full read, which
   settles on the new document.
6. **`watchDeep` per wait.** Each wait runs `watchDeep()` (a `querySelectorAll('*')` over the document and its shadow
   roots) once, as `__awh.quiet` already does on every settle. Proportional to DOM size, once per wake.
7. **Concurrency with the slot lock.** The probe holds the page's slot for at most `maxMs` (≤250 ms), as the sleep held
   the step before. Nothing else runs on that session meanwhile.

## Test plan (next session, when the machine is quiet)

Check the load first (`box running`, `uptime`). Use the trace build if the wall-time agent's trace commit has landed
(`AGENTSURF_TEST_TRACE=1`, see WALLTIME.md); otherwise compare wall time and CPU only.

```bash
cd ~/.t3/projects/agentweb/.claude/worktrees/agent-a6a1f6f4c351f1335   # or wherever this branch is checked out
npx tsc --noEmit
node --test test/eventwait.test.ts                                     # pure parts + jsdom waiter + stub-chrome runtime
node --test test/chrome.act.test.ts test/chrome.state.test.ts           # real chrome: actions, waits, state checks
node --test test/testrunner.test.ts test/checks.test.ts                 # runner + expect(role=…) checks (checks.test.ts needs chrome)
npm run build                                                           # dist/agentsurf.mjs
```

Targeted browser checks to add or run by hand (each a short `.aw` test against a local page; none exists yet):

1. Content filled 120 ms after load: `open(); expect('Students')` passes with one `wait` + one `read` (trace:
   `poll:expect×1`, `wait` < 100 ms).
2. Same page with `AGENTSURF_TEST_EVENTWAIT=0`: `wait 250`.
3. A ticker that mutates every 16 ms plus late content at 600 ms: the expect passes, and the number of `changed`
   probes stays under ~15 (back-off works).
4. `click('Next')` that navigates while a following `expect('Page 2')` waits: no error, passes.
5. A `pushState`-only route change: `expect(url='/b')` wakes on `navigatedWithinDocument`.
6. Text only in a `::before`: `expect('Badge')` passes within ~1 s (the FULL_READ_MS bound).
7. `expect('Nowhere', timeout=1)` fails after ~1 s with an up-to-date excerpt.
8. A field enabled 300 ms after load: `fill('Email', 'x')` waits on the `disabled` attribute change, not 100 ms steps.

Fixture A/B (the scoreboard app), five runs each, compare median wall time, CPU (`--json` → `resources`) and the trace
phase sums:

```bash
cd bench/vs-playwright
[ -d node_modules ] || npm install
PORT=4790; ss -ltn | grep -q ":$PORT " && echo "port busy, pick another"
node app/server.mjs $PORT &  echo $! > /tmp/vsp.pid          # stop later: kill $(cat /tmp/vsp.pid)
for i in 1 2 3 4 5; do
  for ew in 0 1; do
    AGENTSURF_TEST_EVENTWAIT=$ew AGENTSURF_TEST_MEMORY=0 AGENTSURF_TEST_TRACE=1 \
      node ../../dist/agentsurf.mjs test agentsurf --base http://127.0.0.1:$PORT --workers 2 2> trace-ew$ew-$i.log | tail -1
  done
done
grep -h 'trace phases' -A12 trace-ew0-1.log trace-ew1-1.log    # wait should drop sharply with ew=1
grep -c 'poll:' trace-ew0-1.log trace-ew1-1.log                # same number of polls, far less wait per poll
kill $(cat /tmp/vsp.pid)
```

Benign variants (the false-alarm record must stay 0/5), with the switch on and off:

```bash
cd bench/vs-playwright
node run.mjs --only aw --runs 3 --mutants none --benign slow,jitter,animations,restyle,toast-quick
AGENTSURF_TEST_EVENTWAIT=0 node run.mjs --only aw --runs 3 --mutants none --benign slow,jitter,animations,restyle,toast-quick
# jitter is random: repeat it ten times with the switch on before trusting it
for i in $(seq 10); do node run.mjs --only aw --runs 1 --mutants none --benign jitter | grep 'benign jitter'; done
```

Then the full scoreboard (`node run.mjs`, about 25 minutes) to confirm planted bugs are still caught (23/24) and to
update RESULTS.md. Keep the change if the median wall time drops, CPU and peak memory do not rise, and there are no
false alarms; otherwise ship it with `AGENTSURF_TEST_EVENTWAIT=0` as the default and note why.

Where to look if something goes wrong: `src/eventwait.ts` (plan and fallbacks), `src/engines/chrome/waiter.ts`
(in-page), `PageDriver.waitChange` (navigation race), and the poll sites listed above. With the trace on, a wake that
always comes back `why:'time'` on a page that does change means the change is invisible to the observer (risk 1).

## Files

- src/engines/chrome/waiter.ts (new): `installWaiter` → `__awc.mark / changed / hasText`
- src/engines/chrome/inpage.ts: the observer wakes waiters; `__awh.watchDeep` exposed
- src/engines/chrome/page.ts: boot installs the waiter; extract marks; `waitChange` + navigation wake-ups
- src/engines/chrome/checks.ts, src/types.ts: the `changed` probe (with optional locate)
- src/eventwait.ts (new): `pollPlan`, `canEventWait`, `waitForChange`, `FULL_READ_MS`, the env switch
- src/runtime.ts: text expect, target wait, `liveOn` disabled wait
- src/checks/expectloc.ts: `expectLoc` (wait + locate in one trip), `locateTarget`
- test/eventwait.test.ts (new): 22 tests, no browser
