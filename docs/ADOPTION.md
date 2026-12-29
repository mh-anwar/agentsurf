# From discovery to a verified result

## What should improve by two orders of magnitude?

Count **verified tasks completed in a week by returning users**. A hundredfold increase in that number could come from more people reaching a useful first result and coming back. Task success alone has little room for a multiplier that large. The [December WebBench run](../bench/reports/webbench-sealed-v3/README.md) already passed 121 of 232 tasks. Even a perfect score on the same set would be 1.92 times as many passes.

There is no current count of returning users here. npm downloads include automation and repeat installs. An agent completing a program can still have the wrong answer. Use opt-in studies with a clear task and a checkable answer to establish a baseline. Keep the runtime usable offline. Do not add a hidden identifier or transmit browsing data.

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

## What to build next, in order

### 1. Give each step a checkable outcome

Start with `find`, `expect` and writes. Produce a typed observation at the point that knows the result. For a read, carry exact, partial, absent or incomplete coverage and the source. For a write, reuse the ledger's delivery status, approval state and masked receipt. Keep transport success separate from the site's response. Render text and optional structured output from the same observation. Preserve the existing text interface and token budget.

Test on a fixed set of interrupted tasks. Include a result beyond the first page, a partially loaded list, an empty search, a rejected form, and a server that commits a change before dropping the connection. Require zero duplicate writes and zero unsupported success claims. Measure verified completion, calls after the first unproductive action, total tokens and elapsed time. Do not assign retryability by parsing the English response.

### 2. Plan the next navigation

Extend the [existing scan](../src/pictures/wanted.ts) into a pure function over the next navigation and its following steps. Return required capabilities such as layout and coordinates. End the plan at tab, profile, engine or navigation boundaries. Let the runtime apply session identity, explicit choices and policy. Reuse an existing browser when state is live. For simple text keep the HTTP path. Record the reason for each promotion.

Replay matched local fixtures with cold and warm sessions. Compare duplicate document requests, time to the first asserted result, and p95 elapsed time. Reject changes that silently reset a form, lose a sign-in or weaken URL checks. Wait for the requested element or effect when available. The [first-open study](research/FIRST-OPEN.md) shows why blanket reductions to settle time need a correctness check.

### 3. Make saved state safe under contention

The runtime renews a lease while a program runs. A failed renewal can leave the worker running, and the session save uses a separate write. This is a code-review risk, not a reproduced data loss incident. Before scaling shared workers, force a lease loss in a two-worker test. Pause A, let B take ownership and save, then resume A. Require A to stop before further actions and reject its stale save atomically. Checking the lease just before writing leaves a race. Exercise each shared store and distinguish an unknown remote write from an unsent one.

### 4. Measure selection, completion and return separately

Run the catalog pilot with a mix of competing browser tools, shuffled order, unseen requests and multiple models. Include tasks that need no web access. Score correct tool selection, unnecessary calls, valid first invocation, correct evidence and total cost per verified task. Test short previews and full schemas separately. Keep the pilot for development and reserve fresh prompts for release decisions.

For people, recruit an opt-in cohort starting from the README, the site or a client directory. Record how many reach a verified result, finish a second task without guidance and return in a later week. Count each stage against the previous one and report cohort size. Ask why people leave at each stage. Prioritize the change that produces the largest gain in verified returning use with no safety regression.

## Reproduce the checks

- `node bench/discovery/pilot.mjs` prints a prompt. Pass a saved `agentsurf tool` JSON file to test an earlier description. Run `--key` separately after collecting answers.
- `npm run smoke` checks the packed CLI and MCP lifecycle with a temporary home. Build first.
- [MCP tests](../test/server.mcp.test.ts) exercise the advertised call and cookie fork. [Documentation tests](../test/docs.read.test.ts) cover project-specific indexes. [Screenshot tests](../test/shot.pictures.test.ts) inspect browser pixels.
- [Raw benchmark rows](../bench/reports/webbench-sealed-v3/results.jsonl) use `tool === 'agentsurf'`, `judge.verdict === 'SUCCESS'`, `toolCalls`, `totalInputTokens` and `toolMs` for the splits above. Keep this set for diagnosis. Its tasks have been inspected.
