# Show HN

**Title:** Show HN: Agentsurf – a browser for AI agents that takes several steps per call

**URL:** {{site}}

**First comment:**

When an AI agent uses a browser, most of what it reads is repetition. After every browser action, the model reads the whole conversation again, including the definitions of every tool. Ten small actions cost ten full reads.

agentsurf is an MCP server with one tool. The agent sends a short program instead of one action:

    open('https://books.toscrape.com'); click('Poetry'); find('£')

It gets back short text with numbered controls. Pages are fetched over plain HTTP first and open in Chrome only when they need to.

I compared it with five other tools on {{tasks.of}} WebVoyager tasks on live sites, using {{model}}:

- Accuracy: a tie. All six passed {{tasks.lowest}} to {{tasks.highest}} of {{tasks.of}}, with one run per task.
- Tokens read per task (median): agentsurf {{agentsurf.tokens}}, browser-use {{browser-use.tokens}}, Playwright MCP {{playwright-mcp.tokens}}, agent-browser {{agent-browser.tokens}}, Lightpanda {{lightpanda-mcp.tokens}}, Chrome DevTools MCP {{chrome-devtools-mcp.tokens}}.
- Time: it is not the fastest. Lightpanda took {{lightpanda-mcp.seconds}} s, Playwright MCP {{playwright-mcp.seconds}} s, agentsurf {{agentsurf.seconds}} s.
- Cost: a smaller gap than tokens, because most of them are cached. {{agentsurf.cost}} per task against {{playwright-mcp.cost}} for Playwright MCP.

I ran the benchmark myself, on one day, with one small model, so please treat it that way. Every answer and verdict is in the repo: {{tasks.raw}}

It is MIT licensed and new. The site has a page for each of the other tools that says when to use that one instead. I would like to hear about sites where it fails.
