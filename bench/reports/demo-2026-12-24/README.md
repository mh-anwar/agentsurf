# The website's demonstration, 2026-12-24

One task, given to the same model with one tool each: once with agentsurf, once with Playwright MCP.

> On https://books.toscrape.com, which book in the Poetry category is the cheapest, what does it cost, and how many copies are in stock?

**How it was recorded.** `node bench/demo/run.ts --repeats 5`: Claude Haiku through `claude -p`, no other tools, five runs per tool, alternating.
The task was chosen before the first run and not changed. The run shown is each tool's median by input tokens. Playwright MCP ran with its
defaults plus `--headless --isolated`.

- `runs.jsonl`: all ten runs, with every call, every reply and the tokens the model read in each turn.
- `agentsurf.json`, `playwright-mcp.json`: the two runs shown.

"Tokens read" is the provider's own count of input tokens, added up over the turns. Every turn reads the whole conversation again, so
most of them come from the cache at a lower price. `replyTokens` is counted with o200k.

**Limits.** One easy task on a practice shop. The machine was under heavy load, so the seconds are higher than usual for both and say little.
The agentsurf run shown wasted a turn looking for a "next" page that does not exist; it is shown as it happened.
books.toscrape.com exists for scraping practice, which is why its text can be published here.
