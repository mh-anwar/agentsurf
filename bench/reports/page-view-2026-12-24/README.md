# One page view and tool definitions, 2026-12-24

**Question.** How many tokens does a tool return for "open this page and show it to me", and how many do its tool definitions add to every turn?

**Setup.** `node bench/baselines/snapshots.ts --tools agentsurf,playwright-mcp,chrome-devtools-mcp,agent-browser,agent-browser-i`
opens the ten live pages of `bench/baselines/urls.live.txt` in each tool, one after the other, and counts the text each returns with one
tokenizer (o200k, a stand-in for Claude's own). `node bench/baselines/schemas.ts --tools …` lists each MCP server's tools and counts them the same way.

`snapshots.md` has the table, `snapshots.json` every step, `tool-schemas.json` every tool definition's size.

**Limits.**

- agentsurf stops at about 2,000 tokens and lets the agent ask for more; the other tools return the whole tree. This is the cost of a first
  look, not of the same amount of text.
- Playwright MCP writes the snapshot of an action to a file and returns a link, so an agent that never asks for a snapshot reads less than this.
- The times were taken on a machine under heavy load and are not used anywhere.
- One visit per page on one day. The page text is left out because it belongs to the sites.
