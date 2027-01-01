# See it: what a person sees and can press, an agent sees and can press

2026-12-24. Eight causes from the [dev-v3 baseline](../../bench/reports/webbench-dev-v3-2026-12-24/README.md), then a comparison of the page view with what
is visible on 59 random sites. Every fix is general, has a local page in `test/seeit.test.ts` that failed before, and was looked at on the live site.

## The eight

| # | Seen on | Cause | Now |
|--:|:--|:--|:--|
| 1 | bandcamp | `<body class="enable-cookie-control">`: a short page was taken for its own cookie banner and left out | What holds the page (body, `main`, `nav`, `h1`) is never the banner |
| 2 | trip.com | A Search button that is a bare `div`, with the handler at the root of the app | When no control matches and exactly one visible element reads just that, it is clicked and the reply says so. It becomes a control of the page view first, so approval rules judge it as a button. Headings, pictures and long cards with a handler are controls |
| 3 | john lewis | Filters folded in `<details>`; nothing said that they open, and `click('Brand')` went to the "Brands" menu | `<summary>` is a control (✓ when open), and a control answers to its visible text ("Brand") as well as its full name ("Brand filter") |
| 4 | radiotimes | One schedule per channel at `/<id>/schedule`; `data('schedule')` always gave the first | The last one loaded, with whose it is, read from the page's other data: `htps/schedule (ITV1 London)`. The others are named; `data('ITV1 London')` works |
| 5 | eventbrite | The highest price was in the data and not on the page | The note on the list gives the call that shows such fields: at most three, only clear names (price, rating, stock, address …), only when their values are not on the page. `fields=` finds a name deeper in a row |
| 6 | instructables, menshealth | `find()` took the best 40 of 61 rows by score, so the fourth was missing between the third and the fifth; `records('word')` did not say it had left rows out | Rows of one list come in page order, every row left out is counted where it stood (`… +2 rows`), and `records('word')` names the first three it left out |
| 7 | sofascore | 403 with a JSON body over plain HTTP was final | 401, 403 and 429 are tried once in Chrome. Refused there too: the first answer stands, and the site is not asked twice again for ten minutes. A bot check is reported as `blocked:` |
| 8 | several | After a miss the agent stopped | One line with the exact call: the first result, the further pages, the site's own search, or the version of the site that was asked for when the visitor was sent to another country. Nothing when no step stands out |

A refusal that names a wait (`Retry-After` above 0) or asks for a password stays final: it is the same for a browser.

trip.com showed its own human check when it was tried, so cause 2 was not repeated there; local pages cover it in both script engines.

## What else was missing

Sites: the first 5,000 of the [Tranco](https://tranco-list.eu) list `N4ZGW`, without adult, advertising and infrastructure names, 90 drawn with seed 20261224. 30 had no
page, refused, or looked adult or throwaway on sight; 59 gave text. Each was opened in Chrome and compared with the text nodes and controls that a separate check in the page finds visible.

| 58 sites measured both times | Before | After |
|:--|--:|--:|
| Visible words missing from the page view, of about 47,000 | 3,124 | 728 |
| Sites with more than 5% missing | 14 | 4 |
| Sites with none missing | 39 | 48 |

"Before" already has the eight fixes. A last fix came after this count: franceinfo went from 9.3% to 0, reddit from 16.6% to 1.6%.

| Gap, largest first | Example | Fix |
|:--|:--|:--|
| A link's or button's text was cut at 110 characters and the rest was nowhere, not even for `find()` | franceinfo, 20minutos, reddit, perl.org | Headlines up to 300 characters stay whole; of a card or a longer text the name is short and the rest follows it |
| White text on a dark box counted as invisible when the box was outside the web component, beside the text, or in `::before` | prudential (the whole first screen) | The background is looked for through slots and shadow roots; before text is hidden for its colour, what lies under it is looked at |
| Boxes side by side without a space read as one word: "1" and "2.27" as "12.27" | betpawa | A space between boxes the layout separates; "H₂O" stays one word |
| A clickable box named by `aria-label` lost the text it shows | cnnbrasil (exchange rates) | The text follows the name |

## Cost

Old and new code opened 29 of these sites at the same time.

| | Median change per page | Total |
|:--|--:|--:|
| `open()`, `view()` at the usual budget | 0.0% | +2.8% |
| `find()` with a match | 0.0% | +4.8% |
| `find()` without one, next step included | 0.0% | -2.5% |
| the whole page, no budget | 0.0% | +7.9% |
| time to open | -5% (noise) | -3% |

The totals include pages whose content changed between the two loads: reddit's feed alone took `find()` from 87 tokens to 405. Afterwards the row marks were limited to lists of six rows
or more, which takes a few tokens off `find()`; that was not measured again. Reading the page inside Chrome takes the same time on ten heavy pages (49 ms against 59 on the
Guardian, 84 against 82 on Fox News). The tool description did not change.

## Left

- xiaomi still counts 23.5% missing: captions that lie outside the visible part of their slide. A person does not see them there either, so the comparison counts them wrongly; why the page view leaves them out was not looked into.
- Links to a place on the same page (`#about`) are read as text, on purpose.
- The colour check over plain HTTP (`src/style.ts`) does not look for a box beside the text; only Chrome does.
- `data()` does not see answers to POST, so extra fields in GraphQL lists are not named.
- The country hint knows a country by its address only (`/en-ca/`, `.ca`), not by a site that changes its content in place.
- A site that lets Chrome in after a check that clears by itself is given the usual five seconds and no more.

## Continuing through long results

The list-order fix above kept the early rows together. A search could still
stop at 40 matches, a low score or the reply budget. Repeating it returned
the same selection. Now a shortened reply gives the next match number.
For example, after `next: from=41`, use `find('garden', from=41)` on the
same page. A changed page can change the ranking.

Run `node bench/discovery/find-pages.ts`. For the baseline, pass the path to
a v0.7.0 checkout as the last argument to the same driver. It uses a synthetic
list and four saved pages. Each search gets 500 estimated tokens per reply.
The driver follows only the hints in the result header. It counts distinct
matching blocks whose rendered text appeared in full, including context.
Each block has a unique rendering in these examples.

| Page and query | Matches | First reply, both versions | After following hints | Replies with hints followed | Total estimated output tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| Project list, garden | 61 | 40 | 61 | 2 | 651 |
| Hacker News, points | 29 | 8 | 29 | 4 | 1,729 |
| MDN, api | 28 | 25 | 28 | 2 | 554 |
| Python docs, asyncio | 15 | 14 | 15 | 2 | 566 |
| Wikipedia, web | 46 | 18 | 46 | 6 | 2,784 |
| Total | 179 | 105 | 179 | 16 | 6,284 |

The five initial replies cost 2,149 estimated tokens on v0.7.0 and 2,184
with hints. The largest new reply took 491. Reading everything costs 11
additional calls. This measures coverage through `find()` on fixed examples.
Other commands could already retrieve more content. No live task pass rate,
network time or model preference was measured here.

For the [table search](../../bench/compiler.ts), nearby rows with the same
header rules can reuse the previous scan above them. The renderer still checks
every intervening group label. On the 6,000-row case with the final 40 matches,
the median fell from 11.09 to 6.63 ms with identical output. This was a local
CPU comparison on Linux x64, Node 24.24.0, with a shared compiled page,
four warmups and 21 pairs in alternating order. Absolute times vary with load.
