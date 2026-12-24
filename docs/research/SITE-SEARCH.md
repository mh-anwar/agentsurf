# Finding a site's own search

Measured 2026-12-24 with `bench/sitesearch/run.ts`, without a model. The question: after `open(site); search('word')`,
is the agent looking at that site's results for that word?

## What was wrong

On 12 of 60 sites of the dev-v3 benchmark `search()` said "no search box found", and 8 of those tasks failed. On ny.gov it
said "searched this site" and showed the front page. When a site had no box, the web results that stood in for it
could come from any site.

## What it does now

The ways, cheapest first. The first one whose page *answers the search* ends it. All of it has about 8 s (below).

1. What worked from this page before (the atlas), the form on the page, the address the page publishes (OpenSearch, `SearchAction`).
2. Typing into the page's search box; if Enter does nothing, the button beside it.
3. Over plain HTTP: a link to a search page; if there is none, `/search?q=` and `/?s=` side by side. Nobody said that such an address is a search,
   so it is asked a second time with a made-up word, and only links that are not there then count.
4. In the browser: a second search box, the button or icon that opens the search (by label, title, test id or icon name,
   in about 30 languages), a lone text field that asks for nothing in particular.
5. A page that calls itself "Search" but draws its results by script.

**Does the page answer?** (`answerFor` in `src/sitesearch.ts`) Lines about the words that were not on the page before, or the
site's word that there are none. A page that only repeats the words counts when they are in its address or it stayed in
place. The front page again, or another page that happens to hold the word, does not. When the site's own box took the
words to a page with nothing about them, the reply says so. Only addresses that gave results are remembered.

**Never:** a cookie dialog is refused or left, not agreed to. While a dialog holds the keyboard, Enter is not pressed: on volkswagen.de
it would have pressed whatever the dialog had in focus. A bot check in front of a search is where it ends.

**No search found:** web results from that site only, and the first note says so. An engine that answers with other sites is
passed over for the next. If none has anything, the answer is empty and names `site='web'`.

## Method

- 60 sites drawn with a fixed seed from the first 10,000 of the [Tranco](https://tranco-list.eu) list N4ZGW (`draw.ts` has the rules: a public
  family filter takes out adult and malware domains; what serves no page of its own is infrastructure). Nobody picked one. Plus the 12
  sites of the benchmark report, and ny.gov.
- Two words per site, the commonest in its own links. Old (`82ca995`) and new source in turn, order alternating, a process each
  with nothing learned; the second word shows what was learned from the first.
- "Right" is judged by the runner, not by the code: the site's own page, not the one before, with two links about the word that
  are gone when the same address is asked for a made-up word, or "no results".
- Web search is stood in for by an empty answer: search engines refuse whoever asks this often. The times are the site's part only.

## Result

73 sites, 146 searches per version. Nine sites refused every request of both versions (iso.org, jal.co.jp, jamanetwork.com,
netshoes.com.br, thepaper.cn, uptimerobot.com, pchome.com.tw, betclic.ci, toongod.org) and are left out. New code: `ef9e9db`.

| Searches with | old | new |
|:--|--:|--:|
| 51 drawn sites (102): the site's search used | 38 | 60 |
| … right results | 26 | 51 |
| … said to be searched, judged wrong | 12 | 9 |
| 13 sites of the report (26): the site's search used | 7 | 18 |
| … right results | 3 | 18 |
| … said to be searched, judged wrong | 4 | 0 |
| All 64 sites: right for at least one of the two words | 18 | 39 |

Right results took 5.5 s for the first word (old: 2.5 s, on the easier sites it could do) and 3.0 s for the second, when what was learned
helps. Finding out that a site has no search takes 6.1 s (old: 0.4 s). The slowest call was 27 s; opening the site is part of it.

**Sites that worked before.** `ef9e9db` was 0.3 s slower there on the first word. After that the usual addresses are asked for only when no link led to
a search page, and a box that says "Search" goes before one that is only named so in its markup. Measured again on the 15 sites, twice:
right 50 (old) and 55 (new) of 60, paired difference +0.08 s (first word) and +0.03 s (second). Two stay slower: open.ac.uk, whose front page has a
course finder where others have the search (5 to 9 s, now 13 to 14 s), and en-thunderscans.com (1 to 2 s more when nothing is found).
The whole set was not measured again after these last changes.

Three searches count as lost against the old version. None was right before: tu-chemnitz.de showed a privacy page that names the university,
ifconfig.co (twice) has only a box for looking up an address. The judge had let them pass.

