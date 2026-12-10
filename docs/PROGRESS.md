# Agentweb progress

## 2026-12-10: Lightpanda push (branch `push/lightpanda`, not pushed) — HANDOFF, in progress

Goal: Lightpanda (github.com/lightpanda-io/browser, Zig + V8, no layout or pixels, AGPL-3.0) as an engine tier driven
over CDP by the chrome engine; "Lightpanda MCP" as a WebVoyager competitor column; tests and docs.
Rules kept: their release binary is downloaded and run as a separate process (never bundled or linked);
`LIGHTPANDA_DISABLE_TELEMETRY=true` is forced in code on every launch; the installed copy in ~/.local/share/agentweb
and every agent config were not touched; agentweb stays optional.

### First probe (lead, 14:55)
- Lightpanda 1.0.7 (sha256 9554918…3a4d16 for x86_64-linux), cached at ~/.cache/agentweb-lightpanda/1.0.7/.
- The unchanged chrome engine pointed at `lightpanda serve` (AGENTWEB_CDP=ws://…) opened Hacker News in 1.3 s wall
  and ran open+fill+press Enter+find on Wikipedia in 3.7 s. Ghost on HN: 2.0 s wall, 3.3 s CPU. The Lightpanda
  server was 12 MB idle and 56 MB after two sites.
- Lightpanda ignores `Emulation.setUserAgentOverride` when the UA contains "Mozilla", so sites see `Lightpanda/1.0`.
  Link names on HN differed from Chrome's (layout-free name heuristics).

### Fable advisors (round 1)
- **Architecture:** add the tier and reuse `createChromeEngine` with a capability profile (`EngineCaps`), launched
  through a `launch.ts` branch so Pool's relaunch and idle shutdown work. Route steps that need a missing capability
  to chrome *before* dispatch (`needCap`), with an engine-side `unsupported` throw as a backstop. One "light" slot
  (ghost or lightpanda), never two light rungs in a row. Default stays ghost until measured. Blocking risks: the
  guard (Fetch interception) must be verified; a TCP CDP port lets any local user read cookies; the UA changes when a
  session moves between tiers.
- **Agent experience:** never download inside a `web` call; an explicit install command plus an opt-in setup flag;
  pinned tag + sha256; `[lightpanda]` in the page header, nothing added to the tool description; a silent
  escalation; skip Lightpanda for sessions with sign-ins; for the benchmark, run their MCP as shipped, interleaved,
  add an agentweb lightpanda-on/off ablation, report per-site and blocked counts, don't claim success wins at small n.
- **Risk/testing** (probed the real binary):
  - Fetch interception pauses documents, subresources, XHR/fetch, beacons, EventSource and redirect hops, so the
    guard holds. WebSocket upgrades are not paused.
  - A refused navigation leaves an empty page. Redirect hops have no `redirectedRequestId`.
    `Network.setBlockedURLs` fails with MissingField.
  - One browser context per CDP connection, so use one connection per session. Cookies are isolated between
    connections. The default connection cap is 16.
  - Always pass `--load-resources stylesheet` (external CSS is off by default, so CSS-hidden text reads as
    visible), `--block-private-networks` when private addresses are refused, `--block-cidrs` for metadata ranges,
    `--disable-metrics`. Never `--cookie-jar` or a shared cache. Use `--unix-socket` instead of TCP.
  - `getComputedStyle` lies for opacity, font-size and clip-path; geometry is invented (stacked full-width
    20 px boxes). This is the main silent-wrong risk: hidden text reaching the model.
  - Decision rule: between ghost and chrome only if it wins at least 15% of ghost's failures at no more than half of
    chrome's wall time and RSS, with zero silent wrong answers on the hidden-text and truth fixtures; it replaces
    ghost only if it also matches ghost on ghost's pages.

### Platform engineer (round 1)
- Nothing to kill. Load 2.8 on 8 cores, 20 GB free. Flagged the Fable advisors against the saved "no Fable
  delegates" rule. They were kept because the owner's push brief asks for Fable advisors explicitly; every
  builder runs on Opus or Sonnet.
- Not ours: a uoft-index `next dev -p 3211` from an old worktree has been up 1 d 10 h using about 1.5 GB.

### 15:15 restart and the new machine rules (owner)
- sietchtabr restarted at about 15:15 from overload: six project pushes ran full tsc, eslint and vitest at once
  (load 150 on 8 cores). This push's builders survived. Before the restart our WebVoyager sample had started here; it
  was stopped (two rows kept as a note: lightpanda-mcp *passed* Allrecipes--30 with 1.27M input tokens and 41 calls
  while agentweb failed it; Allrecipes refuses data-centre IPs with a Chrome UA).
- Applied: every builder wraps heavy commands in `flock /tmp/agentweb-heavy.lock <cmd>` (one heavy agentweb
  process on sietchtabr at a time); one `tsc --noEmit --singleThreaded` per chunk; only the touched test files; no
  load-polling loops. The lead runs the full gate.
- **nar-shaddaa** (user radagast, 4 cores) runs this push's timed work: checkout at
  `~/fast-work/agentweb-push-lightpanda` (git clone from a bundle of `push/lightpanda`; node_modules in the root and
  bench/baselines; Lightpanda 1.0.7 in ~/.cache/agentweb-lightpanda; Chromium 1248/1255 from Playwright; `claude -p`
  logged in). The WebVoyager sample and the placement timings run there. Results come back by git bundle.

### Engine + runtime (wave 1 done) — how to test
Commits: 1c4c31c (chrome engine: tier/caps, spawnServe, pagePerConnection, Lightpanda driver profile), be75d27
(createLightpandaEngine), 1b5454b (extract `styleRules` for Lightpanda hidden text), 9b6b252/cb7f556/8d496f3/9aeb1db
(runtime light slot, atlas, help, index), 5d0b788 (lead: js()/peek() stay in lightpanda unless they read layout;
typed `signedIn`).
- What it is: tier `lightpanda`, caps pixels/layout/coords/emulate/download/pdf = false, upload/intercept = true.
  One `lightpanda serve` per variant (normal; strict = `--block-private-networks`) on a 0700 unix socket, one CDP
  connection per session (Lightpanda allows one browser context per connection), metadata CIDRs always blocked, the
  normal in-Node guard via Fetch interception; a refused navigation fails with `policy` and the page is discarded; a
  killed process marks every session dead and restarts on the next call.
- Runtime: `light` / `AGENTWEB_LIGHT=ghost|lightpanda|auto` (default ghost: `DEFAULT_LIGHT` in src/runtime.ts is the
  one-line flip); `AGENTWEB_LIGHTPANDA_TRY_MS` (5 s); misfits per engine; skipped after wire saw a wall/challenge;
  sign-in, emulation and engine('mine') sessions never auto-use it; `needCap` moves shot/coords/upload/pdf to chrome.
- Tests: `node --test test/lightpanda.binary.test.ts test/lightpanda.process.test.ts test/lightpanda.engine.test.ts
  test/chrome.unixws.test.ts test/runtime.lightslot.test.ts` (engine tests need the binary; 56/56 on 1.0.7). Run
  them on nar-shaddaa: `~/keep/agentweb-2026-12-10/remote-check.sh '<cmd>'`.
- By hand: `AGENTWEB_LIGHT=lightpanda AGENTWEB_LIGHTPANDA=<bin> node src/cli.ts run "open('https://news.ycombinator.com'); click('new')"`
  → header `[lightpanda]`; add `shot()` → moves to `[chrome]`.
- Risks: rules inside `@media` blocks are not read by styleRules (hidden text could leak there); a proxy with
  credentials or SOCKS makes the engine unavailable; dialogs, downloads, iframes and popups were silent-wrong in the
  probe (wave 2 fixes them); `js()` that reads layout through a name not in LAYOUT_JS gets made-up numbers.

### Wave 2 (started ~15:30)
| Piece | Owner | Status |
|:--|:--|:--|
| Dialogs, downloads, iframes, popups, console on lightpanda | engine builder | building |
| End-to-end tests on the farm (light=lightpanda), parity with chrome, hidden text | test builder (Opus) | building |
| ARCHITECTURE, GUIDE, NOTICE, README bullet, `setup --with-lightpanda` | docs builder (Sonnet) | building |
| Verb table + placement timings (nar-shaddaa) → LIGHTPANDA.md recommendation | probe builder | running |
| WebVoyager sample, lightpanda-mcp vs agentweb, 6 tasks (nar-shaddaa) | bench agent (Sonnet) | running |
| Cleanup round 3 (bench scripts, extension, scripts, checks) | cleanup agent | running |
Remote runner for checks: `~/keep/agentweb-2026-12-10/remote-check.sh '<cmd>'` (rsync to
nar-shaddaa:~/fast-work/agentweb-check-<branch>, npm ci only when the lockfile changes, two lock slots, prints the
tail, exit code is the command's). Separate from the bench checkout so timed runs never see code change under them.

### WebVoyager sample: Lightpanda MCP vs agentweb (nar-shaddaa, 6 tasks; report 02f3c78 cherry-picked)
bench/reports/webvoyager-lightpanda-2026-12-10/. Haiku, 25 turns, 300 s, blind Sonnet judge, task-major, same machine.
| | Lightpanda MCP | agentweb |
|:--|--:|--:|
| Passed | 3/6 | 4/6 (noise at n=6) |
| Median input tokens per task | 225,625 | **36,883** |
| Median tool calls | 10 | **4.5** |
| Median wall | 28 s | **23 s** |
| Tool definitions (real Claude input tokens per turn) | +17,626 (40 tools) | **+1,484** (1 tool) |
Its failure modes: `interactiveElements`/`extract` results of 270–350k chars refused by the client; `acceptCookies` needs
an LLM API key; answered BBC from link text. Lightpanda's own UA got HTTP 200 on Allrecipes where agentweb got 402
(both failed the task). To check: rerun with `node bench/public/run.ts --tools lightpanda-mcp,agentweb --limit 6`
on a quiet machine; compare with results.jsonl.

### Placement measurement (probe builder, 66df7de + 6261b69; docs/research/LIGHTPANDA.md, bench/lightpanda/results/)
nar-shaddaa, one engine at a time, but a WebVoyager run shared the machine (load1 6–15 on 4 cores: trust ratios, not
absolute times).
| | chrome | lightpanda | ghost |
|:--|--:|--:|--:|
| farm pages good | 22/22 | 22/22 (text identical on 21) | 22/22 |
| farm median cold ms | 521 | 363 | 541 |
| farm engine CPU ms | 210 | 40 | 440 |
| farm engine RSS MB | 866 (summed per process, overstated) | 46 | 283 |
| live pages good | 13/13 | 9/13 (4 bot walls) | 8/13 |
| live median cold ms | 2811 | 1728 | 10624 |
**Decision (lead):** by the risk advisor's rule Lightpanda replaces ghost in the light slot (ghost stays the fallback
when the binary is missing): flip `DEFAULT_LIGHT` to `'auto'` once (1) the engine's dialog/download/iframe/popup
fixes and (2) bot-wall escalation from lightpanda (arXiv 403, Google Flights "unsupported", Reddit walls were reported
as ok pages) land, and the agentweb on/off ablation shows no loss. Lightpanda stays optional to install, so the flip
changes nothing for users who don't install it.
To re-measure on a quiet machine: `node bench/lightpanda/placement.ts` (see bench/lightpanda/README.md), check load.

### Cleanup rounds 2–5 (all reviewed)
Round 2 (7 commits: unexports in compile/usage/profiles/netcontrol, drop unused setTracing, controlLabel param, docs
ladder comment), round 3 (6: expectloc `flag()` param, bench/sites dead helpers/unexports, test params), round 4 (2:
PARITY.md path, BUILDERS.md machine facts), round 5 (05f21ba: test/farm.tasks used a hard-coded chromium-1248 and had
been **silently skipping** "chromium renders the SPA"; now uses findBrowser(), 13/13 pass). Still hard-coded to the
gone chromium-1248 on sietchtabr: bench/baselines/tools.ts:20 default and five mcp-configs JSONs (bench runs on the
remote machines, where 1248 exists; fix when the bench agent is done with tools.ts).

### Wave 3 (owner: scale up; started ~15:35) — about 18 agents
| Piece | Owner | Where heavy work runs |
|:--|:--|:--|
| Fable review squad (effort max): chrome engine diff; lightpanda module + CLI/setup; runtime light slot (may fix); extract styleRules + cleanup commits + bench fairness | 4 Fable 5.2 reviewers | giedi-prime |
| Ablation: agentweb (ghost) vs agentweb (AGENTWEB_LIGHT=lightpanda) vs lightpanda-mcp, same 6 tasks, one machine | bench agent (Sonnet) | giedi-prime |
| Fleet: ghost vs lightpanda per-session RSS/p95 at N=10/50/200; the ~120 sessions/s plateau; sqlite vs redis | fleet builder (Opus) | giedi-prime |
| `--from-playwright` conversion of the scoreboard spec, TODOs filled, catches vs hand-written | builder (Opus) | giedi-prime |
| `agentweb test` + lightpanda (# engine:, summary, pinning, layout checks never on it) | builder (Sonnet) | giedi-prime |
| DIFFERENTIATION "why not Lightpanda", bench/RESULTS.md, README numbers line | writer (Sonnet) | — |
| Area sweep workflow wf_694eeb70-b5a: wire, ghost, playwright engines, page view tokens, readers, extract, server/store, search, guard (fix + skeptic each) | 18 workflow agents, 6 at a time | nar-shaddaa / giedi-prime |
| Engine wave 2 (dialogs, downloads, iframes, popups, console), e2e tests, probe placement data, cleanup round 4 (docs) | as before | nar-shaddaa |
`remote-check.sh` now takes `AW_HOST=giedi-prime` (default nar-shaddaa, which the extensions push also uses).

### Landable-branch rule (owner, ~15:45) and merges since
The rule: every builder commits each finished piece as soon as its targeted check passes, and holds at most one unmerged item. The lead merges as builders report, not in batches, and updates this file with each merge. Big items land in slices. All running builders have been told.

| Commit(s) | What | How to test | Risk |
|:--|:--|:--|:--|
| ca44398 | `agentweb lightpanda install --from FILE` (offline, still checked against the pin; `--sha256` override is announced); status says whether the version is the tested one; installs are atomic under concurrency; uninstall removes only the managed copy | `node --test test/lightpanda.binary.test.ts` (14/14 on giedi-prime) | `--sha256` lets a user trust any file. It is printed, never silent. |
| 092ec0e | `agentweb doctor` prints one lightpanda line (version, source, tested or not, "(light slot)" when the ladder uses it); GUIDE documents `--from` | `node src/cli.ts doctor` with and without `AGENTWEB_LIGHTPANDA=<bin> AGENTWEB_LIGHT=lightpanda`. Checked: "lightpanda 1.0.7 available (AGENTWEB_LIGHTPANDA; telemetry off) (light slot)" | runs `<bin> version` only in doctor |
| 217345b, 47d91d6, 84ccf8b | E2E: test/lightpanda.runtime.test.ts (31 pass, 2 todo), test/lightpanda.parity.test.ts (25 pass, 7 todo; 15 farm pages at Jaccard 1.000 vs chrome), runtime.lightslot 23/23 | on nar-shaddaa: `remote-check.sh 'node --test test/lightpanda.runtime.test.ts test/lightpanda.parity.test.ts'` (~40 s, needs the binary and chromium) | upload stays on lightpanda (it is a capability), which is not what the brief expected; correct |
| f5229f4, 8f20c27, e777ec9, 81cbda9 | fleet: `--light ghost\|lightpanda`, `--store`, `--target stub`, CPU and loop-delay columns, lp-conns probe, cpuprof; giedi-prime report | read bench/fleet/reports/2026-12-10-giedi/*.md | giedi-prime load went 6 → 35 during the runs, so absolute latencies are noisy. The ghost-vs-lightpanda ratio was measured back to back. |
| 0cb8b77 | `--from-playwright` reads relative imports, fixtures, error watchers, Mailpit readers | builder's targeted convert tests | more slices to come |

**Fleet result (giedi-prime, light share 0.3, 6 steps/session).** This is the strongest case for flipping the light slot.

| N | ghost: sessions done, p95 ms, tree RSS peak | lightpanda: sessions done, p95 ms, tree RSS peak |
|--:|:--|:--|
| 10 | 10, 1393, 730 MB | 10, 711, 214 MB |
| 50 | 50, 5389, 2556 MB | 50, 1178, 332 MB |
| 200 | **0** (8 GB memory cap hit) | **200**, 3362, 631 MB (33 sessions/s, 1.4 cores) |

One `lightpanda serve` held 400 concurrent CDP sessions at 2.5 MB each, with no failures. The engine sets `--cdp-max-connections` to max(64, 2·contexts+8).

**E2E bugs found, and who fixes them (each lands as its own commit with a test):**
1. Hidden text leaks on lightpanda: `left:-9999px`, `top:-5000px`, `text-indent:-9999px`, and 0×0 or `height:0` boxes with `overflow:hidden`. The farm's "Skip to main content" leaks on every page. Fable reviewer 4 is fixing it in extract.ts styleRules; the parity todos become tests.
2. chrome `js('Promise.resolve(42)')` returns `{}` instead of 42. Engine builder.
3. `engine('lightpanda')` and then `engine('auto')`: the pin sticks through rec.tiers. Fable reviewer 3 (runtime.ts).
4. `/hard/shadow` opened automatically stays on wire with no prices; wire should mark it a misfit. Fable reviewer 3.
5. Frames on lightpanda: the same-origin frame's text is read only some of the time. Engine builder (iframes, wave 2).
6. `cookies()` says "not available in this build". Not a bug: there is no `cookies()` verb, and the jar is checked through the server and `js('document.cookie')` (runtime tests 451/470).

### Platform engineer (round 2, 15:25)
- After the restart every agentweb heavy command ran under `flock /tmp/agentweb-heavy.lock`; nothing outside it,
  no orphans, nothing killed. Before the restart four builders ran full `tsc` unlocked at once plus the public bench
  on sietchtabr: the pattern behind the overload.
- `tsc` is TypeScript 7.0.2 native: one `--singleThreaded` check peaks at 311 MB and takes 6 s; the default
  multi-threaded run was killed at ~300 MB while memory was full. Keep `--singleThreaded`; `--incremental` would save
  at most a few seconds (not added).
- Fixed after its report: sleep/poll loops (`while kill -0; sleep`, `until …; sleep`) replaced by background
  commands with notifications; test files are run once and their output grepped, not re-run; the probe builder's
  verb/placement runs moved to nar-shaddaa; the dead pre-restart bench output moved to
  `bench/out/aborted-sietchtabr-public-lightpanda-2026-12-10/`; the lead stops polling `task_status`.
- Measured in passing (tool-cost.ts): **Lightpanda MCP exposes 40 tools: about 9.3k tokens of definitions (17.6k
  more Claude input tokens per turn than no tools)**; agentweb's one tool is about 0.9k.

### Cleanup agent (owner's request; behaviour unchanged, each a separate commit)
Round 1, 23 commits, reviewed by the lead (diffs: 71 lines added, 185 removed; 421/421 tests of the touched modules
pass):
- dropped the unused devDependency `happy-dom` (package.json, lock, build externals);
- dropped unused `rootOf` (readers/xmlutil), `UA_SUFFIX` (search/util), `isSessionName` (server/mcp),
  `decodeBlobSync` (store/codec), the never-read `tabId` parameter of bridge `targetInfo`, two unused test imports;
- one `squash` from tree.ts instead of an identical copy in guard/actions and inline
  `replace(/\s+/g,' ').trim()` in test/runner, test/evidence, checks/expectloc;
- 13 commits removing `export` from helpers only their own file uses (bridge, checks, ghost, extract, botauth,
  net/decode, programs, readers, schedule, search/providers, server, sitemap, store, test).
Left on purpose: a `clip`/`sleep` one-liner copied in ~8 files (no shared helper exists yet), dev scripts in
scripts/ that nothing imports. **For the owner:** package.json says MIT and lists `LICENSE` in `files`, but the repo
has no LICENSE file (only NOTICE).
How to test: `git log --oneline` for the shas above; `npm test` in the full gate; `node scripts/build.mjs` (externals
changed).

### Binary and process (79dc11f) — how to test
- `node --test test/lightpanda.binary.test.ts test/lightpanda.process.test.ts` (20 pass; one test uses the real binary
  when it is in ~/.cache/agentweb-lightpanda/1.0.7/ or AGENTWEB_LIGHTPANDA, else skips).
- `AGENTWEB_HOME=/tmp/x node src/cli.ts lightpanda install` then `lightpanda status`: downloads 1.0.7 (77 MB), checks
  sha256, prints the AGPL/telemetry note. Ran by the lead on 2026-12-10: ok.
- Discovery order: `AGENTWEB_LIGHTPANDA=<path>` (`0`/`off` disables; a missing path does not fall back), the managed
  copy `~/.agentweb/engines/lightpanda/<ver>/lightpanda`, then `lightpanda` on PATH. Never downloads on its own.
- Risks: an `httpProxy` with a password is visible in `ps` (Lightpanda takes it only as a flag); if the parent is
  SIGKILLed the Lightpanda child survives (an exit hook covers normal exits); a stale socket file makes it exit with
  "address in use", hence a fresh 0700 dir per start.
- Machine note: plain `npx tsc --noEmit` was killed twice while the machine was overloaded; `--singleThreaded` completes.

### Work in flight (wave 1)
| Piece | Owner files | Status |
|:--|:--|:--|
| Shared types: `'lightpanda'` tier, `EngineCaps` | src/types.ts | done (245de73) |
| Binary: find, pinned download + sha256, `agentweb lightpanda install/status`; process start over a unix socket | src/engines/lightpanda/{binary,process,index}.ts | done (79dc11f; CLI hook in src/cli.ts by the lead) |
| Engine: chrome engine with tier/caps, spawned-server launch, WebSocket over a unix socket, guard check | src/engines/chrome/*, src/engines/lightpanda/engine.ts | building |
| Runtime: a single light slot (`AGENTWEB_LIGHT`), `needCap`, `engine('lightpanda')`, misfits per tier | src/runtime.ts, src/index.ts, src/render.ts, src/atlas | building |
| CDP coverage, verb table, ghost vs lightpanda vs chrome placement data | bench/lightpanda, docs/research/LIGHTPANDA.md | building |
| Lightpanda MCP WebVoyager column (5 tasks) | bench/baselines, bench/public, bench/reports/webvoyager-lightpanda-2026-12-10 | building |
| Cleanup (dead code, stale comments; behaviour unchanged) | areas no builder touches | running |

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
