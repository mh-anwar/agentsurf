# Public benchmark: WebVoyager sample (2026-12-10, agent model haiku, split dev, 6 tasks, repeats 1)

Pass rate = judge SUCCESS / judged runs, with a 95% Wilson interval. Live sites drift; read small differences as noise.

| Tool | Runs | Pass rate [95% CI] | Median input tok | p90 input tok | Total input tok | Cost | Median wall | Median calls | Errors | Timeouts | Perm. denials | Unjudged |
|:--|--:|:--|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| agentsurf | 6 | 5/6 = 83% [44%-97%] | 42,386 | 55,413 | 255,967 | $0.02 | 23s | 4 | 0 | 0 | 0 | 0 |
| agentsurf-lightpanda | 6 | 4/6 = 67% [30%-90%] | 57,944 | 251,132 | 499,224 | $0.03 | 21s | 5.5 | 0 | 0 | 0 | 0 |
| lightpanda-mcp | 6 | 4/6 = 67% [30%-90%] | 124,641 | 979,728 | 1,669,434 | $0.07 | 20s | 6 | 0 | 0 | 0 | 0 |

Agent cost is claude's total_cost_usd at list prices. Judge cost (not included above): $0.59. "Errors" are runs where claude reported a non-success result (max turns, API error, harness error) excluding timeouts; such runs are still judged on whatever answer exists.

## Pass by site

| Site | agentsurf | agentsurf-lightpanda | lightpanda-mcp |
|:--|--:|--:|--:|
| Allrecipes | 0/1 | 0/1 | 0/1 |
| Amazon | 1/1 | 0/1 | 1/1 |
| Apple | 1/1 | 1/1 | 1/1 |
| ArXiv | 1/1 | 1/1 | 1/1 |
| BBC News | 1/1 | 1/1 | 0/1 |
| Booking | 1/1 | 1/1 | 1/1 |

## Matched cells (only task x repeat pairs that all 3 tools ran and were judged: 6)

| Tool | Pass rate [95% CI] | Median input tok | Total input tok | Cost | Median wall | Median calls |
|:--|:--|--:|--:|--:|--:|--:|
| agentsurf | 5/6 = 83% [44%-97%] | 42,386 | 255,967 | $0.02 | 23s | 4 |
| agentsurf-lightpanda | 4/6 = 67% [30%-90%] | 57,944 | 499,224 | $0.03 | 21s | 5.5 |
| lightpanda-mcp | 4/6 = 67% [30%-90%] | 124,641 | 1,669,434 | $0.07 | 20s | 6 |

## Every run

| Task | agentsurf (verdict · calls · input) | agentsurf-lightpanda (verdict · calls · input) | lightpanda-mcp (verdict · calls · input) |
|:--|:--|:--|:--|
| Allrecipes--30 | ✗ · 5 · 39,532 | ✗ · 7 · 59,398 | ✗ · 25 · 979,728 |
| Amazon--15 | ✓ · 4 · 55,413 | ✗ · 12 · 251,132 | ✓ · 13 · 259,631 |
| Apple--18 | ✓ · 7 · 50,207 | ✓ · 6 · 56,490 | ✓ · 4 · 103,932 |
| ArXiv--8 | ✓ · 4 · 27,872 | ✓ · 3 · 28,283 | ✓ · 4 · 101,860 |
| BBC News--12 | ✓ · 4 · 37,703 | ✓ · 3 · 27,177 | ✗ · 4 · 78,933 |
| Booking--43 | ✓ · 3 · 45,240 | ✓ · 5 · 76,744 | ✓ · 8 · 145,350 |
