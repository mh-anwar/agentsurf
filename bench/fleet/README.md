# Fleet harness: the real runtime under many concurrent agents

The owner's criterion "scales to millions of agents" has no evidence yet. `src/server/bench.ts` loads a fake
runtime, so it measures the HTTP layer only. This harness runs the real thing: `agentsurf serve` (`src/cli.ts`),
real engines, real fetches against the local farm (`bench/sites/farm.ts`), N sessions at once. Status: written and
smoke-tested at N=2 on the wire tier only; **never run at scale**. Nothing in here is a result yet.

```bash
node bench/fleet/run.ts                              # ramp 10,50,200,1000, 6 steps per session, 10% ghost, 2% chrome
node bench/fleet/run.ts --ramp 2 --steps 4 --ghost 0 --chrome 0 --think-ms 0    # the seconds-long smoke
node bench/fleet/run.ts --compare playwright-mcp     # each N also against one Playwright MCP (and browser) per session
```

## What a stage does

1. Starts the farm in this process (not counted in any measurement) and a fresh `agentsurf serve` on a free port:
   `AGENTSURF_STORE=memory:`, a throwaway `AGENTSURF_HOME`, `AGENTSURF_ALLOW_PRIVATE=1` (the farm is on loopback),
   `--no-chrome` / `--no-ghost` when their share is 0 so those engines cannot be the reason for a result.
2. Opens N sessions at once (`--launch-per-sec` staggers them). Each is a name (`s<i>`) on `POST /v1/run`, spread over
   tenants (16 sessions each) so the per-tenant cap of 32 concurrent runs is not what you measure.
3. Each session runs `--steps` steps: pairs of "open a farm page, then look" (`find`, `read`, `links`) on the shop,
   news, docs and forms sites, each session starting at a different page; `--think-ms` is a random 0..N ms pause
   between steps (an agent thinking). Ghost and chrome sessions run the script-built Preact store with
   `engine('ghost'|'chrome')`. A session's tier is fixed by index: the first round(N x chrome) are chrome, the next
   round(N x ghost) are ghost, the rest wire.
4. Samples the server's whole process tree from `/proc` every 250 ms (RSS each time, PSS every 2 s).
5. Stops the stage, and the ramp, if tree RSS passes `--mem-cap-gb` (default 16): sessions stop issuing steps, the
   row says so. The server tree is killed (process group) at the end of every stage; the next stage starts cold.

## Options

`--ramp 10,50,200,1000` `--steps 6` `--ghost 0.1` `--chrome 0.02` `--think-ms 200` `--mem-cap-gb 16` `--workers K`
(node:cluster workers for `serve`) `--launch-per-sec R` `--step-timeout-ms 60000` `--seed 7` `--out DIR`
`--compare playwright-mcp`. `AGENTSURF_CLI=path/to/dist/agentsurf.mjs` runs a built or installed CLI instead of `src/cli.ts`.

- `--light ghost|lightpanda` (default ghost): the engine the light share (`--ghost`) runs on. `lightpanda` pins
  `engine('lightpanda')`, sets `AGENTSURF_LIGHT=lightpanda` and `AGENTSURF_LIGHTPANDA` (default
  `~/.cache/agentsurf-lightpanda/1.0.7/lightpanda-x86_64-linux`), and passes `--no-ghost`. The `lightpanda serve`
  process is a child of `serve`, so it is in the tree RSS; its own peak is reported separately.
- `--store memory|sqlite|redis://host:port/db`: the session store (default memory with one process, sqlite with
  `--workers`). A redis store gets `FLUSHDB` before each stage.
- `--target stub` (`--stub-ms M`): a do-nothing HTTP server answers every step after M ms instead of `agentsurf serve`.
  What it reaches is the load generator's own ceiling.
- `--label NAME` (appended to the result file names), `--kill-grace-ms 500` (the server gets SIGTERM alone first, so
  it stops its workers and `--cpu-prof` profiles get written, then the process group is killed).

