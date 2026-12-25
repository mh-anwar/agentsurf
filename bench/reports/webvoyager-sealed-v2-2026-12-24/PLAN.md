# Plan, written and pushed before the run

**Question.** On tasks nobody tuned on, how does agentsurf compare with the current browser tools for agents?

- **Tasks:** the 60 `sealed` tasks of `bench/public/sample-v2.json`, on 13 live sites. Nobody has read them, tried them or tuned on them. They
  share no task with the first sample.
- **Tools:** agentsurf at commit `23e83ff`, Playwright MCP 0.0.88, Chrome DevTools MCP 1.17.0, agent-browser 0.45.1 (CLI), browser-use 1.0.12,
  Lightpanda MCP 1.0.10: each the newest release on this day.
- **Agent and judge:** Claude Haiku through `claude -p`, 25 turns, 300 s. Claude Opus judges without seeing the tool's name.
- **Runs:** one per tool and task, all six back to back, order rotated, four shards that never share a site. A run that fails because of the
  API or a usage limit is repeated; no other run is.
- **Measures:** tasks passed, input tokens, calls, total seconds, tool seconds. Paired by task, bootstrap interval and sign-flip test, as in
  `bench/public/stats.ts`. A verdict of "no difference shown" is reported as that.
- **No second look:** the number of runs is fixed now. No runs are added after seeing results, and results are published whatever they say.

What is expected from the 70 development tasks (three runs each, 0.1.2 against `23e83ff`): 13% less time per task (p < 0.001); no difference
shown in tasks passed, tokens or calls.

```
node bench/public/run.ts --tools agentsurf,playwright-mcp,chrome-devtools-mcp,agent-browser,browser-use,lightpanda-mcp \
  --split sealed-v2 --repeats 1 --shards 4 --out <dir>
```
