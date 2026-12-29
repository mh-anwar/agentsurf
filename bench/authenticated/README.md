# Authenticated browsing benchmark

This is a synthetic, loopback-only comparison with five tasks in one session. No model, real account,
external website or payment is involved. Start in a checkout with the project dependencies installed.
Use a sandbox-capable Chromium executable and the agent-browser version pinned in `bench/baselines`.

```sh
npm ci --prefix bench/baselines
export PATH="$PWD/bench/baselines/node_modules/.bin:$PATH"
export AGENTSURF_CHROME="$(command -v chromium)"
node bench/authenticated/run.ts 6
```

The argument is the number of measured rounds. One full warm-up round, including the first guest
visit, is excluded from the scores. Setup, cold browser and process startup, connection, cookie
clearing and teardown are outside the timers. Each measured guest starts without cookies. Agentsurf
gets a new session each round and runs with its shared cache, atlas and Lightpanda disabled. Playwright
and agent-browser reuse separate browser pages with cookies cleared. Responses use
`Cache-Control: no-store`. The fixture never uses local storage. The tool order rotates each round.

## Correctness

Each task requires a successful tool response, matching visible evidence and a matching sequence of
server events. All tools receive the same changing invoice and parcel identifiers in a given round.

1. A guest visiting the protected statement must see a sign-in prompt.
2. Sign-in must submit the form exactly once, receive an HttpOnly cookie, follow the redirect and
   show the correct plan.
3. A script on the activity page must fetch the protected event once and render the current parcel.
4. The protected statement must contain the current invoice and its exact amount.
5. The server revokes access while the client still holds the cookie. A fresh visit to the **same
   statement URL** must present that stale cookie and return a sign-in prompt. Both denial cases
   reject private data, even if it appears only in a diff of removed lines.

Output containing the fixture password or session cookie value fails the task. The process exits
nonzero for a failed check, including warm-up. Diagnostics contain task names and server event labels.
The optional `AGENTSURF_LIGHT=ghost` setting exercises the light-engine path. A duplicate API fetch
fails the trace check even if its answer is correct.

## Measurement

Elapsed time covers each tool call through the returned text, including login interactions and waits
for dashboard or activity readiness. Agentsurf uses its in-process runtime and default compact output.
Playwright uses its in-process API and a body ARIA snapshot. Agent-browser uses one CLI batch per
task against a connected Chromium and includes the CLI invocation, command acknowledgements and
compact snapshot. Output tokens use `gpt-tokenizer` (`o200k_base`). Inputs, schemas, agent reasoning
and the benchmark's scoring work are excluded. This measures three specific workflows. Extracting
selected values directly with custom Playwright code would change the comparison.

### Example run

Twelve measured rounds on Linux x64 with Node 24.24.0, Chromium 159.0.8154.112, playwright-core
1.66.1 and agent-browser 0.45.1. Each tool received five distinct tasks repeated twelve times.

| Tool | Passed | Total time | Median per task | Output tokens |
| --- | ---: | ---: | ---: | ---: |
| agentsurf | 60/60 | 1,836 ms | 17.2 ms | 2,340 |
| playwright | 60/60 | 2,988 ms | 33.4 ms | 2,652 |
| agent-browser | 60/60 | 3,606 ms | 23.7 ms | 4,272 |

| Median time (ms) | Guest | Login | Activity | Statement | Expired |
| --- | ---: | ---: | ---: | ---: | ---: |
| agentsurf | 1.8 | 3.2 | 96.4 | 18.6 | 17.6 |
| playwright | 31.7 | 107.9 | 32.6 | 31.8 | 29.3 |
| agent-browser | 20.7 | 183.5 | 23.2 | 22.4 | 22 |

Agentsurf used HTTP for guest and login, then Chromium for the remaining three tasks. The overall
time advantage includes fast sign-in. The scripted activity task remains slower. All tools tied
on correctness. These timings depend on machine load and task mix. This experiment does not measure
third-party identity providers, MFA completion, long-lived accounts or real network latency.

## Typed fixture performance

After a build, `node bench/authenticated/fixture.ts` measures repeated calls on one 600-row Chromium
page. Each series excludes three warm-ups and times 15 observations, including any edit by the caller.
The input case writes the DOM property directly, without sending input events. A final stale-value
check must reject. These measurements describe the TypeScript fixture only. They are separate from
the three-tool comparison.

## Follow-up with isolated Chrome contexts

A later run at `14cc65f` on Linux x64 with Chromium 159, Node 24.24.0, playwright-core
1.66.1 and agent-browser 0.45.1 used 36 measured rounds after warmup. Compare tools within
this run. The machine load differed from the earlier sample.

| Tool | Passed | Total time | Median per task | Activity median | Output tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| agentsurf | 180/180 | 8,411 ms | 32.3 ms | 87.0 ms | 7,020 |
| playwright | 180/180 | 19,331 ms | 74.1 ms | 73.6 ms | 7,956 |
| agent-browser | 180/180 | 17,271 ms | 41.9 ms | 38.8 ms | 12,816 |

The largest win came from HTTP sign-in. The activity step, which creates a new isolated Chrome
context for agentsurf while the other tools reuse pages, still took longer. With
`AGENTSURF_LIGHT=ghost` a separate nine-round check passed all 45 agentsurf tasks using only
HTTP and Ghost. That result covers this synthetic fixture and its exact request trace.

## Navigation planning and readiness checks

With navigation planning enabled, an 18-round run on Linux x64, Node 24.24.0, Chromium
159, playwright-core 1.66.1 and agent-browser 0.45.1 produced the results below. The
tasks contain no visual checks, so they should retain the HTTP path through login.

| Tool | Passed | Total ms | Activity median ms | Output tokens |
| --- | ---: | ---: | ---: | ---: |
| agentsurf | 90/90 | 1,966 | 58.4 | 3,510 |
| playwright | 90/90 | 5,656 | 47.1 | 3,978 |
| agent-browser | 90/90 | 5,866 | 26.5 | 6,408 |

Every scripted activity read made one API request. This sample favors HTTP sign-in.
All three tied on correctness, and the scripted page still took longer in agentsurf.
The first positive text probe now runs after 17 ms of network quiet, subject to DOM
stability and pending requests. Activity medians varied between runs, so the comparison
does not establish a speedup from that timing change.

## Automatic text updates over HTTP

The built-in reader handles the entire activity script, including its
cookie-bound data request. The next two reads also stay on HTTP because
this session never needed Chrome for the origin. The fixture, verification
rules and measured programs are unchanged. Lightpanda was disabled in both
runs. Each row covers 18 rounds after warmup on Linux x64, Node 24.24.0,
Chromium 159, playwright-core 1.66.1 and agent-browser 0.45.1.

| Tool | Passed | Total ms | Activity median ms | Output tokens |
| --- | ---: | ---: | ---: | ---: |
| agentsurf at 3076510 | 90/90 | 1,710 | 50.9 | 3,510 |
| agentsurf with automatic text updates | 90/90 | 148 | 1.6 | 3,402 |
| Playwright in the second run | 90/90 | 4,701 | 36.5 | 3,978 |
| agent-browser in the second run | 90/90 | 5,247 | 24.6 | 6,408 |

Every activity visit requested the current event exactly once. The same
account steps now take about 11.6 times less total time on this fixture.
The [three scripted reads](../text/README.md) compare engines directly.
These results do not measure arbitrary JavaScript, visual interaction, or
the percentage of public sites the built-in reader can handle.