Every stage also reports CPU seconds of the server tree and of the generator (this process, which also hosts the
farm), the generator's event loop delay p99/max, the lightpanda server's RSS peak, and the runtime's own counters
from `/metrics` (engine contexts, launches, evictions, crashes; store busy retries).

Profiling: `NODE_OPTIONS="--cpu-prof --cpu-prof-dir=/tmp/prof" node bench/fleet/run.ts ...` writes a profile for
the generator, the serve primary and each worker; `node bench/fleet/cpuprof.ts /tmp/prof/*.cpuprofile` prints self
time by file and function.

## Output

`results/<stamp>.md` (also printed) and `results/<stamp>.json` (raw: every stage's numbers, config, failure kinds).
Columns: sessions done, sessions/s (completed sessions / stage wall time), failed steps, step latency
p50/p95/p99 (successful steps; per tier below the table), tree RSS idle/peak and PSS peak, RSS per session
((peak - idle) / N), process count peak, **origin requests** (what the farm actually received during the stage),
runtime fetches (the sum of `stats.fetches` the runtime reported) and origin requests per step.

Reading the dedupe/caching effect: runtime fetches count network fetches the runtime made; origin requests are what
reached the site. Origin per step below 1 with N sessions repeating the same few pages is the shared cache and
request dedupe working. Origin above fetches means subresources (scripts, styles) from ghost/chrome sessions.

## --compare playwright-mcp

Needs `cd bench/baselines && npm install` (Playwright MCP, git-ignored `node_modules`) or `PLAYWRIGHT_MCP_CLI=/path/to/@playwright/mcp/cli.js`.
Chromium is found in `~/.cache/ms-playwright` (or `AW_BASELINE_CHROME`). Not installed at the time of writing, so
the mode has not been run and exits with code 2 and this pointer if it is missing. Per session it starts one
`@playwright/mcp --headless --isolated --no-sandbox` process (one browser each, as an agent harness runs it), sends
`browser_navigate` for each `open(...)` and `browser_snapshot` for each look step. Its process tree is the harness
process's children, so the tree figure includes this harness and the farm (a few tens of MB, constant). Playwright
sessions are all chrome: it has no cheaper tier, which is the point of the comparison. The agentsurf run at the same
N uses the ghost/chrome shares you pass, so for a like-for-like page mix pass `--ghost 0 --chrome 1`.

### Comparing without the harness (manual procedure)

1. `cd bench/baselines && npm install`.
2. Start the farm: `node bench/sites/serve.ts --port 4600`.
3. For N in 10, 50, 200: start N copies of `node bench/baselines/node_modules/@playwright/mcp/cli.js --headless --isolated --no-sandbox --executable-path $CHROME`
   (stdio MCP; drive them with `bench/baselines/mcp-client.ts`), do `browser_navigate http://127.0.0.1:4600/shop/` then `browser_snapshot` on each.
4. Record the sum of RSS of all those processes and their children (`ps -o rss= --ppid` over the tree, as in `bench/vs-playwright/run.mjs`).
5. Stop when the total passes the memory cap. Compare RSS per session against the agentsurf table.

## Honest limits

- One machine, shared; the farm, the load generator and the server share its CPU, so latency at high N includes the
  generator's own scheduling. Use `--workers` and compare. The generator is one Node process: if its event loop
  saturates, p99 measures it, not the server. Watch the generator's CPU in `top` during the run.
- The farm answers in microseconds. Origin latency of the real web is not in these numbers (use `farm` `--latency`
  by editing the `startFarm` call if wanted).
- Fixed shares of ghost/chrome: real traffic's share is unknown. Report the share with every number.
- Sessions are held in the server's memory store; this measures one host, not a fleet. "Millions" needs the
  per-session cost here times the sessions per host times hosts, plus evidence that the shared store scales.
