# What the Lightpanda engine tier buys agentsurf itself (ablation, 2026-12-10)

**Question.** agentsurf has a "light slot", the cheap script engine between plain HTTP and a real browser. By default it is `ghost`; `AGENTSURF_LIGHT=lightpanda` fills it with Lightpanda instead. Does that change cost, speed or reach? Lightpanda's own MCP server is included again, so all three arms share the machine and the hour.

n=6, one run per arm and task. This cannot show a success difference; read the pass counts as noise.

## Setup

- **Machine:** giedi-prime (8 cores), shared with other projects. `uptime` before the run: load 5.61 / 2.91 / 1.53 (1 / 5 / 15 min); after: 9.07 / 10.95 / 6.60. Other jobs were using the machine, so wall times are noisy.
- **Code:** agentsurf commit 1dfe133 (branch `push/lightpanda`; it adds the `agentsurf-lightpanda` variant in `bench/baselines/tools.ts`). Uncommitted working-tree changes were not included. Lightpanda 1.0.7 at `~/.cache/agentsurf-lightpanda/1.0.7/`; Chromium 1248 (Playwright build).
- **Tasks, agent, judge:** as in [../webvoyager-lightpanda-2026-12-10/README.md](../webvoyager-lightpanda-2026-12-10/README.md): first 6 tasks of the frozen `dev` split, `claude -p` with Haiku, 25 turns, 300 s, one browser tool per run, blind Sonnet judge. Harness: [bench/public](../../public/README.md). Order rotated per task, one run at a time.
- **Arms:**
  - `agentsurf`: `node src/cli.ts mcp`, env `AGENTSURF_STORE=memory:`, `AGENTSURF_ALLOW_PRIVATE=1`. Light slot = ghost.
  - `agentsurf-lightpanda`: same, plus `AGENTSURF_LIGHT=lightpanda` and `AGENTSURF_LIGHTPANDA=<binary>`.
  - `lightpanda-mcp`: `lightpanda mcp`, default arguments, telemetry off.
- Command: `node bench/public/run.ts --tools agentsurf,agentsurf-lightpanda,lightpanda-mcp --limit 6 --out bench/out/public-lp-ablation` (about 8 minutes).

## Results

Each cell: verdict, input tokens (uncached + cache read + cache write), tool calls, wall time.

| Task | agentsurf | agentsurf-lightpanda | lightpanda-mcp |
|:--|:--|:--|:--|
| Allrecipes--30 | fail, 39,532 tok, 5 calls, 16 s | fail, 59,398 tok, 7 calls, 15 s | fail, 979,728 tok, 25 calls, 48 s |
| Amazon--15 | pass, 55,413 tok, 4 calls, 34 s | fail, 251,132 tok, 12 calls, 88 s | pass, 259,631 tok, 13 calls, 28 s |
| Apple--18 | pass, 50,207 tok, 7 calls, 30 s | pass, 56,490 tok, 6 calls, 27 s | pass, 103,932 tok, 4 calls, 14 s |
| ArXiv--8 | pass, 27,872 tok, 4 calls, 8 s | pass, 28,283 tok, 3 calls, 9 s | pass, 101,860 tok, 4 calls, 16 s |
| BBC News--12 | pass, 37,703 tok, 4 calls, 9 s | pass, 27,177 tok, 3 calls, 13 s | fail, 78,933 tok, 4 calls, 11 s |
| Booking--43 | pass, 45,240 tok, 3 calls, 36 s | pass, 76,744 tok, 5 calls, 30 s | pass, 145,350 tok, 8 calls, 23 s |

| Arm | Passed | Median input tok | Total input tok | Median calls | Total calls | Median wall | Total wall | Agent cost |
|:--|:-:|--:|--:|--:|--:|--:|--:|--:|
| agentsurf | 5/6 | 42,386 | 255,967 | 4.0 | 27 | 23 s | 132 s | $0.020 |
| agentsurf-lightpanda | 4/6 | 57,944 | 499,224 | 5.5 | 36 | 21 s | 183 s | $0.027 |
| lightpanda-mcp | 4/6 | 124,641 | 1,669,434 | 6.0 | 58 | 20 s | 140 s | $0.071 |

## Engine tags seen in the agentsurf transcripts

Counted with grep over the tool results (not by the harness). agentsurf prints a tier tag in the page header only when the page was served by the real browser; pages with no tag came from the cheaper tiers, and the transcripts do not say whether that was wire, ghost or Lightpanda.

| Arm | `[chrome]` tags | `[ghost]` / `[lightpanda]` tags | "re-opened with the lightpanda engine" notes |
|:--|--:|--:|--:|
| agentsurf | 6 (Amazon 3, Booking 3) | 0 | 0 |
| agentsurf-lightpanda | 7 (Amazon 2, Apple 1, Booking 4) | 0 | 1 (Apple: "scrolling loads more on this page") |

So in both arms Amazon and Booking were finished in Chrome, and Apple needed it once in the Lightpanda arm. Whether a given untagged page was ghost or Lightpanda is not recoverable from the transcripts.

## What it shows

- **No clear gain from Lightpanda in the light slot here.** The Lightpanda arm used more input tokens (median 58k vs 42k, total 499k vs 256k) and more calls (36 vs 27). Most of the total gap is one task, Amazon (251k vs 55k).
- **Amazon is where it hurt.** The Lightpanda arm's run hit Amazon's human-verification checkpoint at add-to-cart (a note shows `/` redirecting to a `?bm-verify=` URL) and ended with an empty cart after 12 calls and 88 s. The default arm added an item in 4 calls. With one run each we cannot say the Lightpanda user agent caused this; the agentsurf arm hit the same wall on 2026-12-10 earlier in the day.
- **Allrecipes: no difference.** Both agentsurf arms got HTTP 402 on recipe pages (5 times in the Lightpanda arm, once in the default arm) and failed. In the earlier sample only Lightpanda MCP got Allrecipes pages; this time it did not pass either.
- **Escalations to Chrome stayed about the same** (6 vs 7 tagged pages). The one extra route was Apple, where the page asked for scroll-loaded content and was re-opened with the Lightpanda engine.
- **Where Lightpanda was neutral or slightly better:** ArXiv and BBC News were as cheap as the default arm (BBC 27k vs 38k tokens, 3 vs 4 calls). Wall time was within a few seconds on every task but Amazon, on a machine whose load went from 5.6 to 9.
- **agentsurf with either light engine stayed 2-4x below Lightpanda MCP on input tokens** (total 256k and 499k vs 1.67M), the same pattern as the earlier report.

## Limits

n=6, one run per arm and task, one day, a shared and loaded machine. The pass counts (5/6, 4/6, 4/6) are within noise; the judge sees only the last tool text. The `agentsurf` arm passed Amazon here and failed it in the earlier sample, which shows how much that one task moves between runs.

## Files

`results.jsonl`, `manifest.json`, `summary.md` (harness output). Transcripts stay in `bench/out/public-lp-ablation/transcripts` on giedi-prime (gitignored).
