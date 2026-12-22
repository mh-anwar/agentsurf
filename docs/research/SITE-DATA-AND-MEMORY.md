# The data behind a page, and memory of a site (2026-12-22)

Two published ideas, built and measured here. Result: `data()` is on (fewer calls on questions about long script-built
lists, not fewer tokens; no change on the rest). Site memory works but saved nothing on our benchmark, so it is **off by
default** (`AGENTSURF_MEMORY=1`).

## What the papers say (read in the PDFs)

- **Beyond Browsing** (arXiv 2410.16464). WebArena, GPT-4o: browsing 14.8%, API only 29.2%, both 38.9% (Table 2). 35.8% is
  the abstract of the earlier arXiv versions; the current abstract and PDF both say 38.9%. The APIs were not found by the agent: the
  authors looked up official documentation, had GPT-4o write some, and added 13 Reddit endpoints themselves (9.4% → 18.9%
  there). Half of 100 sampled tasks could not be done with APIs alone. So the gain is that of *documented* APIs.
- **Internal APIs Are All You Need** (2604.00694, Unbrowse). 94 domains, 3.6× mean and 5.4× median speed-up of a cached route
  over Playwright (950 ms against 3,404 ms). That is latency of a warmed cache, with tasks left out where the two outputs
  differed; no agent and no success rate is measured. Cold start has a median of 8.2 s.
- **Agent Workflow Memory** (2409.07429). WebArena 35.5% against 23.5% for BrowserGym (+12.0 points, +51.1% relative), 5.9
  against 7.9 steps (Table 1). The steps are those of their own text-only BrowserGym run, which scored 15.0%. Workflows made by a
  rule do as well as by a model (35.6% / 35.5%, Table 5), so ours are derived by rule. As callable actions they were used in
  18.5% of tasks, and fixed sequences break on dynamic pages (§5). Success is judged by a model, so a wrong verdict can store a bad workflow.

## What we took

| | Built | Left out, and why |
|:--|:--|:--|
| Data | `data()` (src/pagedata): JSON the page's script got with GET, in the light script engine and Chrome; same origin and path asked again with another query, by the page | POST and GraphQL over POST; endpoints the page has not used; replay without a page |
| Memory | src/sitemem: the address a run that worked ended on, values taken out; one line at the next session's `open()` | step sequences: their targets are page text, which must not get into a hint, and replaying them is what the paper reports as brittle |

Limits on memory, in short: success is judged from what steps returned, never from the agent's claim; no typed values, page text,
ids or signed-in sessions; per tenant; a failing address is dropped. A site can still place a few short words of its own
address in a hint shown on that site; words that read like an instruction are refused, by a list that is not complete.

## Measured

Claude Haiku, `bench/run.ts`, 34 tasks (shop, spa, news, docs, hard, bank; not forms, misc, untrusted), 2 repeats, seed 8.
Warm: one pass with seed 7 fills the store, then seed 8 is measured with what was learned (`AW_BASELINE_STORE`). The baseline keeps its atlas too.

| | Passed | Calls | Input tokens |
|:--|--:|--:|--:|
| before, cold | 68/68 | 218 | 1,988,253 |
| with `data()`, cold | 67/68 | 221 | 2,034,583 |
| before, warm | 68/68 | 213 | 1,955,365 |
| with both, warm | 68/68 | 215 | 1,986,047 |

Neutral: an earlier build of the same feature gave 205 calls cold and 228 warm, so differences of this size are noise. In the 36 warm
runs that were shown a remembered address: 127 calls before, 126 after, 1,221,856 and 1,225,755 tokens.
The runs were made while the code was still changing: cold before the memory rule for filter forms, both before the note after
`records()` was removed and the look for a partly shown list was limited to once per page state.

The cold failure (`spa-react-add-cheapest`, also once in the earlier build) is not from this change: after
`records(pages=…)` the page is on page 2, and `click('Add to cart', near='<a name on page 1>')` presses another row's button
without a word. The baseline code does the same in a scripted replay.

Four questions **we wrote to suit `data()`** (cheapest of the whole store, count under $150, most reviewed, rated 4.5+, all on
/spa/), 3 repeats:

| | Passed | Calls | Input tokens | Runs using data() |
|:--|--:|--:|--:|--:|
| seed 8, before | 12/12 | 63 | 530,901 | |
| seed 8, only named in the tool description | 12/12 | 59 | 468,622 | 1 |
| seed 8, with the line about a partly shown list | 12/12 | 46 | 371,197 | 10 |
| seed 9 (not tuned on), before | 12/12 | 61 | 413,362 | |
| seed 9, final code | 12/12 | 45 | 468,860 | 8 |

About a quarter fewer calls both times. Tokens went down on one seed and up 13% on the other, all of it from "cheapest of the
store": the agent printed eight whole lists where the baseline sorted each page. The line at the right moment is what gets it used, not the description.

Live pages, by hand (`data()` on the pages of six dev WebVoyager tasks; no agent runs, nothing from `sealed`): **it helped on
none.** Hugging Face, ESPN, BBC and Apple have their lists in the HTML and load settings and trackers as JSON; Coursera uses
POST; GitHub's contributors are one 10 MB answer, over our 2 MB limit. Outside the benchmark it does what it should on crates.io
(`data('crates', page=3)`: 10 of 65,115 rows). Memory kept sensible addresses on arXiv, GitHub, Coursera and the
Cambridge Dictionary, for example `/search?q={q}&type=repositories&s={s}&o={o}`; whether agents gain from them was not measured.

## Costs

16 tokens in the tool description. The look for a partly shown list takes about 30 ms in Chrome with 1.4 MB of JSON, 6 ms in the light engine,
once per state of a page.
