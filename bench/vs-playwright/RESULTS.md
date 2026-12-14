# agentsurf vs Playwright: scoreboard

Rerun: `cd bench/vs-playwright && npm install && node run.mjs` (about 25 minutes; `--runs 1 --mutants none --benign none` for a quick look).
What is compared and how: [README.md](README.md). Newest first; losses are reported as losses.

### 2026-12-05 23:08 UTC · 5 clean runs per tool · 2 workers · 24 planted bugs · 5 benign variants

| Metric | agentsurf (0.1.0+9d7a865) | Playwright 1.65.0 |
|:--|--:|--:|
| Wall time, median (s) | 4.6 (4.5–4.8) ✓ | 6.0 (5.9–6.9) |
| CPU time, median (s) | 3.9 ✓ | 11.7 |
| Peak memory, median (MB) | 738.1 ✓ | 1789.5 |
| Clean runs passed | 5/5 | 5/5 |
| Flaky tests (pass and fail across runs) | 0/9 | 0/9 |
| False alarms on benign variants | 0/5 | 0/5 |
| Planted bugs caught | 24/24 | 24/24 |
| …with the cause named in the output | 23/24 ✓ | 22/24 |
| Failure output, median (chars) | 1368.5 ✓ | 2959.5 |
| Test code (lines) | 64 ✓ | 214 |
| Test code (characters) | 3332 ✓ | 10352 |

- agentsurf test: missed none; false alarms none; flaky none.
- Playwright Test: missed none; false alarms none; flaky none.
- Raw data: `results/raw/2026-12-05T23-08-23.json`. ✓ marks the better value.

**What to know about this table (2026-12-05).**

- **Build.** It's 25dc613; the label says 9d7a865 because the build was made just before that commit, which changed
  only defaults. Defaults were in force: event-driven waits and static same-site pinning on; prewarm, setup lookahead,
  `--lazy` and `--order longest` off; `AGENTSURF_TEST_MEMORY=0`; 2 workers. Load was 0.75 before the run and 1.62 after,
  on 8 cores.
- **Suite edits since Nov 13.** The tap-target check is now `audit='target24'`, which was added after the tap-small miss.
  It matches the Playwright harness's strict rule, and it's slightly stricter on crowded inline links. The design sweep
  uses `# after-open:`, which is where the code-size drop comes from. Setup is in-process with `# setup: import
  app/world.mjs#makeWorld`, as the Playwright suite already did. The Playwright suite and config are unchanged,
  including `trace: retain-on-failure`.
- **Failure output.** It now includes a `rerun:` line and evidence lines (failed requests and console errors), which
  is why its median rose from 1274 to 1368 chars.
- **The one cause not named (`api-500-swallowed`).** The save's 500 came before a `reload()`, and evidence covered only
  the steps since the last action. Fixed in 33c4f6a, after this table: one line on errors earlier in the test. A
  rerun of that bug with 33c4f6a was caught, with the cause named
  (`earlier, during line 33: click("Add student"): POST /api/students → 500`).
- **CPU.** The sampler under-counts spawned setup processes (the old suite and A0/A2 below). The new suite spawns none.

**How the wall-time gap closed: old build vs new, 8 shuffled rounds, one clean run per arm, load1 < 1.5 before each.**

| Arm | Build | Suite | Wall median (s) | CPU (s) | Peak MB |
|:--|:--|:--|--:|--:|--:|
| A0 | 91509aa (Nov 13) | old (`agentsurf-91509aa/`) | 7.28 | 8.66 | 861 |
| A2 | new | old | 4.72 | 4.70 | 739 |
| A3 | new | new | 4.52 | 3.82 | 743 |
| Playwright | 1.65.0 | unchanged | 5.95 | 11.71 | 1794 |

From A0 to A2, the product itself is 2.52 s faster on an unchanged suite (paired, faster in 8/8 rounds). From A2 to
A3, the suite edits save another 0.14 s. The old build never runs the new suite.

**Per switch: 11 arms × 10 rounds, arm order shuffled per round, new build and new suite, clean runs only.** All 110
runs passed 9/9. The paired column is that arm minus `def` in the same round.

| Arm | What changes | Wall median (s) | CPU (s) | Peak MB | Paired vs def (s) | Arm slower in |
|:--|:--|--:|--:|--:|--:|:--|
| def | all four on (as tested then) | 4.52 | 3.83 | 739 | | |
| −E | event-driven waits off | 6.33 | 4.00 | 741 | +1.79 | 10/10 |
| −S | same-site pinning off | 5.03 | 8.05 | 931 | +0.47 | 10/10 |
| −P | prewarm off | 4.54 | 3.84 | 740 | +0.03 | 8/10 |
| −L | lookahead off | 4.53 | 3.79 | 738 | +0.01 | 6/10 |
| off | all four off | 6.55 | 8.07 | 865 | +2.02 | 10/10 |
| +E | only event waits | 5.01 | 8.08 | 864 | +0.51 | 10/10 |
| +P | only prewarm | 6.66 | 8.27 | 934 | +2.11 | 10/10 |
| +L | only lookahead | 6.45 | 8.11 | 873 | +1.95 | 10/10 |
| lazy | `--lazy` on | 4.22 | 3.86 | 741 | −0.31 | 0/10 |
| order | `--order longest` | 4.62 | 4.01 | 731 | +0.08 | 8/10 |
| lazy+order | both | 4.28 | 4.04 | 730 | −0.27 | 0/10 |

