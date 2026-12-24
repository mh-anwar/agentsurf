# Forty everyday jobs

2026-12-24, on commit c3b1808. One agent used `agentsurf run -s <session> "…"` with a fresh `AGENTSURF_HOME`, knowing
only the tool description, the replies and `help()`. Twenty jobs were on public sites, twenty on a small local app
written for this. Docs and source were read only afterwards.

What the numbers are worth: one run per job by one agent. The "after" calls were made by the same agent, who by then
knew the answers, so they show what is possible now, not what the next newcomer will need. Times were not compared (the
machine is on Wi-Fi). "Best" is the fewest calls possible in hindsight. The 40 jobs took 65 calls, and 5 more went to
`help()` topics; the best possible is 41. Five jobs could not be finished.

## The jobs

| # | job | calls | best | what happened |
|--:|---|--:|--:|---|
| 1 | Vite: default of `server.port` | 1 | 1 | no line has all three words, so 21 lines came back; the answer was among them |
| 2 | zod: what changed between two releases | 2 | 1 | `find('breaking')` answers for the first page of releases only; the compare page was the way |
| 3 | npm: newest fastify and its licence | 2 | 1 | npmjs.com shows its check for humans; registry.npmjs.org/fastify/latest has both facts, and nothing says so |
| 4 | a long Node.js issue thread | 1 | 1 | |
| 5 | a file in a GitHub repo | 1 | 1 | |
| 6 | Stripe API: is `amount` required | 1 | 1 | two sample answers of about 60 fields each filled half the reply |
| 7 | PyPI: licence and release date of httpx | 1 | 1 | |
| 8 | books.toscrape.com: 3 pages into JSON | 2, unfinished | 1 | 12 of 22 rows, "stop: budget" on page 1; `collect(…, budget=8000)` is refused without saying where budget goes |
| 9 | read a PDF on w3.org | 2, unfinished | 1 | an empty document and 60 lines of parser warnings: Chrome's PDF viewer page was read instead of the file |
| 10 | MDN: exceptions and support of a method | 1 | 1 | |
| 11 | local: form validation messages | 1 | 1 | all three errors shown first |
| 12 | local: confirm dialog with typed name | 2 | 1 | "Delete" on localhost needs the user's approval |
| 13 | local: native and custom dropdown | 1 | 1 | |
| 14 | local: date field and calendar pop-up | 3 | 1 | the open calendar was gone in the second call; every line of the calendar starts with `!`, the mark for alerts |
| 15 | local: drag a card to a column | 2, unfinished | 1 | the column's heading is "text, not a control"; a CSS selector is refused with the advice to name the column |
| 16 | local: upload a CSV | 1 | 1 | |
| 17 | local: find an entry in an endless list | 3 | 1 | `scroll('deploy failed')` was accepted and scrolled once, as if it had looked for the words |
| 18 | local: pay inside an iframe | 3 | 1 | approval for "Pay"; then the typed card number was gone and the empty form was sent |
| 19 | local: a field in shadow DOM | 1 | 1 | |
| 20 | local: a toast that disappears | 1 | 1 | the toast was caught, with a note that "nothing happened after click" |
| 21 | local: sign in with a one-time code | 4, unfinished | 2 | reading the code takes a call, and by the next one the code form is gone |
| 22 | local: why a button does nothing | 1 | 1 | the error with file and line |
| 23 | local: a 9 s API | 1 | 1 | |
| 24 | local: why an order fails | 3 | 1 | approval; then the 422 without its answer, and `body=1` is only in `help('network')` |
| 25 | local: layout on a phone | 1 | 1 | says which box is too wide and by how much |
| 26 | local: a screenshot | 3 | 1 | "1 image(s) omitted; use --json"; `save=1` is only in `help('shots')` |
| 27 | local: a menu that shows on hover | 3 | 1 | `hover('report.pdf')`: "text, not a control"; a CSS selector works, but the reply does not say so |
| 28 | local: a table over 4 pages into JSON | 2, unfinished | 1 | every text field held the whole row; 6 of 40 rows fitted |
| 29 | local: two exports | 2 | 1 | |
| 30 | local: the browser's own validation | 1 | 1 | the browser's messages are quoted |
| 31 | Express: supported Node versions | 1 | 1 | |
| 32 | Wikipedia: HTTP 425 | 1 | 1 | |
| 33 | Python docs: `subprocess.run` | 1 | 1 | `read('subprocess.run')` knew the anchor but printed from the top of the page |
| 34 | arXiv PDF: the model size | 1 | 1 | 28 of 60 loose matches for `d_model = 512` (the PDF says "dmodel"); the answer was in the middle |
| 35 | crates.io: tokio's version and licence | 1 | 1 | |
| 36 | Tailwind: install with PostCSS | 2 | 1 | |
| 37 | web search | 1 | 1 | |
| 38 | what a 503 page looks like | 1 | 1 | |
| 39 | GitHub: issues about Unicode | 2 | 1 | `records('unicode')` looks at the open issues only; the address with `?q=` was needed |
| 40 | GitHub REST: `per_page` default and maximum | 1 | 1 | |

## Problems, by jobs hit and calls lost

