# The first open of a page that needs a browser

Measured 2026-12-24 with `bench/firstopen/run.ts`: 28 live public pages (5 static, 7 server-rendered, 12
script-built, 4 walled), each opened by the old and the new source in turn on the same machine, as an agent's lone
`open()`. Cold: a new process, nothing started. Warm: a page process and a browser are already up. Four machines,
three rounds with Chromium's headless shell, two with full Chromium. No open failed in either version. The new side was
measured just before the `#fragment` and `perf()` corrections, which do not change what a plain `open()` does.

## Where the time went (old, headless shell, mean ms of the 42 opens that left plain HTTP)

| phase | cold | warm |
|---|--:|--:|
| ghost runs the page (often to fail) | 1754 | 1707 |
| settling in Chrome | 1200 | 1136 |
| fetching: plain HTTP, its stylesheets, then the page again for ghost | 553 | 416 |
| ghost's process starts | 539 | 0 |
| Chrome asks for the page a third time (nav) | 204 | 82 |
| reading, compiling, cookies, rendering | 95 | 78 |
| Chrome starts, a blank page | 56 | 13 |

Starting Chrome was never the problem (30 to 180 ms). The rung before it was.

## Result

Median / p90 ms, old → new:

| | cold | warm |
|---|--:|--:|
| headless shell, pages that left plain HTTP (n=42 pairs) | 3703 / 9387 → 1800 / 5547 | 3058 / 6600 → 1492 / 4138 |
| full Chromium, the same (n=28) | 4374 / 10707 → 2176 / 7519 | 3513 / 9824 → 1659 / 5979 |
| headless shell, pages plain HTTP reads (n=42) | 487 / 837 → 491 / 777 | 393 / 728 → 425 / 744 |
| full Chromium, the same (n=28) | 445 / 825 → 455 / 796 | 392 / 725 → 422 / 708 |

- The site is asked for the page once instead of two or three times.
- Text: the same words, but for ghost's own script errors, a few controls a real layout hides, and more on pages ghost
  could only half read (a search page: 813 words, not 393).
- Memory held (PSS of the child processes, one / four such pages open): ghost 163 / 466 MB, headless shell 110 / 336 MB,
  full Chromium 216 / 521 MB. A session that only reads plain HTTP pages starts neither.
- Slower: tiny script pages. A to-do demo opens in 425 ms warm, not 237; cold with full Chromium in 1265 ms, not 780.

What is left is settling: 2.0 s of the 2.5 s mean.

## What changed

1. The fetched HTML is handed to the next engine (`NavRequest.have`); an empty shell's stylesheets and frames are not read.
2. An agent's script-built page skips ghost while a real browser can take it (`RunCtx.straightUp`). A bot wall always does.
3. The browser starts while plain HTTP is still asking, for sites the atlas or `src/atlas/prior.ts` expects to need it.
4. A browser silent for 4 s after its start gets a second one next to it, with a new profile.

## Tried and dropped, or not done

- **`--disable-crashpad-for-testing`.** Full Chrome waits for its crash handler process before it answers DevTools: with
  the handler stopped, `Browser.getVersion` never returns. The flag avoids that, but full Chromium 159 then loads no page
  at all. A test keeps it out.
- **Starting Chrome on the server's first call.** Saves at most the 30 to 180 ms of a launch, and everyone who only reads
  static pages would pay the memory.
- **Racing the engines.** Two engines running one page's scripts send its requests twice; without ghost there is nothing to race.
- **Going straight to Chrome on sites in the prior.** Not measured: plain HTTP costs about 0.2 s
  there and its HTML is reused, so there is little to win.
