# What agentsurf can do

The full reference is in [GUIDE.md](GUIDE.md). For the short version, see the [README](../README.md).

## Why agents do well with it

- **Pages read like a page.** Compact text with numbered controls (`[Sign in]12`, `{Email}13`); a second look shows only what
  changed. A box score whose names and figures sit in two tables comes back as one row per player.
- **It waits for the content.** A page that says "Loading…", fades in, or draws after a picture loads is read when it is there.
- **It says when something did nothing.** A dead button, a form the browser refused to send, a sort menu that changed nothing, a
  bot check in place of the page: the agent is told, so it doesn't build on it.
- **Web search works without a key.** Engines sometimes answer robots with results about something else; those are detected and
  the search is made in the browser instead.
- **The cheapest engine that works.** Plain HTTP first, then a script engine without pixels, then real Chrome, chosen per page.

## What it does

- **Find instead of read.** `find('words')` returns the matching lines with their row, group and header, not the whole page.
- **Pick the engine.** It switches by itself; `engine('chrome')` pins one.
  The light step can optionally be Lightpanda, a separate small browser you install with
  `agentsurf lightpanda install` (off by default; [details](GUIDE.md#lightpanda-engine-optional)).
- **Act.** Click, fill, select, upload, drag, press keys, answer dialogs, download files, run
  JavaScript, read the console and network log, emulate a phone, take screenshots and PDFs. Keep
  several tabs open, mock or block requests, set headers and HTTP auth.
- **Use your own browser.** With the agentsurf extension loaded in Chrome, an agent that says
  `engine('mine')` works in your real, signed-in browser: in its own tab group, on tabs you share,
  with a "Stop the agent" button. Nothing is copied out of the browser.
- **Sign in once.** `profile('instructor')` loads a saved sign-in (a Playwright `storageState` file),
  so the agent skips login flows. `profile('x', save=1)` saves the current one. `login('github')`
  signs in from a stored credential (also from a password manager) that is typed only on its own
  site and that the model never sees.
- **Fewer round trips.** A `find()` that misses answers from the site's own search or scrolls the
  feed; numbers from an earlier page still work; long JSON comes with counts over every row. Each
  of these removes a call the agent would otherwise make.
- **Page tools.** When a page publishes its own tools for agents (WebMCP), agentsurf says so and
  `call('search_flights', from='YYZ', to='LIS')` runs one instead of clicking through a form.
- **Break your app on purpose.** `emulate(throttle='slow3g', cpu=4)` slows the network and CPU (presets, or your own speeds and
  latency); `route('*/api/*', status=503, times=2)` fails the first two requests, `nth=`, `rate=` and `delay=` do the rest.
  `agentsurf test --matrix 'fast; slow3g cpu=4; offline'` runs every test under each condition.
- **Performance budgets.** `perf()` prints TTFB, FCP, LCP, CLS, blocking time and page weight with the element or script to
  blame; `expect(lcp=2500, cls=0.1, kb=500)` fails a test that goes over.
- **Tests without the live site.** `route(har='trace.har', update=1)` records, `route(har='trace.har')` replays, and
  `agentsurf test --har` does it for a suite.
- **Screenshots.** `shot('home.png')` saves the page as it looks, pictures included, and prints the path; `full=1`, `widths='390,1280'`
  or an element's number choose what is in it. A note counts pictures that could not be loaded.
- **Check a page in one step.** `look('localhost:3000', widths='390,1280')` gives a picture per width, what overflows, is covered or
  cut off, console errors and failed requests, in about 20 lines.
- **Pictures and files.** `images()` lists a page's pictures at the largest size it names; `download(images=1, to='pics')` saves them.
- **The page's own data.** `data()` lists the JSON the page loaded, and `data('products', find='usb hub')` reads it as rows.
- **Collect data.** `records('price', pages=3)` and `collect(...)` return structured rows across
  pages, with coverage receipts so a partial answer is never passed off as complete.
- **Record a demo.** [Capture](CAPTURE.md) a trusted local page with timed keys and clicks.
  Render MP4 with optional narration, preview one frame or review a contact sheet offline.
- **Test your app.** `agentsurf test` runs `*.aw` test files with no model in the loop. Assertions
  wait for late content, failures are reported in a few lines, setup and teardown commands seed
  data, and every result says which engine checked it. Built-in checks for layout overflow,
  accessibility, console and request errors, and screenshots at several widths.
  Test files can run a step after every open (`# after-open: expect(axe=0)`), expand one test over
  values (`# each: path in /home, /help`) and seed in-process (`# setup: import file#export`);
  `audit='target24'` adds the strict 24 px target-size rule. A failure carries a few evidence lines
  (what the page showed, console and request errors). For CI: `--retries`, `--repeat` and
  `--fail-on-flaky` find flaky tests, `--reporter junit|github` writes JUnit XML or annotations
  (flaky tests included), `--shard i/n`, `--last-failed` and `--order longest` split and order the
  run, `--server CMD --wait-url URL` starts your app for it, and `--check` lints the files without
  starting a browser. `AGENTSURF_TEST_TRACE=1` prints where each step's time went, by phase.
- **Repeat and schedule.** Save a program under a name and run it with parameters; schedule it from
  the command line and let the agent read what the last runs found. Map a whole site and collect
  from every page with a coverage receipt.
- **Report bugs in one step.** `bug('expected | what happened')` saves the program and engine,
  never the page, for whoever maintains agentsurf on the machine.
- **Any browser.** Chrome by default; `engine('firefox')` or `engine('safari')` (WebKit) when you need it.
- **Says what it sent.** `sent: POST /order → 500: it may have gone through`: one line after a step that made a site do
  something. The same request is not sent again blindly after an unclear answer, and `rehearse=1` shows what would go out
  without sending it.
- **Guarded.** Secrets the model never sees, SSRF protection, cross-site data-flow checks,
  confirmation before purchases and transfers (the request itself is checked, not only the button), and prompt-injection lines flagged with ⚠.
- **Scales.** A session is a small JSON record, not a browser process. Serve many agents over MCP
  or HTTP with a shared store (`agentsurf serve`).
