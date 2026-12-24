# Reddit

**Title:** I made an MCP browser tool that takes several steps per call. Same accuracy as Playwright MCP in my test, fewer tokens, not faster

**Body:**

Disclosure: I wrote this. It is free and MIT licensed.

Most browser MCP servers have a tool for each action: navigate, snapshot, click, type. After each one the model reads the whole conversation again. agentsurf has one tool, and the agent sends several steps at once:

    open('https://books.toscrape.com'); click('Poetry'); find('£')

I ran {{tasks.of}} WebVoyager tasks on live sites with {{model}}. Medians per task:

| | Passed | Tokens | Seconds |
|:--|--:|--:|--:|
| agentsurf | {{agentsurf.passed}}/{{tasks.of}} | {{agentsurf.tokens}} | {{agentsurf.seconds}} |
| browser-use | {{browser-use.passed}}/{{tasks.of}} | {{browser-use.tokens}} | {{browser-use.seconds}} |
| Playwright MCP | {{playwright-mcp.passed}}/{{tasks.of}} | {{playwright-mcp.tokens}} | {{playwright-mcp.seconds}} |
| agent-browser | {{agent-browser.passed}}/{{tasks.of}} | {{agent-browser.tokens}} | {{agent-browser.seconds}} |
| Lightpanda MCP | {{lightpanda-mcp.passed}}/{{tasks.of}} | {{lightpanda-mcp.tokens}} | {{lightpanda-mcp.seconds}} |
| Chrome DevTools MCP | {{chrome-devtools-mcp.passed}}/{{tasks.of}} | {{chrome-devtools-mcp.tokens}} | {{chrome-devtools-mcp.seconds}} |

The passes are a tie: it was one run per task. The gap in cost is smaller than the gap in tokens, because most of them are cached.

Install: `npx -y agentsurf setup` (add `--dry-run` to see the changes first)

Site with the recorded demo: {{site}}
Raw results: {{tasks.raw}}

If you try it on a site where it does badly, please tell me which one.
