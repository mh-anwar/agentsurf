# Plan for the sealed run of the third sample, written before it

Status: **not run.** Places marked `[on the day]` are filled in, committed and pushed before the first run. Nothing else changes after that.

**Question.** On tasks and sites nobody has read or tuned on, does agentsurf pass more tasks than Playwright MCP and Chrome DevTools MCP, and is that still so on
sites that refuse nobody?

## Fixed now

- **Tasks:** the 232 tasks of `bench/public/sample-v3-all.json`, split `sealed-v3-all`: every sealed task that passed the [rules](../../public/SAMPLE-V3.md), on 120 sites.
  The first 80 are the frozen `sealed-v3`, unchanged. No site is in `dev-v3` or in WebVoyager. Nobody has read them. The file holds ids only, and the runner prints neither tasks nor the
  judge's reasons.
- **Tools:** agentsurf at commit `[on the day]`, Playwright MCP `[on the day]`, Chrome DevTools MCP `[on the day]`, the last two at their newest release that day.
- **Agent:** Claude Haiku through `claude -p`, 25 turns, 300 s, one run per tool and task: 696 runs. agentsurf starts every run with an empty home and an empty memory.
- **Judge:** Claude Opus with the v3 instructions, hash `[on the day, from manifest.json]`. It does not see the tool's name. Why not Sonnet: below.
- **Machines:** two, `[on the day: threads, country]`, behind one internet address, with the same Chromium, Node and `claude`, and nothing else heavy on them. Each does half of the sites, 6 and 8 tasks side by side, never two of one site.
  The three runs of a task stay on one machine, back to back. Not under `heavy`. Load is recorded with every run. (Changed on 2026-12-25, before any run: it said one machine and two at a time, which left the machine idle and took 4.5 hours.)

## The two results named in advance

1. **Accuracy on all sites:** tasks passed, each other tool against agentsurf, task by task.
2. **Accuracy on open sites:** the same, on the tasks whose site let both a plain HTTP request and stock headless Chromium in.

Both are reported next to each other, always. If they disagree, that is the finding: the first includes getting in, the second is about working pages.

**Which sites are open is decided before the run.** On the day, on one of the machines that run the benchmark, `node bench/public/webbench.ts --open` looks at each of the 120 start pages twice with
both probes, none of the tools. A site is open if at least one of the two looks let both in: status under 400, no robot check, at least 200 characters of text in Chromium. The file
(`bench/public/data/webbench-open.jsonl`) is committed and pushed first. The runner refuses to start without it and pins its hash, so it cannot change afterwards. No task is dropped by it.

**Statistics.** A site has one to five tasks, and they rise and fall together, so sites are resampled, not tasks: a 95% bootstrap interval over sites, and a sign-flip test that turns the sign of whole
sites. "Better" or "worse" needs the interval to leave out zero and p < 0.05; anything else is reported as "no difference shown". Two results against two tools are four tests, not corrected, and that is said in the
report. Tokens, calls, seconds and cost are reported too, as descriptions, by the same method.

**What it can show.** From the variance on dev-v3, with 80% power:

| Tasks of one site correlate by | All sites: 232 tasks count as | Smallest difference | Open sites: about 170 count as | Smallest difference |
|--:|--:|--:|--:|--:|
| 0 | 232 | 10-11 points | 170 | 10-13 points |
| 0.1 | 202 | 11-12 points | 150 | 11-13 points |
| 0.3 | 161 | 13 points | 122 | 12-15 points |
| 0.5 | 134 | 14 points | 102 | 13-16 points |

The correlation is not known: dev-v3 has one task per site. So a true difference under about 10 points will probably not show, and "no difference shown" will not mean "equal". On dev-v3 agentsurf led by 13 and 17
points on all sites; on open sites it was a tie (+3 and -5).

## Rules

- **No runs are added** after seeing results, no task is left out, and no task is run again because of how it ended.
- **The result is published whatever it is**, with every row, in this folder.
- Tasks, judge instructions, statistics and the list of open sites are not changed after the first run.
- Timeouts and running out of turns are results. So is an answer that the model's own content filter blocks (song lyrics): it would block it again, and it is counted for whichever tool it happens to. An attempt is repeated only when it says nothing about the tool: a usage limit, an API error, a crash of the harness, or a tool that was not connected when the agent
  started. The rule is the same for every tool and is applied by the runner, which has not seen a verdict at that point. Such attempts are listed in `failures.jsonl`, and their number is reported for each tool.
