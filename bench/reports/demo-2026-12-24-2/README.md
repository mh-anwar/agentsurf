# The website's demonstration, 2026-12-24, second recording

One task, given to the same model with one tool each: once with agentsurf, once with Playwright MCP.

> On https://books.toscrape.com, which book in the Poetry category is the cheapest, what does it cost, and how many copies are in stock?

**How it was recorded.** `node bench/demo/run.ts --repeats 5`: Claude Haiku through `claude -p`, no other tools, five runs per tool, alternating,
on a calm machine (load 0.6 on 24 cores). The run shown is each tool's median by input tokens. Playwright MCP ran with its defaults plus
`--headless --isolated`. agentsurf at `60cc0d7`.

It replaces a recording made earlier the same day with an older build on a busy machine (medians: 29k tokens and 22 s for agentsurf, 64k and
14 s for Playwright MCP; in the git history). The task is the same. It was recorded once and is used as it came out.

- `runs.jsonl`: all ten runs, with every call, every reply and the tokens the model read in each turn.
- `agentsurf.json`, `playwright-mcp.json`: the two runs shown.

"Tokens read" is the provider's own count of input tokens, added up over the turns. Every turn reads the whole conversation again, so
most of them come from the cache at a lower price. `replyTokens` is counted with o200k.

**Limits.** One easy task on a practice shop, so the seconds say little about speed in general. All ten runs named the right book, price and
stock. The agentsurf run shown spent a turn looking for a "next" page that does not exist, and in passing named the wrong book as second
cheapest, which was not asked.
books.toscrape.com exists for scraping practice, which is why its text can be published here.
