# agentsurf guide

The full reference: install options, the program language, testing, collections, running many
agents, configuration and how it works. For the quick start, see the [README](../README.md).

## Install

Use Node 22.15+ on the 22.x line, or Node 23.8 or newer. The built-in engines read HTML and run JavaScript.
Screenshots and layout checks need a full browser.

```bash
npx -y agentsurf setup
```

`setup` finds the coding agents on the machine by their config folders and adds an MCP server named
`agentsurf` to each: Claude Code, Claude Desktop, Codex, Cursor, VS Code (Copilot), Windsurf, Gemini CLI,
opencode and GitHub Copilot CLI. It prints what it changed and what each agent needs to pick it up.

- Each config file is parsed, only the `agentsurf` entry is added or replaced, and a backup
  (`<file>.agentsurf-backup`) is written before the first change. A file that does not parse (comments,
  a syntax error) is left alone and the entry to add by hand is printed.
- Run from `npx`, it copies itself to `~/.agentsurf/app` first, so the registered path stays valid.
- It writes a launcher, `~/.agentsurf/bin/agentsurf`, for agents without MCP and for shell use.
- `--agent cursor,codex` limits it (`--agent all` writes every known config even if the agent was not
  found), `--dry-run` shows what would change, `agentsurf uninstall` removes the entries.

