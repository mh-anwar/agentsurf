# Public benchmark: WebVoyager and WebBench on the live web

The farm benchmark (`bench/run.ts`) grades against ground truth we control. This harness runs the
same tools on tasks someone else wrote, on real sites, so the numbers can be checked against
published work. Pass/fail comes from an LLM judge, not an exact check; read it as an estimate.

## Attribution

Tasks and reference answers are from **WebVoyager** (He et al., 2024),
<https://github.com/MinorJerry/WebVoyager>, `data/WebVoyager_data.jsonl` and
`data/reference_answer.json`, commit `5a7896738c10bfb8b9edccce6bb0e0411f8ae569`. The repository is
licensed **Apache-2.0** (checked through the GitHub license API); the license text is in
`data/LICENSE-WebVoyager.txt`. The files in `data/` are unmodified copies. The judge prompt
follows WebVoyager's evaluation criteria (full completion, answer consistent with page evidence)
but is our own text.

The third sample's tasks are from **WebBench** (Halluminate, 2025), <https://github.com/Halluminate/WebBench>, **MIT**; `data/WebBench_tasks.csv`
is an unmodified copy, its licence is `data/LICENSE-WebBench.txt`. Why this set, and the rules it was filtered by: [SAMPLE-V3.md](SAMPLE-V3.md).

## Files

| File | Purpose |
|:--|:--|
| `data/` | Vendored WebVoyager files and license |
| `sample.ts` | Builds the frozen samples (run once; refuses to overwrite) |
| `sample-v1.json` | The first sample: 136 tasks, 95 `dev`, 41 `sealed`, plus the dropped ids and reasons |
| `sample-v2.json` | The second sample, none of v1's tasks: 130 tasks, 70 `dev-v2`, 60 `sealed-v2` |
| `sample-v3.json` | The third sample, from WebBench: 60 `dev-v3`, 80 `sealed-v3`, one task per site, no site in both. Ids only, no task text |
| `sample-v3-all.json` | Every eligible sealed task of v3: 232 on 120 sites, the frozen 80 first. Split `sealed-v3-all`. Ids only |
| `webbench.ts`, `SAMPLE-V3.md` | How v3 was split, filtered, probed and drawn |
| `agreement.ts`, `LABELS-V3.md` | How runs are labelled by hand, and how well the judge agrees |
| `judge-check.ts` | Would another judge model do? Judges the labelled runs again, into a file of its own |
| `evidence.ts` | What the judge gets from a transcript |
| `power.ts` | How many tasks and repeats a difference of a given size needs |
| `run.ts` | Runner CLI |
| `builds.ts` | `--builds`: checks each build of agentsurf and runs it as its own tool |
| `store.ts` | Append-only results, the one-runner lock, what counts as a failed attempt |
| `stats.ts` | Paired differences, bootstrap intervals, verdicts |
| `shards.ts` | Splits tasks so no site is in two shards |
| `load.ts` | Measures how many shards a machine takes before timings move |
| `judge.ts` | Blind LLM judge (`claude -p --model opus`, no tools; `AW_JUDGE_MODEL` changes it) |
| `summary.ts` | `summary.md` generation (Wilson CIs, per-site, matched cells) |

## Old against new

To tell whether a change made agentsurf better, build both versions and give the runner the two files:

```
git worktree add ../old <commit before the change> && (cd ../old && npm ci)   # npm ci also builds
npm ci && npm run build
node bench/public/run.ts --builds old=../old/dist/agentsurf.mjs,new=dist/agentsurf.mjs \
  --split dev-v2 --repeats 3 --shards 4 --out bench/out/old-new
```

`summary.md` in `--out` ends with each later build against the **first one named**: per-task differences in
pass rate, input tokens, calls, total seconds and tool seconds, a 95% interval, and a verdict (`better`,
`worse` or `no difference shown`). Any number of builds can be named, one name per build. No other tool
needs to be installed for this mode.

- Before any model is called, each build must start as an MCP server, and all builds must find the same
  optional packages (`jsdom`, `unpdf`, `playwright-core`) beside them: a build copied somewhere without
  `node_modules` would be compared with one hand tied.
- A build is pinned by the hash of its program files. Rebuilding in place stops the run, and a resume with a
  different build is refused.
