# WebVoyager, sealed split, six tools, 2026-12-22

**Question.** On tasks nobody tuned on, how do the current browser tools for agents compare?

**Setup.** The 41 `sealed` tasks of the frozen sample ([bench/public](../../public/README.md)), 14 live sites, one run per tool and
task, tool order rotated, three groups of sites at a time on one machine in Canada. Agent: Claude Haiku through `claude -p`, 25 turns,
300 s, one tool each. agentsurf at `cd75817`, committed and tested before the run; the other tools at their newest release that day.
Judge: Claude Opus, which sees the task, the reference, the answer and what the tool returned, not the tool's name.

| Tool | Passed (95% interval) | Median input tokens | Total | Median calls | Median seconds | Ended early |
|:--|:--|--:|--:|--:|--:|--:|
| agentsurf | 29/41 (56-82%) | 40,023 | 2.98M | 4 | 19.4 | 0 |
| browser-use 1.0.12 | 28/41 (53-80%) | 57,621 | 4.06M | 6 | 24.3 | 2 |
| Playwright MCP 0.0.88 | 28/41 (53-80%) | 108,585 | 6.86M | 8 | 16.4 | 1 |
| agent-browser 0.45.1 (CLI) | 27/41 (51-79%) | 152,350 | 9.75M | 9 | 28.9 | 4 |
| Lightpanda MCP 1.0.10 | 27/41 (51-79%) | 158,329 | 7.63M | 6 | 12.7 | 0 |
| Chrome DevTools MCP 1.17.0 | 29/41 (56-82%) | 185,204 | 11.86M | 9 | 18.7 | 2 |

- **Accuracy is a tie.** The intervals overlap almost entirely.
- **agentsurf read the fewest tokens.** Task by task, browser-use read less on 8 of 41; no other tool did on more than 2.
- **Lightpanda and Playwright MCP were faster** by the median.
- **Allrecipes** answered HTTP 402 to every Chromium-based tool and let Lightpanda in: 3 of Lightpanda's 27.
- **Nobody passed** Apple--14, Coursera--8, GitHub--40, Google Search--19 and Huggingface--16.

## Limits

- One run per task and one small model on one day. Live sites change from hour to hour.
- agent-browser had 7 shell commands refused by the harness's permission list (see bench/public/README.md), which may have cost it calls.
- The authors of agentsurf ran this. Verdicts were read for agentsurf's failures and for runs that ended early; none was changed.
- The answers of this split have now been read, so it can no longer serve as unseen tasks. The next comparison needs a new sample.
- On the 95 `dev` tasks, single runs of agentsurf during this work gave 75/95 before the changes and 67/95 midway (Sonnet judge): one
  run moves by many tasks, and we do not claim an accuracy gain from them.

`results.jsonl` has every answer, verdict and count. The page text the judge saw is left out (it belongs to the sites), and so are local paths.
