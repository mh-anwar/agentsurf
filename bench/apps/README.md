# Script engines on unfamiliar apps

Use Linux, Node 24, GNU tar, util-linux, iproute2, the development dependencies
(including jsdom), sandboxed Chromium and optionally Lightpanda. Run from the
repository root. Setup and recording need the network. Replay needs unprivileged
user namespaces and uses only loopback.

```sh
node bench/apps/setup.ts
node bench/apps/record.ts
heavy -- sh bench/apps/offline.sh bench/apps/run.ts
heavy -- sh bench/apps/offline.sh bench/apps/run.ts --only react,lit,live-astro,/spa --engines chrome,ghost --ghost-dom=own --rounds 3 --json > /tmp/apps.json
```

Use `--only apps`, `farm`, `live` or comma-separated case names from
[set.ts](set.ts). Prefix recorded names with `live-`. The default runs every
case with Chrome, Ghost and any installed Lightpanda. Without Chrome, reading
scores are absent. `--ghost-dom=jsdom` (default) or `own` sets
`AGENTSURF_GHOST_DOM` before creating the pools. The baseline revision
ignores that variable. The label records what was requested.

## Inputs

[Setup](setup.ts) checks SHA-256 pins before unpacking the built examples
from [TodoMVC](https://github.com/tastejs/todomvc/tree/ff43b02e59dfa604386bb382034b2cd07c2bcd8a/examples)
and published npm tarballs in `~/.cache/agentsurf-bench/apps`. It runs no
package scripts or builds. The five smaller examples come from the npm README
snippets and Alpine's Start Here guide. The harness points imports at local
bundles, registers the Stimulus controller, calls Solid's current lazy template
factory in its precompiled example and supplies the htmx POST response. Only
the engines execute downloaded JavaScript, in fresh sessions with no user
profile. The wrapper creates a new network namespace and brings up loopback.
The native API requires the Chromium sandbox. Private addresses are enabled
for local fixtures, so do not run this on a networked interface.

[Recording](record.ts) uses an in-process recording proxy. A static HTML parser
requests the document and up to 24 distinct same-origin script, modulepreload
and stylesheet URLs in document order. Four sites can record concurrently,
one request at a time per site. No cookies, redirects, cross-origin requests,
image loads, login flows or challenge handling. Each successful recording
includes the URL, time, response bodies, MIME types and failed asset paths.
Existing files are reused. Keep the same cache to compare revisions. A fresh
recording on another date can differ. A failed document makes recording exit
nonzero. Replay gives each page its own local origin, preserves paths and
queries and returns 404 for missing resources. Absolute external URLs, lazy
chunks, fonts, API calls, security headers and HTTPS semantics can differ from
the live site. This measures reading the same snapshot, including incomplete
hydration. It cannot measure bot detection or live network performance.

## Scoring

Each case gets one native session per engine per pass. Three concurrent
sessions check correctness. A separate serial pass times each case once by
default. Increase `--rounds` for repeated timing on a subset. No cross-engine
fallback is accepted. Every call has a five-second abort signal. An app fails
at the first error or wrong visible output. Later steps are marked skipped.
JSON includes individual checks, timing samples and their failures.

* TodoMVC checks the input, three distinct additions, completing Cobalt,
  Active, Completed, All, clearing completed, hovering Amber's checkbox and
  deleting Amber. It checks the item names, their multiplicity and remaining
  count against the expected state. Only the synthetic delete step can
  confirm a guarded action. The clear column counts flows through clear
  completed, before hover and delete.
* Alpine, Petite Vue and Solid increment three times. Stimulus greets two
  different names. htmx replaces the button with a known server response.
* Reading uses all 22 placement farm paths (seed 7) and 30 recordings. A
  successful open must return body text. Line and word scores are medians
  of set intersection over union with Chrome after placement normalization.
  A failed engine read scores zero. A failed reference is excluded for
  everyone. The compared column reports the denominator. Matching words
  cannot prove correct order, layout, accessibility or interaction.

Wall time covers the flow including session teardown, excluding pool creation
and shutdown. The first case can include lazy startup. CPU sums sampled Linux
child process deltas (10 ms ticks). Peak memory sums child RSS at boundaries
and every 100 ms. Short-lived processes can escape sampling, shared pages
can count twice, and Node driver costs are excluded. Rows report median
wall and CPU over rounds and highest sampled RSS. The table takes medians
across cases and the maximum RSS in each group. Failures stop early, so
compare timings only for equivalent successful work. A failure can be in
the native action or text extraction layer as well as the DOM.

## Baseline, 2026-12-29

Linux x64, agentsurf 0.4.0 at baa177b, Node 24.24.0, Ghost with jsdom
31.3.0, Lightpanda 1.0.7, Chrome for Testing 161.0.8219.4. One correctness
pass and one timed round took 170 seconds. One-minute load went from 4.04
to 8.14. Recordings were taken that day. These are single-run observations.

| Engine | Set | Passed | Through clear / 17 | Wall ms | CPU ms | Peak MiB | Line | Word |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chrome | Apps | 22/22 | 17 | 1276.5 | 295 | 489 | | |
| Ghost | Apps | 5/22 | 16 | 460.5 | 1385 | 275 | | |
| Lightpanda | Apps | 5/22 | 0 | 634 | 80 | 60 | | |
| Chrome | Farm | 22/22 | | 142 | 100 | 494 | 1 | 1 |
| Ghost | Farm | 22/22 | | 430 | 1435 | 276 | .925 | .981 |
| Lightpanda | Farm | 22/22 | | 127.5 | 50 | 78 | 1 | 1 |
| Chrome | Recorded | 30/30 | | 225 | 205 | 678 | 1 | 1 |
| Ghost | Recorded | 29/30 | | 882.5 | 2585 | 463 | .903 | .923 |
| Lightpanda | Recorded | 30/30 | | 196.5 | 115 | 216 | .976 | .995 |

All engines passed the five smaller examples. Ghost's first failure on
every TodoMVC implementation except Web Components was a missing delete
button after hover. On Web Components, Enter left the first name in the
input. Lightpanda did the same on Web Components and Lit. On the other
15 it showed the names without a usable per-item checkbox. These are
failures of the agent-visible flow. The WebDriver document exceeded Ghost's
five-second limit during concurrent checks and passed in the serial round.