- Each run gets an empty `AGENTSURF_HOME` and an in-memory store, so nothing learned carries between runs or builds.
- On `dev-v3` use three repeats: with 60 tasks that shows a difference of about 7 to 11 points in accuracy; one run shows only 13 to 20. Tasks picked because an old build failed them
  (`--tasks`) are a quick look at a fix, not evidence: some would pass on a second try anyway.
- To check the harness itself, name one build twice (`a=…,b=…`): it must show no difference.

## Running

```
node bench/public/run.ts --tools agentsurf,playwright-mcp,agent-browser,browser-use \
  --split dev --limit 50 --out bench/out/public-dev50
```

Do not start it under treehouse's `heavy`: that counts every server and browser the harness starts as a job of its own and pauses them until a slot
is free, so agents run without a browser (2026-12-24, 27 rows void). For a memory limit:
`systemd-run --user --scope -p MemoryMax=12G node bench/public/run.ts …`.

Options: `--tools a,b` (any of `agentsurf, playwright-mcp, playwright-mcp-vision, chrome-devtools-mcp,
chrome-devtools-mcp-slim, agent-browser-mcp, lightpanda-mcp, agent-browser, playwright-cli, browser-use`),
`--split dev|sealed|all|dev-v2|sealed-v2|dev-v3|sealed-v3|sealed-v3-all` (default dev; `all` is v1), `--limit N`, `--sites Allrecipes,ArXiv`, `--model haiku`,
`--turns 25`, `--repeats 1`, `--timeout 300` (seconds per run), `--out dir`, `--builds name=path,…` (instead of
`--tools`), `--shards N`, `--shard i/N`, `--merge`, `--rejudge` (run the judge again on all saved rows;
with `--unjudged-only`, on those it could not judge), `--summary-only`.

Output in `--out`: `results.jsonl` (one row per tool x task x repeat, including the final answer,
the last page text the judge saw, tokens, cost, times, load, permission denials and the verdict),
`manifest.json` (fixed config, plus git HEAD, diff hash, versions for every invocation), `summary.md`,
`transcripts/` (full claude stream-json per attempt).
Finished (tool, task, repeat) triples are skipped, so an interrupted run resumes by repeating the
command. A changed sample, model, turn limit, timeout, judge model or build is refused (use a new `--out`).

### Results are append-only

- `results.jsonl` is only ever appended to. A finished cell cannot be written again, and a row that records
  no run at all is refused.
- `runner.lock` refuses a second runner on the same directory. A lock left by a dead process is taken over.
- An attempt that says nothing about the tool (usage limit, API error, sign-in, a crashed harness, a tool that was not connected when the agent
  started) goes to
  `failures.jsonl`, not to the results, and runs again next time. Timeouts and running out of turns are
  results. Five such failures in a row stop the run.
- A task's tools are saved together: if one attempt fails that way, the others of that task and repeat are
  dropped too, so a pair was always run back to back.
- `--rejudge` appends to `rejudge.jsonl`; the newest verdict counts, the older ones stay.

### Side by side

`--jobs N` runs N tasks at a time from one list, never two of one site, so nobody waits for a slow share. Agents mostly wait for sites and for the
model: two at a time used a third of one core. Use about **one job per 1.5 threads** (6 on 8 threads, 8 on 12), less if something else runs there. Two
machines: `--shard 1/2 --jobs 6` on one, `--shard 2/2 --jobs 8` on the other, then copy the `shard-*` directories together and `--merge`. A task's runs
stay on one machine, back to back.

### Shards

`--shards N` starts N runners, each with its own sites (by registrable domain, so Google's services stay
together), in `<out>/shard-i-of-N/`, then merges them into `<out>/results.jsonl`. After an interruption run
the same command again. `--shard i/N` runs one of them by hand; `--merge` merges what is there. To run the
shards on several machines, copy the `shard-*` directories into one before merging.

**How many shards.** On an idle 12-thread machine (6 cores, i7-8700), use **4**. Measured on 2026-12-24 with
`load.ts`, which replays the tool calls agents made on 14 dev tasks with no model and compares each program's
time with its time when run alone:

| At a time | Median | p90 |
|--:|--:|--:|
| 4 | 1.03 | 1.10 |
| 6 | 1.04 | 1.27 |
| 8 | 1.09 | 1.60 |
| 12 | 1.18 | 1.89 |

