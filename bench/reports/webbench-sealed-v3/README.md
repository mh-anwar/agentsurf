# 232 unseen tasks on 120 sites, three tools, 2026-12-25

**Question.** On tasks and sites nobody has read or tuned on, does agentsurf pass more tasks than Playwright MCP and Chrome DevTools MCP, and is that still so on sites that refuse nobody?

**Answer.** Yes on all sites: 121 of 232, against 94 and 96. On the 96 sites that let everybody in, the lead is smaller and not shown.

**Setup.** As [planned and pushed before the run](PLAN.md): WebBench tasks, one run per tool and task, the three tools back to back in rotating order, Claude Haiku as the agent, Claude Opus as the judge,
which does not see the tool's name. All 696 runs finished and are here; none was added or left out. agentsurf at `56f741f`; Playwright MCP 0.0.88 and Chrome DevTools MCP 1.17.0, their newest releases that day.

## The two results named in advance

| Tasks passed | Tasks | agentsurf | Playwright MCP | Chrome DevTools MCP |
|:--|--:|:--|:--|:--|
| **All 120 sites** | 232 | **121 = 52%** (46-58%) | 94 = 41% (34-47%): -12 points [-19, -5], p = 0.002, **worse** | 96 = 41% (35-48%): -11 points [-18, -3], p = 0.006, **worse** |
| **The 96 open sites** | 175 | **100 = 57%** (50-64%) | 90 = 51% (44-59%): -6 points [-13, +1], p = 0.165, no difference shown | 91 = 52% (45-59%): -5 points [-12, +2], p = 0.225, no difference shown |

A site is open when it let both a plain HTTP request and stock headless Chromium in, looked at twice before the run. The differences are against agentsurf, with sites resampled, not tasks.

**Most of the lead comes from getting in.** On the 24 other sites agentsurf passed 21 of 57 tasks, Playwright MCP 4 and Chrome DevTools MCP 5. The plan said that a true difference under about 10 points would
probably not show on the open sites, so "no difference shown" does not mean "equal".

## What it took

| Tool | Median input tokens | Total | Median calls | Seconds, median | Seconds, mean | Tool seconds, median | Median cost |
|:--|--:|--:|--:|--:|--:|--:|--:|
| agentsurf | 73,252 | 28.7M | 7 | 32.0 | 43.9 | 19.2 | $0.0038 |
| Playwright MCP | 234,782 | 72.1M | 14 | 33.3 | 44.4 | 16.5 | $0.0086 |
| Chrome DevTools MCP | 326,204 | 99.4M | 14 | 33.0 | 47.4 | 14.9 | $0.0102 |

- **Tokens and calls:** both other tools needed more, task by task (p < 0.001): 2.5 and 3.5 times the tokens, 1.6 and 1.7 times the calls.
- **Time: no difference shown**, in the whole task or inside the tool.
- 68 tasks were passed by all three, 90 by none, 33 by agentsurf alone.

## What happened during the run

- **One pause.** After 579 finished runs the usage limit of the Claude account was reached (03:10) and both halves stopped. The same command went on at 05:28. 18 attempts that had failed because of the limit were dropped and made again,
  as planned: 4 of agentsurf, 7 of each other tool.
- **Ten verdicts were given later.** For ten finished runs the limit hit the judge. They were judged after the run from the saved pages, by the same judge with the same instructions, as planned: 4 of agentsurf, 3 of each other tool.
- Four runs reached the 300 s limit (agentsurf 1, Playwright MCP 1, Chrome DevTools MCP 2) and 35 the 25 turns (9, 10, 16). They count.

## Limits

- One run per task, one small model, one night, two machines behind one address in Canada. Live sites change, and other networks are refused by other sites.
- Two results against two tools are four tests, not corrected for.
- Load was 7.7 in the median on 8 and 12 threads: the seconds describe this run, not an idle machine.
- agentsurf started every task with an empty memory. In use it remembers which engine and search address a site needs.
- The authors of agentsurf ran this. The sample can no longer serve as unseen tasks.

`results.jsonl` has every answer, verdict and count; `manifest.json` the versions. The page text the judge saw is left out (it belongs to the sites), and so are local paths.
