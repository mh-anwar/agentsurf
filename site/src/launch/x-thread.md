# X thread

**1**
I made a browser for AI agents that gives them less to read.

One tool, several steps per call. On {{tasks.of}} live-web tasks: as accurate as Playwright MCP, {{agentsurf.tokens}} tokens per task instead of {{playwright-mcp.tokens}}.

{{site}}

(attach a screenshot of the side-by-side demo)

**2**
Why it matters: after every browser action, the model reads the whole conversation again, tool definitions included.

So the number of trips counts more than the size of one reply.

**3**
An agentsurf call is a short program:

open('https://books.toscrape.com'); click('Poetry'); find('£')

One trip, three steps.

**4**
What it does not do: win on speed. Median time per task was {{agentsurf.seconds}} s. Playwright MCP took {{playwright-mcp.seconds}} s and Lightpanda {{lightpanda-mcp.seconds}} s.

Accuracy is a tie between all six tools.

**5**
I ran the test myself: one small model, one run per task. Every answer is public, so you can check it.

{{tasks.raw}}

**6**
Free, MIT licensed:

npx -y agentsurf setup

The site also says when to use each of the other tools instead.