A replay never waits for a model, so a lane of it loads the machine harder than a shard does; it leaves out
claude's own processes and the judge. With 14 programs, p90 is about the second worst of them. Anything else
running on the machine takes from the same budget. On another machine, measure again:

```
node bench/public/load.ts --from <a results directory> --levels 1,4,6,8
```


## Protocol

1. **Sample.** Tasks that name a year, month, calendar date, holiday or relative year are dropped
   (113 of 643; Booking and Google Flights almost entirely, since their tasks are date-bound and the
   dates are in the past). Of the rest, up to K=10 per site are drawn with a seeded RNG
   (`bench/sites/rng.ts`, seed 1), and each site's picks are split 70% `dev` / 30% `sealed`.
   Booking has 5 tasks and Google Flights 1 left. "Today"-style tasks ("top story today", "latest")
   stay in; their reference answers are stale by construction.
   The `sealed` answers were read after the run of 2026-12-22, so v1's are no longer unseen.
   **v2** (`node bench/public/sample.ts --v2`, seed 2) draws from what v1 left, under the same stale rules, sharing
   no task id and no question text with it: up to 10 per site, of which 60 in all are `sealed-v2`, dealt one site
   at a time. Booking and Google Flights have no undated tasks left, so v2 covers 13 sites. The runner does not
   print the judge's reasons for sealed tasks.
   **Use `dev` and `dev-v2` while building. Run `sealed-v2` rarely, for numbers you intend to report, do not
   read its tasks, and do not tune on it.**
   **v3** (WebBench, [SAMPLE-V3.md](SAMPLE-V3.md)) is wider: 140 sites, none of WebVoyager's, one task each, and tasks that take three steps or
   more. Its two parts share no site, so what is learned about a site on `dev-v3` cannot help on `sealed-v3`. The same rule holds for `sealed-v3`.
   `sealed-v3-all` extends the sealed part to all 232 eligible tasks, with up to five per site, so its results are resampled by site, and are given twice: on all sites and on
   the open ones. Which are open is decided first (`webbench.ts --open`); the runner refuses to start without that, and pins it together with every tool's version. Its plan:
   `bench/reports/webbench-sealed-v3/PLAN.md`.
2. **Agent.** `claude -p` with one tool allowed, same isolation as the farm benchmark
   (`bench/baselines/run-agent.ts`): empty cwd, no user settings, strict MCP config, deny by default.
   The same model drives every tool. Prompt = task text, start URL, today's date, and "When done,
   give your final answer on a line starting with ANSWER:".
3. **Order.** Task-major: all tools run on a task back to back, tool order rotated per task (and per
   repeat), tasks interleaved across sites so `--limit` still covers many sites. One runner is sequential,
   one browser at a time; shards run side by side. The judge is called after the task's runs, not between them.
4. **Judge.** A separate Opus call with no tools (Sonnet until 2026-12-22) sees: task, site, reference answer and its type
   (`golden` = must match; `possible` = an example, live data may differ), the agent's answer, and everything the
   agent's tool returned during the run (oldest first, up to 70k characters; pictures are only marked). It does not see
   the tool's name, its calls or its cost. It returns `{"verdict","reason"}`. Runs with no answer are failed without
   calling the judge. A judge call that errors twice is recorded as unjudged and excluded from pass rates (shown in the
   table).

   *Changed 2026-12-22, for every tool alike.* Before, the judge saw only the last three results within 12k characters
   and failed right answers whose evidence was on an earlier page; and it held "the most recent World Cup" to a golden
   answer from 2024. Now it sees the whole run, and a golden value that changes over time may be newer on the live
   page. `--rejudge` applies the current judge to saved runs and keeps the earlier verdicts in `judges`. Pass rates
   from before and after this change are not comparable.
   **v3 is judged by other instructions** (`judgePromptV3`), the same for every tool, because its tasks have no reference answer and many end in a page
   state. That judge also gets the address and title of the page the tool was on when the agent finished, the last three pictures the tool
   returned, and up to 240k characters of its output (80k of the last result, 40k of earlier ones), so a tool that prints much is not judged on the
   first tenth of it. What a tool prints about itself is taken out (`blind()`). The address is asked of the tool itself, in its own cheapest way,
   after the agent has finished and outside the measured time (`baselines/final-page.ts`): some tools print an address with every result and some
   never do. The runner also tells every agent on v3 not to sign in, buy, book, post or send anything. A hash of the instructions
   is in the manifest and in every verdict. v1 and v2 are judged as before.
