# Native and browser adapter comparison

Run `node bench/native/run.ts 5` from a checkout with development dependencies and sandboxed Chromium. Set `AGENTSURF_CHROME` to choose the executable. The default runs both adapters in separate Node processes using the same executable. Append `native` to measure only the direct Chrome path with no Playwright import, or `test` to measure only the browser adapter. Set `AGENTSURF_CHROME` explicitly when running the test adapter alone to override its browser default.

Each round creates fresh member and guest sessions on a loopback fixture. A cookie unlocks the orders page and its API. The page renders the team from local storage, the current parcel from the API and the browser's viewport dimensions. Both adapters must pass the same checks before and after filtering, reject a guest's attempt to find the member's status and retain the member's state. Extra document or API requests fail the run.

Each JSON line reports one adapter. Times are wall-clock milliseconds.

- `coldMs` combines module import and initialization (`startupMs`) with the first workflow (`firstMs.total`). The native browser starts lazily during open. Node startup, fixture setup, final browser shutdown and tokenization are excluded.
- `warmMedianMs` gives medians across the requested additional rounds sharing the browser. Compare session creation and open together because adapters create pages at different times. `role5` and `text5` each cover five separate calls. The total is the median of round totals.
- `firstTokens` and `warmMedianTokens` count each returned string separately with o200k_base, including the expected guest error message. They exclude input and protocol overhead.

## Idle sign-ins and memory

On Linux, `node --expose-gc bench/native/idle.ts` holds an in-memory session for 17 minutes.
Supply a cycle count to repeat. It uses the normal ten-minute page and five-minute browser
idle limits, with time for the pool sweep. It checks the browser exits, no background visits
occur and a returning member retains the cookie and local storage while a guest receives
neither. Logs include the process count, proportional memory of the process tree (PSS), and
Node heap after garbage collection. Memory totals depend on the machine and browser.

## Recorded sample

On Linux x64, Node 24.24.0 and sandboxed Chromium 159, a 20-round run at commit
`14cc65f` produced the measurements below. Each adapter ran in its own process. The
Playwright adapter used playwright-core 1.66.1. A single startup is sensitive to load.

| Adapter | Cold (ms) | Median warm (ms) | Five role checks (ms) | Five text checks (ms) | Warm output tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| Native CDP | 1,176 | 675.8 | 20.1 | 77.8 | 83 |
| Test adapter | 1,813 | 925.5 | 33.6 | 110.2 | 83 |

An earlier five-round comparison of the same fixture measured 2,364 tokens before
successful programs ending in an assertion stopped emitting the page automatically.
Both adapters then measured 83. This saving depends on the page size and the mix of
actions and checks. An explicit `view()` still requests the page.
