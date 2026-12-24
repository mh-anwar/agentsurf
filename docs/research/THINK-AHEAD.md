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

1. **The browser is asked at the second refusal** by a big engine, while the rest are still out, or at once when all of them are
   cooling down from an earlier refusal. One refusal is not enough: Bing's plain endpoint often fails where the others work,
   and nobody should start a browser for that. A plain engine that answers after all ends the browser's search.
2. **Its results are read as soon as the page is parsed** and shows five or more (`NavRequest.enough`). Fewer, and it is settled as
   before.
3. **An engine that refuses the browser too is left alone for a while**, as it was already for plain requests.
4. When the browser has answered, plain requests still out get 0.25 s more.
