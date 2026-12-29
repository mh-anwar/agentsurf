# From discovery to a verified result

## What should improve by two orders of magnitude?

Count **verified tasks completed in a week by returning users**. A hundredfold increase in that number could come from more people reaching a useful first result and coming back. Task success alone has little room for a multiplier that large. The [December WebBench run](../bench/reports/webbench-sealed-v3/README.md) already passed 121 of 232 tasks. Even a perfect score on the same set would be 1.92 times as many passes.

There is no current count of returning users here. npm downloads include automation and repeat installs. An agent completing a program can still have the wrong answer. Use opt-in studies with a clear task and a checkable answer to establish a baseline. Keep the runtime usable offline. Do not add a hidden identifier or transmit browsing data.

### Score an opt-in study offline

Use [the weekly scorer](../bench/discovery/returns.ts) with a complete study
history. Assign opaque positive integers to participants and task instances.
Agree on an independent check for each task before the study. Keep the same
task number across all attempts by a participant. Start week numbers at one
and use the same week boundaries for everyone. An example with synthetic data
follows.

```sh
node bench/discovery/returns.ts <<'ROWS'
{"week":1,"participant":7,"task":1,"verified":true}
{"week":2,"participant":7,"task":2,"verified":true}
{"week":2,"participant":7,"task":2,"verified":true}
ROWS
```

This counts one returning participant and one new verified task in week two.
A participant must have completed a verified task in an earlier week. The
first verified completion of a task earns credit. Extra attempts earn none.
Only observed weeks appear in the output. Keep study files private and out of
the repository. The scorer reads standard input, rejects additional fields
and emits aggregate counts. It never contacts a server or reads usage logs.

## Walk the system from the outside in

| Decision | Current implementation | Failure to design for |
| --- | --- | --- |
| Can someone find it? | npm metadata, MCP registry manifest, plugin manifests, packaged CLI, [site](../site/src/llms.txt) and [skill](../plugins/agentsurf/skills/agentsurf/SKILL.md) | A directory can list a package without a client ever loading its tool. Track discovery separately from selection. |
| Is this the right tool? | [One web tool](../src/tooldoc.ts), also exported in OpenAI and Anthropic formats | A short catalog preview can cut off the first valid example. Lead with tasks and the argument shape. |
| Can I try it? | [CLI](../src/cli.ts), [local demo](../src/demo.ts), [setup](../src/setup.ts), stdio and HTTP | Require a real result before counting activation. A successful handshake says nothing about navigation. |
| What does the agent want? | [Parser](../src/dsl.ts) and [runtime](../src/runtime.ts) turn a program into ordered steps | The agent can ask for pixels several steps after navigation. Late escalation can lose transient page state. |
| Which engine can do it? | [Composition](../src/index.ts), [route history](../src/atlas/index.ts), HTTP, optional script engines and browser drivers | A cheap fetch can cost more if it leads to a second navigation. Honor pinned engines, authentication and browser state first. |
| What did the page say? | [Tree](../src/tree.ts), [compiler](../src/compile.ts), [renderer](../src/render.ts) and [stable references](../src/session.ts) | Missing content, a partial match and a verified absence need different answers. Label the source and preserve context. |
| What actually happened? | [Action observations](../src/outcome.ts), [guard](../src/guard), [write ledger](../src/writes/ledger.ts), expectations | A click, a request and a confirmed outcome are three different observations. An uncertain write must never trigger automatic replay. |
| Can work continue? | Session records, private browser state, [store](../src/store), [helper](../src/helper) and session leases | A fork copies saved state including cookies. A live tab and its JavaScript heap stay with their worker. |
| What did we learn? | [Phase traces](../src/trace.ts), [local usage](../src/usage.ts), benchmark verdicts and route facts | Repeated failed attempts can look like engagement. Separate verified success, abstention and wasted work. |

Keep a single program language and a single page representation across all clients. The highest-value architectural change is to preserve evidence from execution through reporting. Today the agent often has to interpret prose to work out whether to continue.

## Evidence from this iteration

