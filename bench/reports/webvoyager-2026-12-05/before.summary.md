# Public benchmark: WebVoyager sample (2026-12-06, agent model haiku, split dev, 24 tasks, repeats 1)

Pass rate = judge SUCCESS / judged runs, with a 95% Wilson interval. Live sites drift; read small differences as noise.

| Tool | Runs | Pass rate [95% CI] | Median input tok | p90 input tok | Total input tok | Cost | Median wall | Median calls | Errors | Timeouts | Perm. denials | Unjudged |
|:--|--:|:--|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| agentsurf | 24 | 19/24 = 79% [60%-91%] | 38,225 | 346,943 | 2,566,987 | $0.13 | 24s | 4 | 1 | 0 | 0 | 0 |
| playwright-mcp | 24 | 18/24 = 75% [55%-88%] | 137,236 | 507,558 | 5,155,090 | $0.19 | 21s | 9 | 0 | 0 | 0 | 0 |
| playwright-mcp-vision | 24 | 19/24 = 79% [60%-91%] | 149,385 | 373,192 | 4,790,387 | $0.18 | 20s | 9 | 0 | 0 | 0 | 0 |

Agent cost is claude's total_cost_usd at list prices. Judge cost (not included above): $2.03. "Errors" are runs where claude reported a non-success result (max turns, API error, harness error) excluding timeouts; such runs are still judged on whatever answer exists.

## Pass by site

| Site | agentsurf | playwright-mcp | playwright-mcp-vision |
|:--|--:|--:|--:|
| Amazon | 0/2 | 1/2 | 1/2 |
| Apple | 2/2 | 1/2 | 2/2 |
| ArXiv | 1/2 | 2/2 | 1/2 |
| BBC News | 2/2 | 2/2 | 2/2 |
| Booking | 2/2 | 2/2 | 2/2 |
| Cambridge Dictionary | 2/2 | 2/2 | 2/2 |
| Coursera | 2/2 | 2/2 | 2/2 |
| ESPN | 2/2 | 0/2 | 1/2 |
| GitHub | 2/2 | 2/2 | 2/2 |
| Google Map | 1/2 | 1/2 | 1/2 |
| Google Search | 1/2 | 1/2 | 1/2 |
| Huggingface | 1/1 | 1/1 | 1/1 |
| Wolfram Alpha | 1/1 | 1/1 | 1/1 |

## Matched cells (only task x repeat pairs that all 3 tools ran and were judged: 24)

| Tool | Pass rate [95% CI] | Median input tok | Total input tok | Cost | Median wall | Median calls |
|:--|:--|--:|--:|--:|--:|--:|
| agentsurf | 19/24 = 79% [60%-91%] | 38,225 | 2,566,987 | $0.13 | 24s | 4 |
| playwright-mcp | 18/24 = 75% [55%-88%] | 137,236 | 5,155,090 | $0.19 | 21s | 9 |
| playwright-mcp-vision | 19/24 = 79% [60%-91%] | 149,385 | 4,790,387 | $0.18 | 20s | 9 |

## Every run

| Task | agentsurf (verdict · calls · input) | playwright-mcp (verdict · calls · input) | playwright-mcp-vision (verdict · calls · input) |
|:--|:--|:--|:--|
| Amazon--15 | ✗ · 9 · 193,376 | ✓ · 15 · 436,283 | ✓ · 13 · 155,875 |
| Apple--18 | ✓ · 11 · 105,753 | ✓ · 15 · 312,259 | ✓ · 15 · 379,412 |
| ArXiv--8 | ✓ · 3 · 28,250 | ✓ · 10 · 95,169 | ✓ · 5 · 128,932 |
| BBC News--12 | ✓ · 4 · 36,598 | ✓ · 4 · 68,600 | ✓ · 6 · 90,211 |
| Booking--43 | ✓ · 7 · 87,095 | ✓ · 23 · 739,552 | ✓ · 33 · 373,192 |
| Cambridge Dictionary--22 | ✓ · 1 · 15,813 | ✓ · 3 · 64,284 | ✓ · 3 · 53,172 |
| Coursera--36 | ✓ · 4 · 32,626 | ✓ · 11 · 219,592 | ✓ · 9 · 152,226 |
| ESPN--5 | ✓ · 8 · 88,561 | ✗ · 6 · 161,114 | ✓ · 9 · 185,658 |
| GitHub--30 | ✓ · 17 · 298,590 | ✓ · 26 · 507,333 | ✓ · 14 · 333,184 |
| Google Map--40 | ✗ · 25 · 482,532 | ✗ · 25 · 507,558 | ✗ · 42 · 839,964 |
| Google Search--35 | ✓ · 3 · 27,879 | ✓ · 7 · 81,039 | ✓ · 7 · 88,289 |
| Huggingface--8 | ✓ · 2 · 22,224 | ✓ · 4 · 65,159 | ✓ · 4 · 68,276 |
| Wolfram Alpha--34 | ✓ · 3 · 18,937 | ✓ · 9 · 154,250 | ✓ · 16 · 180,325 |
| Amazon--20 | ✗ · 13 · 378,136 | ✗ · 11 · 172,974 | ✗ · 11 · 353,612 |
| Apple--42 | ✓ · 5 · 42,779 | ✗ · 17 · 266,524 | ✓ · 10 · 116,905 |
| ArXiv--34 | ✗ · 13 · 346,943 | ✓ · 24 · 579,361 | ✗ · 14 · 340,987 |
| BBC News--26 | ✓ · 3 · 38,476 | ✓ · 9 · 106,627 | ✓ · 8 · 121,950 |
| Booking--35 | ✓ · 3 · 31,580 | ✓ · 7 · 117,070 | ✓ · 8 · 146,544 |
| Cambridge Dictionary--27 | ✓ · 1 · 15,734 | ✓ · 3 · 49,280 | ✓ · 3 · 53,548 |
| Coursera--13 | ✓ · 2 · 19,962 | ✓ · 8 · 124,549 | ✓ · 10 · 175,488 |
| ESPN--6 | ✓ · 10 · 132,406 | ✗ · 12 · 149,923 | ✗ · 14 · 192,526 |
| GitHub--15 | ✓ · 3 · 29,978 | ✓ · 2 · 49,280 | ✓ · 2 · 52,541 |
| Google Map--4 | ✓ · 4 · 37,974 | ✓ · 7 · 69,749 | ✓ · 6 · 109,659 |
| Google Search--18 | ✗ · 5 · 54,785 | ✗ · 5 · 57,561 | ✗ · 7 · 97,911 |
