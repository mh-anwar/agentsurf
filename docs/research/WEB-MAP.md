# A map of the web in the package: built, measured, left out

The atlas learns where a site's search is, and a second visit goes straight there. The idea: visit popular public sites once,
and ship what was learned, so that a first visit is as fast as a second. It works, and it is not worth its place: on the sites
it knows, a first search typically ends 0.36 s sooner, with the same results; it knows 6% of the popular sites visited; and it ages.
**It is not in agentsurf.** The complete version (map, builder, checks, tests, measurement) is kept outside this repository.

## Result

First search, `open(front page); search(word)`, nothing learned, browser up. 40 sites drawn at random from the map (seed 7) and 20
drawn from the ranked sites that are not in it, 3 rounds, rotating order, a new runtime for each visit. 2026-12-24, one machine of 8 cores,
load 0.8 to 4.5. Both sides have the search code of `226d2ca` (`src/findsearch.ts`, `answerFor()`). Per site the median of its rounds.

| 40 sites in the map | median s | p90 s | right results | faster / slower | median saved s |
|:--|--:|--:|--:|--:|--:|
| without the map | 2.37 | 7.93 | 107 of 120 | | |
| with the map | 1.79 | 5.59 | 107 of 120 | 34 / 2 | 0.36 |
| without it, learned on an earlier visit | 1.72 | 6.21 | 107 of 120 | 32 / 1 | 0.33 |

| 20 sites not in the map | median s | p90 s | right results | faster / slower | median saved s |
|:--|--:|--:|--:|--:|--:|
| without the map | 6.48 | 16.24 | 11 of 60 | | |
| with the map | 6.75 | 16.95 | 12 of 60 | 1 / 4 | -0.15 |

Faster and slower: by more than 10% and 0.1 s. Right: the site's own page, with the word in at least two places of its content.

- **As fast as a second visit: yes.** That is the most such a map can do, and it is little: the mean saving is 0.72 s.
- **Where it helps:** 15 of the 40 have a front page that needs a browser. Their median went from 6.08 to 3.37 s. On the 22 that plain HTTP
  reads throughout, a site typically saves 0.24 s.
- **Noise:** the map does nothing for a site it does not have, so the 0.15 s of the second table is chance.
- **The same results:** right and wrong were the same in all 120 pairs.

First open, `open(front page)` alone: 40 sites of the map 1.35 to 1.26 s, median saving 0.03 s; 40 sites listed only because their front page needs a browser
3.82 to 3.45 s, median saving 0.32 s, 19 faster and 5 slower; 20 sites not in the map 1.18 to 1.16 s. Going straight to the browser got one site's
refusal (ebay.ie) in 2 of 3 rounds, where plain HTTP first was let in. Starting the browser while plain HTTP asks did no better (0.02 and 0.06 s).
(Measured on the commit before the new search code, which these opens do not use. Load 1.1 to 15.1.)

## What a wrong entry costs

20 entries were given an address that does not exist, one round: 1.4 s more at the median, 12 s at the worst, and 2 of the 20 ended on
a wrong page that passed for an answer. After that the entry was not used again. One wrong entry undoes about four right ones.

A few hours to half a day after the crawl, 120 entries were searched again with two new words: 97 passed the builder's own test. Most of the other 23 showed too little
about these words, which does not prove the address wrong; six gave the same page for both, one refused, one did not open. How fast entries age over weeks was
not measured.

## How it was built

- **Which sites.** The Chrome UX Report's public top list (`zakird/crux-top-lists`, December 2026, CC BY-SA 4.0): real page loads, by
  exact host. Not Tranco: it mixes in Cloudflare Radar, which is for non-commercial use only. Of the first 50,000: 2,824 more than five hosts of one
  site, 2,481 on StevenBlack's block list (ads, malware, gambling, adult), 2,018 sign-in, mail or machine hosts, 1,202 refused by
  Cloudflare's family resolver, 968 unfit by name, 196 not https, 147 without an address. 25,513 were further down than needed; 14,651 were left to visit. The filters are not
  complete: a few unfit names were still found by eye.
- **The visit.** robots.txt, the front page, one `search()` by agentsurf itself, then the learned address as a newcomer with a second word: 2.3
  pages a site on average, a second apart, no site twice at once. robots.txt was obeyed for every page opened (not for what a page loads by itself). A site that
  showed a check was left alone. The user agent said that a program asks, and nothing of who runs it. No address was written by hand.
- **The proof.** The two pages must differ, and each speak of its own word and not of the other's. Words in the site's language. An address with
  the words in its path also had to work for two words at once: `/tags/{q}` and a wiki's `/w/{q}` open the page of that name and search nothing.
- **Privacy.** No values that could be an id, no settings that say where a visitor is, nothing that names the place the
  map was made from. That last rule was needed: one site had put the town it guessed for us into its search address. The names are given to the builder in a file, because a list of
  them in the source would tell the same.

## Counts

14,652 sites visited (one stayed from an earlier list), 912 proven, 886 in the map after the last filters, 35 KB; read on first need in 1 ms. 162 have a front page that needs
a browser, 271 have results that do. By rank: 42 in the first 1,000. Only 2 of 13 hosts of WebVoyager looked up are in it (apple.com, booking.com); none was
added or taken out for that.

| Why a site has no search in the map | sites |
|:--|--:|
| no search found | 5,255 |
| robots.txt forbids the search (1,476) or the front page (1,420) | 2,896 |
| refused: HTTP 403 or 429, a wall, a bot check | 941 |
| did not open; nearly all refusals too (23 of 24 looked at), counted here by mistake | 878 |
| hardly a page (fewer than 30 words) | 1,222 |
| searched, but no address that brings the results again | 908 |
| moved to another site, or the search is on one | 679 |
| not proven | 568 |
| the front page or the search address is an error | 321 |
| left out by a privacy or address rule | 70 |
| took too long | 2 |

Another 2,976 sites could have been listed for the engine of their front page alone, for 57 KB more.

## Limits

- **The crawl used the search code from before `src/findsearch.ts`**, which finds a search on more sites. A new crawl would list more of them. How much those would gain is not known:
  of the 20 sites outside the map only 5 gave right results at all, and what an earlier visit taught saved 0.1 to 3 s on them.
- The largest sites are the ones that forbid crawling their search. A user's own atlas learns them, the map cannot.
- One place, one day, one language preference (English). The browser was up in every measurement. One machine.

## When to try again

If a search on a first visit becomes slow where the atlas could have known better, or if sites could be learned without a crawl. A map of only the sites whose front page needs a browser
(162 of 14,652) would have most of the gain in 6 KB; it would still be about 1% of the sites.
