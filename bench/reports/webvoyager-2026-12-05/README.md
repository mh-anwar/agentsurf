# WebVoyager on the live web, 2026-12-05: agentsurf vs Playwright MCP vs a screenshot agent

**Question.** Does an agent do web tasks better with agentsurf than with the standard browser tool (Playwright
MCP) or with a computer-use-style screenshot agent?

**Setup.**
- **Tasks:** 24 tasks from the frozen `dev` split of WebVoyager (He et al., 2024, Apache-2.0), on 13 live sites.
  The harness is [bench/public](../../public/README.md).
- **Allrecipes left out:** it answers 402/403 to every machine we have (data-centre IPs), for every tool.
- **Agent:** `claude -p` with Haiku, 25 turns, 300 s per task, exactly one browser tool, run in isolation.
- **Judge:** a blind Sonnet judge. It sees the task, the reference answer, the agent's answer and the last page
  text, but not which tool was used.
- **The three arms:**
  - `agentsurf`: the one `web` tool.
  - `playwright-mcp`: @playwright/mcp 0.0.85, accessibility snapshots.
  - `playwright-mcp-vision`: the same tool with `--caps vision`, which clicks by coordinates on screenshots,
    the closest open stand-in for a computer-use model.
- **Where:** run from sietchtabr, a machine in Canada, so Amazon serves amazon.ca with CAD prices.

## Results

**Before** (agentsurf 49dbcae; all three tools, task-major with tool order rotated):

| Tool | Passed | Median input tokens | Total input tokens | Median wall | Mean wall | Tool calls |
|:--|--:|--:|--:|--:|--:|--:|
| agentsurf | 19/24 | 38,225 | 2.57M | 24 s | 33.6 s | 159 |
| Playwright MCP | 18/24 | 137,236 | 5.16M | 21 s | 27.3 s | 263 |
| Playwright MCP, vision | 19/24 | 149,385 | 4.79M | 20 s | 26.6 s | 269 |

**After** (agentsurf 0f9bdb3, the same 24 tasks, run about 2 hours later):

| Tool | Passed | Median input tokens | Total input tokens | Median wall | Mean wall | Tool calls |
|:--|--:|--:|--:|--:|--:|--:|
| agentsurf | 19/24 | 40,320 | **1.77M** | **16 s** | **25.5 s** | 140 |

Success is a tie: one task's difference is noise at n=24 (the 95% intervals are about ±15 points). Cost
differs a lot:
- **Tokens:** agentsurf needs about **3.5× fewer** input tokens per task than either Playwright arm (median),
  and 2.7–2.9× fewer in total after the changes.
- **Speed:** after the changes agentsurf is also the fastest arm (median 16 s vs 20–21 s). Before them it was the
  slowest.
- **Calls:** it makes about half as many tool calls.

## What changed between the two agentsurf runs

These changes came from reading the transcripts of the "before" run and from studying Playwright MCP and
agent-browser (both Apache-2.0; credited in [NOTICE](../../../NOTICE)):

1. **Ghost is skipped on heavy pages.** The before run spent 37% of agentsurf's tool time on the in-process JS engine
   ("ghost") before switching to Chrome. Pages that look heavy (202 challenge pages, 40+ scripts, 150 KB+ of inline
   script) now go straight to Chrome. Ghost otherwise gets 5 s, not 20 s, and the result is remembered per site.
2. **Page churn is detected sooner.** A page that never stops changing is detected after 1 s, not 3 s.
3. **`search()` no longer falls back to web results without saying so.**
   - Search forms with a `<select>` (Amazon, arXiv) now work.
   - It can type into the page's search box.
   - Web results are labelled as web results.
4. **Waits are cheaper.**
   - `wait(3)` and `wait(timeout=3)` are plain pauses. Before, they did nothing, and the model used them 24 times.
   - A wait for text that never appears stops after 3 s of idle page, not 20 s.
5. **`open()` on the page already showing keeps it.** That had been 24% of calls.
6. **Parallel calls don't clash.** A second call on a busy session runs in a copy of it.
7. **Click targets are easier to resolve.**
   - Duplicate links to the same address count as one target.
   - A number that is not a control on the page is matched as text.
8. **Ideas taken from the two competitors:**
   - `select()` on custom ARIA dropdowns.
   - `jsaction`/`aria-label` controls (Google Maps rows).
   - Hints that tell same-named controls apart.
   - Key-by-key typing for autocomplete boxes.
   - A settle before each click.
   - `click(x=,y=)` and `scroll(dy=)`.
   - `wait('a', or='b')`.

## Limits

- **One run per tool and task.** Live sites change between runs, so the before and after runs are 2 hours apart
  on live data. The Playwright arms were not rerun after the changes.
- **Different times for agentsurf.** The "after" row compares agentsurf with Playwright numbers taken 2 hours
  earlier, not interleaved with them.
- **Imperfect references.** Some WebVoyager references are stale: Google Search--18 expects the 2022 World Cup, and
  the agent answered with 2026. All arms fail tasks like this alike.
- **Dev split only.** The `sealed` split (41 tasks) is untouched. Report sealed numbers only from a run made after
  the code is frozen.
- **Not a real computer-use model.** "Vision" is Playwright MCP's screenshot mode driven by Haiku, not a model
  trained for computer use.

Files:
- `before.*` and `after.*` are the harness's results, summaries and manifests (git HEAD, diff hash and tool
  versions).
- Transcripts are in `bench/out/` (gitignored).
