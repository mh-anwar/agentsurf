# Where agentsurf can win

Research checked 2026-11-11. These are product bets and acceptance criteria, not claims of measured superiority.

Position agentsurf as a web task runtime: reliable answers and verified actions for a given token,
latency, and compute budget. The first target should be research, monitoring, and structured
collection across many pages. Broad interactive QA, pixel fidelity, and developer debugging
already have strong tools.

## What competitors already cover

- agent-browser supports HTTP article reads without starting Chrome, alternate engines,
  command batches, snapshot diffs, persistent authentication, domain policies, and action
  controls. Those capabilities alone are not differentiators. Its own documentation is the
  source: [commands](https://agent-browser.dev/commands),
  [engines](https://agent-browser.dev/engines/lightpanda),
  [diffs](https://agent-browser.dev/diffing),
  [security](https://agent-browser.dev/security), and
  [sessions](https://agent-browser.dev/sessions).
- Playwright offers a CLI alongside MCP and explicitly recommends considering the CLI for
  token efficiency. Beating an untuned MCP snapshot loop is a useful result, but not a
  sufficient competitive moat. [Playwright's comparison](https://github.com/microsoft/playwright-mcp#playwright-mcp-vs-playwright-cli).
- Lightpanda ships its own MCP server with 40 tools and a browser engine with no rendering.
  It covers fast, low-memory page loads and many page actions. See the
  [Lightpanda section](#lightpanda-2026-12-10) for what we measured. Its engine is something
  agentsurf can use; its tool layer is the thing to compare.
- The old local report's claim that agent-browser `read` starts Chrome should be treated as
  version-specific historical behavior. Current docs explicitly describe a browser-free URL read.

## Ranked opportunities

| Priority | User outcome | Existing foundation | Work that would create an advantage | Proof required |
|---|---|---|---|---|
| 1 | Get a complete, correct collection in a few turns | `records`, `each`, budgets, automatic engine escalation | Schema-shaped extraction, field provenance, deduplication across engine changes, and explicit coverage/stop reasons | Cross-page joins, virtualized lists, filters and pagination; report exact-match accuracy and incomplete answers, not just output size |
| 2 | Run large fleets without paying for an idle renderer per session | Store-backed sessions, shared public cache, single-flight reads, tier routing | Durable wake-up/eviction, bounded resource admission, shared validated fetch work, measured cold and warm behavior | Real runtime at bounded concurrency; total process-tree RSS, CPU, p95 latency, origin requests and failure rate; include authenticated isolation. Pending: fleet measurements with the Lightpanda tier on and off (see [Lightpanda](#lightpanda-2026-12-10)); no numbers yet |
| 3 | Repeat useful workflows without rediscovering every page | Atlas hints, programs, expectations, stable action fingerprints | Versioned task recipes with preconditions, success receipts, drift detection, and automatic fallback | Change markup and business state between repetitions; measure recovery and duplicate side effects |
| 4 | Delegate sensitive work with evidence of what happened | Secret handles, SSRF checks, observed-origin flow tracking, injection flags | Per-step provenance and policy receipts; test encoded and cross-origin leaks; clear allow/deny explanations | Measure attack success and false blocks separately across unseen attacks; never describe heuristic injection scoring as a security guarantee |
| 5 | Hear only when something relevant changes | Diff rendering, conditional requests, session store | Durable semantic watches: subscribe to a field or condition, sleep, revalidate cheaply, notify once | Long-running change detection, missed/duplicate events, wake-up cost and bytes fetched |

The combined advantage would be amortization: each successful public fetch and site observation
helps subsequent tasks, while private state stays isolated. This is a hypothesis to test, not an
assertion that competitors cannot implement it. A smaller schema or another engine is easy to copy;
a reliable recipe corpus, drift recovery, and trusted benchmark history are harder to reproduce.

## Immediate sequence

1. Repair correctness defects before increasing compression. This iteration fixes conditional
   navigation and feed continuation, including a site menu that masqueraded as a pager.
2. Compare against current pinned competitors, rotate order, and repeat trials. Record permission
   denials and infrastructure errors. Keep raw results when fixing a grader; regrade every tool
   using the same rule, and publish both counts.
3. Add collection coverage and schema validation next. An answer that silently misses a page
   is worse than an explicit incomplete result, even if its token count looks excellent.
4. Build a separate evaluation set with independently authored task variants and fresh seeds.
   Do not call the inspected farm held out. Include Playwright CLI, optimized agent-browser
   reads/batches, and alternate-engine configurations in a later comparison.
5. Measure resource efficiency against actual workloads before making fleet-scale claims.
   The existing server throughput benchmark uses a fake runtime; it cannot demonstrate browser
   capacity. Run bounded local experiments rather than stressing the shared machine.

## Decision rule

Keep a change only when it improves cost or latency without a repeatable correctness regression.
Compare matched task/repeat cells, preserve failures, and show uncertainty. A target for a future
release is equal-or-better completion with substantially lower tokens and compute on fresh tasks.
No current evidence supports “dominates all existing solutions” or “millions of agents.”

## Implemented increment: verified collection and semantic baselines

Checked the current agent-browser command documentation and Rust implementation in
[`cli/src/read.rs`](https://github.com/vercel-labs/agent-browser/blob/main/cli/src/read.rs).
Its URL reader already tries direct markdown, a `.md` alternative, and ancestor `llms.txt`
links, and can filter and outline output. This is capable browser-free reading; adding another
fast URL reader would not establish an advantage. Read source for design comparison; no code
was copied into this increment.

Also checked [Firecrawl Extract](https://docs.firecrawl.dev/features/extract), which already
accepts schemas/prompts and multiple URLs or domains, and the current
[Playwright MCP guidance](https://github.com/microsoft/playwright-mcp#playwright-mcp-vs-playwright-cli)
on using CLI skills for token efficiency. Schema extraction by itself is established functionality.
These sources do not establish that competitors lack coverage or provenance capabilities.

This increment adds `collect`: deterministic field rules, source evidence, explicit validation
failures, cross-page deduplication and an output-budget-aware coverage receipt. It also adds
session-private semantic baselines: key additions/removals and changed field names, independent
of markup and row order. Incomplete collections never advance a baseline or infer removals.
Baseline state is bounded to four snapshots of 256 rows / 64KB each; there are no resident watchers.

Limits are deliberate and visible: recognized repeated structures, observable Next links, at
most ten pages; dynamic feeds remain unverified; numeric punctuation is US/UK. No claim of
competitive superiority follows from the local tests. Next evaluation should measure field
accuracy, false completeness, missed changes, and end-to-end task cost on independently authored
sites against the competitors' optimized paths. Replace this extraction strategy if it cannot
reach useful accuracy without accumulating site-specific rules.

## Lightpanda (2026-12-10)

Question: Lightpanda ships its own MCP server. Why not just use that?

### What it is

- [Lightpanda](https://github.com/lightpanda-io/browser) is a browser engine written in Zig with V8 for
  JavaScript. It does no layout and draws no pixels. It speaks CDP (`docs/research/LIGHTPANDA.md`).
- It also ships `lightpanda mcp`: an MCP server with 40 tools, over stdio. Version tested: 1.0.7
  (`bench/reports/webvoyager-lightpanda-2026-12-10/manifest.json`).
- License is AGPL-3.0. Telemetry is on by default; we set `LIGHTPANDA_DISABLE_TELEMETRY=true` on every
  run (`docs/PROGRESS.md`, top section). We download their release binary and run it as a separate
  process. We do not bundle or link it.

### What we measured

All from [bench/reports/webvoyager-lightpanda-2026-12-10/README.md](../../bench/reports/webvoyager-lightpanda-2026-12-10/README.md).
Haiku via `claude -p`, one run per task, one machine (nar-shaddaa), one day.

| | Lightpanda MCP | agentsurf |
|:--|--:|--:|
| Tools | 40 | 1 |
| Claude input tokens added to every turn by the tool definitions | 17,626 | 1,484 |
| Median input tokens per task (6 tasks) | 225,625 | 36,883 |
| Median tool calls | 10 | 4.5 |
| Median wall time | 28 s | 23 s |
| Tasks passed | 3/6 | 4/6 |

- Tool definitions: `tool-cost-lightpanda.json`. The figure is real Claude input tokens, measured as a
  one-word reply with the tool loaded minus a no-tools baseline of 3,727 tokens.
- Tokens, calls, wall time, passes: `summary.md` and `results.jsonl`, same folder.
- **Success is a tie.** 3/6 and 4/6 is noise at n=6. The Wilson intervals are 19%-81% and 30%-90%.
  This run says nothing about which tool answers more tasks correctly.
- The cost gap is large enough to survive the noise on 6 tasks: Lightpanda's median is about 6x ours,
  its total about 7x. It is still 6 tasks with one model. A prompt that tells the model to prefer
  `markdown` over `extract` could change Lightpanda's number, and we did not try that.

How Lightpanda's MCP failed on the tasks (from the report's transcript notes):

- **Results too large.** `interactiveElements` and a large `extract` on Amazon and Booking returned
  270k-350k characters. Claude Code refused them as over its token limit, and the model fell back to
  guessing selectors with `evaluate`. Amazon took 21 calls, Booking 14.
- **A tool that needs another key.** `acceptCookies` returned an error on Amazon and Booking: it
  wants a model API key (`TYPESAFE_API_KEY` or a Gemini key) that the harness did not set. That is
  our setup, not necessarily a defect, but a user would hit the same thing.
- **Answered from link text.** On BBC News it made 2 calls, read a link title and said it had not
  opened the page. The judge failed it as unverified.
- **Amazon is unresolved.** It reached the cart and its own check showed the right product, size and
  colour. The judge saw only a truncated page header and failed it. Neither a real failure nor a pass.

What our own tool did badly: Allrecipes (402 on every page) and Amazon (human-verification page, a
wrong size in the cart). Both failed.

### Why not just use Lightpanda?

The engine and the tool layer are different layers.

- The **engine** loads a page and runs its scripts. Lightpanda is a fast, small one.
- The **tool layer** decides what the model sees (page text, numbered controls, changes only), how many
  calls a task takes, and what is allowed (secrets, SSRF checks, sign-in rules).
- The measurements above are about the tool layer: 40 tools and raw `extract` output cost tokens no
  matter which engine runs underneath. They do not say Lightpanda's engine is slow or wrong.
- So agentsurf uses their engine as an optional tier and keeps its own tool layer. The tier sits
  between ghost (jsdom) and Chrome. The cheapest engine that works handles the page. Chrome takes
  anything that needs pixels, layout, screenshots, emulation, downloads or PDF. A session with a
  sign-in does not use Lightpanda automatically. Details: `docs/PROGRESS.md` (top section).
- It is off by default (`AGENTSURF_LIGHT=ghost`) until it is measured to be better than ghost.
- Where it is wrong, it is wrong quietly: the draft verb table
  (`bench/lightpanda/results/verbs.md`) lists cases such as iframes, hidden text, dialogs and downloads
  where Lightpanda returned a plausible page with something missing. Those are the reason for the
  routing rule above. A wave of fixes is in progress; re-read the table before quoting it.

### What Lightpanda does better

- **It got into Allrecipes.** Its own user agent got HTTP 200 on search and recipe pages; agentsurf got
  402 on every page (report README, "What the transcripts show", point 1). It still failed the task, but it got further. This is the one
  place it clearly beat us in this sample. Lightpanda ignores a user-agent override that contains
  "Mozilla", so sites see its own UA (`docs/research/LIGHTPANDA.md`). We do not know why that UA is
  let through; one site, one day.
- **It is light.** A `lightpanda serve` process measured 12 MB idle and 56 MB after two sites in one
  probe by the lead (`docs/PROGRESS.md`, "First probe"). One probe, not a benchmark. We have no
  Chrome number measured the same way yet; `docs/research/LIGHTPANDA.md` has the placement timings
  when they are final.
- **It is quick on simple pages.** Opening Hacker News took 1.3 s wall through our chrome engine
  against 2.0 s for ghost (same probe). One page, one run.
- **Its page tools are compact when used first.** Its `markdown` and `search` calls were short in
  the ArXiv and Apple tasks, where it matched us.

### Not yet measured

- **Pending: ablation.** agentsurf with the Lightpanda tier on versus off (`AGENTSURF_LIGHT=lightpanda`
  versus the default), same tasks, same day. No numbers yet. Do not claim the tier helps or hurts
  until this is in.
- **Pending: fleet measurements.** Process-tree memory, CPU and p95 latency for many sessions with
  ghost, Lightpanda and Chrome. No numbers yet. The 12 MB / 56 MB figures above are one probe and
  do not stand in for this (ranked opportunity 2).
- A second run of the WebVoyager sample, more than 6 tasks, and a model other than Haiku.
