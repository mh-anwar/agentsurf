# WebVoyager, second sealed sample, six tools, 2026-12-24

**Question.** On tasks nobody tuned on, how does agentsurf compare with the current browser tools for agents?

**Setup.** As [planned and pushed before the run](PLAN.md): 60 tasks, 13 live sites, one run per tool and task, six tools back to back in
rotating order, Claude Haiku as the agent, Claude Opus as the judge, which does not see the tool's name. 360 of 360 runs finished; none was
repeated, added or left out. agentsurf at `23e83ff`; the others at their newest release that day.

| Tool | Passed (95% interval) | Median input tokens | Total | Median calls | Seconds, median | Seconds, mean | Tool seconds, median | Median cost |
|:--|:--|--:|--:|--:|--:|--:|--:|--:|
| agentsurf | 48/60 (68-88%) | 30,444 | 2.90M | 4 | 13.0 | 14.8 | 5.2 | $0.0025 |
| browser-use 1.0.12 | 47/60 (66-87%) | 57,281 | 5.48M | 6 | 20.4 | 28.9 | 7.7 | $0.0035 |
| Playwright MCP 0.0.88 | 45/60 (63-84%) | 95,164 | 9.80M | 6 | 12.6 | 19.4 | 3.2 | $0.0049 |
| Chrome DevTools MCP 1.17.0 | 48/60 (68-88%) | 147,885 | 13.18M | 7 | 13.3 | 16.9 | 3.2 | $0.0064 |
| Lightpanda MCP 1.0.10 | 49/60 (70-89%) | 164,078 | 13.86M | 7 | 13.4 | 20.5 | 2.8 | $0.0059 |
| agent-browser 0.45.1 (CLI) | 45/60 (63-84%) | 175,294 | 13.46M | 9 | 22.9 | 29.8 | 4.8 | $0.0077 |

Paired task by task, each tool's mean against agentsurf's. "Worse" needs a bootstrap interval without zero and a sign-flip test with p < 0.05:

| Against agentsurf | Passed | Input tokens | Calls | Total seconds | Tool seconds |
|:--|:--|:--|:--|:--|:--|
| Playwright MCP | -5 pts, no difference shown (p=0.549) | +238%, **worse** (p<0.001) | +86%, **worse** (p<0.001) | +31%, no difference shown (p=0.056) | +29%, no difference shown (p=0.267) |
| Chrome DevTools MCP | 0 pts, no difference shown (p=1.000) | +355%, **worse** (p<0.001) | +97%, **worse** (p<0.001) | +14%, no difference shown (p=0.100) | -20%, no difference shown (p=0.060) |
| agent-browser | -5 pts, no difference shown (p=0.607) | +364%, **worse** (p<0.001) | +129%, **worse** (p<0.001) | +100%, **worse** (p<0.001) | +90%, **worse** (p=0.003) |
| browser-use | -2 pts, no difference shown (p=1.000) | +89%, **worse** (p<0.001) | +54%, **worse** (p<0.001) | +95%, **worse** (p<0.001) | +132%, **worse** (p<0.001) |
| Lightpanda MCP | +2 pts, no difference shown (p=1.000) | +378%, **worse** (p<0.001) | +94%, **worse** (p<0.001) | +38%, **worse** (p=0.014) | +18%, no difference shown (p=0.498) |

- **Accuracy is a tie.** All six passed 45 to 49 of 60.
- **agentsurf read the fewest tokens and made the fewest calls**, against every tool, p < 0.001.
- **Time: no tool was shown to be faster.** The medians of agentsurf, Playwright MCP, Chrome DevTools MCP and Lightpanda lie within a second of each
  other. The means differ more, because the others had more long runs. agent-browser, browser-use and Lightpanda were shown to be slower on average.
- **The time goes to different places.** agentsurf spends more of it in the tool (5.2 s in the median, against 2.8 to 3.2 s for Lightpanda, Playwright
  MCP and Chrome DevTools MCP) and less of it in the model.
- **Allrecipes** refused agentsurf and three others (HTTP 402) on all five tasks. Lightpanda passed all five, agent-browser two. Without that site
  agentsurf passed 48 of 55 and Lightpanda 44 of 55; this split was not planned and is only a description.
- **Nobody passed** GitHub--13 and Huggingface--10.

## Limits

- One run per task, one small model, one day, one machine in Canada. Live sites change from hour to hour.
- Five measures against five tools are 25 tests; about one false "worse" or "better" is to be expected.
- Three tools answered Wolfram Alpha--0, a small sum, without opening a page. They were connected, and the runs count.
- agent-browser had 9 shell commands refused by the harness's permission list (bench/public/README.md), which may have cost it calls.
- agentsurf started every task with an empty memory. In use it remembers which engine and search address a site needs.
- The authors of agentsurf ran this. The sample is now read, so it can no longer serve as unseen tasks.

`results.jsonl` has every answer, verdict and count; `manifest.json` the versions. The page text the judge saw is left out (it belongs to the
sites), and so are local paths. The run of two days earlier, with an older version: [2026-12-22](../webvoyager-sealed-2026-12-22/README.md).