From a checkout: `git clone … && cd agentsurf && npm install && node dist/agentsurf.mjs setup`
(`npm install` builds `dist/`). [Check your install](INSTALL.md#check-it) with `agentsurf doctor --check wire,ghost`. `agentsurf --version` prints the version and the commit it
was built from (`0.1.0+c399234`); `agentsurf test --json` carries the same as `agentsurf`, and `--verbose` and `--report` print it.

**Any other MCP client** (`mcpServers` in the client's config):

```json
{ "mcpServers": { "agentsurf": { "command": "node", "args": ["/path/to/agentsurf/dist/agentsurf.mjs", "mcp"] } } }
```

**Any other agent or tool-calling API:** `agentsurf tool --format openai` (or `anthropic`, `mcp`)
prints the tool definition, and `agentsurf serve` takes calls over HTTP (below).

**From a shell:** `agentsurf run "open('news.ycombinator.com'); find('rust')"`. A longer program can come from a file,
`agentsurf run -f prog.aw` (steps on lines of their own, `#` comments), or from stdin, `agentsurf run -`.
A run that fails exits with 1 and repeats its failure as the last line (`failed: click('Pay') — nothing clickable matches …`);
when its output goes into a pipe the line is also on stderr, so `| head`, `| tail` and `| grep` do not hide it.

### Check the result in code

`agentsurf run --json` includes an `evidence` array when there are observations to report. The runtime option
is `{ evidence: true }`. Steps are numbered from 1. A saved program's observations use the calling step's number.

- For `find`, `match` is `all` when a selected line matches all search terms, `some` for partial matches, `title` for an
  exact title fallback or `none` for no matching line. `source` is `page` or `site-search`. A capped document sets
  `truncated: true`. A miss only describes the content searched.
- For `expect`, check `passed` and the error `code` on failure. A skipped assertion has no entry.
- For a `write` receipt, `outcome` is `ok`, `refused`, `unclear` or `unsent`. The HTTP `status` is included when known.
  An answer to an earlier call has no current step number. A successful response alone does not verify the change.
  If the outcome is unclear, check the site's history before retrying. A missing receipt says nothing about delivery.

### Pages stay open between runs

The page of an `agentsurf run -s NAME` is still open in the next one, with everything done in it: the first call starts a
small helper process in the background that keeps the sessions' pages and the browser, and later calls use it. It ends by
itself after 10 minutes without a call.

- `agentsurf status` shows the helpers that are running, their open pages and memory; `agentsurf stop` ends them. Both take
  `--json`. Sessions are kept either way: without a helper a page is opened again from its address, as a note says.
- Calls share a helper only if everything that decides what they may do is the same: environment, folder, options, policy and
  secrets. Another setting, or another folder, gets a helper of its own (four at most), so a page stays open for calls from
  the same folder.
- `AGENTSURF_STAY_OPEN=0` turns it off. It is off by default when `CI` is set, in `agentsurf test` and under `node --test`
  (`AGENTSURF_STAY_OPEN=1` turns it on there), and always off on Windows, with `AGENTSURF_CDP` and with a store in memory.
- Only your own user can reach it: it listens on a unix socket in `~/.agentsurf/run`, never on a port.
- Limits: `AGENTSURF_STAY_OPEN_IDLE=600` (seconds), `AGENTSURF_STAY_OPEN_PAGES=8`, `AGENTSURF_STAY_OPEN_MB=2000` (memory with the
  browser). Beyond them the page used longest ago is closed.
- If the helper dies during a call that may have changed something, the call fails and says so; it is not run twice.

### Reporting a bug

An agent that finds agentsurf itself getting something wrong (a control missing from the view, a click
that does nothing, a wrong result) reports it in one step:

- in a program: `bug('expected the dialog to open | click reported no visible change')`. Alone in a
  call it reports the previous call; with other steps, that call.
- from a shell: `agentsurf bug "<site> | <program> | <expected> | <got>" [--engine chrome|ghost|wire]`

Saved: the program as written, the engine, the status lines agentsurf printed (errors and notes) and
the agentsurf version. Never the page. Values typed into password, token, card and similar fields are
replaced, as are e-mail addresses, long random strings and URL query values. Reports go to
`bugs.jsonl` next to the usage log (`AGENTSURF_USAGE_LOG`), or `~/.agentsurf/bugs.jsonl`;
`agentsurf bugs [--days N] [--json]` lists them. `agentsurf report "<site> | <task> | <why>"` is for the
other case: the agent gave up on agentsurf for a task and used another browser.

## The language

| Step | What it does |
|:--|:--|
| `open(url)` · `back()` · `search('query')` · `search('query', site='shop.example')` | go somewhere; `site=` uses that site's own search |
| `find('words')` | only the lines of this page that match; rows of a list left out between them are counted (`… +2 rows`) |
| `find('words', from=41)` | continue from match 41 when the previous reply says `next: from=41` |
| `find('words', around=600)` | the passage around each match, about that many characters (100 to 6000) |
| `records('words', pages=3)` | the page's list items (products, results, rows), one per line, following "Next"; with words, how many rows do not have them and the first three |
| `collect(name='link', price='money', pages=3)` | JSON rows, source evidence, validation errors, deduplication and explicit coverage (`evidence=1`: with source quotes); in a table, a field named after a column (`amount='money'`) is that cell |
| `records('words', urls='https://site/list?offset={0..4160..40}')` · `collect(name='link', urls='/list?page={1..30}')` | the same over a range of addresses (see [Paging by address](#paging-by-address)) |
| `each('link words', find='words', n=8)` | open matching links at once; show the matching lines of each |
| `read()` · `read('Section')` · `read(url)` | full text, continuing where the view stopped |
| `click(t)` · `fill(t, 'text')` · `select(t, 'opt')` · `check(t)` · `submit()` · `press('Enter')` | act; a target `t` is a number from the page or its visible text. `click('Search')` also presses text that nothing marks as a control, when one place on the page says just that |
| `expect('text')` · `expect('Item', n=3)` · `expect(not='Error')` · `expect(url='/cart')` · `expect(title='Cart')` | stop here unless the page matches (see Testing) |
| `images('words')` · `download(12, to='pics')` · `download(images=1)` | the page's pictures with their largest files; save pictures and other files (see [Pictures and files](#pictures-and-files)) |
| `url()` · `html('#total')` · `html('Order summary')` · `html(12)` | the page's address and title; the HTML of one part, by CSS selector, text or number, without scripts and styles, at most about 1500 tokens (needs the browser; shadow roots are not included) |
| `view()` · `links('words')` | whole page again, URLs |
| `shot()` · `shot('home.png')` · `shot(12)` · `shot(full=1)` · `shot(pdf=1)` | a screenshot, also saved to a file, of one element, of the whole page, a PDF (see [Screenshots](#screenshots)) |
| `look('localhost:3000', widths='390,1280')` | check a page in one step: a picture per width, layout faults, console errors, failed requests ([more](#checking-a-page-in-one-step)) |
| `data()` · `data('products', find='words', page=2)` | the JSON rows the page's own scripts loaded, filtered or asked again with another query ([more](#the-data-behind-a-page)) |
| `memory()` · `memory(clear=1)` | what is remembered of this site, and forgetting it ([more](#what-is-remembered-of-a-site)) |
| `js('code')` · `js(json="…")` · `console()` · `network('words', failed=1, body=1)` | run JavaScript in the page and show its value: a string as it is, anything else as compact JSON; then the page only if the script changed it, as what changed. What the page logged and requested |
| `click(t, double=1)` · `click(t, button='right')` · `drag(a, b)` · `forward()` · `dialog('dismiss')` | more input; how alert/confirm boxes are answered |
| `emulate('iPhone 15')` · `emulate(390, 844, locale='fr-FR', tz='Europe/Paris', geo='48.8,2.3', dark=1)` | device, viewport, locale, timezone, location, dark mode; `emulate()` resets |
| `emulate(throttle='slow3g', cpu='mid')` · `perf()` | a slow network and CPU (see Bad conditions); how the page performed |
| `tabs()` · `tab('new', url)` · `tab(2)` · `tab('close')` · `tab('close', 2)` | several pages open in one session; they share its cookies, each keeps its own page, history and live state (at most 8) |
| `click(role='button', name='Save')` · `click(testid='save')` | a target by ARIA role (button, link, textbox, checkbox, radio, combobox, tab, menuitem) or by test id, when visible text names several controls |
| `select(t, 'opt')` on a custom dropdown · `fill(t, 'text', keys=1)` · `click(x=420, y=310)` · `scroll(dy=600, x=420, y=310)` · `wait('Saved', or='Error')` | see "Widgets that are not plain HTML" below |
| `login('name')` · `login('name', url='https://site/login')` | submit a stored credential on its configured site (see Configuration). Handles forms that ask for the user name first |
| `tools()` · `tools('name')` · `call('search_flights', from='YYZ', to='LIS')` | WebMCP: tools the page itself publishes for agents; `call` runs one and shows its answer and what changed ([more](#tools-a-page-publishes)) |
| `engine('mine')` · `engine('auto')` | work in the user's own browser with their sign-ins (needs the browser extension, below); back to isolated browsing |
| `bug('expected \| what happened')` | report a bug in agentsurf itself (see Install) |

Handwritten `js('…')` keeps regex backslashes. For generated steps on stdin, use
`'js(json=' + JSON.stringify(source) + ')'` (also `peek` and `init`), or pass `steps().js(source)` to a native session.
`agentsurf run --js bundle.js "open('about:blank')"` runs the file after the program.
CLI stdin, `js` and `peek` have no separate source limit. A program takes at most 40 steps.
MCP limits the whole program to 100,000 UTF-16 code units and `init` limits each decoded script to 65,536.

In the view, `[label]12` is clickable, `{label="value"}13` is fillable, `{label: *A|B}14` is a select and
`{[x] label}15` is a checkbox. Numbers stay valid for the whole session. Calling again on the same page shows only
what changed.

### Verify the account before acting

`login('shop'); expect('My orders')` checks for account content after submitting a stored credential.
Choose a marker specific to the expected account. A successful submission alone cannot confirm a sign-in.
The [sign-in controller](VERIFICATION.md) checks the origin and declared form destinations before typing and
submitting. Recognized verification challenges and rejected forms stop the program. The page stays in the session.
For sign-ins that need a person's approval, start in their browser with `engine('mine')` and the extension.
If a challenge appears there, use `handoff('Please finish signing in')` in a new call in the same session.
Check the account again after the page changes. Keep verification codes out of chat and programs.

### Widgets that are not plain HTML

* **Custom dropdowns.** `select('Country', 'france')` also works when the control is an ARIA combobox or listbox (Radix, Headless
  UI, MUI, React-Select). If the list is closed, agentsurf clicks the control, waits up to 1.5 s for `role=option` items (also
  ones portaled elsewhere in the page, or named by `aria-controls` / `aria-owns`), and clicks the one whose name is the text.
  A searchable box that lists nothing yet gets the text typed into it. If the control does not show the choice afterwards, a note says so.
* **Which option.** In every kind of list the exact name counts first, then the value, then the words without signs and brackets
  (`select('Add/Subtract', 'Subtract')` takes "(–) Subtract") or a part of the name, when exactly one option has it; the note says which
  was chosen. When several would do, nothing is chosen and they are listed. `select()` on a text field types, and says so. Where the
  choices are links or buttons, the one with that name is clicked if the words above it name the choice. A button that buys, pays,
  sends or deletes is never pressed by `select()` or `fill()`.
  A target that opens no list is reported as "not a select". (Chrome engine only.)
* **Divs that are controls.** An element with a `jsaction` attribute, or an `aria-label` and a `tabindex` of 0 or more, is numbered
  as clickable and named by its `aria-label` (Google Maps' `tr[aria-label="1 stars, 112 reviews"]`). So are elements with the
  pointer cursor or a click listener, as before.
* **Same name, different thing.** When several buttons or links on a page show the same name (or an icon-only button has only a
  generic one), the view adds a few words in brackets: `[Remove (USB hub $12)]7`. The words come from a `data-testid` / `name` / `id`,
  an inner image's alt text or file name, an svg title or `<use>` id, or the text of the row or card around it, whichever tells
  them all apart. The name itself is unchanged: `click('Remove', near='USB hub')` still works.
* **Sliders and code editors.** `fill('Volume', '72')` moves an ARIA slider or stepper with the arrow keys to the value (or as near
  as its steps allow, which it says), and `fill('Editor content', code)` replaces the text of Monaco, CodeMirror 5 and similar editors.
* **Typing key by key.** `fill(t, 'text', keys=1)` (alias `slowly=1`) sends one real key event per character instead of inserting
  the text at once. Fields with `role=combobox` or `aria-autocomplete` are typed this way without being asked (up to 80 characters;
  never passwords).
* **Clicking.** Before a click the element is scrolled into view and agentsurf waits until it stops moving (smooth scrolling, a
  sliding panel; at most 0.3 s), then presses its centre, checking that the element is what is at that point. When something
  covers it, the click is scripted and says so.
* **Canvas and map UIs.** `click(x=420, y=310)` presses that point of the visible page (CSS pixels; `double=1`, `button='right'`
  work); `scroll(until='Event 97')` loads a list that grows as it is scrolled until the text shows; it stops the program when the list ends
  without it, after `max=` scrolls (50, at most 200) or when the time of the call (or `timeout=` seconds) is up, and says which; `scroll(dy=600)` turns the mouse wheel at the middle of the view, or at `x=`, `y=`; negative `dy` goes up. Both need the
  Chrome engine.
* **Either outcome.** `wait('Saved', or='Error')` (same as `wait('Saved', 'Error')`) returns at whichever shows first; a note says which.

When a name is not quite the page's. In an agent's call a target is the control it can only mean; anything else is refused
with what is there:

- Accents, quotes, dashes, `&`, a plural or an article do not matter. `[Sign in]12` copied from the page view, `'Sign in button'`
  and `'Search box'` work. A long link name that was cut short is matched by its start, and a note says which link was taken;
  that is for links only, never a button.
- Words inside another word do not count (`Men` is not `Women`), nor do words that only stand in a link's address.
- Several matches are listed with what tells them apart: the words before each, its heading, or where it leads.
- `read('fs.readFile')`: a dotted name that starts a heading or a signature on the open page is that entry, up to the next one;
  otherwise it is an address, as `read('example.com')` is.
- `read('Section')` falls back to the closest heading or the line with those words, and says so. After a `wait`, `read` or
  `find` that failed, the steps that only look still run, up to the first one that acts.

What an action did not do. In an agent's call (never in `agentsurf test`), a step that passed but had no effect says so,
because the rest of the program, and then the answer, would go on as if it had worked:

* `note: nothing happened after click('Save'): no request, no change on the page; …`. Chrome engine only, and only when
  there was no request, navigation, popup, dialog, download or DOM change, nothing scrolled, played, was stored or took the
  focus, and the page has no canvas or player. Never for controls named copy, share, print, play, zoom or
  download, a choice made already, or a click into a field.
* `note: the form was not sent, the browser asks for: {Email} "Please fill out this field."` The browser's own refusal is a
  bubble no text view shows. (Chrome engine; `ghost` names the fields in a note of its own.)
* A field the page empties right after `fill()` (scripts that wake up late do this) is typed again, once, before the program
  goes on, and a note says so. If it is emptied again, the program stops before the `click`, `submit` or `press` that would
  send the form without it: `✗ click('Go') — not run: {City} does not keep "Lisbon": the page empties it again`.
* `note: {Sort by} is set, but the list on the page is still the one from before: same lines, same order; [Apply]7 sends the
  choice`. After `select` or `check` beside a list of five lines or more, once a late list has had 1.5 s to arrive. Not for
  sign-up and checkout forms, nor when the program goes on filling in or sends the form.
* What the engine noticed about the action (`the field holds at most 4 characters; it now reads "1234"`) is told also when
  more steps follow; before, it was lost unless the page view was shown.

What saves calls, without being asked:

* `find()` that misses says so ("no line on this page has all of …", never "1 match" for a near miss). When it is
  the last step and the site's own search has a result with the words, that result page is shown instead (a note
  says so; `back()` returns). On a numbered feed that loads more as it scrolls, it scrolls for the entry.
* `find()` shows only word-for-word lines when there are any, and counts the looser ones it left out.
* When the matches take more than one reply, repeat the same query with the suggested `from=` value.
  It counts matches starting at 1 in selection order, usually by relevance and in page order for a long list.
  Each reply displays its selection in document order. Headings and nearby context can repeat.
  Keep the same page and session. If the content changes, restart without `from=`.
  Passage searches with `around=` or `context=` use a different grouping and cannot take `from=`.
* A button's number works from another page of the session: `click(52)` goes back to the page 52 was on.
* `click('2')` is the control that reads "2" (a page link) when there is one; `click(2)` is number 2. A number that
  is no control on this page and no link from an earlier one is tried as the text (`click('1')` on "Page 1").
* Several links with the same label that lead to the same page (a listing and its sponsored copy; tracking parameters
  and redirect wrappers aside) are one target: the first is clicked instead of a "matches 6 things" error.
* `search()` on a site uses its search form, sending a dropdown beside the box at its current value; with no form to
  build a URL from it types into the search box and presses Enter. With no box on the page it looks where people do: a
  link to a search page, the usual addresses (`/search?q=`), the button or icon that opens the box, in many languages. The
  note says which it was (`note: searched this site: its search is behind [Open search]`). It takes about 8 s
  at most, web results in its place included, and a cookie dialog in the way is refused, never agreed to. A site where
  nothing was found is not looked through again in the same session, unless the page has a search box.
* A search counts only when the page it led to answers it: results about the words, or the site saying there are none.
  When its results do not name the words, the note says so and gives a shorter search to try. A search of three words or
  more that comes back with nothing is made once more with its two most telling parts (`these are its results for 'pop-up
  Los Angeles'`).
* The same line says how the page sorts and narrows its results, from the page's own controls: `sorted by relevance;
  [Newest]14 sorts by date`. A page without such controls gets no word: its first result may not be the newest.
* A site with no search to be found gets web results from that site only (`note: no search box found on …; these are web
  results for that site only`), or none; `search('…', site='web')` searches everywhere.
* In an agent's call, `open(url); search('…')` does not draw a page it only passes through: when its HTML says where the
  search is, it goes to the results from there. A search address that gave results is remembered for that page, and the next
  such call goes straight to it (`note: went straight to this site's search, without loading … first`; `back()` opens the
  page). When it no longer gives results, the page is opened as usual. A site without a box that publishes its search
  address (OpenSearch, schema.org `SearchAction`) is searched there.
* In an agent's call (MCP, `agentsurf run`, REST), `open()` of the page already showing, opened by that address under a
  minute ago with nothing typed into it since, keeps it (`note: already on this page`); `reload()` or
  `open(url, reload=1)` fetches it. `agentsurf test` steps always open fresh.
* Two MCP calls sent at once for one session: the second runs in a copy of the session, `default-2` (its result says
  so), instead of waiting and then replacing the first call's page.
* `fill('username', …)` finds a field that has no label of its own by the words beside it.
* A long JSON array is summarised over all its rows: `status: active 2500 · pending 1265 · archived 1235`.
* `collect(rating='number', reviews='number')` picks the figure each field is named after on a row with several.

## Testing with agentsurf

Start with [two editable offline tests](STARTER.md) using `agentsurf init`.
In a test, `open('file:./library.html')` resolves from the folder containing the
`.aw` file, even with `--base`. Recording uses the output file's folder.

`agentsurf test` runs end-to-end tests written in the same tiny language, with no model and no browser
install for server-rendered pages. A passing run is one line; a failure is four facts and a few lines of
the page, never a trace.

```
# tests/shop.aw
# base: http://localhost:3000
# profile: parent                    (a saved sign-in, see profile())

## search finds keyboards
open('/shop'); fill('Search', 'keyboard'); click('Go')
expect(url='search'); expect('keyboard'); expect(not='No products found')

## cart is empty at first
open('/shop/cart'); expect('Your cart is empty')
```

The same test in Playwright, and what each prints when `expect('Order placed')` fails:

```ts
test('cart is empty at first', async ({ page }) => {
  await page.goto('/shop/cart');
  await expect(page.getByText('Order placed')).toBeVisible();
});
```

```
✗ checkout  tests/shop.aw:9                  Playwright: 25 lines, 279 tokens, 5 s wait,
  step:  expect('Order placed')              plus a 1,981-token error-context.md it tells you to read
  error: 'Order placed' is not on the page
  page:
    Your cart — Tradewind Store — http://127.0.0.1:4611/shop/cart
    # Shopping cart
    Your cart is empty. [Continue shopping]25.
```

That is 81 tokens, instantly. On an ambiguous click the numbers are 666 vs 262 (Playwright's page snapshot adds
another 7,125). Measurements and method: [docs/research/TESTING.md](research/TESTING.md).

```bash
agentsurf test                          # ./tests/**/*.aw, 3 tests in parallel
agentsurf test tests/shop.aw --base http://localhost:3000 --grep cart --bail --json
agentsurf test --record tests/login.aw "open('/login'); fill(4,'bob'); submit(); expect('Welcome')" --base http://localhost:3000
agentsurf test --from-playwright tests/login.spec.ts -o tests/login.aw   # a Playwright spec as a test file (see below)
```

* **Files.** `*.aw` / `*.awtest`; steps one per line or `;`-separated; `## name` starts a test; headers `# base:`,
  `# profile:`, `# timeout:`, `# skip:` (file level, or per test after its `##`). Relative `open('/x')` resolves
  against `--base` / `AGENTSURF_BASE` / `# base:` (in that order).
* **Typos fail first.** Before any browser starts, `agentsurf test` checks every file and prints all problems at once as
  `file:line: message`, then exits 2 with nothing run: unknown verbs (`clik` - did you mean click?), unknown options (every
  `expect(...)` key; also `exec`, `request`, `as`, `mail`), `${name}` that nothing sets (not an `# each:` name, an earlier
  step's `as=`, `${base}`, `${worker}`, `${today+N}`, `${mail.*}`, `${download.*}`, `${response.*}`), and `#` headers that are
  misspelled, malformed (`# base http://…` without the colon), or placed after a step (where they are ignored).
  A file with any `# setup:` (or a `--setup` run) may print any `${name}`, so those are not reported.
  `agentsurf test --check [paths]` does only this check: milliseconds, no browser. The expect() key list is
  `src/checks/keys.ts`, the one list the code that reads the keys and the check share.
* **Isolation.** Every test starts from an empty session (no cookies, no history; a `profile` is loaded first).
  Pages are never served from the shared cache.
* **Assertions.** `expect('text')`, `expect('Item', n=3)`, `expect(not='Error')`, `expect(url='/dashboard')`
  (`/path` matches the path, `*` is a glob, anything else a substring), `expect(title='Cart')`; combine freely.
* **Auto-wait.** On a page that runs scripts, `expect` (every form) looks again every 250 ms until it holds or
  5 s pass (`expect('x', timeout=10)`, or `# timeout: 10` for a whole test), moving the page to a script engine
  first if it was fetched without one. Plain server-rendered pages are checked once, immediately.
* **Targets.** `click`/`fill` match a control's label, placeholder, `aria-label` or `title`.
* **Snapshots.** `snapshot('name')` compares the page's text view (ports and engine tags removed) with
  `__aw_snapshots__/<file>/<test>.<name>.txt`. A missing baseline is written (`--ci` fails instead); a change shows
  a few `-`/`+` lines; `--update` accepts it.
* **Record.** `--record out.aw "program"` runs the program and, if it passes and passes again in a fresh session,
  saves it with numbered targets replaced by their visible labels and URLs made relative to `--base`.
* **Engines.** A test runs on the cheapest engine that can do it: `wire` (plain HTTP, no scripts), `ghost`
  (the page's scripts, no real browser) or `chrome`. A pass without a real browser is a weaker check, so the
  summary always says which engines ran (`✓ 17 passed (5.2s; ghost 12, chrome 5)`), `--verbose` says it per test
  (`[wire→ghost]`, with any device, viewport or timezone that was emulated) and `--json` carries `engine`,
  `engines` and `emulation` for each test. `# engine: chrome` at the top of a file (or under one `##` test), or
  `--engine chrome` for a whole run, makes every page load in that engine. `emulate(...)` with a viewport, locale
  or timezone needs a real browser and moves the test to one. `--no-ghost` and `--no-chrome` switch an engine off;
  an option the runner does not know is an error, not ignored.
* **Engine memory.** In automatic mode the first load of a page that needs scripts tries the cheaper engines first.
  The runner remembers, per page, the engine that worked: later tests in the run start there, and so does the next
  run (`node_modules/.cache/agentsurf/engines.json`, entries kept a week; `AGENTSURF_TEST_MEMORY=0` switches the file
  off, `AGENTSURF_TEST_MEMORY=path` moves it). Tests that compare a stored view (`snapshot`, `screenshot`) never use it.
* **Same site, same engine.** When a test of the run needs a real browser on a site (`# console: clean`, a check
  only a browser can make, `# engine: chrome`, an `engine('chrome')` step), the other automatic tests on that site
  (same `# base:` origin) start in the browser too, instead of loading each page without scripts, then in `ghost`,
  then in the browser. Their summary label says `chrome`. Tests with a stored view, tests with their own
  `engine(...)` step and `# engine: auto` keep the climb. This is decided from the test files before the run, so it
  is the same whatever `--order` and `--workers` say. `AGENTSURF_TEST_PIN=dynamic` also pins a site once a test of
  the run had to climb to the browser there (which later tests that reaches depends on the order);
  `AGENTSURF_TEST_PIN=off` switches pinning off. It is per site, not per path: the choice is made as a test starts,
  before it has loaded anything, and most of a test's pages are reached by clicking; the memory of which engine each
  page needed (above) is per path.
* **Start-up ahead (opt-in, `AGENTSURF_TEST_PREWARM=1`).** Before the first test, while the run's `--setup` and file `# setup:` commands run, the runner
  starts the engines the tests will need: the browser with one blank page per worker that will use it, and a
  `ghost` page process. Nothing is loaded in them; an engine started but not used is closed with the run.
  It is off by default: on the scoreboard it saved nothing measurable once same-site pinning was on (`AGENTSURF_TEST_PIN`
  is the same-site rule's switch; `AGENTSURF_TEST_TRACE=1` prints how long the start-up took).
* **Real-browser cost.** One browser serves the whole run; each test gets its own isolated context, closed the
  moment the test ends, so a suite holds as many pages as it has workers. `--verbose` and `--json` report the CPU
  and peak memory of the whole process tree (runner, browser, renderers), sampled from `/proc` on Linux; a
  browser that is killed at the end is counted too, which `getrusage(RUSAGE_CHILDREN)` in a wrapper misses.
* **Readiness.** On a page with scripts `expect(...)` waits until it holds, so assert on something only the
  finished page shows (`expect('Visits today')`, `expect(url='/dashboard')`) before clicking; there is no separate
  "hydrated" step to get wrong. A redirect written into the page (`<meta http-equiv=refresh>`, which Next.js
  streams when a server component redirects) is followed on every engine, so `expect(url=...)` gives the same
  answer on all of them. A failing `expect` on an HTTP-only page re-opens it with scripts before giving up, which
  is why one failure can start a browser.
* **Setup, teardown and commands.** What the page language cannot express is a shell command:

  ```
  # setup: node scripts/seed.mjs            (top of the file: once before its first test)
  # teardown: node scripts/unseed.mjs       (once after its last)
  ## sign in with a one-time code
  # setup: node scripts/reset-mailbox.mjs   (under a test: before that test)
  open('/login'); fill('Email', '${email}'); submit()
  exec('node scripts/otp.mjs ${email}', as='otp', retry=10)
  fill('Code', '${otp}'); submit(); expect('Welcome')
  ```

  `name=value` lines (or one JSON object) that a setup command prints become `${name}` in the file's tests;
  `exec('cmd', as='name')` keeps a command's output, and `retry=10` runs it again for up to 10 s until it
  succeeds (a mail that has not arrived yet). Commands get `AGENTSURF_BASE`, `AGENTSURF_TEST_FILE`,
  `AGENTSURF_TEST_NAME` and every variable as `AW_<NAME>`. A failing command fails the test with its last lines.
  They exist only in `agentsurf test` (files you wrote); the agent tool has no way to run a command, and
  `--no-exec` refuses them.
* **Setup in the runner's process.** `# setup: import app/world.mjs#makeWorld` (or `import app/world.mjs` for the
  default export) loads that module once per run, path relative to the working directory like a command's, and
  calls the function with `(base, { file, name, vars, worker })`. What it returns, an object (its plain values) or
  `name=value` text, becomes `${name}`, as with what a command prints. It saves starting a process per test (a
  `node` start is 0.25 to 0.35 s); a function that throws fails the test with its message. It works for
  `# teardown:`, file-level hooks and `--setup` too. Only the exact form `import <file>.mjs|.js|.cjs|.ts|.mts[#name]`
  counts; anything else is a shell command. The code runs inside `agentsurf test` itself, with its permissions and
  memory: a module that hangs, leaks or calls `process.exit` takes the run with it (a command cannot), so import
  only your own test code. `--no-exec` refuses it like a command.
* **Setup ahead of the test (opt-in, `AGENTSURF_TEST_LOOKAHEAD=1`).** While a test runs its worker already starts the `# setup:`
  of the test it will run next, so a per-test setup (a fresh world, a seeded account) is mostly off the clock. This
  only happens between two tests of the same file, when neither has its own `# teardown:` (a teardown still runs
  before the next setup) and the setup does not name `${worker}`. A setup that resets data the test before it is
  still using (a per-worker reset that reads `AW_WORKER` inside the script) must leave it off. Measured gain on the
  scoreboard's spawned setups: about 0.17 s of 4.7 s, so it is off by default. A failing setup is reported on its own test as
  before. With `--bail` a setup started ahead may run for a test that then never does. With `--retries`, a test that
  is retried runs its own setup again; the next test's setup, if it was started ahead, is given up and that test
  runs its setup again in line after the retry (so setups still run in test order). With `--order longest` (the
  default once durations are known) and two or more workers there is no lookahead (see `--order` below).
* **Tables of cases.** `# each: path in /home, /help, /settings` (top of the file, or under one `## ` test) runs the
  test once per value; `${path}` stands for the value in the steps, the headers and the name (`## ${path} loads`).
  Several names are a cross product: `# each: width in 390, 1440` with `# each: path in /home, /students` makes four
  tests (a name that does not use `${…}` gets the values appended, `[390, /home]`). Put all of them in the same place: a
  test's own `# each:` merges with the file's by name: the same name replaces the file's values for that test, a new
  name is crossed with the file's.
* **After every open.** `# after-open: expect(overflow=0, axe=0); expect(role='heading', level=1)` (top of the file, or
  under one `## ` test) runs those steps right after every `open()` and `reload()` of the test (not after a click that
  navigates, an `open()` inside `as('x', …)`, or `back()`/`forward()`). A failure names the line of the `open()` and
  shows the hook step as `step: after-open: expect(…)`. Several lines add up; a test's own `# after-open:` replaces the file's, an empty one switches it off.
* **Soft assertions.** `# soft: on`, or `expect(…, soft=1)` for one assertion: a failing `expect` is kept and the test
  goes on. The report gives the first failure and one `also line N: …` per other failure.
* **Waits and limits.** `# expect-timeout: 5` is how long one assertion waits for late content; with it, `# timeout:`
  is only the limit of the whole test. An explicit test limit (the two headers together, or `--timeout`)
  lets `open()` and `reload()` use the remaining test budget up to the runtime call limit, including
  a cold server's initial compilation. Without `# expect-timeout:`, `# timeout:` is the assertion wait. On a throttled test the
  limits nobody set are longer (see Bad conditions).
* **Viewport.** Put `# viewport: 360x740` at the top of a test or file to set the browser's width and
  height in CSS pixels before opening a page. Both dimensions must be between 100 and 4000. This uses
  Chrome. To emulate a mobile device as well, use `# emulate: device='iPhone 15'` instead.
* **Slow networks, slow CPUs, offline.** `--throttle`, `--cpu`, `--device`, `--matrix`, `# emulate:` and `# conditions:`:
  see [Bad conditions](#bad-conditions-slow-networks-slow-cpus-failing-requests-budgets).
* **A fresh sign-in per run.** A `# setup:` command that makes a session writes a Playwright storageState file and
  prints `profile=/its/path.json`; `# profile: ${profile}` (or `profile(file='${profile}')`) loads it. Files are read
  only in `agentsurf test`; the agent tool loads sign-ins by name. When none of a sign-in's cookies are for the host
  the test opens, the report says so once: `! profile 'x' has no cookies for localhost (it has 0.0.0.0)`.
* **The file is the approval.** Steps in a test file are never asked about (a page called `/delete-account` opens,
  a Delete button is pressed): the person who runs the file wrote it. `AGENTSURF_CONFIRM=consequential` restores asking.
* **More assertions.** `expect(role='heading', level=1)` (a visible main heading; with text: `expect('Orders',
  role='heading')`); `expect(axe=0, tags='wcag2a,wcag2aa,wcag22aa', impact='serious', disable='color-contrast',
  exclude='nextjs-portal')` runs axe-core (found in the project, also under pnpm and through `@axe-core/*`; or set
  `AGENTSURF_AXE`); `expect(requests=0, allow='favicon', allow_status='401')`; `expect(same='menu', of='nav a')`
  holds the text of those elements equal across every test of the run that says so, with no saved file.
* **While it runs.** `--verbose` prints each test's line as it ends; otherwise stderr gets `… 12/46 done` every 15
  seconds (`--quiet` switches it off). `--report DIR` writes `DIR/index.html`: every test with its result and a
  full-page screenshot of where it ended, for tests that ran in a real browser.
  Search across failure evidence, filter by status or sort by duration. Press `/` to
  focus search and Escape to clear it. For a single offline file, use
  `--report-file results.html` instead of `--report DIR`. It embeds only the images
  linked to this run, up to 64 MiB before encoding. Folder reports keep unrelated
  files and older images in place. Use a fresh directory for each run. Review page
  excerpts and screenshots before sharing them. A missing requested report fails the command.
* **One setup for the whole run.** `agentsurf test --setup 'node scripts/world.mjs' --teardown 'node scripts/unworld.mjs'`
  runs each command once, around all files; the `name=value` lines setup prints are `${name}` in every test (and
  `AW_NAME` in every command). `${worker}` is the number of the worker running the test, 0 to N-1 (`AW_WORKER`,
  `AW_WORKERS` in commands), so each worker can keep to its own data.
* **Mail.** `mail(to='${email}', wait=30)` waits for the newest message to that address in a local Mailpit
  (`AGENTSURF_MAILPIT=http://127.0.0.1:54324`, or `api='http://…'`; `subject='…'` narrows it) and sets
  `${mail.subject}`, `${mail.link}` (the first link), `${mail.links}`, `${mail.code}` (the first 4 to 8 digit code)
  and `${mail.text}`; `as='invite'` changes the prefix. Then `open('${mail.link}')`.
* **Shared views.** `expect(same='menu', of='css selector')` is settled when the run ends: what most tests saw is the
  reference, and each test that saw something else fails with its difference (`2 of 29 tests differ from the other
  27`). `role="heading"` with `aria-level` counts as a heading everywhere.
* **One test.** `--grep-test NAME` runs the test with that exact name, else those whose `## ` title or name with the
  `# each:` value (`page [/a]`) contains it; no match exits 1 and lists the first 20 names. A failure's
  `rerun: --grep-test "<name>"` is what to add to the command (shown only when the run held several tests).
* **Evidence.** When the page had failed requests or console errors since the step that last acted on it, the failure
  says so in at most two lines under the error, `since click('Add student'): POST /api/students → 500` and
  `console: TypeError: …` (real browser pages; read only when a step fails; nothing the error or excerpt already shows;
  `failure.evidence` in `--json`).
* **Elements by role, name and state** (what Playwright's `getByRole(...)` + `toBeVisible/toBeChecked/...` do).
  `expect(role='button', name='Send report')` is a visible button with that accessible name (aria-label, label,
  text; a substring, `name='/^Send/i'` a pattern, `exact=1` the whole name). Add a state: `checked=1` (`0` for not),
  `disabled=1`, `enabled=1`, `focused=1`, `selected=1`, `expanded=1`, `pressed=1`, `value='482 913'`, `text='…'`
  (contains), `attr='aria-current=page'`, `empty=1`. Shorthand: `expect(checked='Kiosk')`, `expect(focused='Email')`,
  `expect(disabled='Save')`. Count and absence: `expect(role='row', n=3)`, `expect(role='dialog', hidden=1)`,
  `expect(not='QR codes', role='heading')`. Other locators: `label='Clock-in code'`, `testid='save'`, `css='nav a'`;
  `expect('1 student', exact=1)` is an element whose whole text is that. When several elements match, the assertion
  holds if one visible match passes (pick one with `nth=2` or `last=1`). A failure says what is there instead:
  `button 'Send report' does not have the focus (it is on textbox 'What went wrong')`,
  `no button named 'Delete' on the page (button here: 'Archive', 'Edit')`. They run in the real browser.
* **Scopes.** `in='dialog:Report a problem'` on one step or assertion (`'role:name'`, `'role'`, or `'.css'` /
  `'css=…'`; a row or card is found by any text in it: `in='row:Grace Hopper'`); `within('row:Grace Hopper')` (or
  `within(role='dialog', name='…')`) makes every later step and assertion act inside it until `within()` or the next
  `open()`. `expect('Saved', in='status')` looks for text inside the scope only.
* **Waiting targets.** In a test run a step waits up to 5 s for its target to appear (as an assertion does), and a
  control named only by `aria-label` or `aria-labelledby` is found by that name. After each action the run waits only
  for a short quiet moment (80 ms network, 50 ms page), since everything after it waits for what it needs.
* **Two users in one test.** `as('instructor', profile='${admin_profile}')` runs the following steps in a second
  browser context with its own cookies; both stay open. `as('main')` goes back to the first; `as('instructor')` again
  returns to the second exactly where it was.
* **Downloads.** After a step that downloads a file, `expect(download='/^export-\d{4}-\d\d-\d\d\.xlsx$/')` checks its
  name and `${download.path}`, `${download.name}`, `${download.bytes}` are set (`exec('node check.mjs ${download.path}')`).
* **Files and commands.** `upload('Card photo', 'fixtures/card.png')` reads the file (relative to the working
  directory); `exec('node scripts/sql.mjs …', expect='/history', not='error')` fails unless what it printed contains
  (does not contain) that; a failing command reports its `Error: …` line and exit code, not the end of a stack trace.
* **Built-in values.** `${base}` (the address of the run), `${today}`, `${today+3}`, `${today-1}` (date keys in
  `AGENTSURF_TZ`, else `TZ`, else the machine's zone). In strings, `\d`, `\.` and other escapes keep their backslash, so
  patterns work as written; `\'`, `\n`, `\t` and `\\` mean what they do in JavaScript.
* **Offline and dialogs.** `emulate(offline=1)` / `emulate(offline=0)`; `dialog('accept')` before the step that opens
  a confirm.
* **Exit code** 0 all passed, 1 a failure, 2 bad usage.

### Native TypeScript sessions

Install `agentsurf` and import from the package root. Chrome runs on demand through the
Chrome DevTools Protocol. No Playwright package or browser download is required for HTTP reads.
Use an installed Chrome or Chromium for interactive pages. Set `AGENTSURF_CHROME` if discovery
misses it. The native API requires the Chrome sandbox.

A dedicated Node project can install just the core with `npm install --omit=optional agentsurf`.
This leaves out the PDF reader and still supports HTTP, the built-in page engine and direct Chrome. npm applies
that flag to the whole install, so check your project's other dependencies before using it.
The standard install includes the optional readers and does not install Playwright.

```ts
import { createSurf } from 'agentsurf';

const pool = await createSurf({ engine: 'chrome', allowPrivate: true });
try {
  const member = pool.newSession();
  const guest = pool.newSession();
  await member.surf("open('http://127.0.0.1:3000/'); click('Enter'); expect('Signed in')");
  await guest.surf("open('http://127.0.0.1:3000/'); expect('Guest')");
  console.log(await member.surf('view()'));
} finally {
  await pool.close();
}
```

Pass `{ evidence: true }` to `session.run()` for [structured observations](NATIVE-EVIDENCE.md)
about searches, assertions and outgoing writes. A transport receipt alone cannot
confirm that a change took effect.

Omit `engine` for automatic selection. Text reads normally start with HTTP. Put a screenshot,
layout check or role assertion in the same program as `open()` so automatic mode can use
Chrome from the first request. If the URL works only once and you need to inspect it across
calls, choose `engine: 'chrome'` before opening it. Only set `allowPrivate` for trusted
local fixtures. Pass `viewport: { width: 360, height: 740 }` for a sized Chrome page. A named
engine disables the other script engines for the whole pool, including explicit switches.
HTTP remains available for networking. Missing engines fail at creation.

| Engine | Use it for |
| --- | --- |
| `wire` | HTTP only. Scripts cannot run and a browser cannot launch. |
| `ghost` | The built-in page engine: JavaScript and our own DOM, without layout or pixels. |
| `lightpanda` | An installed Lightpanda process. Set `AGENTSURF_LIGHTPANDA` to its executable if needed. |
| `chrome` | Sandboxed Chrome via direct CDP for layout, pixels and full browser interaction. |

Choose `budget` from 200 to 30,000 estimated output tokens. Each session keeps its own in-memory sign-in state. Sessions
can share a browser process and run concurrently. Calls within a session run in order.
`surf` returns text and throws on a failed step. Close individual sessions with `await member.close()`
to release their pages early. Pool shutdown waits for queued work. Successful calls ending in `expect`
return `ok` or a step summary and any explicitly requested output. Use `view()` for page text.

Use `pool.newSession({ storageState })` to start with an existing test account. The object
accepts cookies and per-origin local storage in the same format as a Playwright storage state
export. It is copied in memory. Treat it as a credential and keep it out of logs and source control.
Pass the parsed object with a `cookies` or `origins` array. File paths, malformed entries and
partitioned cookies raise an error before a native session starts. Use `newSession()` for a guest.
The native API does not expose Playwright page objects or import IndexedDB.

To work in parallel after signing in, use `const second = await member.fork()` and open a
page in the new session. This copies the last saved cookies and local storage in memory, in
order with other calls on the parent. It starts with no tabs, page history, approvals, pending
writes or network routes. Changes in either browser context stay local to that context. Both
still use the same server-side account, so a server logout can invalidate both sessions.

For structured results, `await session.run(program, { budget: 500, signal })` returns
`{ ok, text, stats, images? }`. Both `run` and `surf` accept an optional AbortSignal and budget
and accept a string or a [typed batch](STEPS.md). A failed step returns `ok: false` through
`run` and throws through `surf`. Invalid options or a closed session reject either call.
Check `stats.tier` for the last page engine and `stats.steps`, `stats.ms`, `stats.tokens` and
`stats.fetches` for completed steps, elapsed time, estimated text tokens and runtime fetches.
Fetches exclude browser subresources. Explicit `shot()` results include base64 images. Keep
text and images from signed-in pages private.

### TypeScript tests on one live page

Use `agentsurf/test` from a Node test runner such as Vitest. The entry point exposes `chromium`,
`firefox`, `webkit`, `devices`, `playwrightVersion`, `createSurfTest`, and `expect`. It also exports
the types `Browser`, `BrowserContext`, `BrowserContextOptions`, `Page`, `Locator` and `LaunchOptions`.
This compatibility API uses Playwright internally, including for Chromium. When upgrading from
a build that installed the driver automatically, run `npm install -D playwright-core@1.66.1`
or switch to the native sessions above. Browser executables are separate. The Chromium
launcher enforces sandboxing. Use `playwrightVersion` to select a matching browser image in CI.

```ts
import { createSurfTest, devices, expect as base, webkit } from 'agentsurf/test';

const expect = base.configure({ timeout: 10_000 });
const browser = await webkit.launch();
try {
  const { page, surf, close } = await createSurfTest(browser, {
    context: { ...devices['iPhone 15'], baseURL: 'https://example.test' },
  });
  try {
    await page.goto('/account');
    await page.getByLabel('Name').fill('River');
    await expect(page.getByRole('button', { name: 'Save' })).toBeInViewport();
    await surf("click('Save'); expect('Saved', in='main')");
    await expect.poll(() => page.locator('.pending').count()).toBe(0);
  } finally {
    await close();
  }
} finally {
  await browser.close();
}
```

Share a browser per worker and keep database setup and teardown in your runner. Each `createSurfTest`
gets its own context, page and in-memory session. An existing Playwright browser also works.
Pass `context.storageState` to restore a test account, and `allowPrivate: true` for a local server.
Use the returned `context` for `setOffline`, `grantPermissions` and `route`, and `page` for
`waitForResponse`, keyboard, clock and downloads. These handles give trusted code direct browser
access. Service workers are blocked. `close()` leaves the worker's browser running.

To [share a test sign-in across devices](MULTI-SESSION.md), use `await fixture.fork()`.
The child starts with a blank page, a copy of the cookies and local storage, and the
same `baseURL`. Set `indexedDB: true` to include IndexedDB. Close each fixture separately.
Permissions and approvals start fresh. For a [disposable mock app](LOCAL-TESTS.md),
pass `trustedTestOrigin` instead of `allowPrivate` to each fixture that needs to run
mock transactions unattended. Use the native Chrome engine for `rehearse()`.

Await each call in order. `surf(program)` returns output text and throws on failure. Live locator
checks read the page directly. Successful calls ending in `expect` omit the automatic page dump.
Add `view()` for page text. Install `axe-core` in your project to run
`await surf("expect(axe=0, tags='wcag2a,wcag2aa', impact='serious')")`. Both serious and critical
violations count. On typed fixtures axe runs in the test page and restores its previous global afterward.

The [available matchers](../src/test/assertions.d.mts) include retrying locator and page checks,
`.not`, deep and numeric comparisons, and asynchronous polling. The default timeout is five seconds.
Zero means no deadline. String URLs require the full address. Accessible-name checks need a semantic
role. Snapshots, soft assertions and asymmetric matchers are outside this API.

### Converting a Playwright spec

`agentsurf test --from-playwright tests/login.spec.ts -o tests/login.aw` translates a Playwright Test file into a test
file (without `-o` it prints it, and the summary goes to stderr): `converted 70 steps in 9 tests, 31 TODO`. Nothing is
dropped without a trace: a statement it cannot translate is kept as `# TODO: <the statement as written>`, in its place.
It reads the spec with its own small parser (no TypeScript compiler needed) and never runs it.

Use `--navigation-wrappers visit,goTo` only for helpers that just navigate. This turns `visit(page, '/orders')`
into `open('/orders')`. Any other behavior inside the helper is lost. Leave helpers that also sign in or
prepare data undeclared so they stay visible as TODOs.

`expect(url_regex='/orders[?]id=\d+$/i')` checks the entire address using a JavaScript regular expression
(optional flags `i`, `m`, `s`, `u`). Use anchors to require an exact match.
`expect('Highest', in='region:Summary >> row:/^Overall rating/')` checks text inside a particular row.
`expect(role='region', name='Summary', overflow_px=1)` allows up to one pixel of horizontal overflow
on a single visible region.

```ts
test('report a problem', async ({ page }) => {
  await page.goto('/students');
  const dialog = page.getByRole('dialog', { name: 'Report a problem' });
  await page.getByRole('button', { name: 'Report a problem' }).click();
  await dialog.getByRole('textbox', { name: 'What went wrong' }).fill('It froze');
  await expect(page.getByText('Your report was sent.')).toBeVisible();
  await expect(dialog).toBeHidden();
});
```

```
## report a problem
open('/students')
click('Report a problem', role='button')
fill('What went wrong', 'It froze', role='textbox', in='dialog:Report a problem')
expect('Your report was sent.')
expect(role='dialog', name='Report a problem', hidden=1)
```

| Playwright | agentsurf |
|:--|:--|
| `test.describe('a', …)` · `test('b', …)` · `test.skip` / `test.fixme` | `## a › b` · `# skip: on` |
| `test.beforeEach` / `test.afterEach` | their steps at the start / end of every test in scope |
| `test.use({ baseURL, storageState })` | `# base:` · `# profile:` (the storageState file) |
| `test.use({ viewport, locale, timezoneId, colorScheme, ...devices['iPhone 13'] })` · `extraHTTPHeaders` · `httpCredentials` | `emulate(390, 844, locale=…, tz=…, dark=1)` · `emulate('iPhone 13')` · `headers('K: v')` · `auth(…)` |
| `for (const path of ['/a', '/b']) test(…)` (also `.forEach`) | `# each: path in /a, /b`; tuples and objects: one test per value |
| a `for…of` inside a test | written out once per value |
| `page.goto` · `reload` · `goBack` · `setViewportSize` · `keyboard.press` · `page.on('dialog', d => d.accept())` | `open` · `reload` · `back` · `emulate(w, h)` · `press` · `dialog('accept')` |
| `getByRole('button', { name })` · `getByLabel` · `getByText` · `getByPlaceholder` · `getByTestId` · `locator(css)` | `click('Name', role='button')` · `fill('Label', v)` · `click('Text')` · `fill('Placeholder', v)` · `click(testid=…)` · `click(css=…)` |
| `dialog.getByRole(…)` · `getByRole('row').filter({ hasText: 'Ada' }).getByRole(…)` · `.first()` / `.nth(i)` | `in='dialog:Name'` · `in='row:Ada'` · `nth=1` / `nth=i+1` |
| `.click` (`dblclick`, `button: 'right'`) · `.fill` · `.check` · `.uncheck` · `.selectOption` · `.press` · `.setInputFiles` · `.hover` · `.clear` | `click` (`double=1`, `button='right'`) · `fill` · `check` · `uncheck` · `select` · `press(key, target)` · `upload` · `hover` · `fill(t, '')` |
| `toBeVisible` · `toBeHidden` · `toHaveText` / `toContainText` · `toHaveValue` · `toBeChecked` · `toBeDisabled` / `toBeEnabled` · `toBeFocused` · `toHaveCount` · `toBeEmpty` · `toHaveAttribute` | the locator's keywords plus `hidden=1` · `text=` · `value=` · `checked=1` · `disabled=1` / `enabled=1` · `focused=1` · `n=` · `empty=1` · `attr='k=v'`; on plain text: `expect('x')`, `expect(not='x')` |
| `expect(page).toHaveURL(/\/login/)` · `toHaveTitle` · `toHaveScreenshot('home.png')` · `expect.soft` · `{ timeout: 10000 }` | `expect(url_regex='/\/login/')` · `expect(title=…)` · `screenshot('home')` · `soft=1` · `timeout=10` |
| a custom fixture's `world.email` · `baseURL` · a `const` in the spec | `${email}` (a file-level TODO says which names a `# setup:` command must print) · `${base}` · its value |

What stays a TODO: the spec's own helper functions (`signInAs(...)`), `page.evaluate`, `context.*` (cookies),
`page.route`, `if`/`try`, values computed at run time (`Date.now()`, a mail's code), `test.beforeAll`/`afterAll`,
assertions on plain values (`expect(x).toEqual(…)`), Playwright-only selectors (`:has-text()`, `>>`, XPath) and
patterns agentsurf cannot hold where it needs plain text (the name of a control to click). Most have an agentsurf
form worth writing by hand: a sign-in helper is `# profile:` with a setup command, `watchErrors` is
`expect(console=0, requests=0)`, an emailed code is `mail(...)` and `${mail.code}`, a design check is
`# after-open: expect(overflow=0, axe=0)`. Differences to know: `toHaveText('x')` becomes `text='x'`, which is a
"contains" check; `.first()`/`.last()` on plain text are dropped, since agentsurf's `expect('x')` holds when one
visible match does; a regex name such as `/Showing their code/` becomes the text it spells (agentsurf names match a
substring, case-insensitively), and an anchored one on a control to click (`/^Delete/`) becomes `'Delete'`.

### Layout, accessibility, console and screenshot checks

For measurements that depend on type, see [checking typography and layout](FIDELITY.md).

Four kinds of check that a Playwright suite usually carries as code. Each is a step an agent can run and an
assertion a test can make, and each answers in a few lines, never a dump. They need Chromium: a page that was
fetched without a browser is reopened in it (the result says so), the way `emulate()` does. The page's
pictures are loaded for them (see [Pictures in screenshots](#pictures-in-screenshots)). `agentsurf test` loads every
page's pictures for a run whose tests take screenshots, check layout, accessibility, console, requests or performance
(`--images` forces it).

```
look('localhost:3000', widths='390,1280')   all of it in one step: pictures, layout, console, requests
overflow()                          horizontal overflow at the current viewport
overflow(clipped=1)                 ... and text cut off by its own box;  overflow(widths='375,768') at several widths
audit()   audit('contrast,names')   built-in accessibility rules, grouped by rule;  audit(axe=1) runs axe-core if installed
shot('home.png', widths='375,1280') one screenshot per viewport width (full=1: whole page);  shot(annotate=1)
record('demo') ... record(stop=1)   the chrome page as an animated GIF
expect(overflow=0)  expect(no_overflow=1)  expect(audit=0)  expect(audit='names,alt')
expect(console=0)   expect(console='warn')  expect(requests=0)   (allow='favicon,hot-update', all=1)
screenshot('home', widths='375,768', threshold=0.01)        in test files: compare with a saved picture
# console: clean, allow=favicon                              header: expect(console=0) ends every test
```

#### Checking a page in one step

`look('localhost:3000', widths='390,1280')` loads the page fresh in the browser, and at each width saves a picture and checks the
layout; then come the console errors and failed requests since it loaded:

```
note: 1 picture is missing from this screenshot (gone.png)
Shop — http://localhost:3000/
390 px: /home/me/.agentsurf/downloads/s1/shot-w390-20261224100501.jpg (390x800)
  the page scrolls sideways: 616 px of content in a 390 px viewport (226 px too wide)
  overflows by 226 px: <div.price> "A price table" 600 px wide in a 390 px viewport
  covered: <button>[Buy now]1 by <div.promo> "Winter sale"
  cut off: <button.send>[Send the order]2 shows 60 px of 150 px
1280 px: /home/me/.agentsurf/downloads/s1/shot-w1280-20261224100502.jpg (1280x800)
  covered: <button>[Buy now]1 by <div.promo> "Winter sale"
  cut off: <button.send>[Send the order]2 shows 60 px of 150 px
console: 1 error
  error: cart total is NaN
requests: 1 failed
  GET 404 /gone.png
```

* `look()` checks the page that is open, as it is now. `widths=` defaults to `390,1280`; `full=1` takes whole pages;
  `path='home.png'` names the files (`home-390.png` …); `allow='favicon'` ignores matching console lines and requests.
* It is made of `shot(widths=…)`, `overflow()` and the checks of `expect(console=0, requests=0)`; use those for more lines or to
  assert. New in it is the check of controls: each link, button and field (the first 500) is brought to the middle of the screen
  and tried at five points. **Covered** means that something else is on top at three or more of them; **cut off**, that a box around it
  hides more than a quarter of it. A control that is wholly hidden (a carousel's next slide) or in a line shortened with an ellipsis is not reported. The viewport, the scroll
  positions and the page are left as they were. Contents of frames are not tried.
* **What it costs.** The text is about 100 to 400 tokens. In a tool call the pictures come back too, 1024 px wide at most, as long as
  they add up to 1,600 tokens (width x height / 750, as Claude counts them): 390x800 is about 420 tokens and 1280x800 about 870, so the
  default two make about 1,300. Pictures beyond that are only in their files, and a note says so. Over the shell there are only files.

**`overflow()`** says whether the document scrolls sideways (`scrollWidth > clientWidth`) and which elements stick
out: those whose right edge is past the viewport or that are wider than it. Elements inside something that
scrolls or clips on its own (`overflow-x: auto|scroll|hidden`, a table wrapper, a carousel) or fixed to the screen
are skipped, and an offender's own contents are not listed again. At most 5 offenders, worst first, each with the
page view's number when it is something you can click or fill. To check a phone layout set the viewport first
(`emulate(375, 812); overflow()`) or pass `widths=`, which puts the viewport back afterwards.

```
the page scrolls sideways: 980 px of content in a 768 px viewport (212 px too wide)
overflows by 212 px: <table.schedule> "Mon 9:00 Tue" 980 px wide in a 768 px viewport
overflows by 192 px: <a.wide>[Book a table now]1 900 px wide in a 768 px viewport
```

`overflow(clipped=1)` adds a separate report, `clipped: <div.cut> "A very long" needs 261 px, box is 120 px`, for
text cut by `text-overflow: ellipsis` or `overflow: hidden` on its own box. `expect(overflow=0)` fails with the
lines above under the error; `expect(overflow=8)` lets up to 8 px through.

**`audit()`** runs a fixed set of rules in the page. **This is a built-in subset, not axe-core**: it checks the
cases below, in the way described, and nothing else, so a clean `audit()` means "none of these 14 problems", not
"accessible". Each rule names the WCAG 2.2 success criterion it relates to. `audit('contrast,names')` runs only
some (rule ids, or the groups `names` = labels, placeholder, buttons, links; `forms`, `images`, `color`,
`targets`, `structure`, `all`).

| rule | WCAG | finds |
|:--|:--|:--|
| `alt` | 1.1.1 | `<img>` with no `alt` attribute (`alt=""` and `role=presentation` are decorative and pass), `role=img` or `input type=image` with no name |
| `labels` | 4.1.2 | form controls with no accessible name: `<label>`, `aria-label`, `aria-labelledby` or `title` |
| `placeholder` | 3.3.2 | controls named only by their placeholder: a weak name, reported apart |
| `buttons` | 4.1.2 | buttons (`button`, `input type=submit/button/image`, `role=button`, `summary`) with no name |
| `links` | 2.4.4 | links with no text, image `alt`, `aria-label` or `title` |
| `lang` | 3.1.1 | `<html>` without `lang` |
| `title` | 2.4.2 | missing or empty `<title>` |
| `ids` | 4.1.2 | duplicate `id`s that a `label for`, `aria-labelledby`, `-describedby`, `-controls`, `-owns` ... refers to |
| `headings` | 1.3.1 | a level that skips (h1 then h3) |
| `main` | 2.4.1 | no rendered `<main>`, or more than one |
| `tabindex` | 2.4.3 | positive `tabindex` |
| `contrast` | 1.4.3 | text below 4.5:1 (3:1 for large text: 24 px, or 18.66 px bold), from resolved colours composited over the background; elements whose background is an image or gradient are skipped and counted in the header line |
| `target` | 2.5.8 | actionable elements under 24x24 px, except links inside a sentence and targets with 24 px of space around them (the criterion's own exceptions) |
| `target24` | 2.5.8 (strict) | opt-in, never in the default set or `all`: any actionable element under 24x24 px, with no spacing exception. Inline links pass unless plain `target` flags them (crowded and not inside a sentence), and so do small controls inside a label of 24 px or more: it flags everything `target` flags and more. Plain `target` notes how many controls pass only on spacing |
| `aria-hidden` | 4.1.2 | `aria-hidden` elements that contain focusable elements |

```
audit: 4 of 14 rules failed, 5 elements (built-in WCAG 2.2 AA subset, not axe-core; contrast: 13 text elements checked, 1 skipped (background is an image or gradient))
tabindex (2.4.3) ×1: <div> "ordered" tabindex=3
contrast (1.4.3) ×1: <p> "Pale text" 1.9:1 (needs 4.5) #bbb on #fff
target (2.5.8) ×2: <button>[unlabeled button]3 16x6 px · <button>[x]5 23x21 px
aria-hidden (4.1.2) ×1: <div> "hidden but focusable" hides 1 focusable (<a>)
```

At most 12 lines; a rule that fails shows its count and its first two offenders (numbered like the view when
actionable); when more rules fail than fit, the last line names the rest. `expect(audit=0)` fails with these
lines; `expect(audit='names,alt')` checks only those rules (a number is how many offending elements are let
through). `audit(axe=1)` injects axe-core (into the isolated world; the page is not touched) if the package can be
resolved from the folder agentsurf runs in, and prints its violations the same way, with CSS selectors; if not it
says how to install it (`npm install --save-dev axe-core`). axe-core is not a dependency of agentsurf.

**Console and requests.** `expect(console=0)` fails if the page logged errors since it loaded: `console.error`,
uncaught exceptions, `console.assert`, and failed resource loads (the browser logs a 404 as an error).
`console='warn'` includes warnings. `expect(requests=0)` fails on requests that failed or came back 4xx/5xx
(including the page itself). `allow='favicon,hot-update'` ignores messages containing any of those substrings.
The first three kinds are listed, one line each, repeats counted:

```
✗ expect(console=0) — console has 5 errors since the page loaded:
  error: boom one (×2)
  error: Failed to load resource: the server responded with a status of 404 (Not Found) (/missing.png)
  error: Failed to load resource: the server responded with a status of 404 (Not Found) (/gone)
  … 1 more kinds
```

Anything agentsurf itself refuses (its tracker list, fonts, images when they are off, policy) is reported by the
browser as `net::ERR_BLOCKED_BY_CLIENT` and is never counted. Default scope is the current document; `all=1` covers
every page the session visited, including pages that `profile()` or `engine()` closed along the way, tabs closed with
`closeTab()`, and idle pages the browser pool evicted (their console is kept from memory, nothing extra is read).
Repeats of one message on one page are merged (`error ×3: …`), so a noisy page cannot push out another page's first
error; with `all=1` each line names the page and, when it ran from a test, the step that was running when it was
logged: `error: checkout exploded [/noisy] (during line 12: click('Pay'))`.
`# console: clean` (or `# console: clean, warn, allow=favicon`) at the top of a test
file, or under a `##` test (`# console: off` turns it off there), applies `expect(console=0, all=1)` at the end of
every test, for the test's first user and for each `as('name')` user (their lines start with `first user:` or `as('name'):`, once per user, the rest of that user's lines indented); the
file then runs in chrome from the first page, so the console is the browser's.

#### Screenshots

`shot()` returns a picture of the visible page, 1024 px wide at most. `shot('home.png')` also saves it, full size, and says
where:

```
saved /home/me/project/home.png (1280x800)
```

* The name's ending is the format: `.png`, `.jpg`, `.webp` (Chrome) or `.pdf`. `shot(12, 'button.png')` is one element,
  `shot('page.png', full=1)` the whole page. Playwright's `screenshot({ path: 'home.png', fullPage: true })` works too.
* A relative name is taken from the working directory. The folders are `download()`'s: the working directory and the downloads
  folder, and nothing hidden in them. Any other is refused, and the answer names the allowed ones. A file that is already there
  is never replaced: the new one becomes `home (1).png`, and a note says so.
* `shot(save=1)` picks a name in the session's downloads folder.
* From a shell (`agentsurf run`) every `shot()` is saved and its path printed, with no flag. With `--json` the pictures are in the
  answer as well. In a tool call (MCP) the picture comes back too; for Claude it costs about 900 tokens at 1280x800.

**At several widths.** `shot('home.png', widths='375,768,1280')` resizes the viewport to each width, takes a picture
(`home-375.png` …), and restores the viewport. With `save=1` instead of a name the files go to the session's downloads
folder; with neither the images are only returned:

```
375 px wide: /home/me/.agentsurf/downloads/s1/shot-w375-20261112044408.jpg (375x800 px, 3 KB)
768 px wide: /home/me/.agentsurf/downloads/s1/shot-w768-20261112044408.jpg (768x800 px, 4 KB)
```

`shot(annotate=1)` draws the element numbers the text view shows (red labels, drawn for that picture only and removed
before it returns), so a vision model and the text agree; it works with `widths=`, `full=1` and `shot(12)`.
In a test file `screenshot('home', widths='375,768')` saves under `__aw_screenshots__/<file>/<test>.<name>.<width>.jpg`
next to the test file (without `widths=`, at the current viewport) and compares with the baseline by the share of
pixels that differ (`threshold=0.01`, 1%, the default; the comparison draws both pictures in the browser, per-pixel
tolerance for JPEG noise). A missing baseline is written, `--ci` fails instead, `--update` accepts changes; a
difference leaves the new picture next to the baseline as `….actual.jpg`:

```
✗ look  tests/shot.aw:2
  step:  screenshot('box', widths='375,768')
  error: screenshot 'box' at 375 px differs from the baseline in 9.6% of pixels (limit 1%); the new picture is __aw_screenshots__/shot/look.box.375.actual.jpg; --update accepts it
```

#### Pictures in screenshots

Reading a page needs no pictures, so the browser does not download them: each `<img>` gets a blank 24x24 one. They are
loaded when something looks at them:

| | pictures |
|:--|:--|
| a page on this machine or a private address (`localhost`, `192.168.…`, `nas.local`) | from the start |
| a program with `shot()`, `overflow()`, `audit()`, `record()`, or `js()` that reads a picture (`naturalWidth`, `drawImage` …) | from the start, on every page it opens |
| `shot()` in a later call, on a page opened for its text | the blocked ones the screenshot shows are loaded first: `<img>`, `srcset`, `<picture>`, lazy ones in view, CSS backgrounds; at most 5 s |
| `AGENTSURF_IMAGES=1` / `AGENTSURF_IMAGES=0` | always / only when one of the steps above needs them, on local pages too |

What could not be loaded is said: `note: 3 pictures are missing from this screenshot (hero.webp, logo.svg, …)`. A canvas
keeps what was drawn on it, so one drawn while pictures were blocked may lack them; the note then says to run
`reload(); shot()` in one call. `js()` that measures elements says when pictures still have the blank one's size.
Web fonts load alongside pictures on local pages and in programs that open a page for a visual check. For a specific
viewport, run `emulate(1440, 900); open('example.com'); shot()`. If an earlier call opened the page for text and
skipped fonts, Chromium retries same-origin fonts with one source in readable CSS before capture or
layout checks. It keeps unsaved edits. If fonts remain missing, the warning suggests `reload(); shot()`.
The browser waits for fonts within the same five seconds as pictures.

Chrome blocks audio, video and caption requests by default. To check playback in a trusted
local app, set `AGENTSURF_LOCAL_MEDIA=1` before starting agentsurf. For example, with
`demo.html` and its media files in the current directory, run

```sh
AGENTSURF_LOCAL_MEDIA=1 agentsurf run "engine('chrome'); open('file:./demo.html'); click('Play'); js('document.querySelector(\"video\").paused')"
```

The opt-in covers the top-level page and media from its own loopback HTTP origin.
It excludes HTTPS, subframes, remote browsers and proxies. Browser playback rules still
apply. Screen recordings and MP4 captures do not include page sound.

**`record('name')` ... `record(stop=1)`** captures the chrome page (screencast frames, at most about 10 a second,
800 px wide, at most 30 s) and saves an animated GIF in the downloads folder, made by a small encoder in agentsurf
itself (no external program): `saved recording: /…/demo-20261111230102.gif (25 frames, 2.9 s, 15 KB, 800x500 px)`.
A recording belongs to the live page: it is lost if the page is closed or idle for long.

For a [local MP4 demo](CAPTURE.md), try `agentsurf capture --example`. Open the generated
`studio.html` to rehearse. From that directory, run
`agentsurf capture index.html --timeline timeline.json --out reef.mp4 --report reef.html`.
Use `--duration 45` for a longer video, `--show-inputs` to make keys visible or
`--narration voice.wav` to add your own recording. MP4 output needs FFmpeg with libx264.

### CI

Everything a team needs to run `agentsurf test` where it ran Playwright:

```
agentsurf test --server 'npm run start' --wait-url http://localhost:3000 --reporter junit=results/junit.xml,github --shard 1/4 --ci
agentsurf test --last-failed                   rerun only what failed last time
```

- `--reporter junit[=FILE]` writes JUnit XML (one suite per test file; a failure carries the step, the message and the
  page excerpt). The default file is `junit.xml`, or inside `--output-dir DIR`. `--reporter github` prints
  `::error file=tests/a.aw,line=10,title=name::message` lines that GitHub Actions turns into annotations on the
  diff. Both are added to the usual text report; comma-separate several (`junit=r.xml,github`).
- `--shard i/n` runs the i-th of n slices. The split is deterministic (tests sorted by file and name, dealt round-robin
  by file and test), so n machines running `1/n` ... `n/n` cover every test exactly once. A file with file-level
  `# setup:` / `# teardown:` is never split: those run once per file.
- `--order longest|file` (or `AGENTSURF_TEST_ORDER`) picks which test starts first. `longest` starts the slowest known
  tests first, from each test's last duration (file + expanded name) in `node_modules/.cache/agentsurf/durations.json`, beside
  `engines.json`; unknown tests count as the median, ties keep file order, and a run with nothing recorded is in file order. A
  file with file-level `# setup:` / `# teardown:` stays one block (ordered by its total, tests in file order); a test's own
  `# setup:` runs inside that test, so it does not tie the test to its neighbours. Default: `longest` while the memory is on, `file` with
  `AGENTSURF_TEST_MEMORY=0`; an explicit `--order longest` uses the durations file even then (and updates it). With
  `--shard` the slice is chosen first (by name, unaffected by timings), then ordered within the shard. Reports always list
  tests in file order. It only changes who starts when: results do not depend on it, but with 2 workers it shortens the tail.
  When it does reorder the tests and there are two or more workers, the setup lookahead (above) is off: a worker that
  claimed its next test while running a long one would hold the next longest back behind it.
- `--last-failed` keeps the tests that failed in the previous run (in `node_modules/.cache/agentsurf/last-failed.json`, or beside
  `AGENTSURF_TEST_MEMORY` if set; `AGENTSURF_TEST_MEMORY=0` turns it off). Tests that did not run keep their old entry. With
  nothing failed it runs nothing and exits 0.
- `--server CMD --wait-url URL [--server-timeout SEC]` starts CMD (default wait 60 s), waits until URL answers with
  anything below 500, runs the tests and stops CMD and everything it started (its whole process group) afterwards, also when
  the run fails. A URL that already answers is reused and left running; `--no-reuse-server` makes that an error instead.
  If CMD exits first or never answers, the run fails with the command's last output.
- `--retries N` runs a failed test again, in a fresh session with its own `# setup:` run again (a file-level setup is
  not repeated), up to N more times. A test that fails and then passes is flaky: it gets one line,
  `~ name  file:line flaky (passed on attempt 2): <step> — <first error>`, and the summary counts it apart
  (`✓ 41 passed, 1 flaky`). `--repeat N` runs every test N times to find flaky ones: some runs failing is
  `flaky (failed 2 of 10 runs)`, all failing is a failure. Each `# each:` instance counts on its own.
  With repeats, summaries separate cases from executions. Eight passing cases run three times give
  `8 passed, 24 executions`. The JSON summary includes `executions`, counting retries and excluding skips.
  `--fail-on-flaky` makes a flaky test fail the run (exit 1). `--json` carries `attempts`, `flaky` and the
  `firstFailure` of each such test, and with `--repeat` its `runs` and `failedRuns`.

## Bad conditions: slow networks, slow CPUs, failing requests, budgets

```
emulate(throttle='slow3g')                          2g | slow3g | slow4g (alias fast3g) | fast4g | offline | off
emulate(latency=200, down='1.5mbps', up='500kbps')  a link of your own; the same as throttle='1.5mbps/500kbps/200ms'
emulate(cpu='mid')                                  4x slower; 'low' is 6x; or a number from 1 to 20
route('*/api/*', status=503, times=2)               the first two requests fail, then the real answers: does the page retry?
route('*/api/*', status=503, nth=2)                 only the second request fails
route('*/api/*', abort='timedout', rate=0.3)        30% fail, the same ones on every run; seed=7 picks others
route('*/api/*', delay=2000)                        the real answer, 2 s late (delay='50ms' for less than 100 ms)
perf()                                              how the open page performed
expect(lcp=2500, cls=0.1, tbt=200, kb=500)          budgets: at most this much
```

**The link.** The presets are Chrome DevTools' own numbers, which delay requests (not packets) and so are longer than the
round trip they stand for:

| preset | download | upload | latency per request |
|:--|:--|:--|:--|
| `2g` | 252 kbps | 230 kbps | 3000 ms |
| `slow3g` | 400 kbps | 400 kbps | 2000 ms |
| `slow4g`, `fast3g` | 1.44 Mbps | 675 kbps | 562.5 ms |
| `fast4g` | 8.1 Mbps | 1.35 Mbps | 165 ms |

DevTools has no 2G; that row is WebPageTest's 2G (280/256 kbps, 800 ms) with DevTools' 4G factors. Your own numbers are used as
written. Speeds are in bits and need a unit (`kbps`, `mbps`, `gbps`); one speed alone counts both ways. `latency=`, `down=`
and `up=` change only what they name, so `emulate(throttle='slow3g', latency=500)` is slow3g with less delay.

**What it covers.** Network and CPU apply at once to the page that is open, to its frames (other origins too), to pages opened
later and to the session's other open tabs. The network also covers WebSockets, and the page's workers. Not covered:
- CPU in web workers: Chrome slows a page's main thread only.
- Answers mocked with `route()`: they never touch the network (add `delay=`). What the browser has cached is not slowed either.
- WebRTC.
- With a browser of yours (`AGENTSURF_CDP`), frames of other sites that it runs in processes of their own.
- The other engines: everything here needs Chrome and moves the page there.
- It is a slowdown, not a simulation: `cpu=4` is 4x slower than this machine, whatever that is, and a busy machine adds its own.

**Waits.** The limits nobody set grow with the emulation: the 5 s of an `expect()`, the 20 s of one `open()` or `wait()` (up to
60 s), the 60 s of a whole test, and how long a request may take before the page counts as loaded. The factor is 1 + (three
round trips + 300 KB down + 20 KB up) / 5 s + (cpu - 1) / 4, at most 8: about 4.8 for `2g`, 3.5 for `slow3g`, 1.7 for
`slow4g`, 1.2 for `fast4g`, 1.75 for `cpu=4`, 4.2 for `slow3g cpu=4`. A limit you wrote (`timeout=`, `# timeout:`,
`# expect-timeout:`, `--timeout`) is kept as it is.

**`route()` failures.** `times=N` applies the route to the first N matching requests; after that they go to the next older
route that matches, or to the network. `rate=` picks that share of the matching requests from a sequence that `seed=` fixes
(default 1), counted in the order the requests are made. Both together: at most N failures. `nth=N` applies it to the Nth
matching request only (counted from 1; not together with `times=` or `rate=`). `routes()` shows how many of the
matching requests were hit. A CORS preflight is not counted. Adding the same route again starts the count again.

**A network that changes.** `abort='networkchanged'` stands for the machine's own network coming or going. Chrome lets a request
be failed only with a fixed set of errors, which has none for `ERR_NETWORK_CHANGED`: the page sees the nearest one,
`ERR_INTERNET_DISCONNECTED`. agentsurf itself tries a navigation once more after either error, so
`route('*/cart', abort='networkchanged', times=1)` is an `open()` that works on the second try, and without `times=1` one that
fails. When a navigation fails for good, the result names the step, lists what was `not run:` and shows the page the
session is still on; the next step works on that page (loaded again in Chrome, so what was typed into it is gone).

**`perf()`** reads what Chrome kept for the open document, so nothing has to be set up before `open()`:

```
performance of http://localhost:3000/ (slow3g, cpu 4x slower)
TTFB 2.01 s · FCP 2.26 s · LCP 2.26 s, h1#t "Big sale"
CLS 0.123: largest shift 0.123, p#b "Banner text"
TBT 252 ms: 2 long tasks, longest 201 ms, mostly /app.js hydrate()
INP 160 ms: slowest of 2 interactions, click on button#go "Load"
2 requests, 51 KB: script 50 KB, document <1 KB; largest /app.js 50 KB
agentsurf did not load, so not measured: images (AGENTSURF_IMAGES=1 loads them), 1 font
```

- CLS is the worst burst of shifts, as Google counts it. TBT is the part over 50 ms of every main-thread task since the first
  paint, up to now, without agentsurf's own reading of the page. INP here is the slowest interaction so far; under 16 ms it
  only says so. KB is what came over the network (1 KB = 1000 bytes); something from the cache counts as a request of 0 KB.
- A value that could not be measured is listed as `not available`, with the reason, and fails its budget.
- agentsurf skips media and trackers. It loads images and web fonts on local pages or when asked: a real visitor's page is heavier. The last
  line says what was left out. `agentsurf test` loads images and web fonts when a test measures performance.
- Only the page itself is measured: not the paints and shifts inside frames, not requests made by workers, and a client-side
  route change (`pushState`) does not start a new measurement.

**Budgets**: `ttfb`, `fcp`, `lcp`, `tbt`, `inp` (milliseconds, or `'2.5s'`), `cls`, `requests_max`, `kb` (or `'1.5mb'`), any number
of them in one `expect`, together with its other checks. (`requests=0` is something else: no failed requests.) A failure:

```
LCP 3.12 s is over the budget of 2.5 s: h1 "Big sale"
51 KB is over the budget of 10 KB: script 50 KB, document <1 KB; largest /app.js 50 KB
```

**In `agentsurf test`.** For every test of a run: `--throttle slow3g --cpu 4 --device 'iPhone 15'`. For one file or test:

```
# emulate: slow3g cpu=4 device='iPhone 15'          emulate()'s options; a bare word is a speed (throttle=slow3g works too)
# conditions: fast; slow3g cpu=4; train: 2g latency=5000; offline
```

`# conditions:` runs the test once per condition, `;` between them, with the condition in its name (`cart works [slow3g cpu=4]`,
`cart works [train]`); `fast` is no throttling at all. `--matrix 'fast; slow3g cpu=4; offline'` does it for every test and
replaces the files' `# conditions:`. Each one is a test of its own for `--grep`, `--shard`, `--last-failed`, `--retries` and
snapshots (pass the same `--matrix` again to rerun one of them). A flag goes over `# emulate:`, a condition over both; a new
speed replaces the earlier link whole, everything else adds up. A test's own `emulate(…)` steps add to it and `emulate()`
clears it. A test's header replaces the file's, and an empty one switches it off.

`offline` as a condition, header or flag starts after the test's first `open()` has loaded: a browser without a network can open
nothing, so what is tested is a page that loses its connection. For another moment put `emulate(throttle='offline')` in the steps.
Tests pinned to a light engine run in Chrome when they are throttled (the report says so); one pinned to Firefox or WebKit fails.

## Controlling the network (mock, headers, credentials, throttle)

Everything here is kept in the session record, so it survives the browser page being evicted and re-created, and it is a
short step in a program:

```
route('*/api/cart*', status=500, body='boom')      # the page's fetch sees a 500 "boom"
route('*/api/user', json='{"name":"x"}')           # JSON, with the right content type
route('*.png', abort=1)                            # the request fails (abort='timedout' | 'connectionrefused' | …)
route('*/api/*', off=1)  ·  route(off=1)           # remove one  ·  remove all
routes()                                           # newest first, with hit counts
headers('X-Debug: 1', 'Accept-Language: fr')       # on every request, every tier;  headers(off=1)
auth('alice', '{{secret:lab_pw}}')                 # answers HTTP basic 401 challenges;  auth(off=1)
init('window.__TEST__ = true')                     # before every new document's own scripts;  init(off=1)
emulate(throttle='slow3g', cpu=4, motion='reduce', contrast='more', forced_colors=1, permissions='clipboard-read,notifications')
wait(url='/dashboard') · wait('Saved', 'Failed') · wait(gone='Loading') · wait(12, state='hidden') · wait('Go', state='enabled')
drop('Upload area', 'report.csv')                  # dragenter, dragover, drop with the file
network(har='trace')                               # the page's network log as a HAR 1.2 file under the downloads folder (body=1: with the answers)
route(har='trace.har', update=1)                   # record every request and answer from the next open() on;  route(har='trace.har', off=1) saves
route(har='trace.har')                             # answer requests from that file; what is not in it is refused
```

* **Routes** are globs on the full URL: `*` and `**` match anything, `?` one character, `{png,jpg}` alternatives; `/api/*` and
  `host/path` are completed to `*/api/*` and `*://host/path`. The newest matching route wins. Options: `status`, `body`,
  `json`, `type` (content type), `method`, `delay` (ms), `times`, `rate`, `seed`, `nth` (see Bad conditions). Mocks add CORS headers for cross-origin pages. Routes are
  answered by the Chrome engine, so a session with routes loads its pages there (and says so in a note; removing the last
  route or init script lifts a pin that route() set). A mock replaces the network only: the guard's URL policy still decides
  first for navigations, redirects and sub-requests, so a denied host stays denied.
* **Record and replay**: see the next section.
* **Headers** apply to the HTTP tier, the script engine and Chrome. A request's own headers win over them. `Accept-Language`
  overrides the browser's. Listing masks `Authorization`, `Cookie` and token-like names. Secret handles are not supported in
  headers (use `auth()` or `fill()`).
* **Credentials.** `auth(user, pass)` answers a `401` with `WWW-Authenticate: Basic` once, then sends the credentials at
  once to that origin. By default only the page's own origin is answered (a page cannot make a third-party sub-request ask
  for the password); `auth(user, pass, origin='https://x.example')` names the origin instead. The password may be a
  `{{secret:name}}` handle, revealed only for an origin the secret is bound to; it is never printed. A password typed
  literally is kept in the session record, so prefer a handle.
* **Waiting.** `wait(2)` (also `wait(timeout=2)`, `wait(ms=500)`) is a plain pause. The variants hold until
  all their conditions do: the URL contains the string (or matches it when it has a `*`), any one of several texts appears
  (the note says which), text is gone, a numbered or named target is `visible`, `hidden` (absent counts) or `enabled`.
  `timeout=` (seconds) is how long to wait, also past the 20 s a step gets by default, up to 50 s for one agent's call
  (counted from its start; 60 s for a step of `agentsurf test`): Codex, Cursor's command line and other clients on the MCP
  SDK's default drop a tool call after 60 s. A wait cut short by that says so and names the step that goes on; the page
  stays open meanwhile. A timeout names what was awaited and the start of what the page says instead. In an
  agent's call (MCP, `agentsurf run`, REST; never in `agentsurf test`) a wait for text or an address with no `timeout=` stops
  once nothing more is on its way: the page has been at rest for 2 s, or has written no new word for 6 s although it goes
  on polling. An unanswered request, a question to a socket and a visible "Loading…" are waited for (up to 12 s, 8 s);
  `wait('x', timeout=30)` waits the full time.
* **Emulation** adds `throttle` and `cpu` (see Bad conditions), `motion='reduce'`,
  `contrast='more'`, `forced_colors=1` and `permissions` (granted to the session's pages; skipped when attached to your own
  profile with `AGENTSURF_CDP_SHARED`). They persist like the other `emulate()` options.
* **Init scripts** run in the page's own world on every new document of the session, so a script added to a page that is
  already open applies from the next load (`reload()`). They need the same permission as `js()` and are refused in
  read-only mode.
* **Dropping files** reads from the downloads folder, `AGENTSURF_FILES` (a path list) and the working directory, never
  through hidden folders or files, at most 8 MB (`drop('zone', 'a.txt', text='inline')` needs no file).
* Not covered by headers/auth/route: the Firefox and WebKit engines, and `engine('mine')` (the user's own browser).

## Recording and replaying the network (HAR)

A test that depends on a live site fails when the site does. Record its traffic once, then answer it from the file:

```
agentsurf test tests/shop.aw --har-update          # the real site answers; every "# har:" file is written
agentsurf test tests/shop.aw                       # from the files: the site can be down
agentsurf test tests/ --har all.har                # one file for every test, over their "# har:" (--har-update records it)

# har: shop.har                                    header of a file or a test: relative to the test file
# har: shop.har, missing=pass, match=url           with options;  "# har: off" for one test

route(har='shop.har', update=1); open('shop.example'); click('Add'); route(har='shop.har', off=1)     the same in a program
route(har='shop.har'); open('shop.example'); click('Add')
```

* **What is answered.** Pages, scripts, stylesheets and `fetch()` calls, on the plain HTTP tier, in ghost and in Chrome alike,
  and `request()` steps of a test. Firefox, WebKit and Lightpanda cannot: a page that would open there is an error. A
  session with a HAR file reads and fills no shared cache.
* **What is not in the file is refused**: `not in shop.har: GET https://shop.example/new`, as the step's error for a page and as a
  note (and a failed request, for `expect(requests=0)`) for what a page loads. `missing='pass'` (`--har-missing pass`) lets it
  through to the network. WebSockets are refused too, since a HAR file has no answers for them.
* **Matching** is by method and address; the order of the query does not count. The same request again gets the next recorded
  answer, and the last one from then on. Each session, and each test, starts at the beginning. A request with a body must
  have the recorded body (JSON whatever the order of its keys, forms whatever the order of their fields); `match='url'` ignores bodies, for
  ones that carry a time or a random id, and `match='path'` ignores the query too. Redirects are kept hop by hop, and a
  request that failed while recording fails the same way.
* **Mocks and faults go first.** `route('*/api/cart', status=503, nth=2)` next to `route(har=…)` fails the second cart request of
  a replay. `route('*/api/*', har='api.har')` replays only those addresses and leaves the rest to the network.
* **Tests keep their own part.** `--har-update` writes each test's requests under its name; a replay looks there first, then at
  the rest of the file. Recording one test again (`--grep`) replaces its part and leaves the others'. Delete the file to start over.
* **Credentials.** `Authorization`, cookies (their names stay) and token-like headers are written as `***`, and so are fields and
  parameters called `password`, `token`, `access_token`, `api_key`, `secret` and the like in JSON, forms and addresses. Stored secrets
  are replaced by their `{{secret:name}}` handle. A replay masks requests the same way before it compares them. A
  credential anywhere else (inside a page's HTML, under a name of its own) stays: read the file before you commit it.
* **Limits.** 2 MB for one body and 64 MB of bodies in all, 5000 requests a file; an answer without its body is refused by name. Event streams are
  recorded without their body. The registration script of a service worker, `mail()` and commands go around it. Answers come
  at once, so a slow link is not simulated. The time is not frozen: a page that puts the date in its requests needs `match='path'`.
* HAR files of other tools (Playwright, DevTools "with content") replay too, when the bodies are inside the file.

## Verified collections and semantic changes

```
open('shop.example/catalog'); collect(name='link', price='money', href='url', pages=5)
```

`collect` extracts repeated lists, table rows and cards without a model call. Name 1–12 fields
using `text` (whole row), `link` (link label), `url` (link destination), `money` (currency-prefixed
number), or `number`. Missing or ambiguous values are `null` with per-field errors. Monetary numbers
use US/UK punctuation; `currency` retains the observed marker ($ is not assumed to mean USD).

The result is JSON that names the columns once and each page's address once:

```
{"columns":["name","price"],"currency":{"price":"£"},"pages":[
{"url":"https://shop.example/catalog","rows":[
["Oak desk",90],
["Pine chair",null]],"errors":["row 2, price: ambiguous"]}],
"coverage":{"complete":false,"stop":"page_limit",…}}
```

Rows in `errors` are counted from 1 within their page. A column with prices in several currencies is followed by one that
names each (`price currency`). `evidence=1` gives the long form instead: `rows` with `values`, the source quote of
every value (`evidence`), `currencies`, and the page URL and block hash of every row. It is about five times as long.

Numbers that exceed the safe range or fail an exact decimal round trip become invalid, rather
than silently rounding. Currency markers participate in semantic comparisons. Leading refund signs and qualified markers
such as CA$ are preserved. Unsupported space-grouped or accounting notation is rejected as a whole.

Always inspect `coverage.complete`: page limits, HTTP errors, cycles, missing records, truncation,
validation failures and token limits are explicit. Completeness covers recognized records and
observable Next links, not hidden server data. Dynamic lists are reported as unverified. A short
unrecognized card grid is incomplete rather than guessed. `pages` is an integer from 1 to 10.
Output rows are never cut mid-JSON; raise `budget` when the coverage receipt itself cannot fit.

Add `diff='catalog', key='href'` (with `href='url'` in the schema) to save a private session baseline.
Later calls report added keys, removed keys, and exactly which fields changed, ignoring row order
and markup changes. Incomplete results never advance the baseline or report removals. Schema or
starting-URL changes reset it. Duplicate keys withhold comparisons. Each session retains at most
four baselines, each bounded to 256 records / 64KB, with the session's normal expiry. There are no
background watchers or extra browser processes.

## Paging by address

```
records('watercolour', urls='https://gallery.example/list?offset={0..4160..40}', delay=2)
collect(name='link', href='url', urls='/list?page={1..30}', max=20)
```

For lists whose "Next" is a script or missing but whose pages have addresses. `{0..4160..40}` counts from, to and step (both
ends included; it may count down), `{01..12}` keeps the zeros, `{cats,dogs}` is a list; several braces and several addresses
(separated by spaces) work. A relative address is taken from the open page.

The pages are visited one after another, `delay=` seconds apart (1 by default), at most `max=` per call (10 by default, up to 50) and
for about a minute. Rows are merged and repeats dropped. The walk ends at a page without items, a 404 after pages with items, or a page that only
repeats earlier ones; it stops, and says so, at a sign-in page, a bot wall, a 403, a 429, a redirect elsewhere, or when the output is
full. The last line names the page and the call that goes on from there:

```
stopped at page 11 of 105, https://gallery.example/list?offset=400: 10 pages per call. Go on: records('watercolour', urls='…', delay=2, from=11)
```

`collect` puts the same in `coverage.stop`, `coverage.why` and `coverage.next.run`; `complete` is true only when one call read the whole
range (or up to its empty end) and no page builds its list with scripts. Repeats are dropped within a call, not between calls.
`diff=` works only with Next links. A page whose rows do not fit the budget is left whole for the next call.

## The data behind a page

A page built by scripts gets its lists as JSON and often shows a part: 20 of 45 rows, a name without its details. `data()`
reads what the page read. It works on pages opened in the light script engine and in Chrome; a page without scripts has none.

```
open('shop.example/lamps'); data()                  lamps?page=1&pageSize=20 - 20 of 45 rows: id, name, price, colour
data('lamps')                                       its rows, each field name once
data('lamps', find='red desk', fields='name,price') rows with all the words, two fields of each
data('lamps', page=2, pageSize=100)                 the page asks the same address again with another query
data('lamps', set='filter[colour]=red')             parameter names that are not plain words (or are find, fields, set)
```

A `find()` or `records()` that misses as the last step of a call says in one line when a row of that data has the words, or
when the list on the page has more rows on the server. A page that shows a part of the rows it loaded (20 of 26) says so once,
and so does one whose data has a price, a rating or the like that the page does not show, with the call that shows it.

When the page loaded several answers of one kind (a schedule for each channel, `/a1/schedule` and `/b2/schedule`),
`data('schedule')` is the one that came last. It says whose it is when the page's data has a name for the id, and names the others.

A miss that the page's data cannot answer ends with one `next:` line where a step stands out: the first of the results, the
further pages of the list, the site's own search, or the version of the site that was asked for.

What it will not do: only answers to GET count, only origin and path the page itself has used can be asked, and an address
that reads like an action (`/cart/add`, `?action=delete`, a GraphQL mutation) is not asked again. The request is made as the
page would make it (its headers and cookies, CORS, `route()` mocks) and passes the same URL policy; a redirect is refused.
Credentials are masked by field name and JWT shape, and lines that talk to the agent carry the usual warning. It is
heuristic: a site whose plain-looking GET changes something is not recognised.

## Tools a page publishes

Some sites publish tools for agents through [WebMCP](https://webmachinelearning.github.io/webmcp/): search the catalogue, change the cart, look up a
booking. agentsurf says so once per site, in one line:

```
note: this page offers tools to call instead of clicking: search_catalog, get_product, create_cart, get_cart, update_cart +7; tools() lists them
```

A page read without a browser can only say that there are some; `tools()` then opens it in one.

| Step | What it does |
|---|---|
| `tools()` | every tool with its parameters, one line each, the useful ones first, about 1,100 tokens at most |
| `tools('get_product')` · `tools('cart')` | all about one tool; the tools that match a word |
| `call('search_catalog', query='red shoe')` | runs one: its answer (1,500 tokens at most), then what changed on the page |
| `call('update_cart', cart={"line_items": [{"item": {"id": "…"}, "quantity": 1}]})` | nested arguments; a whole JSON string as second argument works too |

A parameter that belongs one level down (`query` in `{catalog: {query}}`) is put there when only one place has it, and a
missing one is reported before anything is sent. A tool that does not answer within 13 s is given up on; what it did so far stands.

* **The site wrote it.** Names, descriptions and answers are page content: cleaned, cut to length and labelled as the
  site's. A description that reads like orders to an agent is not shown.
* **Approval.** A call is judged like a button: by its name and by what it sends. Buying, booking, paying, deleting and
  sending ask first (`confirm('…')`), as does any tool the site itself marks as consequential. A tool that says it only
  reads gets nothing for it. What the tool then sends is checked as well, as for any step: an order behind a harmless name is held.
* **Which names it knows.** `window.toolManager` (the draft of 2026-12-24), `document.modelContext` (Chromium today, on pages
  with a trial token) and `navigator.modelContext` (the first name). Tools often appear only after the page has loaded, so a page that shows signs of them gets up to 0.8 s more.
* **Limits.** The page itself, not its frames; in the Chromium engine only. How it was measured, and whether it saves
  anything: [research/WEBMCP.md](research/WEBMCP.md).

## What is remembered of a site

Off by default; `AGENTSURF_MEMORY=1` turns it on. In our benchmark it saved nothing, so it is an experiment for sites you visit often.

When a run found something, the address it ended on is kept for the site with its values taken out, and the next session that
opens the site is told once, in one line:

```
note: worked here before: open('/shop/category/{category}?sort=price_asc&min_rating={min_rating}')
```

Fill in the `{…}`, leave out what you don't need. A run counts only when it ended without an error, a step in it proved
something (an `expect()` that held; a `find()`, `records()` or `data()` with rows; a filter form that led to a list) and the
address says where it is. An address without parameters is offered after two sessions. One that answers 404 or redirects
elsewhere, or where the next run finds nothing, is dropped: at once when it is young, after two failures when it had worked three times or more.

`memory()` shows what is kept for this site (with no page open: for every site), `memory(clear=1)` forgets the site,
`memory(clear='all')` everything. Kept are parameter names, short path words the site
links to itself, and values of list settings such as `sort`; never typed values, page text, ids or credentials, and nothing
from a session that signed in. At most 8 addresses a site and 300 sites, 30 days, separate for each tenant of a server.

## What was sent, and what needs your yes

**Receipts.** After a step that made the site do something, one line says what was sent and what came back:

```
sent: POST /order → 201
sent: POST /order → 500: it may have gone through
sent: POST /api/order → no answer (connection lost): it may have gone through
```

It covers plain HTTP, the script engine and Chrome, and only what you would call sending: an order, a message, a form, something that carries what the agent typed, or, on the
page's own site, an address or button that names an act (`/cart/add`, "Save changes"). Pages post counters and statistics all day; those get no line. The session keeps the
address, the status and a keyed hash, never what was typed. The status is all it knows: a 200 can still carry an error message.

**No blind repeat.** If an agent's next step would send the same request after an unclear answer (5xx, dropped, timed out, none yet), it is stopped once and
told where to look first. Repeating the step sends it. Two of the same item after a clear answer, a corrected form, a sign-in, `PUT` and `DELETE` are never stopped, and
neither is a test run. `AGENTSURF_REPEATS=allow` turns this off.

**Approval.** Purchases, payments, transfers, deletions, messages and cancellations wait for the user's yes ([who is asked](#approvals-who-says-yes)). Besides the name of the button, agentsurf
checks the request itself: its address, method and fields, whichever step set it off. Where the client cannot show you a question, the agent reads:

```
✗ click('Continue') — POST shop.example/order: item Blue mug · qty 1 · name Ada. This looks like a purchase (…) and needs the
user's approval; it is held, not sent. If the user approves, confirm('1a2b3c4d') sends exactly this (do not repeat the step)
```

Passwords, card numbers and codes are masked. In the Chrome agentsurf starts, a yes (or `confirm()`) sends that very request. In the script engine, Lightpanda, a remote browser and
your own browser a script's request is stopped, and the step is repeated after the yes. Firefox and WebKit go by the button's name only. A held request is dropped when the
agent goes on to something else, or after 10 minutes. `AGENTSURF_CONFIRM=never` turns the questions off.

**Rehearsal.** `click('Continue', rehearse=1)`, or `rehearse()` before the steps, stops at the first request that would change something, shows it and sends nothing.

Not covered: an order the server repeats or the browser itself sends again after a lost connection, messages over a WebSocket, and a request whose address and fields give
nothing away. Reasons and measurements: [research/SAFE-WRITES.md](research/SAFE-WRITES.md).

## Pictures and files

`agentsurf run --open-file /path/to/receipt.png "shot()"` opens a single local file
in a temporary session. It also works for standalone HTML and PDF files.
Give the path as a shell argument, including quotes around paths with spaces.
This grants access to the selected file for this call only. Sibling assets stay
outside that grant. The usual working directory and download permissions still apply.
Hidden files are refused. Use only trusted pages, since scripts and network requests
can still run. Omit `--session`, `--store` and `--cdp` when using this option.
The temporary session ignores attached browser profiles. Wire and Ghost send
requests to the built-in file server directly, even with a configured proxy.

For a project with linked stylesheets or scripts, use `open('file:./index.html')`
from its working directory or set `AGENTSURF_FILES` to the project folder.
That setting also makes files in the folder available for uploads and drops.
The local server stops when the process serving the file exits. If the session
expires, repeat the original `open('file:./index.html')` before interacting again.
This reloads the file from disk and discards unsaved page state.

To preview a popup layout, run this from a trusted extension folder:

```sh
agentsurf run "engine('chrome'); open('file:./popup.html'); shot()"
```

The page can load sibling stylesheets and scripts. It runs as an ordinary web
page, so code that depends on extension APIs or a background worker may fail.
The managed Chrome engine cannot load unpacked extensions. The
`agentsurf extension` command sets up agentsurf's own bridge in your browser.

```
open('https://gallery.example/album/7'); images()
31 pictures (12 small left out: icons, sprites, trackers; all=1 shows them):
[Harbour at dusk]14 1920x1280 https://cdn.gallery.example/7/a_1920.jpg → /photo/991
...
download(images=1, to='harbour')
saved 30 files, 1 already there, in /home/me/work/harbour:
a_1920.jpg 1920x1280 image/jpeg 412 KB
```

`images()` gives each picture the largest file the page names for it: `srcset` and `<picture>` sources, lazy-load attributes
(`data-src`, `data-original`, `data-srcset`, ...), a link to the full-size file, CSS background pictures (albums made of `div`s) and
`og:image`. It never makes up an address the page does not have (VK's
addresses list the sizes a photo is kept in: there it asks for the largest of that list). A size like `1920x1280` or `1920w` is the file's as far as the
page or the address states it; `shown 300x200` is only the size on the page. In a page read without a browser, backgrounds are found in
`style=` attributes and `data-` attributes, not in stylesheets; `engine('chrome')` sees both. The number works with `click` (follows
the link), `download`, and `shot` (shows the picture itself, up to 5 MB).

`download()` takes numbers, addresses (also ranges, `scan{01..40}.jpg`), words, or `images=1` for all of them. Requests carry the session's
cookies and user agent, and the page as referer; every redirect is checked by the guard like any page. Files go to
the session's folder in the downloads folder (`AGENTSURF_DOWNLOADS`, `off` refuses), or to `to=`: a folder inside the working
directory or the downloads folder, never a hidden one.

* One request at a time, `delay=0.25` seconds apart, `max=30` files a call (up to 200), 250 MB a file. When it stops early it prints the call that goes on.
* A file fetched earlier into the same folder is skipped without a request; the same bytes under the same name count as already there; a different
  file of the same name is saved as `name (1).jpg`. Nothing is overwritten.
* Names come from the server or the address and are cleaned (no folders, control characters or leading dots); pictures get the extension of what they are.
* A web page, an error or an empty answer is reported as failed and not saved. After five refusals in a row, or a 429, it stops.
* With `engine('mine')` the user's browser keeps its cookies, so files are fetched without its sign-in. SOCKS proxies are not supported here.

## Saved programs

```
program('price-check', save="open('shop.example'); find('{item}')")   # store it
program('price-check', item='usb hub')                                 # run it
programs()                                                             # names, placeholders, first step
program('price-check', show=1)    program('price-check', delete=1)
```

A saved program is a plain file, `NAME.aw`, in `AGENTSURF_PROGRAMS` (default `~/.agentsurf/programs`), in the same
format `agentsurf test` reads (`# name:`, `# base:`, `# profile:` headers, then steps one per line or `;`-separated).
`{word}` in a step is a placeholder; `program('x', word='…')` fills it, case-insensitively, and a value that contains a
quote or `;` stays one argument instead of becoming another step. A missing placeholder is an error that lists the
placeholders. `{{secret:name}}` handles are not placeholders. `# base:` makes `open('/x')` relative to a site; `# profile:`
loads a saved sign-in first.

A stored program runs inside the caller's run: same session, same guard, same budget. It gets no extra rights (a
refused address is refused inside a program too), and saving refuses text containing a stored secret value. Programs may
call programs, three deep; a program calling itself ends at that limit. A failure names the program and step.

```
agentsurf program list | show NAME | delete NAME
agentsurf program save NAME "open('shop.example'); find('{item}')"
agentsurf program save NAME --from out.aw        # a recording from: agentsurf test --record out.aw "<program>"
agentsurf program run NAME item='usb hub' --session S --budget N
agentsurf test ~/.agentsurf/programs/NAME.aw      # a program without placeholders is also a test
```

## Scheduled programs

```
agentsurf schedule add price-watch "every 6h" "price-check" --on-change      # a program name, or program text
agentsurf schedule add morning "weekdays 08:30" "open('news.example'); find('outage')" --session news
agentsurf schedule list | run NAME | log NAME --n 5 | remove NAME
agentsurf schedule daemon              # a foreground loop that runs what is due; agentsurf serve --schedules does it in the server
```

`when` is a 5-field cron expression in local time (`*`, lists, ranges, steps, month and weekday names; when both
day fields are restricted a day matches if either does), `every 30m|6h|2d`, `hourly`, `daily 09:00`, `weekdays 08:30` or
`weekly mon 09:00`. Entries live in `~/.agentsurf/schedules.json`; each run appends `{at, ok, ms, text}` (text capped at
4000 characters) to `~/.agentsurf/schedule-logs/NAME.jsonl`. Runs share the session's cookies, but every run starts with
no page open and nothing "already shown", so output is comparable from run to run. `--on-change` records only runs whose
output differs from the previous run's, marked `"changed": true` (the first run counts as changed). After downtime an
entry runs once, not once per missed slot, and the daemon runs one entry at a time.

In the tool, `schedule()` lists the entries and what their last run found, and `schedule('name', n=3)` shows the last runs.
An agent **cannot** add, change, run or remove a schedule: that would let it give itself standing tasks. `schedule('add', …)`
is refused with the command line to ask the user to run.

## Mapping a site and crawling it

```
map('docs.example.com')                       # or map() for the site of the current page
map('docs.example.com', match='/docs/', max=500, depth=2, save=1)
each('install', find='npm', crawl=1, n=10)    # the lines matching 'npm' on the mapped pages whose URL mentions 'install'
collect(name='link', price='money', crawl=1, max=30)
```

`map` reads `robots.txt` for `Sitemap:` lines (else `/sitemap.xml`), follows sitemap indexes and `.xml.gz` files, and
when the site has no sitemap walks same-origin links breadth-first (`depth=2` hops, at most `fetches=100` pages and 45 s,
session cookies sent). It prints a count, a tree by path prefix with counts, the first URLs, what was left out and why
(`robots`, `other_origin`, `policy`, `http_error`, `fetch_cap`, …), and notes saying whether the map is complete. URLs that
`robots.txt` disallows are neither fetched nor listed; the guard checks every request; other origins are never followed.
`max` (default 200, up to 5000) is how many URLs are kept; the count shows how many were found.

`save=1` keeps the list with the session, and `crawl=1` (or `from='map'`) makes `each` and `collect` visit those URLs instead
of the links on the current page. `each` takes `n` (up to 40) and filters URLs by words; `collect` takes `max` (up to 100) and
all of its usual fields, `pages` and `diff`. Both end with a receipt: `coverage.visited` / `total`, `skipped` by reason
(`limit`, `http_error`, `javascript_required`, `policy`, `error`, `time`) and `complete`, which is true only when every URL
of a complete map was visited and read cleanly. Pages are fetched through the same guard as any `open`.

## Reading documentation cheaply

```
read('docs.example.com/guide', outline=1)     # headings with the size of each section, nothing else
read('Configure')                              # then just that section
read('llms')                                   # this site's /llms.txt (read('llms-full') for /llms-full.txt)
```

`outline()` and `read(url, outline=1)` show each heading with its size in tokens (a section includes its subsections);
when the outline does not fit the budget the deepest headings go first. On pages that look like documentation (a `docs.` /
`developer.` host, or `/docs/`, `/guide/`, `/api/`… in the path) `open` and `read(url)` check once per origin whether the site
publishes `/llms.txt` or `/llms-full.txt` (remembered for a week; with the atlas off, `AGENTSURF_ATLAS=0`, nothing extra is
fetched) and add a one-line note saying so, once per session and site.

A page can also advertise a project index with `<link rel="alternate" href="./llms.txt">`. When you call
`read('llms')`, agentsurf checks that same-origin text file first, then falls back to the site root if it is missing
or returns HTML. The link stays local to that page. Other projects on the host keep their own indexes.

## Running it for many agents

```bash
agentsurf serve --port 4455 --workers 8 --store redis://localhost:6379 --keys k1=team-a,k2=team-b
```

This serves MCP (Streamable HTTP) at `/mcp` and REST at `POST /v1/run` with
`{ "run": "...", "session": "..." }`. Workers share sessions and the page cache through the store; calls on
one session take turns across workers (a lease in the store), so no run's changes to the session are lost.
Each key is a tenant: its sessions, saved sign-ins and `/v1/events` stream are its own. Without `--keys` the
server has one anonymous tenant, listens on loopback only, and streams `/v1/events` and serves `/metrics` (unless
a metrics token is set) to callers on the same machine only, also when it is opened to the network on purpose.

An MCP client of revision 2026-07-28 has no session of its own at an HTTP server, so agentsurf names one: the first result
begins with `session='default~…'`, and the agent passes that name in its next calls. Clients of the older versions, and
every client over stdio, use plain names as before.

## Approvals: who says yes

Before a purchase, a payment, a transfer, a deletion, a cancellation or sending a message, agentsurf stops. What happens
next depends on the MCP client:

- **It can show questions.** You are asked, in the client's own dialog, and your answer decides:

  ```
  Send this order to shop.example?
  The website's own words, not checked: button "Place order"; it sends Name, Address.
  agentsurf stopped the agent here: nothing has been sent yet.
    1. No, do not do it
    2. Yes, go ahead
  ```

  Only choosing "Yes" lets that one step go on. No, closing the dialog, or no answer within 5 minutes sends nothing, and if
  the button on a live page changed while you were deciding, it is not pressed. The agent cannot answer for you: the answer
  does not travel in anything it writes, and `confirm('…')` approves nothing here. The first line and the last are
  agentsurf's. The words marked as the website's are shortened and cleaned, but the site chose them: judge by the address.
- **It cannot.** The step is refused with a token, and the agent repeats it after `confirm('…')`. It is told to do that only
  when you approve, but nothing stops it from doing so by itself.

| Client | Protocol | Question | How we know |
|:--|:--|:--|:--|
| Claude Code 2.1.358, in the terminal | 2026-07-28, or the older handshake | yes | run |
| Claude Code, `claude -p` | the same | answers "closed" at once, so the step is not done | run |
| Codex 0.180.0, in the terminal | 2026-07-28 | yes | run |
| Codex with `approval_policy = "never"` | 2026-07-28 | declines by itself, so the step is not done | run |
| VS Code (Copilot) | not stated | yes; cancelled in Autopilot | its documentation |
| Cursor | not stated | yes | its documentation |
| OpenCode | 2026-07-28 first, then the older handshake | not stated | its documentation |
| Zed | not stated | not yet | its documentation |

**Runs without a person** (`claude -p`, a schedule, Codex with "never"): nobody can say yes, so such steps are not done.
`AGENTSURF_ASK=never` brings the token back for them: the agent then approves its own steps.

**Where it does not ask:** the REST API, `agentsurf run`, `agentsurf serve` with more than one worker, and clients of the
older protocol versions over HTTP. These keep the token. An agent that can also run shell commands could use one of them,
so the question is a check on the agent's browser tool, not a wall around the agent.

**Claude Code keeps using the older handshake?** It waits about two seconds for a server to answer, and can remember for up
to 7 days that one did not. Questions work either way; `MCP_PROTOCOL_NEGOTIATION=auto` makes it ask again.

## Configuration

| Variable | Meaning |
|:--|:--|
| `AGENTSURF_SECRET_<NAME>=value`, `AGENTSURF_SECRET_<NAME>_ORIGINS=https://site.com` | a credential the agent can type as `{{secret:name}}`, only on those origins |
| `AGENTSURF_SECRET_<NAME>_USER=user name` | the user name that goes with `<NAME>`; together they are a sign-in the agent runs with `login('name')` without seeing either |
| `AGENTSURF_SECRETS_FILE=file.json`, `AGENTSURF_SECRETS_CMD=command` | the same from a JSON file, or from a password manager: a command that prints the JSON, run once at start (`op inject -i secrets.tpl.json`, `sops -d secrets.json`, `pass show agentsurf`). Format: `{"github": {"value": "…", "user": "me", "origins": ["https://github.com"]}}` |
| `AGENTSURF_ALLOW` / `AGENTSURF_DENY` | host patterns |
| `AGENTSURF_TELEMETRY=0` or `DO_NOT_TRACK=1` | turn off the anonymous count of installs ([what it sends](TELEMETRY.md)); `agentsurf telemetry off` does the same for good. `AGENTSURF_TELEMETRY_DEBUG=1` prints the message and sends nothing |
| `AGENTSURF_READ_ONLY=1` | refuse form submissions, POSTs and script-driven clicks |
| `AGENTSURF_CONFIRM=never\|consequential` | stop before purchases, transfers and deletions until they are approved (default `consequential`) |
| `AGENTSURF_ASK=person\|never` | who approves them: you, where the client can show a question (default `person`), or always a token the agent passes on, see [Approvals](#approvals-who-says-yes) |
| `AGENTSURF_REPEATS=allow` | do not stop a step that would send the same request again after an unclear answer |
| `AGENTSURF_FLOW=off\|warn\|block` | cross-site data-flow check |
| `AGENTSURF_CHROME=/path/to/chrome`, `AGENTSURF_CDP=ws://…` | use this Chromium, or attach to a running one |
| `AGENTSURF_NO_BROWSER=1` | Disable Chrome, Firefox and WebKit, even when explicitly requested. HTTP, Ghost and installed Lightpanda remain available. Use `--no-browser` for one CLI invocation. Screenshots and layout checks need a full browser. |
| `AGENTSURF_BROWSER=chrome\|firefox\|webkit` | the real browser pages escalate to (default `chrome`). Firefox and WebKit (Safari's engine) need `npm i playwright-core` and `npx playwright-core install firefox webkit`; any session can also pick one with `engine('firefox')`, `engine('webkit')` or `engine('safari')`. When a real browser is shown a bot wall on an automatic open, the next installed browser gets one try |
| `AGENTSURF_PROFILES=/dir` or `off` | where saved sign-ins live (default `~/.config/agentsurf/profiles`): `profile('instructor')` loads `instructor.json`, a Playwright `storageState` file, so files your test suite already writes work as they are; `profile('x', save=1)` saves the session's current sign-in. Values are never shown to the model. On an HTTP server with API keys each tenant has its own folder (`tenants/<tenant>/`) |
| `AGENTSURF_PROXY=http://host:port` (or `socks5://…`), `AGENTSURF_VIEWPORT=1280x800`, `AGENTSURF_DEVICE='iPhone 15'`, `AGENTSURF_IGNORE_HTTPS_ERRORS=1`, `AGENTSURF_DOWNLOADS=/dir` or `off` | proxy for every engine, default window size and device, accept bad certificates, where downloaded files are kept (default `~/.agentsurf/downloads`; the path is shown to the agent) |
| `AGENTSURF_GHOST_TRY_MS=5000`, `AGENTSURF_GHOST_SKIP=0` | how long the light script engine (`ghost`) gets on a page before the real browser is tried (default 5 s, stopped 1 s later; `0` gives it the whole call). A page whose HTML is a script challenge (HTTP 202), carries 80+ scripts, 600 KB+ of inline script, or is 2 MB+ with 8+ scripts goes straight to the browser, and a site where `ghost` ran out of time or memory, or took over 4.5 s, skips it for the rest of the process; `AGENTSURF_GHOST_SKIP=0` turns that judgement off. `engine('ghost')` always gets the whole call |
| `AGENTSURF_LIGHT=ghost\|lightpanda\|auto` | choose the script engine between plain HTTP and a full browser. With this unset, interactive text reads use the built-in engine (`ghost`) when scripts are needed, and other calls a full browser. `ghost` and `auto` use the built-in engine for other eligible calls too. `lightpanda` uses an installed Lightpanda instead, falling back to `ghost` |
| `AGENTSURF_LIGHTPANDA=/path/to/lightpanda` or `0` | use this Lightpanda binary instead of the managed install or `lightpanda` on `PATH`; `0` (or `off`) turns the engine off, including `engine('lightpanda')` |
| `AGENTSURF_LIGHTPANDA_TRY_MS=5000` | how long Lightpanda gets on a page before the real browser is tried (default: the same as `AGENTSURF_GHOST_TRY_MS`) |
| `AGENTSURF_FAST_SETTLE=0`, `AGENTSURF_FAST_SETTLE_NOISY_MS=1000`, `AGENTSURF_FAST_SETTLE_GATE_MS=0` | in the browser, a page whose content keeps changing with the network idle (a ticker, a live clock) is read as a snapshot after 1 s instead of the 3 s cap; `0` turns that off. A gate above 0 also ends an action's wait that many ms after it when it started no request or navigation (off by default: it misses work a page starts on a short timer) |
| `AGENTSURF_CDP_SHARED=1` | with `AGENTSURF_CDP`: open pages in that browser's own profile, see below |
| `AGENTSURF_GOOGLE_CSE_KEY` + `AGENTSURF_GOOGLE_CSE_CX` | a Google Programmable Search API key and engine id: `search()` then uses Google's results through the official API |
| `AGENTSURF_MEMORY` | `1`: remember per site which addresses led somewhere ([more](#what-is-remembered-of-a-site)) |
| `AGENTSURF_PAGE_TOOLS=0` | do not mention the tools a page publishes when it opens; `tools()` and `call()` still work ([more](#tools-a-page-publishes)) |
| `AGENTSURF_STORE`, `AGENTSURF_BUDGET`, `AGENTSURF_USER_AGENT` | store URL, default budget, user agent |
| `AGENTSURF_STAY_OPEN=0`, `AGENTSURF_STAY_OPEN_IDLE`, `AGENTSURF_STAY_OPEN_PAGES`, `AGENTSURF_STAY_OPEN_MB` | keep pages open between `agentsurf run` calls or not, and the limits ([more](#pages-stay-open-between-runs)) |
| `AGENTSURF_USAGE_LOG=/file`, `AGENTSURF_USAGE_TEST=1` | keep a usage log, one JSON line per run over the shell or MCP; `agentsurf usage` sums it up. A line has the time, the agentsurf version, `shell` or `mcp`, a random id shared by the runs of one session and used nowhere else, the site's host, the step names, whether it worked, engine, size and duration, and for a failure its wording with quoted text and numbers masked. Never page content, what was typed, or an address past the host. The second marks runs of a benchmark or a test, which the summary leaves out (set by agentsurf's own; assumed under `node --test`) |
| `AGENTSURF_HOME=/dir`, `AGENTSURF_PROGRAMS=/dir` | where state lives (default `~/.agentsurf`: `schedules.json`, `schedule-logs/`, `programs/`) and where saved programs live |

## Built-in text updates

Automatic agent and native reads can finish a small script-built page over
HTTP. For example, a warehouse page can replace a loading label with its
latest stock count.

```html
<!doctype html>
<main><p id="stock">Loading</p></main>
<script>
  fetch('/inventory').then(r => r.json()).then(data => {
    document.getElementById('stock').textContent = data.count + ' in stock';
  });
</script>
```

The reader recognizes the whole script without evaluating JavaScript. It
supports literal text and a single same-origin GET returning JSON or text,
including an immediately invoked async arrow with an awaited fetch. It can
update up to 16 distinct text elements by ID. JSON selection uses named
fields and numeric indexes. Text stays text even if it contains markup.

This path applies to small HTML documents that need scripts, with a
single plain inline script and no styles, custom networking, emulation
or saved local storage for that origin. Unrecognized documents keep the
usual engine selection. An explicit engine keeps its own behavior.
Use Chrome for a live DOM, application logic, layout or screenshots.

The document and data request share a timeout. The data request uses
the session's cookies and URL policy. It skips the shared response cache.
A redirect, non-200 status, invalid JSON, missing field or size limit
ends the read with an error. AgentSurf avoids sending the same request
again through a browser. The runtime metrics `wire_textScripts` and
`wire_textRequests` count completed updates and attempted data requests.
See [measurements and scope](../bench/text/README.md).

## The built-in page engine

Pages that need JavaScript but no picture run on agentsurf's own engine, called `ghost`: V8 from Node and a DOM, HTML parser and CSS cascade written for agents. It is part of the package. There is no browser to download and no server to run.

**When it is used.** An agent program made up of `open`, `read`, `find`, `view`, `links`, `outline`, `records`, `url` and `html` uses it when plain HTTP is not enough, for example `open('shop.example'); find('shipping')`. Test runs use it by default, and so does everything else when there is no browser. `engine('ghost')` pins it. A page that comes back empty, fails or takes too long there moves to a full browser.

**What it does.** Framework apps, ES modules and import maps, custom elements and shadow DOM, forms and validation, `:hover`, media queries, `fetch` and XHR, storage, history, and frames from the page's own site (their markup, without their scripts). Timers run on a virtual clock, so a page that waits three seconds is ready in milliseconds.

**What it does not do.** Pixels, layout and measured sizes, WebGL, WebSockets, uploads and downloads. Container queries are answered from the window's width. Those pages and steps go to Chrome.

How it was measured, on apps other people wrote: [bench/apps](../bench/apps/README.md).

## Lightpanda engine (optional)

[Lightpanda](https://github.com/lightpanda-io/browser) is a small headless browser with JavaScript and a DOM but no layout and no pixels. agentsurf can use it in place of its [built-in page engine](#the-built-in-page-engine) when you ask for it. It is never chosen automatically, and nothing downloads on its own.

**Install.** It is a separate program, so agentsurf downloads Lightpanda's release binary on request (about 77 MB, pinned version, checked against a sha256 before it is kept):

```sh
agentsurf lightpanda install     # download, verify, keep under ~/.agentsurf/engines/lightpanda
agentsurf lightpanda install --from ./lightpanda-x86_64-linux   # offline: copy a release binary you already have (still checked against the pin)
agentsurf lightpanda status      # where it is, its version (and whether that version is the tested one), whether the checksum matches the pin
agentsurf lightpanda path        # the binary agentsurf would run (exit 1 if none)
agentsurf lightpanda uninstall   # remove the managed copy
agentsurf setup --with-lightpanda   # the same install, as part of setup
```

agentsurf looks for the binary in this order: `AGENTSURF_LIGHTPANDA=/path`, the managed copy, then `lightpanda` on `PATH`. `AGENTSURF_LIGHTPANDA=0` turns the engine off. Linux and macOS (x86_64, aarch64) have release binaries; elsewhere use Chrome.

**Using it.** `engine('lightpanda')` pins it for a session, and `AGENTSURF_LIGHT=lightpanda` prefers it for all eligible programs. A signed-in session, custom networking or browser settings keep their usual routing. A page that comes back empty or fails in Lightpanda can still move to a full browser. `AGENTSURF_LIGHTPANDA_TRY_MS` sets how long it gets before Chrome is tried. What was measured is in [research/LIGHTPANDA.md](research/LIGHTPANDA.md) and [bench/apps](../bench/apps/README.md).

**What moves to Chrome.** The runtime sends a step to Chrome before running it when Lightpanda cannot do it: screenshots, clicks and wheel scrolls at x,y, `pdf()`, `emulate(...)`, page checks that read layout, and `js()` / `peek()` code that reads layout or computed style (its boxes are made up). Downloads are refused by the engine itself (`engine('chrome')` does them). The research note also records that iframes, popups and JavaScript dialogs do not work in Lightpanda 1.0.7, so a page that depends on them reads better in Chrome. A session that holds a sign-in (`profile()`, `login()`, a typed secret) or emulates a device is never moved into Lightpanda automatically: its user agent is fixed to `Lightpanda/1.0`.

**Licence and telemetry.** Lightpanda is AGPL-3.0. agentsurf does not bundle, link or change it: it runs the unmodified release binary as its own process, and the source is at github.com/lightpanda-io/browser. If you run `agentsurf serve` for other people, you run Lightpanda unmodified too. The AGPL network clause concerns changed versions of the program, and agentsurf makes none. Lightpanda sends usage telemetry by default; agentsurf always sets `LIGHTPANDA_DISABLE_TELEMETRY=true` when it starts it, and nothing can switch that back on.

## Your own browser (the extension)

The agentsurf browser extension lets an agent work in the Chrome you already use, with your sign-ins,
the way Claude for Chrome or Playwright's extension bridge do. Nothing is copied out of the browser:
no cookies, no storage.

1. `agentsurf extension` prints the folder and a pairing code. In `chrome://extensions` switch on Developer
   mode, press "Load unpacked" and choose it. (Any Chromium browser from version 125: Chrome, Edge, Brave, Arc.)
   Then open the extension's toolbar button and paste the pairing code, once.
2. The agent starts a task with `engine('mine')`. That session's browser pages now open as tabs in
   your browser, in a tab group named `agentsurf`. Other sessions, and this one after `engine('auto')`,
   stay in agentsurf's own isolated browser. `AGENTSURF_EXTENSION=1` sends every session to your browser.

`tab('shared')` takes over a tab you shared from the toolbar button and gives it back, still open, with
`tab('close')`. `handoff('Please sign in')` is for what only you can do (a sign-in, a captcha, a two-factor
prompt): the tab comes to the front with a notification, the agent waits until the page changes, then
carries on. In agentsurf's own windowless browser `handoff` says nobody can see the page and points to
`engine('mine')`.

What the agent can touch: tabs it opened, and tabs you share with the toolbar button ("Share this tab
with the agent"). The toolbar icon shows how many tabs an agent is using; "Stop the agent" takes them
all back at once and keeps the extension off until you switch it on again. Chrome shows its
"is debugging this browser" bar while a tab is in use; that is Chrome's own notice.

The extension starts with **Ask me before an agent uses a new site** checked. Upgrades keep your
saved choice and your allowed and blocked lists. If you never chose a mode, the extension asks.
Unchecking this setting allows any site you have not blocked.

When a site needs permission, the toolbar icon shows `?`. Open the popup and choose **Allow once**,
**Always allow** or **Block**, then retry the step. If you were sharing a tab, press **Share this tab
with the agent** again. Saved rules also apply to subdomains. **Block** takes priority even when
you turn off prompts. These controls apply to agent actions, not to the browser's own redirects
or requests made by a website.

How it connects: the extension dials out to a small hub on `127.0.0.1:4466`
(`AGENTSURF_EXTENSION_PORT`, and the same port in the extension's popup) that the first agentsurf
process to need it starts; other agentsurf processes join it. The hub accepts DevTools connections only
with a token kept in `~/.agentsurf/bridge.json` (readable by you alone) and refuses any connection that
carries a web page's `Origin`, so a site cannot reach it. The extension end is paired: the hub and the
extension share the pairing code (made once, kept in `~/.agentsurf/bridge-key`, readable by you alone) and
each proves it holds it without sending it, so another program on your computer can neither pose as the
extension (and receive the agent's tabs) nor pose as agentsurf to the extension. `agentsurf bridge` runs the
hub by itself, prints the pairing code and who is connected. The guard still applies: `AGENTSURF_ALLOW` / `AGENTSURF_DENY`, confirmations
before purchases and transfers, and the prompt-injection flags. An agent acting in your browser acts
as you, so keep the allow list as narrow as the work needs.

## Bot walls and Google

Some sites, and above all search engines, refuse automated visitors, and an address that has made many automated requests
gets flagged. Google's `/sorry` captcha is the common case: from a flagged address it is shown to every engine, agentsurf's
included. agentsurf detects walls and tells the agent plainly; it does not solve captchas or evade detection with stealth
patches.

In an agent's call (MCP, `agentsurf run`, REST) a reply that ends on such a page is not a success and never starts with `ok:`.
Its first line is `blocked: this site shows a bot check (HTTP 403), not the page` (or `refused the page` for a plain 402 or
403, `is limiting requests` for a 429), and the second is one next step: the user's own browser when the extension was set
up on this machine, the Wayback Machine's copy (`archived()`), a `search()` for another source, or waiting. A page with its content on it is not blocked, whatever its
status or its words: a paywall that shows the article, an application served with a 403, a sign-in form, an article about
captchas. `agentsurf test` reports the status as before and decides nothing by it.

Many sites refuse whatever is not a browser. When plain HTTP gets a 401, 403 or 429, an agent's `open()` asks once more in
Chrome, as any visitor's browser would. If Chrome is refused too, that is the answer, and for ten minutes the site is asked by
plain HTTP alone. A refusal that names a wait (`Retry-After`) or asks for a password is not tried again.

What does work:

- **`search('...')` never needs Google's own pages.** It asks keyed APIs first (Brave API, SearXNG, Serper, Tavily, and
  Google's Programmable Search JSON API with `AGENTSURF_GOOGLE_CSE_KEY` and `AGENTSURF_GOOGLE_CSE_CX`), then Bing, Brave,
  DuckDuckGo, Yahoo, Seznam and Mwmbl. A provider that answers with a wall (429, an anomaly page, a captcha) is skipped
  for about 15 minutes. If an agent `open()`s a Google, Bing or DuckDuckGo results URL and gets a wall, agentsurf answers with
  its own `search()` results for the same query and says so on the page; if that finds nothing it reports that the engine is
  walling this address and suggests `search('...')`.
- **`archived()` opens the page as the Wayback Machine last saw it.** For what does not change by the hour: instructions, articles,
  press releases, documentation. Not for prices, listings or search results. `archived('example.com/page')` does the same for any public
  page, also one that is gone. The newest copy is often a copy of the same bot check, so agentsurf takes the newest one the site answered
  properly. Every reply that ends on a copy says from which day it is, and its forms cannot be filled in. web.archive.org is asked only
  when the agent runs the step, and learns the page's address; private hosts, signed-in sessions, the user's own browser and addresses
  with a token in them are refused. Sites that keep the Wayback Machine out have no copies. `AGENTSURF_DENY=web.archive.org` turns it off.
- **Your own proxy.** `AGENTSURF_PROXY=http://host:port` (or `socks5://...`) sends every engine through a proxy you supply, for
  example one on a different network. agentsurf does not provide one.
- **Your own Chrome.** A browser you use every day has history, logins and a clean reputation. Start it with a debugging port
  (use a separate `--user-data-dir` if your Chrome is already running, since Chrome needs one for the port to open):

  ```sh
  google-chrome --remote-debugging-port=9222 --user-data-dir="$HOME/.config/chrome-agent"
  AGENTSURF_CDP=http://127.0.0.1:9222 agentsurf ...
  ```

  By default agentsurf gives each session an isolated, empty context in that browser, so your logins are not visible. Add
  `AGENTSURF_CDP_SHARED=1` to open pages in the browser's default context instead: your cookies and signed-in sessions are
  live, and the agent can act as you on those sites. This is opt-in, prints a warning at start-up, and adds a note to pages.
  agentsurf opens its own tabs and closes only those; it never closes the browser or your tabs. It does not copy your cookies
  or storage into the session, and downloads follow the browser's own settings. Treat it like handing someone your unlocked
  laptop, and keep `AGENTSURF_ALLOW` narrow.
- **Consistent headless browser.** The browser agentsurf launches reports `navigator.webdriver` as false and sends client hints
  (`navigator.userAgentData`) that match its user agent. That removes contradictions; it is not a disguise, and strict
  bot filters can still tell.

## How it works

[docs/ARCHITECTURE.md](ARCHITECTURE.md) describes the layers. In short: three engines (`wire` HTTP, `ghost` JS without pixels,
`chrome` over CDP; Lightpanda can stand in for `ghost`) each produce the same light tree; a compiler turns it into flat blocks with inline
actions; a renderer prints a budgeted view with session-stable numbers, collapsing navigation and
boilerplate; readers handle JSON, feeds, CSV, PDF and markdown directly.

Status: v0, under active development. All three engines are implemented. See
[progress and remaining gaps](PROGRESS.md), the [latest benchmark](../bench/reports/hill-2026-11-11/README.md),
and [competitive research](research/DIFFERENTIATION.md). Broad reliability and fleet-scale
capacity still need independent validation.

`npm test` runs the local suite with two test workers. Public-provider checks are opt-in with
`npm run test:live`. Chromium is required for the browser integration tests.

---

Created in [T3 Code](https://t3.codes).
