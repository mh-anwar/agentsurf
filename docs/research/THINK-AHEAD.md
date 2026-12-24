# Loading pages while the model thinks

The idea: when a reply goes out, guess the one to three addresses the agent opens next and load them while the model is
thinking. Measured before building, 2026-12-24. **It was not built: the most it could save is 0.3 s of the 7.2 s a task spends
in tool calls.** The effort went into the largest piece of tool time the analysis showed instead, web searches.

## What could be predicted

Data: the 210 runs (70 `dev-v2` tasks, 3 each) of build `new2` in `dev-v2-round2-2026-12-24`: 7.2 s in tool calls per task, 714
gaps between a reply and the next call.

**The gap is short.** Median 1.05 s, p75 1.5 s, p90 2.0 s. A page that takes 3 s to load still has 2 s to go when it is asked for.
Knowing every next address in advance, all of them loaded in time or as far as the gap allows, would save 1.8 s per task.

**Few next addresses are links.** 97 of the runs (66 of the 70 tasks, 348 later calls) were replayed live to see where the links of
each reply lead. Candidates were ranked by: shown in the reply, in the main part of the page, words shared with what was
searched or looked for, position. Links that look like actions were left out.

| The later call goes to | Calls | s per task | Saved if always known | A link of the page before | Hit with 1 / 2 / 3 guesses |
|:--|--:|--:|--:|--:|--:|
| an address not opened before | 133 | 1.83 | 0.89 | 32 | 12 / 15 / 15 |
| a search | 29 | 0.85 | 0.27 | 0 | 0 |
| a page opened before | 55 | 0.68 | 0.40 | 8 | 0 / 1 / 2 |
| a click on a link | 29 | 0.66 | 0.26 | 27 | 13 / 16 / 19 |
| a click on something else | 26 | 0.45 | 0.21 | 0 | 0 |

| Guesses per reply | Saved, s per task [95% interval over tasks] | Pages fetched per task |
|--:|--:|--:|
| 1 | 0.15 [0.07, 0.25] | 3.5 |
| 2 | 0.27 [0.14, 0.43] | 6.9 |
| 3 | 0.32 [0.18, 0.49] | 10.3 |
| 5 | 0.37 [0.22, 0.56] | 17.0 |
| 10 | 0.43 [0.28, 0.61] | 32.6 |

These are upper bounds: every hit is credited with the whole gap, and loading three pages at once is taken to cost nothing.
The bar set beforehand was 0.7 s. Agents mostly write the next address themselves: a search with new words, `/news/science`,
`/apple-tv-4k/specs/`. No link on the page says that.

**Starting the browser with the session** saves the 30 to 180 ms of its launch, once ([FIRST-OPEN.md](FIRST-OPEN.md)), and costs its
memory in every session that never needs one. Not done.

**Search addresses taken from a page's own links** ("Data Science" leads to `/courses?query=data%20science`) would spare a front
page that is only drawn to be searched. Of 60 well-known front pages, 26 could be read over plain HTTP; 3 matched, and 2 of
those were wrong (`?type=`, `?source=`). Dropped.

## Where the time is instead

Calls that end in a web search cost 1.1 s per task: 35 first calls of 4.0 s and 40 later ones of 2.3 s. From most
addresses the big engines refuse a plain request or answer it with something else. The browser was asked only after every engine
had failed, the small ones included, one after the other; and its results page, complete in the HTML, was then
waited for until its scripts had gone quiet.

## What changed

1. **The browser is asked at the second refusal** by a big engine when none has answered, while the rest are still out, or at once when all of them are
   cooling down from an earlier refusal. One refusal is not enough: Bing's plain endpoint often fails where the others work,
   and nobody should start a browser for that. A plain engine that answers after all ends the browser's search.
2. **Its results are read as soon as the page is parsed** and shows five or more (`NavRequest.enough`). Fewer, and it is settled as
   before.
3. **An engine that refuses the browser too is left alone for a while**, as it was already for plain requests.
4. When the browser has answered, plain requests still out get 0.25 s more.

## Result

**The same searches, old against new** (`c3b1808` against `58bd645`), back to back in alternating order, each in a new process: 12
queries, 3 rounds, 36 pairs, giedi-prime (12 cores), two at a time, load 1.1 to 2.2. No model involved.

| Searches | Pairs | Median, old → new | Mean saved [95% interval over queries] | Faster in |
|:--|--:|--:|--:|--:|
| all | 36 | 4.07 → 3.10 s | 0.80 s [0.45, 1.17] | 32 |
| the browser was needed | 24 | 4.36 → 3.18 s | 1.19 s [1.00, 1.49] | 24 |
| plain requests were enough | 12 | 1.75 → 1.73 s | 0.02 s [0.00, 0.05] | 8 |
| the next search of the same process | 36 | 1.99 → 1.59 s | 0.45 s [0.21, 0.70] | 28 |

Both sides listed the same number of results in 35 of 36 pairs, and in 33 every site the old one listed was in the new list.

That run also showed a browser started for nothing: when Bing had answered already, two refusals by others still started one. Corrected
afterwards (`b20c7f5`), so a search that plain requests answer starts a browser only if two engines refuse before one answers.
Seen again on `b20c7f5`: in the three searches Bing answered, no browser was started (7 pairs, load 14 to 23, so their times do not count).

**Whole tasks: no difference shown.** `dev-v2`, 70 tasks, one repeat, two shards, `c3b1808` against `b20c7f5`, giedi-prime:

| Per task | Old | New | Difference [95% interval] | p |
|:--|--:|--:|--:|--:|
| tool seconds | 9.5 | 10.2 | +0.7 [-0.8, +2.4] | 0.38 |
| total seconds | 18.3 | 19.2 | +0.9 [-1.1, +3.0] | 0.39 |
| calls | 4.6 | 4.7 | +0.1 [-0.5, +0.6] | 0.77 |
| input tokens | 50,936 | 47,971 | -2,965 [-11,886, +4,579] | 0.53 |
| passed | 60 of 70 | 55 of 70 | -7 points [-14, 0] | 0.13 |

- The run could not have shown the gain. Web searches are about 1.1 s of a task, of which this saves a few tenths; the interval is 3 s wide.
- The machine was not calm throughout: for 28 of the 70 tasks a run started at a load above 12 on 12 cores.
- Six tasks passed only with the old build, one only with the new. Read one by one, none was lost to different search results: four
  of the six made no web search in the new run, one misread the right kind of article, and one gave the same recipe that the judge
  accepted from the old build. With one repeat a loss of quality is not ruled out either; three repeats would tell more.

The rows are in `~/keep/agentsurf-bench/think-ahead-2026-12-24`, the replay, scoring and pairing scripts in `think-ahead-work` beside it.