5. **Summary.** Per tool: pass rate with a 95% Wilson interval, median/p90/total input tokens (uncached
   + cache read + cache write), cost, median wall time, median tool calls, errors, timeouts,
   permission denials. Then a per-site table and a matched-cells table (task x repeat pairs every
   tool ran and had judged); compare tools on the matched table.
6. **Time.** From the timestamps in claude's stream: *tool time* is the union of the spans from each tool call
   to its result, *model time* is the rest of the run's wall time (claude's start-up included), and *per call*
   is a call's own span. Saved in each row (`toolMs`, `modelMs`, `callMs`); median and p90 in the summary.
7. **Paired statistics.** For each later tool against the first: a task's value is its mean over the repeats
   both ran, the difference is taken per task, and the interval is a 95% percentile bootstrap over tasks
   (10,000 resamples, seeded). `better` or `worse` also needs an exact sign-flip test to give p < 0.05, because
   a bootstrap over a handful of tasks is far too sure of itself; with fewer than 6 differing tasks nothing can
   be shown. Five measures are tested without correction, so one false verdict now and then is expected.
   Repeats narrow the noise within a task; only more tasks narrow it between tasks. Agents take different paths
   from run to run: on 14 tasks, one repeat, a 2 s delay on every tool call showed clearly in the seconds, but
   the interval for input tokens was about 45% of the mean either way. Small token differences need many tasks
   and repeats.

## Tools added or changed for this harness

- **browser-use** (`browser-use` 1.0.12, PyPI, run with `uvx`, cached in `~/.cache/uv`, no system
  install). 1.x replaced the old agent MCP server. `browser-use --cli-mcp` exposes `browser_exec`
  (Python over the browser-harness CDP helpers: `new_tab`, `js`, `click_at_xy`, `page_info`, ...),
  `browser_screenshot`, `browser_login`, `browser_feedback`. None of them runs an LLM, so the same
  Claude model drives it. It is pointed at the shared Chromium: the harness starts it headless with
  `--no-sandbox` on a private debugging port and passes `BU_CDP_URL`. Telemetry is disabled by
  environment. It has no accessibility-tree or "get state" tool; the model writes JavaScript or
  Python each step, so its numbers measure that interface, not browser-use's old agent loop.
- **CLI baselines** (`agent-browser`, `playwright-cli`): the Bash allowlist now also admits
  `head tail grep sed jq wc sort uniq cut` (`CLI_PIPE_FILTERS` in `bench/baselines/tools.ts`).
  Claude Code checks each command of a pipeline, so `agent-browser snapshot | grep x` used to be
  denied. This is a convenience allowance, not a sandbox (GNU sed can write files); the cwd is
  a throwaway directory. It applies to the farm benchmark too, so older farm CLI results are not
  strictly comparable. Remaining denials seen in the smoke run came from `$` in a quoted regex
  and similar shell-expansion patterns, not from pipes.

## Limitations

- Live sites change, block headless browsers (Allrecipes returned HTTP 402 to every tool in the
  smoke run; Amazon geo/currency, Google Search and Maps may show consent walls or captchas) and
  differ by time of day and IP. A blocked task fails every tool, which lowers all rates equally but
  compresses differences. Interleaving limits drift between tools, not between runs on different days.
- The judge reads tool results as text, and each tool formats them differently (a screenshot tool's evidence is
  mostly invisible to it), so evidence quality varies by tool. Judge agreement with humans
  is not measured for v1 and v2; for v3 see `bench/reports/webbench-dev-v3-*`. Spot check with `results.jsonl` (`answer`, `lastPage`, `judge.reason`) and
  use `--rejudge` after any judge change.
- Reference answers marked `possible` are stale examples; many tasks have no single right answer.
- 136 tasks (95 dev) gives wide intervals; with ~50 runs per tool, differences under about 15
  points are within noise. Use `--repeats` for variance, not to shrink the interval on task choice.
- Single model (Haiku by default); results do not transfer to other models.
