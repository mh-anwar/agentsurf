# Public benchmark: WebVoyager sample (2026-12-10, agent model haiku, split dev, 6 tasks, repeats 1)

Pass rate = judge SUCCESS / judged runs, with a 95% Wilson interval. Live sites drift; read small differences as noise.

| Tool | Runs | Pass rate [95% CI] | Median input tok | p90 input tok | Total input tok | Cost | Median wall | Median calls | Errors | Timeouts | Perm. denials | Unjudged |
|:--|--:|:--|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| lightpanda-mcp | 6 | 3/6 = 50% [19%-81%] | 225,625 | 842,655 | 2,119,213 | $0.06 | 28s | 10 | 0 | 0 | 0 | 0 |
| agentsurf | 6 | 4/6 = 67% [30%-90%] | 36,883 | 100,177 | 284,669 | $0.02 | 23s | 4.5 | 0 | 0 | 0 | 0 |

Agent cost is claude's total_cost_usd at list prices. Judge cost (not included above): $0.37. "Errors" are runs where claude reported a non-success result (max turns, API error, harness error) excluding timeouts; such runs are still judged on whatever answer exists.

## Pass by site

| Site | lightpanda-mcp | agentsurf |
|:--|--:|--:|
| Allrecipes | 0/1 | 0/1 |
| Amazon | 0/1 | 0/1 |
| Apple | 1/1 | 1/1 |
| ArXiv | 1/1 | 1/1 |
| BBC News | 0/1 | 1/1 |
| Booking | 1/1 | 1/1 |

## Matched cells (only task x repeat pairs that all 2 tools ran and were judged: 6)

| Tool | Pass rate [95% CI] | Median input tok | Total input tok | Cost | Median wall | Median calls |
|:--|:--|--:|--:|--:|--:|--:|
| lightpanda-mcp | 3/6 = 50% [19%-81%] | 225,625 | 2,119,213 | $0.06 | 28s | 10 |
| agentsurf | 4/6 = 67% [30%-90%] | 36,883 | 284,669 | $0.02 | 23s | 4.5 |

## Every run

| Task | lightpanda-mcp (verdict · calls · input) | agentsurf (verdict · calls · input) |
|:--|:--|:--|
| Allrecipes--30 | ✗ · 24 · 842,655 | ✗ · 5 · 34,323 |
| Amazon--15 | ✗ · 21 · 699,087 | ✗ · 7 · 100,177 |
| Apple--18 | ✓ · 6 · 167,304 | ✓ · 5 · 47,616 |
| ArXiv--8 | ✓ · 3 · 69,973 | ✓ · 3 · 31,699 |
| BBC News--12 | ✗ · 2 · 56,248 | ✓ · 4 · 39,442 |
| Booking--43 | ✓ · 14 · 283,946 | ✓ · 2 · 31,412 |
