# WebVoyager sample, 2026-12-10: why not just use Lightpanda?

**Question.** Lightpanda ships its own MCP server (`lightpanda mcp`). Why use agentsurf instead?

This is a small run: 6 tasks, one run per tool and task. It cannot show a success difference. It does show how much each tool costs.

## Setup

- **Machine:** nar-shaddaa (4 cores). Run on 2026-12-10.
- **Tasks:** the first 6 tasks of the frozen `dev` split, spread over 6 sites (WebVoyager, He et al., 2024, Apache-2.0). Harness: [bench/public](../../public/README.md).
- **Agent:** `claude -p` with Haiku, 25 turns, 300 s per task, exactly one browser tool, run in isolation.
- **Judge:** a blind Sonnet judge. It sees the task, the reference answer, the agent's answer and the last tool text, not the tool name.
- **Lightpanda MCP:** Lightpanda 1.0.7. Launched as `lightpanda mcp` with no other arguments (all 40 tools, stdio, default user agent). Only `LIGHTPANDA_DISABLE_TELEMETRY=true` is set. It uses its own engine (V8 and libcurl), not Chromium.
- **agentsurf:** `node src/cli.ts mcp` at commit b0cde45, env `AGENTSURF_STORE=memory:` and `AGENTSURF_ALLOW_PRIVATE=1`. It uses Chrome for Testing 156.0.8078.4 when it needs a real browser.
- Tools ran task by task, order rotated, one browser at a time. Full launch commands and versions are in `manifest.json`.

## Results, same tasks, same hour

| Task | Lightpanda MCP: verdict | input tok | calls | wall | agentsurf: verdict | input tok | calls | wall |
|:--|:-:|--:|--:|--:|:-:|--:|--:|--:|
| Allrecipes--30 | fail | 842,655 | 24 | 66 s | fail | 34,323 | 5 | 20 s |
| Amazon--15 | fail | 699,087 | 21 | 52 s | fail | 100,177 | 7 | 57 s |
| Apple--18 | pass | 167,304 | 6 | 16 s | pass | 47,616 | 5 | 13 s |
| ArXiv--8 | pass | 69,973 | 3 | 11 s | pass | 31,699 | 3 | 10 s |
| BBC News--12 | fail | 56,248 | 2 | 9 s | pass | 39,442 | 4 | 27 s |
| Booking--43 | pass | 283,946 | 14 | 40 s | pass | 31,412 | 2 | 30 s |
| **Passed** | 3/6 | | | | 4/6 | | | |
| **Median** | | 225,625 | 10 | 28 s | | 36,883 | 4.5 | 23 s |
| **Total** | | 2,119,213 | 70 | 194 s | | 284,669 | 26 | 158 s |

Cost at list prices: Lightpanda MCP $0.06, agentsurf $0.02 (6 runs each). Pass rates are 50% [19%-81%] and 67% [30%-90%]. The intervals overlap almost entirely, so this run does not support a claim about success.

Input tokens are uncached, cache read and cache write added together, as in the earlier reports. Lightpanda's median is about 6x agentsurf's and its total about 7x.

## Tool-definition cost (`tool-cost-lightpanda.json`)

| Arm | Tools | Definition size | Proxy tokens (o200k) | Claude input tokens added |
|:--|--:|--:|--:|--:|
| Lightpanda MCP | 40 | 41,201 bytes | 9,317 | 17,626 |
| agentsurf | 1 | 3,022 bytes | 785 | 1,484 |

"Claude input tokens added" is the real input-token difference of a one-word `claude -p` reply with the tool loaded, minus the no-tools baseline (3,727 tokens). Lightpanda's definitions are sent on every turn. The cache makes that cheaper, but it still counts as input.

## The same tasks in the 2026-12-05 report

Different day, different machine: sietchtabr (Canada), agentsurf at 49dbcae ("before") and 0f9bdb3 ("after"), different live data. Allrecipes was left out of that report. Do not compare these rows with the table above; they are here so you can see Playwright MCP on the same tasks.

