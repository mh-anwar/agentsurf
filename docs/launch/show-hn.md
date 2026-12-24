# Show HN

**Title:** Show HN: Agentsurf – a browser for AI agents that takes several steps per call

**URL:** https://mh-anwar.github.io/agentsurf/

**First comment:**

When an AI agent uses a browser, most of what it reads is repetition. After every browser action, the model reads the whole conversation again, including the definitions of every tool. Ten small actions cost ten full reads.

agentsurf is an MCP server with one tool. The agent sends a short program instead of one action:

    open('https://books.toscrape.com'); click('Poetry'); find('£')

It gets back short text with numbered controls. Pages are fetched over plain HTTP first and open in Chrome only when they need to.

I compared it with five other tools on 41 WebVoyager tasks on live sites, using Claude Haiku 5.5:

- Accuracy: a tie. All six passed 27 to 29 of 41, with one run per task.
- Tokens read per task (median): agentsurf 40k, browser-use 58k, Playwright MCP 109k, agent-browser 152k, Lightpanda 158k, Chrome DevTools MCP 185k.
- Time: it is not the fastest. Lightpanda took 13 s, Playwright MCP 16 s, agentsurf 19 s.
- Cost: a smaller gap than tokens, because most of them are cached. $0.0031 per task against $0.0049 for Playwright MCP.

I ran the benchmark myself, on one day, with one small model, so please treat it that way. Every answer and verdict is in the repo: https://github.com/mh-anwar/agentsurf/tree/main/bench/reports/webvoyager-sealed-2026-12-22

It is MIT licensed and new. The site has a page for each of the other tools that says when to use that one instead. I would like to hear about sites where it fails.