In the first full run of the old version, with web search on, 29 of its 102 searches on drawn sites ended on other sites' results. The new one cannot
show any.

## What still fails

| Why | Sites |
|:--|:--|
| No search to be found on the page we get | history.com (sent to history.ca), univision.com, ngrok.com, bootstrapcdn.com, t.co, kinnser.net, gaijinent.com, rome2rio.com, edmunds.com, npci.org.in, manakonline.in and others; not all checked by hand |
| A robot check stands before the search or its results | blog.google, tiktok.com and shein.com (some of the time) |
| The search opens, but its field is not in what agentsurf reads of the page | nyc.gov |
| Out of time: the page's first box is another one, or the site is slow | webmd.com (first word), victronenergy.com, zee5.com, tbank-online.com |
| The only form is a domain finder, and it is taken for the search | ihc.ru; hosteurope.de counts as right and is one too |
| The results came too late or do not name the words; the reply says that these may not be the results | qatarairways.com |

Of the nine claims judged wrong, five are the judge's: romanticgolpo.com says "no results" in Bengali; on russianfood.com ("recipes"), sbb.rs
and prehrajto.cz the word is all over the page whatever is asked. The other four are real: ihc.ru twice, intuit.com and qatarairways.com.

## Limits

One machine, one afternoon, other work running beside it (load 10 to 17 on 24 cores), so the paired differences say more than the seconds. One-word
searches only. The judge reads links and words, not meaning.

## Searches of three to six words, and the combined version (2026-12-24, later)

**What went wrong.** With everything merged, agents got "no search box found" on timeout.com and eventbrite.com after 18 to 19 s. The merge was not the
cause: the branch alone did the same with the same words. All tests above used single words, and they hid two faults in the check of the answer:

- A search page that keeps its path (`/search` to `/search?q=…`), or most of its lines (sorted by date), counted as "the page it was made from". A single
  word passed because some menu line had it.
- `San Francisco, CA` in the address as `/san-francisco-ca/` was not recognised as the same words.

Also found on the way: some sites say "nothing found" with a 404; some repeat the words in the HTML and draw the results later; some drop a guessed `?q=`
and show everything.

**What changed.** One clock for a search: about 8 s with the web results in its place. The web is asked beside the last ways, from 5 s on or as soon as it
looks needed. Not on a private address or a site the session is signed in to: those words stay there until its own search has failed. A search whose words the site took gets up to 3.5 s more. A site where nothing was found is not looked through again in the session. A
search of three words or more that finds nothing is made once more with its two most telling parts. The reply says when no result shown names the
words, and how the page says it is sorted (`src/arranged.ts`).

**Measured.** 60 drawn sites and 17 others (the 13 above; eventbrite, instructables, menshealth and bandcamp from the practice tasks), two searches each, as agents wrote
them or made of the site's own headlines (`--phrases 1`); English ones where the front page gave none. `c3b1808` against `4f6d020`, in turn. Five sites
refused everything and are left out. A stand-in for the web's engines answers after 3 s. Times include opening the site.

| 144 searches on 72 sites | c3b1808 | 4f6d020 |
|:--|--:|--:|
| The site's own results page reached | 41 | 78 |
| Right results | 32 | 63 |
| Said to be searched, judged wrong | 19 | 2 |
| No own search used: median / 90th percentile | 6.3 / 13.3 s | 5.2 / 10.6 s |
| … another search there in the same session | 6.3 s | 3.5 s |
| Longer than 10 s, of all | 22 | 17 |

Where both were right the new one took 0.1 s more (median of the pairs). English searches with no result on Russian and Indian sites take 5 s
more, for the second try. The single words were measured again, against `745a3c6`: right 67 before, 74 now, of 132.
What is still slow is mostly the site itself (zee5.com, mgtv.com, qatarairways.com).

**How results are sorted.** 11 of the 72 sites got such a line, and by eye all 11 are right: thesun.co.uk, timeout.com, utah.edu, nyc.gov,
instructables.com, menshealth.com, olx.com.br, ncsc.gov.uk, mgtv.com, wondershare.com, and eventbrite.com for its place. One page had a control and got none: blog.google, where it
is disabled. gamerant.com shows no control at all, so the reply says nothing there. timeout.com and instructables.com show only the choice made, in a list
that is not read as a control: no number is given.

After the measurement one thing was added: a `search()` made from the web results that stood in for a site's search stays on that site and says so
(before, it went to the whole web without a word). It does not touch the way measured here.