- The published benchmark contains 2,201 calls and 28,667,151 input tokens for agentsurf. The 92 tasks with at least ten calls consumed 21,330,156 tokens (74.4%). Forty of those tasks passed. Stopping at ten calls would interrupt useful work. The 111 failed tasks consumed 63.5% of tool time. These are descriptive splits from one historical run. Long tasks may simply be harder.
- The [catalog pilot](../bench/discovery/pilot.mjs) showed two isolated agents the first 192 characters of the old or new tool description alongside file, math and shell tools. Both assigned all ten prompts as intended. For the refund deadline task the first answered “unknown” for the arguments. The second wrote `{"run":"open('store.example/returns'); find('days')"}`. That is a valid call. It could miss a deadline expressed in weeks. Neither agent visited a store. One response per version cannot establish a change in selection rate.
- A fresh Linux package smoke test on Node 24 reached the first local MCP page in 1,217 ms with an empty npm cache, 442 ms with a warm cache and 125 ms via the installed entry. The package tarball was local. These timings exclude downloading it from the registry. The demo used four steps and two HTTP fetches. These are single observations, unsuitable as performance thresholds.
- A browser fixture draws a solid red glyph in a custom WOFF2 font. The sampled pixel was white before the change and red after it. Remote text-only reads still made zero font requests. A later screenshot explains how to retry with fonts. Reloading remains an explicit choice because it can discard page state.

## Changes in 0.4.0 and next experiments

[Context benchmark](../bench/discovery/context.ts) compares the renderer and tool with the same inputs. With the default tool and no credentials, serialized tool JSON fell from 806 to 396 tokens against d4c3938. First views across 20 stored pages stayed at 14,194 tokens in total. Unchanged follow-ups fell from 540 to 219 tokens. Three overlapping searches of the catalog fixture fell from 1,812 to 647. These are gpt-tokenizer counts for the named outputs, excluding the model's other context. They do not predict a proportional change in total cost.

Run `node bench/discovery/context.ts` on the current version. Pass a directory containing an earlier compatible source tree as the argument to measure its renderer and schema with the same parser and fixtures.

### 1. Give each step a checkable outcome

The CLI now returns structured evidence with `run --json`. The runtime exposes it with `evidence: true`. It covers find results, expectations and write receipts. An HTTP response alone cannot confirm the intended business outcome. The ordinary text response carries no extra fields.

Test on a fixed set of interrupted tasks. Include a result beyond the first page, a partially loaded list, an empty search, a rejected form, and a server that commits a change before dropping the connection. Require zero duplicate writes and zero unsupported success claims. Measure verified completion, calls after the first unproductive action, total tokens and elapsed time. Do not assign retryability by parsing the English response.

### 2. Plan the next navigation

The runtime now identifies interactive text programs eligible for installed Lightpanda. [Routing checks](../bench/lightpanda/routing.ts) cover scripted pages, static controls and disabling full browsers. A local run passed 63 checks. Median scripted calls took 382 ms with Chrome fallback, 344 ms automatically and 338 ms with full browsers disabled. The automatic route started no Chrome processes on these fixtures. Estimated script-read tokens rose from 3,270 to 3,279. These are local measurements with a small selection of pages.

