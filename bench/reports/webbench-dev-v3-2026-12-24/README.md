# Baseline on the third development sample, 2026-12-24

**Question.** Can a wider and harder set still tell browser tools apart on accuracy, and what does agentsurf fail at?

**Setup.** The 60 `dev-v3` tasks ([how they were drawn](../../public/SAMPLE-V3.md)): WebBench, MIT, 60 sites, one task each, none of WebVoyager's sites. One run per
tool and task, back to back in rotating order, two shards, Claude Haiku as the agent, Claude Opus as the judge, 25 turns, 300 s. agentsurf is `src/` of
`hill/leap` at `c3b1808`; Playwright MCP 0.0.88; Chrome DevTools MCP 1.17.0. 180 of 180 runs finished, 2 of them at the time limit, no failed attempts.
One machine with 8 cores in Canada, 14:41 to 15:51. Load at the start of a run: median 3.1, p90 24, because other work ran there for part of the time.
**So the seconds are for information only.** `sealed-v3` has not been run or read.

## Result

| All 60 tasks | Passed (95% interval) | Median input tokens | Total | Median calls | Seconds, median | Median cost |
|:--|:--|--:|--:|--:|--:|--:|
| agentsurf | 36 = 60% (47-71%) | 77,142 | 8.02M | 8 | 27.9 | $0.0041 |
| Chrome DevTools MCP | 28 = 47% (35-59%) | 250,545 | 24.32M | 10.5 | 26.0 | $0.0088 |
| Playwright MCP | 26 = 43% (32-56%) | 173,314 | 14.69M | 11.5 | 27.9 | $0.0076 |

Paired against agentsurf: Playwright MCP -17 points [-32, -2], p = 0.050; Chrome DevTools MCP -13 [-28, +2], p = 0.115. By our rule (p < 0.05) neither difference is shown.
Both read more tokens and made more calls (p <= 0.003).

**The lead comes from getting in, not from working pages better.** As decided before the baseline, the same table for the sites that let both a plain request and stock
Chromium in, and for the others:

| Passed | 38 sites open to both | 22 other sites |
|:--|--:|--:|
| agentsurf | 24 = 63% | 12 = 55% |
| Playwright MCP | 23 = 61% | 3 = 14% (p = 0.004) |
| Chrome DevTools MCP | 26 = 68% | 2 = 9% (p = 0.006) |

On open sites accuracy is a tie, with agentsurf at less than half the tokens. No tool passed 16 of the 60 tasks; all three passed 17; on 27 they disagreed.
WebVoyager's sample left far less room (45 to 49 of 60 for six tools).

## The judge

50 runs, mixed and shuffled, labelled by hand without the tool's name or the verdict ([guide](../../public/LABELS-V3.md), `labels.jsonl`; committed before the comparison).

| Labels | Runs | Agree | Kappa | Judge passed, label fails | Judge failed, label passes |
|:--|--:|--:|--:|--:|--:|
| as first given | 50 | 43 (86%) | 0.72 | 3 | 4 |
| 4 misreadings by the labeller corrected | 50 | 47 (94%) | 0.88 | 1 | 2 |
| only runs that were not simply refused, as first given | 34 | 27 (79%) | 0.49 | 3 | 4 |
| the same, corrected | 34 | 31 (91%) | 0.78 | 1 | 2 |

In all four corrections the evidence backed the judge. The three disagreements left are judgement calls, so its instructions were not changed and nothing was judged again.
Limits: one labeller, itself a Claude model, so shared blind spots would not show; the corrected figures were made knowing the verdicts. The judge is strict about details.

## What agentsurf failed at

All 24 failed tasks, one main cause each, most frequent first. "Seen again" means reproduced afterwards without a model.

| # | Cause | Failed tasks | What in agentsurf would fix it |
|--:|:--|:--|:--|
| 8 | **The agent stopped or settled too early**, with enough on the page | WB-2082 webmd, WB-764 history, WB-1028 linkedin, WB-115 asos, WB-1389 purdue, WB-2425 cornell, WB-2576 mdpi, WB-2176 worldbank | Mostly the model. What the tool can do: after a miss, name the next thing to try (results not opened, pages of results left, the same query on the web for this site); when a site sends the visitor to another country's site, say so at once and offer the address that search found on the original |
| 5 | **It is on the page, but agentsurf does not show it or cannot use it** | WB-122 bandcamp, WB-2555 john lewis, WB-1889 trip.com, WB-1406 radiotimes, WB-461 eventbrite | See below: five separate bugs |
| 4 | **`search()` misses the site's own search** | WB-1849 timeout, WB-608 gamerant, WB-1820 thesun, WB-1243 ny.gov | Find search behind an icon or a link to `/search`, and open it. After a search, check that the page changed and holds results |
| 4 | **The site refuses with a robot check** | WB-2071 wayfair, WB-2017 usnews, WB-1517 shein, WB-1837 tiktok | None: the site's decision. Say so in the first answer, so the agent stops sooner |
| 2 | **A filtered list looks like the whole list** | WB-892 instructables, WB-1132 menshealth | In a list of results, never leave out an item between two shown; when `records('word')` or `find()` hides rows, say how many and show the first few in page order |
| 1 | **A refusal over plain HTTP is taken as final** | WB-1562 sofascore | Status 401, 403 or 429 on opening a page, also with a JSON body: try once in Chrome |

