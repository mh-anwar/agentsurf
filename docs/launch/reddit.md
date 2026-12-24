# Reddit

**Title:** I made an MCP browser tool that takes several steps per call. Same accuracy as Playwright MCP in my test, fewer tokens, not faster

**Body:**

Disclosure: I wrote this. It is free and MIT licensed.

Most browser MCP servers have a tool for each action: navigate, snapshot, click, type. After each one the model reads the whole conversation again. agentsurf has one tool, and the agent sends several steps at once:

    open('https://books.toscrape.com'); click('Poetry'); find('£')

I ran 41 WebVoyager tasks on live sites with Claude Haiku 5.5. Medians per task:

| | Passed | Tokens | Seconds |
|:--|--:|--:|--:|
| agentsurf | 29/41 | 40k | 19 |
| browser-use | 28/41 | 58k | 24 |
| Playwright MCP | 28/41 | 109k | 16 |
| agent-browser | 27/41 | 152k | 29 |
| Lightpanda MCP | 27/41 | 158k | 13 |
| Chrome DevTools MCP | 29/41 | 185k | 19 |

The passes are a tie: it was one run per task. The gap in cost is smaller than the gap in tokens, because most of them are cached.

Install: `npx -y agentsurf setup` (add `--dry-run` to see the changes first)

Site with the recorded demo: https://mh-anwar.github.io/agentsurf/
Raw results: https://github.com/mh-anwar/agentsurf/tree/main/bench/reports/webvoyager-sealed-2026-12-22

If you try it on a site where it does badly, please tell me which one.