The [navigation planner](../src/navigation.ts) now looks ahead from each explicit open in a program. When the same document needs a screenshot, geometry, a live locator, a coordinate action, diagnostics or timing measurements, automatic mode can start in Chromium. A second GET can invalidate a one-use page even when the URL stays the same. The [one-use benchmark](../bench/discovery/navigation.ts) checks the original heading again after inspection and counts requests. The [bounded check](VERIFICATION.md#navigation-planning) covers where planning stops.

Run `node bench/discovery/navigation.ts 10` with a sandboxed Chromium. Each program
opens a fresh local URL, verifies the first response, inspects it and verifies the original
heading again. A second request always returns an expired ticket. The text control must
stay on HTTP. Every browser case must use Chrome and the screenshot must return image data.
Timing includes the entire program, excluding one warmup per case and session teardown.

On Linux x64, Node 24.24.0 and Chromium 159, the same benchmark on `adc0c44` and with planning
enabled produced these results. Times are nearest-rank medians over ten runs. Before planning,
the browser cases measured the time to a failed final check. Small local fixtures cannot
predict the benefit on a remote site.

| Inspection | Verified before | Verified after | Document requests before → after | Median ms before → after |
| --- | ---: | ---: | ---: | ---: |
| Text | 10/10 | 10/10 | 10 → 10 | 2.2 → 1.4 |
| Screenshot | 0/10 | 10/10 | 20 → 10 | 515.7 → 171.6 |
| Layout | 0/10 | 10/10 | 20 → 10 | 409.7 → 74.8 |
| Button by role | 0/10 | 10/10 | 20 → 10 | 365.8 → 72.0 |

Remaining work includes separate calls, tests dispatched one line at a time and navigations caused by a click. A first call cannot know the next call will ask for a screenshot. If keeping the exact document matters, select the browser before opening it or include the inspection in the same program.

### 3. Make saved state safe under contention

A failed lease renewal now cancels the run. Stores with compare-and-set reject a stale save against the session snapshot. Workers bypass the near cache for leases and sessions. [Forced takeover tests](../test/store.cas.test.ts) cover memory, files, SQLite, a Redis test server and tiered SQLite. Cancellation cannot undo an external action that already reached a site. Verify the resulting state before retrying. Measure the extra snapshot and comparison cost on large sessions before increasing worker density.

### 4. Measure selection, completion and return separately

Run the catalog pilot with a mix of competing browser tools, shuffled order, unseen requests and multiple models. Include tasks that need no web access. Score correct tool selection, unnecessary calls, valid first invocation, correct evidence and total cost per verified task. Test short previews and full schemas separately. Keep the pilot for development and reserve fresh prompts for release decisions.

For people, recruit an opt-in cohort starting from the README, the site or a client directory. Record how many reach a verified result, finish a second task without guidance and return in a later week. Count each stage against the previous one and report cohort size. Ask why people leave at each stage. Prioritize the change that produces the largest gain in verified returning use with no safety regression.

## Reproduce the checks

- `node bench/discovery/pilot.mjs` prints a prompt. Pass a saved `agentsurf tool` JSON file to test an earlier description. Run `--key` separately after collecting answers.
- `npm run smoke` checks the packed CLI and MCP lifecycle with a temporary home. Build first.
- [MCP tests](../test/server.mcp.test.ts) exercise the advertised call and cookie fork. [Documentation tests](../test/docs.read.test.ts) cover project-specific indexes. [Screenshot tests](../test/shot.pictures.test.ts) inspect browser pixels.
- [Raw benchmark rows](../bench/reports/webbench-sealed-v3/results.jsonl) use `tool === 'agentsurf'`, `judge.verdict === 'SUCCESS'`, `toolCalls`, `totalInputTokens` and `toolMs` for the splits above. Keep this set for diagnosis. Its tasks have been inspected.

## A local comparison of reading and sign-in

The [comparison script](../bench/discovery/race.ts) runs nine tasks against the local test sites.
It rotates tool order, discards a warmup and uses a fixed seed. Six measured rounds repeat nine
cases, so there are nine distinct tasks per tool. The checks require every requested fact to occur
in the returned text. Login also requires one successful server-side login and no password in output.
No language model selects tools, navigates, or judges an answer.

Run `node bench/discovery/race.ts 6` with the project's dependencies, sandboxed Chromium,
Lightpanda 1.0.7 and agent-browser 0.45.1 on PATH. Set `AGENTSURF_CHROME` to the Chromium
executable. An optional second argument points at an earlier compatible source tree.
The agentsurf runtime uses a fresh session for each independent read and keeps a session for
the account steps. Playwright Core 1.66.0 reuses a page and takes a body ARIA snapshot.
The agent-browser CLI uses a warm CDP connection and batches commands with a compact snapshot.
The two Chromium clients have separate profiles. Startup and tokenization time are excluded.
The agent-browser time includes CLI invocation. Token counts cover the returned text only,
using gpt-tokenizer. The site supplies synthetic credentials.

| Tool | Checks passed | Total elapsed time | Median call | Output tokens |
| --- | ---: | ---: | ---: | ---: |
| agentsurf | 54/54 | 1,035 ms | 4.95 ms | 31,074 |
| Playwright Core | 54/54 | 2,342 ms | 34.05 ms | 120,582 |
| agent-browser | 54/54 | 2,976 ms | 31.90 ms | 137,301 |

Scripted reads remain slower. The 12 React and shadow DOM reads took 842 ms in agentsurf,
377 ms in Playwright and 562 ms in agent-browser. The corresponding median in agentsurf
fell from 386.5 ms at 5c2514e to 66.25 ms. The earlier revision used the same programs,
including the positive text check, and a different engine route. It took 4,834 ms overall
and returned 31,050 tokens. The two other groups are four server-rendered pages and a login
followed by two authenticated reads. This mix favors HTTP. It says little about OAuth, MFA,
cross-origin sign-in, long-lived sessions or the cost of an agent deciding what to do.
A human-written Playwright locator can return just one field for a known site.

The [excerpt diagnostics](../bench/discovery/excerpts.ts) check five selected long passages.
The literal query appeared below the result header in five cases, up from three, and combined
output fell from 2,257 to 594 tokens. Distant code hits have explicit gaps. A very long matching line or a dense
cluster of hits can still exceed the budget. The [compile comparison](../bench/discovery/compile.ts) found identical
trees and pages across 20 stored fixtures. Median batch time fell from 55.1 to 48.0 ms over
100 alternating samples. HTML parsing took 17.1 ms of the new batch. Even doubling the
speed of that stage would save about 8.5 ms across 20 pages before conversion overhead.
The larger measured delay came from waiting for a scripted page to settle.
