# Snapshot sizes (2026-12-24T07:56:08.066Z)

Settle delay between navigation and snapshot: 3000 ms for every tool (not counted in seconds).

Cell: proxy tokens (o200k_base via gpt-tokenizer (proxy for Claude tokenizer)) / wall seconds for the step(s) in the mode. "+N img" = estimated image tokens (estimate: width*height/750 (Anthropic published approximation); "after resize" applies the documented 1568px long-edge / ~1.15MP downscale first). ⚠ = a step failed.

| URL | agentsurf | playwright-mcp | chrome-devtools-mcp | agent-browser | agent-browser-i |
|:---|---:|---:|---:|---:|---:|
| news-ycombinator-com | 1,725 / 1.2s | 11,219 / 1.7s | 8,749 / 0.9s | 7,627 / 1.0s | 5,763 / 0.4s |
| en-wikipedia-org-wiki-web-browser | 1,794 / 1.4s | 37,157 / 2.5s | 34,729 / 3.9s | 23,833 / 1.7s | 11,330 / 1.5s |
| github-com-microsoft-playwright-mcp | 1,799 / 2.0s | 23,077 / 5.0s | 34,030 / 4.6s | 19,026 / 3.8s | 11,444 / 2.6s |
| developer-mozilla-org-en-us-docs-web-api | 1,071 / 0.8s | 32,964 / 1.9s | 13,338 / 1.7s | 24,437 / 1.4s | 15,468 / 1.5s |
| books-toscrape-com | 949 / 1.0s | 8,795 / 1.3s | 6,535 / 0.9s | 6,262 / 1.2s | 2,816 / 0.3s |
| quotes-toscrape-com-js | 511 / 9.4s | 1,210 / 0.9s | 1,321 / 0.8s | 706 / 0.6s | 98 / 0.5s |
| saucedemo-com | 66 / 2.5s | 401 / 0.7s | 319 / 0.5s | 225 / 0.6s | 121 / 0.2s |
| docs-python-org-3-library-asyncio-html | 935 / 0.3s | 6,075 / 0.8s | 5,617 / 1.1s | 6,152 / 1.1s | 3,771 / 0.5s |
| arxiv-org-abs-2410-16464 | 886 / 0.5s | 4,574 / 0.9s | 3,454 / 1.0s | 2,607 / 0.7s | 1,410 / 0.5s |
| bbc-com-news | 1,827 / 0.4s | 14,068 / 4.6s | 11,131 / 11.3s | 9,273 / 9.9s | 6,808 / 1.7s |
| **median (ok runs)** | 1,010 / 1.1s | 10,007 / 1.5s | 7,642 / 1.1s | 6,945 / 1.1s | 4,767 / 0.5s |

- **playwright-mcp**: Playwright MCP: browser_navigate + browser_snapshot (navigate returns page info and a link to a snapshot file; browser_snapshot returns the tree inline)
- **chrome-devtools-mcp**: Chrome DevTools MCP: navigate_page + take_snapshot
- **agent-browser**: agent-browser: open + snapshot
- **agent-browser-i**: agent-browser: open + snapshot -i (documented interactive-only variant)
- **agentsurf**: agentsurf: web({run: "open('URL')"}) (one call, default budget (2000 tokens); escalates to a browser only when needed)

Browser launch (ms): {"playwright-mcp":{"ms":5976},"chrome-devtools-mcp":{"ms":7473},"agent-browser":{"ms":3370},"agentsurf":{"ms":2038}}
