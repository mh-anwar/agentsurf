# Where an agent's call spends its time

Agents write `open(…); wait(3); js(…); wait(2); find(…)`. On live pages most of such a call used to be agentsurf waiting for quiet
that had been there already. This note says what was changed, what it brought, and what was left alone.

## Measuring

`bench/tooltime/run.ts` runs live programs of the kinds agents write (`programs.ts`) in two checkouts, back to back and in
alternating order, each checkout in a process and browser of its own, each run in a new session. It reports wall time, the phases
(`src/trace.ts`), the CPU of agentsurf and of the browser, and compares the page each side ended on, word by word, next to how much
two runs of the old side differ from each other.

    node bench/tooltime/run.ts --old ../agentsurf-base --new . --rounds 5 --jobs 2

Both checkouts need a real `node_modules` directory: through a symbolic link the script engine cannot start, and that side then goes
straight to Chrome. Do not run it on a machine whose load is above its core count.

## Result

Base `03963f4`, changed `26e4862`, 2026-12-24: 21 programs, 5 counted rounds, 105 pairs, three machines, load at or under the core
count (one touched 12.1 of 12 while warming up).

| Per program | Before | After |
|:--|--:|--:|
| median | 5.5 s | 3.3 s |
| p90 | 10.7 s | 7.0 s |
| all 105 together | 641.6 s | 413.1 s |

The median of the paired savings is 1.4 s, and the changed side was faster in 100 of 105 pairs. An earlier run of the same size, on
the commit before and with one machine busy, gave 6.2 to 3.9 s and 12.3 to 9.1 s.

| Program | Pairs | Old s | New s | Saved s (paired median) | Words kept | Old against old | Required text old / new |
|:--|--:|--:|--:|--:|--:|--:|:--|
| hf-typed | 5 | 3.4 | 2.9 | 0.5 | 100% | 100% | 5 / 5 |
| apple-shop | 5 | 2.8 | 2.2 | 0.7 | 100% | 100% | 5 / 5 |
| booking-search | 5 | 7.3 | 4.2 | 3.1 | 95% | 88% | 5 / 5 |
| coursera-scroll | 5 | 8.6 | 5.1 | 3.4 | 98% | 96% | 5 / 5 |
| bbc-news | 5 | 8.1 | 5.1 | 3.0 | 100% | 100% | 5 / 5 |
| arxiv-search | 5 | 5.5 | 3.1 | 2.5 | 100% | 100% | 5 / 5 |
| youtube-search | 5 | 3.7 | 3.4 | 0.3 | 97% | 97% | 5 / 5 |
| hf-records | 5 | 3.3 | 2.1 | 1.2 | 100% | 100% | 5 / 5 |
| amazon-search | 5 | 9.3 | 5.6 | 3.7 | 96% | 96% | 5 / 5 |
| maps-click | 5 | 11.7 | 7.3 | 4.4 | 99% | 99% | 5 / 5 |
| crates-spa | 5 | 4.7 | 2.5 | 2.2 | 100% | 100% | 5 / 5 |
| cambridge | 5 | 3.6 | 2.6 | 0.9 | 100% | 100% | 5 / 5 |
| algolia-waittext | 5 | 1.5 | 1.3 | 0.3 | 100% | 100% | 5 / 5 |
| steam-scroll | 5 | 5.7 | 4.5 | 1.2 | 100% | 100% | 5 / 5 |
| maps-search | 5 | 6.1 | 3.1 | 3.0 | 100% | 100% | 5 / 5 |
| maps-again | 5 | 12.7 | 3.9 | 8.5 | 100% | 100% | 5 / 5 |
| github-search | 5 | 2.7 | 2.3 | 0.2 | 100% | 100% | 5 / 5 |
| bing-search | 5 | 3.5 | 2.8 | 0.8 | 23% | 32% | 5 / 5 |
| wolfram-fill | 5 | 10.4 | 9.3 | 1.3 | 94% | 94% | 5 / 5 |
| espn-scores | 5 | 6.7 | 3.5 | 2.9 | 100% | 100% | 5 / 5 |
| flights-home | 5 | 3.6 | 2.5 | 1.0 | 100% | 100% | 5 / 5 |

