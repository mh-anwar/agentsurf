# Public benchmark: WebVoyager sample (2026-12-06, agent model haiku, split dev, 24 tasks, repeats 1)

Pass rate = judge SUCCESS / judged runs, with a 95% Wilson interval. Live sites drift; read small differences as noise.

| Tool | Runs | Pass rate [95% CI] | Median input tok | p90 input tok | Total input tok | Cost | Median wall | Median calls | Errors | Timeouts | Perm. denials | Unjudged |
|:--|--:|:--|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| agentsurf | 24 | 19/24 = 79% [60%-91%] | 40,320 | 225,285 | 1,773,442 | $0.10 | 16s | 4 | 1 | 0 | 0 | 0 |

Agent cost is claude's total_cost_usd at list prices. Judge cost (not included above): $0.73. "Errors" are runs where claude reported a non-success result (max turns, API error, harness error) excluding timeouts; such runs are still judged on whatever answer exists.

## Pass by site

| Site | agentsurf |
|:--|--:|
| Amazon | 0/2 |
| Apple | 2/2 |
| ArXiv | 2/2 |
| BBC News | 2/2 |
| Booking | 2/2 |
| Cambridge Dictionary | 2/2 |
| Coursera | 2/2 |
| ESPN | 2/2 |
| GitHub | 1/2 |
| Google Map | 1/2 |
| Google Search | 1/2 |
| Huggingface | 1/1 |
| Wolfram Alpha | 1/1 |

## Matched cells (only task x repeat pairs that all 1 tools ran and were judged: 24)

| Tool | Pass rate [95% CI] | Median input tok | Total input tok | Cost | Median wall | Median calls |
|:--|:--|--:|--:|--:|--:|--:|
| agentsurf | 19/24 = 79% [60%-91%] | 40,320 | 1,773,442 | $0.10 | 16s | 4 |

## Every run

| Task | agentsurf (verdict · calls · input) |
|:--|:--|
| Amazon--15 | ✗ · 14 · 225,285 |
| Apple--18 | ✓ · 3 · 32,813 |
| ArXiv--8 | ✓ · 3 · 41,635 |
| BBC News--12 | ✓ · 4 · 35,135 |
| Booking--43 | ✓ · 5 · 64,574 |
| Cambridge Dictionary--22 | ✓ · 3 · 34,888 |
| Coursera--36 | ✓ · 5 · 52,911 |
| ESPN--5 | ✓ · 5 · 56,075 |
| GitHub--30 | ✗ · 17 · 298,898 |
| Google Map--40 | ✗ · 25 · 296,680 |
| Google Search--35 | ✓ · 2 · 27,814 |
| Huggingface--8 | ✓ · 2 · 20,598 |
| Wolfram Alpha--34 | ✓ · 3 · 20,348 |
| Amazon--20 | ✗ · 8 · 145,722 |
| Apple--42 | ✓ · 2 · 20,982 |
| ArXiv--34 | ✓ · 7 · 69,678 |
| BBC News--26 | ✓ · 5 · 48,105 |
| Booking--35 | ✓ · 3 · 29,410 |
| Cambridge Dictionary--27 | ✓ · 2 · 22,962 |
| Coursera--13 | ✓ · 7 · 61,341 |
| ESPN--6 | ✓ · 8 · 94,636 |
| GitHub--15 | ✓ · 4 · 39,004 |
| Google Map--4 | ✓ · 2 · 20,197 |
| Google Search--18 | ✗ · 1 · 13,751 |