- **Pause for a bad machine:** if more than 3% of the finished runs are timeouts (21 of 696, looked at after every 100 runs) and the load is above the number of cores, the run is paused until the machine is quiet. The rows stay.
- Interim counts of finished runs, errors and load may be looked at. Verdicts are not looked at before the last run is judged.

## Interruptions by the usage limit

The run may span several usage windows. Nothing is lost and nothing is compared across a gap:

- **The tools of one task always run back to back.** A task's three runs are saved together, in one write, or not at all. If the limit hits during the second tool, the first tool's run is dropped too, and all three run again later.
- Finished rows are never rewritten. `results.jsonl` is only appended to and flushed; a line cut off by a crash is skipped and its task runs again.
- After five failed attempts in a row each half stops by itself. **The same command continues the run**, in the same order; finished tasks are skipped.
- The runner refuses to continue if anything changed: the tasks, the open sites, the model names, the judge's instructions, the turn and time limits, a tool's version, Chromium's version, or agentsurf's source. The version of the `claude` program is recorded for every start, not pinned.
- If the limit hits while judging, the runs are saved without a verdict. They are judged afterwards with `--rejudge --unjudged-only`, from the saved page text and pictures, by the same judge.
- The transcripts are needed for that, so the output folder stays on the machine until the last verdict, and is copied to a second machine after every window.

## Why Opus judges

Judging is nearly the whole cost, so Claude Sonnet was tried on the 50 hand-labelled dev-v3 runs, with the same instructions and evidence. Opus judged them a second time as well.

| Judge | Agrees with the labels as given | Kappa | Agrees with the corrected labels | Kappa | List price for 50 |
|:--|--:|--:|--:|--:|--:|
| Opus, first time | 43 | 0.72 | 47 | 0.88 | $8.07 |
| Opus, second time | 43 | 0.72 | 47 | 0.88 | $12.51 |
| Sonnet | 43 | 0.72 | 43 | 0.72 | $6.36 |

- **As given, the two tie.** The corrected labels favour Opus: they were corrected after reading Opus's objections. So the table alone does not settle it, and 50 runs are few.
- **Opus repeats itself:** all 50 verdicts were the same the second time, in different words. Sonnet differed from it on 6, so that is not chance.
- **On those six** the page or the instructions back Opus in three (WB-2701, WB-382, WB-549), Sonnet in one (WB-1562, a wrong season in a side remark), and two can be argued either way (WB-119, WB-883). WB-549 was a close call for the
  labeller too. In WB-382 Sonnet counted sponsored items against the agent, which the instructions allow. Sonnet failed five runs that the labels pass; Opus failed two to four.
- **The saving is small:** 21% to 49% of the judging, because the same prompt cost Opus $8 one time and $12.50 the other. A second judge would also make the result hard to compare with the dev-v3 baseline.

So Opus stays.

## Cost and time

From dev-v3: 40 s a run and $0.009 for the agent; judging was $0.17 a run there and $0.25 in the repeat. For 696 runs: about 40 minutes with 14 tasks side by side, about $6 for the agents, and **$120 to $175 for judging**, at list prices.

## On the day

1. The fixes from the [failure list](../webbench-dev-v3-2026-12-24/README.md) are merged and checked on `dev-v3`. The commit is chosen and does not change again.
2. In `bench/baselines`: `npm install @playwright/mcp@latest chrome-devtools-mcp@latest`, and commit the lock file. Restart this step if either publishes a release before the first run.
3. `node bench/public/webbench.ts --open`, and commit `bench/public/data/webbench-open.jsonl`.
4. Fill in the marked places above, commit, push. Then, from that commit:

```
node bench/public/run.ts --tools agentsurf,playwright-mcp,chrome-devtools-mcp \
  --split sealed-v3-all --repeats 1 --shard 1/2 --jobs 6 --out <dir>     # on the other machine: --shard 2/2 --jobs 8
```

Then the two `shard-*` directories are copied together: `node bench/public/run.ts --merge --out <dir>`.

5. After an interruption: the same command. When all 696 are there: `node bench/public/run.ts --rejudge --unjudged-only --split sealed-v3-all --out <dir>` if any run has no verdict. The table is at the top of `<dir>/summary.md`.