"Words kept" is the share of the old page's words the new one has; "old against old" is the same between two runs of the old side.
Bing answers this program with other, mostly unrelated results each time. Two things looked like early reads and were not: Maps listed
other libraries in 2 of 5 runs of the earlier measurement, and Bing's page had half its usual length or less in 2 of 10. Read again on
the same page after 5 to 6 s more, the Maps list was unchanged in 12 of 12 sessions and the Bing page in 24 of 24. (None of those 24
was as short as the two; the shorter of the two had its pager and footer.)

**Where the time goes now:** waiting for the network 41%, the load event 18%, `wait()` 15%, navigation and plain fetches 12%, the
script engine 5%, reading the page 4%, compiling 0.6%.

**CPU:** agentsurf's own process used CPU for 5.0% of the wall time before and 7.1% after (0.28 s a program); the browser 46% and 66%.
A rewrite in Rust could at the very most save those 0.28 s, and compiling a page, the part it would help most, is 24 ms of it.

## What changed

All of it applies to an agent's call only (`SessionCtx.agent`). `agentsurf test` steps settle as before.

| Change | Why |
|:--|:--|
| **One quiet clock.** `wait(n)` ends after 1 s of rest, counted from when the page came to rest and not from when the wait began. Nothing before the last action counts | `open()` had just seen half a second of quiet; the wait started from zero, and a third settle followed it |
| **Text standing still ends a wait** as it ends a settle, when nothing is due that could change it | one tracker without an answer held `wait(3)` to its end |
| **What cannot show does not count as loading**: requests of frames from other sites (the page view never reads into those), and `blob:` / `data:` addresses | ads; a worker's blob script is never reported as finished, so a map was "loading" for ever |
| **The load event is not waited for** once the page is parsed, its text stands still and only late requests to other hosts are open | an ad's frame held it for up to 3 s |
| **Scripts that only look something up** (`onlyReads` in `src/jsvalue.ts`, an allow-list) are not followed by a settle | `js('location.href')` cost half a second |
| **An unchanged page is not read again** after a wait or a look-up | |
| **A page that rewrote its own address** while the agent waited is still the page that was opened, so `open()` of the same address keeps it | a map adds its centre to the address, and was loaded again in every call |
| **A pause in the built-in script engine** passes on the page's virtual clock; its requests are waited for in real time | the page is frozen between calls, so sleeping did nothing for it |
| **A page that is still computing is not at rest**: a look its scripts kept waiting for more than 150 ms starts the quiet again | on a slow machine a map was read before its controls were drawn |

## Caught by comparing the text

- Counting quiet from before the last action: `fill('Filter', …); wait(2)` returned at once with the unfiltered list (40% of the words).
  The clock starts again at each action, and `test/runtime.waitpause.test.ts` holds the case.

## Not done

- **Returning from `open()` as soon as the next `find()` would match.** The first match is not the whole list; `find()` shows all of them.
- **Skipping the read between two steps when its view is never printed.** Reading and compiling together are about 5% of the time, and
  the read of a page that did not change is skipped already. Clicks need theirs to say when nothing happened.
- **A shorter still-text window than 0.8 s, or a shorter rest than 1 s.** Not measured: it saves a few tenths of a second a step and takes them from the
  margin that keeps a page from being read too early.
- **Rust.** See the CPU share above: the rest is the site, the browser and waiting.

## Known limits

- A page that fills itself from a message sent by another site's frame can be read before that message comes.
- A page that only starts its work on a timer longer than 1 s after all else has gone quiet needs `wait('text')` or `wait(timeout=3)`.