**Site search is the first thing to build.** `search()` said "no search box found" on 12 of 60 sites: 8 of those runs failed, 4 passed. It was the main cause in three of
the eight (timeout, gamerant, thesun); in the other five (webmd, history, worldbank, tiktok, shein) it cost calls. Seen again on timeout, gamerant, thesun and tiktok; shein's box was found the second time.
Sometimes the fallback searches the whole web instead of the site (thesun, gamerant, timeout, shein), and the agent then reads other sites' pages.

The bugs behind the second and later rows:

1. **ny.gov**: `search()` reports "searched this site" but lands on the home page (`/?searchButton=...`). Seen again.
2. **bandcamp**: the search results are in the page (read with `js()`), but `view()` says "(no main content)" and `find()` finds nothing. Seen again.
3. **trip.com**: the Search button is a `div` with a click handler; `click('Search')` answers "it is text here, not a control". Ten calls later the turns ran out. Visible text that reacts to clicks should be clickable.
4. **john lewis**: after opening "All Filters" and "Brand", the brand options never appear in the output, though the page holds 28 matching controls. A cookie dialog lay over the page and clicks went through it by script.
5. **radiotimes**: `data('schedule', from=...)` kept answering with BBC Two whichever channel had been clicked, and did not say whose schedule it was.
6. **eventbrite**: the price ranges were in the data the page loaded. agentsurf mentioned `data('events')` but not that it holds fields the page does not show. Chrome DevTools MCP passed by reading them.
7. **instructables**: `find('Arduino')` showed "best 40 of 61" and dropped the third or fourth project in the middle of the list; `records()` lists it. Seen again.
8. **sofascore**: 403 with a JSON body, four times, and Chrome was never tried. Chrome gets in or meets a check that can clear by itself. The refusal was seen again.

Another tool passed 8 of the 24: menshealth, webmd, worldbank, instructables, sofascore, eventbrite, history and gamerant. Nobody passed the other 16.

## How large a sealed run must be

`node bench/public/power.ts`. The variance between tools is this baseline's; the luck of a single run is taken from the three quiet repeats of
[dev-v2](../webvoyager-dev-v2-2026-12-24/README.md), whose tasks are easier, so on v3 it may be larger and repeats worth more than shown. Smallest difference found with 80% power:

| Plan | Accuracy, all sites | Accuracy, open sites only | Time as a ratio, open sites only |
|:--|--:|--:|--:|
| 80 tasks, 1 run | 18 points | 63 tasks: 16-21 points | 63 tasks: 26-34% |
| 80 tasks, 3 runs | 15-16 points | 63 tasks: 13-18 points | 63 tasks: 20-29% |
| 232 tasks, 1 run | 10-11 points | 170 tasks: 10-13 points | 170 tasks: 15-20% |

With the 80 tasks and one run each, the chance of finding a true 10-point difference is about one in four.
To show 10 points takes 252 to 271 tasks with one run, or 185 to 204 with three. To show 20% in time takes 242 to 289 tasks on all sites, because a refused run is short; with the quieter
variance of [sealed-v2](../webvoyager-sealed-v2-2026-12-24/README.md) between tools it takes 88 to 128. The formula was checked against the real test: 232 tasks gave 71%, not 80%.

**Corrected later the same day:** the last row treats 232 tasks as independent, but they sit on 120 sites, and the tasks of a site rise and fall together. They count as about 134 to 202, so the smallest
difference is more likely 11 to 14 points on all sites and 11 to 16 on open ones. The plan has the table: [webbench-sealed-v3/PLAN.md](../webbench-sealed-v3/PLAN.md).

**Recommended.**

1. **Before anyone reads it, extend `sealed-v3` from 80 to all 232 eligible tasks** (120 sites). They passed the same rules and nobody has seen them. As a new
   file: the frozen 80 stay as they are. More tasks help more than repeats.
2. **One run per task, three tools**, 696 runs, on one quiet machine, not under `heavy`. This baseline took 70 minutes for 180 runs with two shards, so about 4.5 hours. At list prices judging cost $31 and the agents $1.63 here; expect about $120 and $6.
3. **Name two results in advance:** accuracy on all sites, and accuracy on open sites. Resample by site, not by task, since sites then give up to several tasks.
4. **Only after the fixes above**, and not for a difference under 10 points: smaller ones will not show.

## Files

`judge-sonnet.jsonl` and `judge-opus-again.jsonl` are the 50 labelled runs judged once more by each model; what came of it is in the plan of the sealed run. They change no verdict here.

`results.jsonl` has every answer, verdict and count. Page text and local paths are left out. Raw runs, with transcripts, are kept outside the repository, in `dev-v3b-2026-12-24`. An earlier attempt,
`dev-v3-2026-12-24`, is void: treehouse's `heavy` had paused the servers, and 24 of its 27 runs had no browser. The harness now refuses such runs.