| # | problem | jobs | state |
|--:|---|---|---|
| 1 | From the shell, the page does not stay between calls. The next step runs on a freshly opened page: a click on "Create" sent an empty form. `view()` hides it, because it prints the page as last read. | 14, 18, 21; seen in 12, 17, 24, 27 | hill/stay-open |
| 2 | "Delete", "Pay" and "Place order" on the agent's own localhost app need the user's approval | 12, 18, 24 | hill/honest |
| 3 | `collect()` rows are five times as long as their values, so a 40-row table does not fit | 8, 28 | fixed: the short form (see below); the refusal of `budget=` says where it goes |
| 4 | `collect()` on a table puts the whole row in every text field | 28 | fixed |
| 5 | `drag` and `hover` refuse anything that is no control, though drop zones and hover menus seldom are | 15, 27 | fixed |
| 6 | A PDF that only Chrome is given reads as empty | 9 | fixed |
| 7 | A screenshot taken from the shell is dropped | 26 | hill/pictures |
| 8 | `scroll('words')` pretends to work, and no step scrolls until something shows | 17 | fixed: refused, and `scroll(until='text')` |
| 9 | A blocked site is a dead end even where the same facts have a public address | 3 | hill/honest has "blocked" replies |
| 10 | A failed request is listed without its answer or how to see it | 24 | fixed |
| 11 | "nothing happened after click" although the next `wait()` saw the result | 20 | fixed |
| 12 | `read('name')` on reference pages: a dotted name was taken for a domain. `subprocess.run` is one, and led back to the top of the same page; `fs.readFile` failed in DNS | 33 | fixed |
| 13 | Every line of a calendar pop-up carries the alert mark | 14 | open, cosmetic |

## What was fixed

Each has a test that fails on c3b1808 (`test/everyday.test.ts`, `chrome.pdf`, `collect.shape`, `scroll.until`,
`read.entry`). The tool description is four characters shorter than before.

- `collect()`: in a table with one header row, a field named after a column (`customer='text'`, `unit_price='money'` for
  "Unit price") is that cell. An empty cell is reported as missing; before, `money` took the only amount left in the row.
- `drag(a, b)` drops on, and `hover(t)` points at, any text that exactly one visible element shows. If two show it, the
  old refusal stands.
- A PDF opened in Chrome is read from the bytes of the page's own answer, kept while that answer is paused. (A first
  version fetched the file a second time with `Network.loadNetworkResource`. That request is not intercepted: a redirect
  took it to an address the guard refuses. `test/chrome.pdf.test.ts` shows it.) Chromium's headless shell has no PDF
  viewer and made a download of it, which was then fetched again; there the page gets an empty stand-in. Something else
  sent as a PDF is called that. The parser's warnings no longer reach the terminal.
- `scroll('words')` is refused and names `scroll(until='words')`, which loads a growing list until the text shows. It ends
  in one of four ways and says which: found, the list ended, the limit of scrolls (50, `max=` up to 200), the time of the call.
- `read('fs.readFile')` reads that entry of the open page, up to the next one. A dotted name counts as an entry when a
  heading or a paragraph starts with exactly that name; anything else is an address, as before. It goes by the text, not
  by the element's id: the page model does not keep ids, and on the pages tried (Python, Node, Vite) the text has the name.
- `network(failed=1)` ends with the step that shows what the last refused request answered.
- The note "nothing happened after click" is taken back when the `wait()` or `expect()` right after it succeeds.
- `collect(budget=…)` says that budget belongs to the tool call.

## The affected jobs again

| # | job | before | after |
|--:|---|---|---|
| 8 | 3 pages into JSON | 2, unfinished | see the short form: 68 rows take about 900 tokens, so 1 call at the default budget |
| 9 | PDF on w3.org | 2, unfinished | 1 |
| 15 | drag a card | 2, unfinished | 1 |
| 17 | endless list | 3 | 1: `scroll(until='deploy failed')` |
| 20 | toast | 1, with a false note | 1, without it |
| 24 | why an order fails | 3 | 3: the second call now names the third |
| 27 | hover menu | 3 | 2: `click('Rename')` still misses first |
| 28 | table over 4 pages | 2, unfinished | 1: all 40 rows at the default budget |
| 33 | one entry of the Python docs | 1, the page from its top | 1, 4 KB of that entry only |

With the page kept open (one MCP server, approvals off for the local app), three jobs that lost their page: the
calendar took 2 calls instead of 3, the card payment 2 instead of 3, the one-time code 3 instead of 4 unfinished.

## The short form of `collect()`, tried with Haiku

Columns are named once, rows are arrays, and each page's address is given once; missing values, their reasons, the
currency and the coverage are always there. `evidence=1` prints the former rows with their source quotes.

2026-12-24: 14 questions about a table of 36 orders on 3 pages (look one up, highest, lowest, count, add up, missing
values, which page, which currency), each asked once per format. `claude -p --model haiku`, only the web tool, default
budget, an empty folder. The two builds differ in the format alone. One run per question, so a difference of one right
answer says little; the calls and tokens are the result.

| | right | calls | tokens of the replies | output tokens | input tokens |
|---|--:|--:|--:|--:|--:|
| old form | 13 of 14 | 47 | 37,400 | 18,900 | 454,700 |
| short form | 14 of 14 | 30 | 19,100 | 11,000 | 270,800 |

(Reply tokens are characters / 4.) The old form filled the budget after about a third of the rows, and its one wrong answer
gave a highest total without the order number. With either form Haiku often begins with the example in the tool
description, `name='link', price='money'`, although the question names the columns; its second call has them right.

## Proposals

1. **Name the columns when the fields fit none.** `collect(name='link', price='money')` on a table with the columns Order,
   Customer and Total could say so and save the second call seen above.
2. **Approvals on the agent's own app.** The refusal names a setting only a script can use; an agent on MCP has to ask
   the user for each "Delete" on localhost. Whether loopback pages may skip that is the owner's decision, since a
   local admin page can act on real systems. Approvals are hill/honest's topic.
3. **Known public addresses for blocked registries**: npmjs.com/package/x → registry.npmjs.org/x/latest, in the shipped
   site map.