The plan fixed its decision rule in advance: an effect counts as real only if it has the same sign in at least 9 of
10 rounds and a median of at least 0.2 s. By that rule:
- **Event waits and pinning are real** and stay on. Pinning also halves CPU and saves about 190 MB, because tests no
  longer climb through the ghost engine.
- **Prewarm and lookahead are not real**, so they're now opt-in (25dc613). On the old suite's spawned setups, lookahead
  saved 0.17 s (faster in 7/8 rounds), still under the bar.
- **`--order longest` is slightly worse** and stays opt-in.
- **`--lazy` is real (−0.31 s, about 7%)** and its correctness checks hold: 24/24 caught, 0/5 false alarms, jitter
  clean 5 out of 5 times, and `AGENTSURF_TEST_LAZY=1 npm test` green. It stays opt-in until Clockwork confirms it on
  their suite, per the plan.

With 33c4f6a and the new defaults, the full lazy check ran on this machine (`AGENTSURF_TEST_LAZY=1`, 3 clean runs, all
bugs and variants). Wall time was 4.4 s median (4.4–4.5), 24/24 bugs were caught with the cause named, there were 0/5
false alarms, and jitter was clean 5 out of 5 times.

Event waits had no false alarms in 30 benign runs, on and off: slow, restyle, animations and toast-quick once each,
plus jitter 10 times, in each mode. That ran on another machine, which is fine for correctness but not for timing.

### Corrections after the first full run (2026-11-13 00:50 UTC, same builds)

Four rows of the table below were caused by mistakes in the benchmark, not by either tool. After fixing them, the
affected variants were rerun once per tool:

| Variant | First run | Cause | Rerun: agentsurf | Rerun: Playwright |
|:--|:--|:--|:--|:--|
| benign `slow`, `jitter` | Playwright false alarm | my Playwright harness counted requests cancelled by navigation (`net::ERR_ABORTED`) as failures | pass | pass |
| `signout-broken` | both missed | the planted bug still cleared the cookie, so no browser test could see it | caught | caught |
| `axe-unnamed-button` | both missed | the "unnamed" button still had text (⇅), so it had a name | caught | caught |
| `console-error` | agentsurf missed | my agentsurf suite checked the console only at the end of the test, after a `profile()` switch (Playwright's checked each page); now `console=0` on each page. The end-of-test check losing earlier pages' errors after `profile()` is an agentsurf bug to fix | caught | caught |
| `tap-small` | agentsurf missed | **a real difference**: agentsurf's `audit='target'` applies WCAG 2.5.8's spacing exception (an 18 px button with empty space around it passes); Clockwork's and this Playwright harness flag anything under 24 px. Needs a strict rule in agentsurf | missed | caught |

**Corrected totals: bugs caught agentsurf 23/24, Playwright 24/24; false alarms 0/5 both.** Wall time is still a loss
for agentsurf (8.4 s vs 6.6 s median); CPU (−16%), memory (−52%), failure output (−57%) and test code (−70% lines)
are wins.

### 2026-11-13 00:21 UTC · 5 clean runs per tool · 2 workers · 24 planted bugs · 5 benign variants

| Metric | agentsurf (0.1.0+037b68c) | Playwright 1.65.0 |
|:--|--:|--:|
| Wall time, median (s) | 8.4 (7.6–8.6) | 6.6 (6.6–6.8) ✓ |
| CPU time, median (s) | 11.8 ✓ | 14.0 |
| Peak memory, median (MB) | 861.5 ✓ | 1801.2 |
| Clean runs passed | 5/5 | 5/5 |
| Flaky tests (pass and fail across runs) | 0/9 | 0/9 |
| False alarms on benign variants | 0/5 ✓ | 2/5 |
| Planted bugs caught | 20/24 | 22/24 ✓ |
| …with the cause named in the output | 19/24 | 20/24 ✓ |
| Failure output, median (chars) | 1274.0 ✓ | 2966.5 |
| Test code (lines) | 63 ✓ | 212 |
| Test code (characters) | 3739 ✓ | 10298 |

- agentsurf test: missed signout-broken, tap-small, console-error, axe-unnamed-button; false alarms none; flaky none.
- Playwright Test: missed signout-broken, axe-unnamed-button; false alarms slow, jitter; flaky none.
- Raw data: `results/raw/2026-11-13T00-21-30.json`. ✓ marks the better value.