| Task | Playwright MCP | Playwright MCP, vision | agentsurf (before) | agentsurf (after) |
|:--|:--|:--|:--|:--|
| Amazon--15 | pass, 436,283 tok, 15 calls, 45 s | pass, 155,875, 13, 27 s | fail, 193,376, 9, 41 s | fail, 225,285, 14, 62 s |
| Apple--18 | pass, 312,259, 15, 25 s | pass, 379,412, 15, 31 s | pass, 105,753, 11, 26 s | pass, 32,813, 3, 12 s |
| ArXiv--8 | pass, 95,169, 10, 14 s | pass, 128,932, 5, 12 s | pass, 28,250, 3, 8 s | pass, 41,635, 3, 9 s |
| BBC News--12 | pass, 68,600, 4, 14 s | pass, 90,211, 6, 31 s | pass, 36,598, 4, 10 s | pass, 35,135, 4, 11 s |
| Booking--43 | pass, 739,552, 23, 64 s | pass, 373,192, 33, 70 s | pass, 87,095, 7, 86 s | pass, 64,574, 5, 33 s |

Playwright MCP's input tokens on these five tasks (68k-740k) are in the same range as Lightpanda MCP's. agentsurf's are lower.

## What the transcripts show about Lightpanda MCP

1. **It got into Allrecipes where agentsurf did not.** Lightpanda's pages came back HTTP 200 (search and recipe pages). agentsurf got 402 on every page. This is the one place Lightpanda clearly beat agentsurf. It did not turn into a pass. An earlier aborted run on sietchtabr had Lightpanda pass Allrecipes--30 (1.27M input tokens, 41 calls); this run did not reproduce that. It used all 25 turns (842,655 input tokens, 24 calls) and said no smoothie bowl matched, offering a smoothie instead. The judge failed it because bowls it had found were never checked for rating and review count. Several `extract` calls returned nothing: its rating and review selectors did not match.
2. **Output size is the main cost.** `interactiveElements` and a large `extract` on Amazon and Booking returned 270k-350k characters, which Claude Code refused ("exceeds maximum allowed tokens"). The model then guessed selectors with `evaluate` calls. Amazon took 21 calls and 699k tokens; Booking 14 calls. agentsurf's page views are short and numbered, so Booking took 2 calls.
3. **Some tools do not work as shipped here.** `acceptCookies` returned an error on both Amazon and Booking: it needs a model API key (`TYPESAFE_API_KEY` or a Gemini key) that the harness does not set. `selectOption` on Amazon's size list returned NodeNotFound, and `findElement` for a textbox on Booking returned nothing, so the model fell back to `evaluate` scripts.
4. **It answered BBC from link text without opening the page.** It made 2 calls, read the link title "Where to get the best fish and chips in London" and said in its reply that it did not open the article. The judge failed it as unverified. It was fast (9 s) and cheap (56k) but unchecked.
5. **Amazon is unresolved for Lightpanda.** It reached the cart page (`/cart/smart-wagon`), and its own check reported the product name, size 7 and black. agentsurf hit Amazon's human-verification page and ended with a wrong size in the cart. The judge failed Lightpanda because the evidence it saw was a truncated page header, not a cart line. Treat this as unverified, neither a real failure nor a success.
6. **Where it matches agentsurf:** ArXiv (3 calls each, both pass; Lightpanda skipped the blocked arxiv.org 403 and used the blog) and Apple (both pass, similar wall time). Its `markdown` and `search` tools are compact when the model uses them first.

## Limits

- n=6, one run per task, one day. Live sites change. The pass counts (3/6 and 4/6) are within noise.
- The judge sees only the last tool text, and tools format results differently. Lightpanda's last results were often an error or a truncated blob (Amazon), which can look like missing evidence.
- Lightpanda ran with Haiku and its tools exactly as shipped. A different model, or a prompt telling the model to prefer `markdown` over `extract`, could change its token use.
- The manifest's "browser" field (Chrome for Testing) applies to agentsurf only; Lightpanda MCP does not use it.

## Files

`results.jsonl`, `manifest.json`, `summary.md` (harness output), `tool-cost-lightpanda.json`. Transcripts are in `bench/out/public-lightpanda/transcripts` on nar-shaddaa (gitignored).
