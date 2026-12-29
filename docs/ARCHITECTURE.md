# agentsurf architecture

See [From discovery to a verified result](ADOPTION.md) for the end-to-end review, measurements and proposed changes.

agentsurf is a web runtime built for LLM agents rather than people. An agent sends a short
*program* ("open this, fill that, submit, find the price") and gets back a bounded, compact text
view of the result. There are no pixels anywhere in the default path.

This document is the contract every module builds against. The type definitions it refers to are
in [`src/types.ts`](../src/types.ts) and [`src/tree.ts`](../src/tree.ts).

## Native sessions and driver boundaries

The package root exports `createSurf` and `steps`. Importing the builder loads only its
serializer and validation helpers. Creating a pool loads the runtime. Static HTTP reads
can finish before a browser driver is initialized. The [build check](../scripts/check-entrypoints.mjs)
follows static imports across shared chunks and rejects an eager runtime in the builder or
eager browser engines in the CLI or native entry. The package smoke test checks the installed
dependency tree in a fresh project.

A pool owns one in-memory runtime. A session has an ordered queue and a private record.
A fork copies only the saved cookies and origin-keyed local storage at its position in that
queue. It gets a new ID and independent approval state. A server can still invalidate a
cookie used by two forks. Closing a session drains earlier commands, releases browser pages
and deletes the record. Closing the pool drains all sessions and closes its engines.

| Work | First implementation | When more is loaded |
| --- | --- | --- |
| Build a typed program | Immutable step builder | Execution submits one bounded DSL program |
| Static document or form | HTTP and HTML compiler | Automatic sessions can escalate for scripts or interaction |
| [Simple text updates](GUIDE.md#built-in-text-updates) | Bounded selector and expression parser over the HTTP document | Unsupported documents follow normal engine selection |
| Lightweight scripts | Ghost, our own page engine | Layout and pixels require Chrome |
| Browser interaction | AgentSurf's CDP transport and page driver | An isolated context starts when a page is needed |
| Existing Playwright handles, Firefox or WebKit | Optional Playwright adapter | Requires separate driver and browser installation |

A named native engine disables other script engines. In particular, `engine: 'wire'`
disallows a Chrome launch even if the program asks for it. A missing requested driver
fails during pool creation. Browser launches in the native API require the sandbox.
Explicitly configured Chrome viewports select Chrome from the first page.

Repeated short interactive sessions can leave one blank, isolated context ready for the next
session for up to five seconds on an idle local Chrome. No site request is issued to prepare it.
This costs one renderer briefly. A single visit, an HTTP-only workflow, a shared browser or a
remote debugging endpoint does not trigger this optimization.

The [text reader](../src/engines/text/document.ts) verifies a whole document
and its target elements before requesting data. The HTTP engine owns the
connection pool, request limits, session jar and deadline. The reader produces
only text nodes. Once it consumes the document's sole script, the resulting
snapshot has no pending scripts, so a later search miss cannot trigger replay.
The browser ladder remains available for scripts outside that grammar.
See [engine comparisons](../bench/text/README.md) and the
[language experiment](../bench/migration/README.md).

See the [typed API](GUIDE.md#native-typescript-sessions), [step builder](STEPS.md),
[scripted account benchmarks](../bench/native/README.md) and [verification scope](VERIFICATION.md).

## Why it exists

Design motivations, informed by historical measurements (sources in the README):

These are motivations, not a current feature comparison. Competing tools now include browser-free
reads, alternate engines, diffs and batch commands. See the [current competitive research](research/DIFFERENTIATION.md)
and [benchmark evidence](../bench/RESULTS.md) before making performance or feature-gap claims.

1. **Round trips dominate cost.** Every tool call makes the model re-read its context. Tools that
   are cheap per call but need 40–50 calls lose to tools that need 15.
2. **Unbounded output.** Accessibility snapshots of 45k–284k tokens from a single call.
3. **A process per agent.** ~400 MB of Chromium per page, idle most of the session while the model
   thinks. Cloud browsers cap plans at 25–250 concurrent sessions.
4. **Most pages do not need a browser**, and most that need JavaScript do not need pixels.
5. **Nothing is learned.** Every agent rediscovers every site.
6. **Unsafe by default.** Hidden text reaches the model; secrets are pasted into context; nothing
   stops data read on one origin from being sent to another.

## The seven layers

| Layer | What it does | Where |
|---|---|---|
| Engines | Load a page cheapest first: `wire` (HTTP, no JS), then one *light slot* (`ghost`: our own JS + DOM engine, no pixels, virtual time; or the optional `lightpanda`, same idea in a separate binary), then a real browser (`chrome` over raw CDP, or firefox/webkit) | `src/net`, `src/engines` |
| Compiler | Any document → a `Page`: a flat list of `Block`s with inline actionables (`Act`) | `src/parse.ts`, `src/compile.ts`, `src/readers` |
| Renderer | `Page` → bounded text. Stable numeric refs, "never show the same line twice", `find` | `src/render.ts` |
| Programs | The mini-language: several steps per call, fan-out, extraction, expectations | `src/dsl.ts`, `src/runtime.ts`, `src/extract` |
| Atlas | What the fleet has learned about each site (cheapest working tier, search templates, …) | `src/atlas` |
| Guard | URL policy and SSRF, secret handles, cross-origin data-flow checks, signed agent identity | `src/guard` |
| Fabric | Sessions as data in a `Store`, shared page cache and servers; watchers and inspector are planned | `src/store`, `src/server`, `src/watch` |

## One intermediate representation

Every engine produces the same thing: an `LNode` tree plus `DocMeta` (see `src/tree.ts`).

- `wire` parses HTML text with `parseHtml` (`src/parse.ts`).
- `ghost`, `lightpanda` and `chrome` run `extractPage` (`src/inpage/extract.ts`) inside the live document. It
  adds computed visibility (`h`, `sr`), live values (`v`, `k`), "looks clickable" (`p`) and a
  live node id (`n`) that stays the same for as long as the element exists.

`compile(doc, url, tier)` turns that into a `Page`. Nothing after the compiler knows which engine
produced the page.

## Engines

All engines implement `Engine` (`src/types.ts`).

- `open(ctx, req)` navigates and returns `Loaded`: either `doc` (HTML) or `body` (anything else).
- Stateful engines also implement `act`, `snapshot` and `live`. An `Action` names its target by
  live node id `n`. If that node is gone the engine throws `AwError('stale')`; the runtime
  re-snapshots, re-resolves the target by fingerprint and retries once.
- Engines never decide policy. They call `ctx.guard.checkUrl()` for the navigation URL and for
  every redirect hop, and throw `AwError('policy', reason)` when refused.
- **The cookie jar is the source of truth.** Engines read `ctx.jar` before a request and write
  it back after. Stateful engines also keep `ctx.storage` (per-origin localStorage) current. This
  is what lets a session move between tiers and survive eviction: only the JS heap is ever lost.
- Engines report *what happened*, not *what to do*: if a page plainly did not work at this tier
  they set `Loaded.escalate` to a reason and the runtime decides.

### Ghost isolation

Ghost runs each live page in a separate Node process, with a V8 realm and a built-in DOM that constructs page-facing objects in that realm.
The parent brokers network access, owns the cookie jar, and validates messages before applying them to session state.
Node's permission model restricts filesystem access and process creation, and Node 25 and later also deny network access by default under that model. [Node CLI documentation](https://nodejs.org/api/cli.html#--allow-net)
V8 heap limits and parent deadlines contain many page failures, while native memory and Node's IPC decoding sit outside those limits.
The VM and Node permissions are layers of defense with no operating-system sandbox guarantee, and the optional jsdom comparison path has a different realm boundary.

### Tier selection (runtime)

The ladder is `wire` → light slot → browser. The light slot holds one engine at a time, `ghost` or
`lightpanda`, never both: a page that needs a browser never pays two light engines' try time.
`AGENTSURF_LIGHT` / `options.light` picks it (`ghost`, `lightpanda`, `auto`); the baseline is `ghost`
(`DEFAULT_LIGHT` in `src/runtime.ts`). If `lightpanda` is chosen but its binary is not installed,
`ghost` fills the slot. The slot is decided per session by `RunCtx.lightSlot()`.

`open` picks the cheapest tier the Atlas believes works for the origin (default `wire`). After
loading, if the page is a shell (`Page.shell`) or the engine set `escalate`, the runtime retries
one tier up **only if the request was a GET**. A step that needs scripting (an `Act` with
`js: true`) from the wire tier re-opens the current page one tier up, again only if that page was
reached by GET. A POST result is never replayed; the runtime fails loudly instead.

**Agent reads.** A program of text reads uses `ghost` when scripts are needed. `RunCtx.lightRead()` checks the
program, session identity, engine selection and network configuration. An eligible read also skips speculative
browser startup. Lightpanda is only used when it is asked for.

Other interactive calls generally go from HTTP straight to a full browser. Ghost keeps its place without a browser,
when the browser's contexts are two thirds taken (`Engine.crowded`), in the user's own browser and in test runs.
Setting `AGENTSURF_LIGHT` explicitly selects the light engine for eligible sessions.

**One request for the page.** `wire` hands the HTML it fetched to the next engine (`NavRequest.have`), which
answers its first document request with it. Not a bot wall, a challenge, a status other than 200, a page of a session with
routes, headers or emulation, nor in a test run or a program that measures (`perf()`, budgets). A replayed
page that comes out blank or as a wall is asked for once more by the browser itself. For a page that will go up,
`wire` does not wait for stylesheets or frames (`NavRequest.hollow`).

**Head start.** When the atlas, or the short list of measured public sites in `src/atlas/prior.ts`, says a page
probably needs the browser, it is started while `wire` is still asking. A blank page nobody took within a minute is
closed again, and the browser with it. Nothing else starts a browser ahead of need.

**Planning a browser read.** For a web URL in automatic mode, the [planner](../src/navigation.ts)
scans from the open through known same-page steps. An upcoming screenshot, layout check,
live locator, coordinate action, performance measurement or diagnostic assertion can start the
navigation directly in Chromium. Engine pins, explicit light-engine choices, other configured
browsers and attached profiles keep their normal routing. An unknown instruction, another
navigation, a tab switch or a profile change ends the scan. The runtime counts the reason
(for example, `planned_pixels`) and leaves these loads out of the site's engine history.
Every step still checks its own capabilities. A separate call can still require reopening a page.

**Capabilities.** Each engine declares `EngineCaps` (`src/types.ts`): `pixels`, `layout`, `coords`,
`upload`, `download`, `emulate`, `intercept`, `pdf`. A missing cap is `false`; a browser without
caps has all of them. A step that needs one (a screenshot needs `pixels`, a click at x,y needs
`coords`, `pdf()` needs `pdf`, `js()` that reads layout or computed style needs `layout`) is
checked **before dispatch** by `needCap` in `src/runtime.ts`. If the live page's engine lacks the
cap, the page is re-opened in the first tier that has it, as for `needChrome`: GET pages only,
what was typed is put back. Wire pages go to the light slot's engine first when it has the cap.
The engine also refuses the call itself with `AwError('unsupported')` (hint: `engine('chrome')`).
That is the backstop for what the runtime did not route, and for pinned sessions.

**Identity rule.** A session that holds a sign-in (`profile()`, `login()`, a typed secret, the
user's own browser) or emulates a device or user agent never moves into `lightpanda`
automatically (`RunCtx.keepsIdentity()`). Lightpanda's user agent is fixed to `Lightpanda/1.0`
(it drops any override that contains "Mozilla"), and a session cookie issued to one browser
identity may be dropped when another presents it. These sessions use `ghost` or the browser.
`engine('lightpanda')` still pins it on purpose.

**Misfits.** Each light engine keeps its own per-process list of origins it did badly on (slow past
its try time, out of memory, a bot wall, a script challenge). Escalation skips that engine on those
origins and goes to the browser. An origin that is a misfit for `ghost` is not one for
`lightpanda`: `ghost` is judged on page weight (`ghostUnfit`: script count and bytes), `lightpanda`
only on a script challenge (HTTP 202 with scripts) up front. `AGENTSURF_GHOST_TRY_MS` / `AGENTSURF_LIGHTPANDA_TRY_MS` set how long each
gets.

The top rung is a *real browser*: `chrome` (raw CDP, the default), or `firefox` / `webkit` (driven
through Playwright, `src/engines/playwright`, when `playwright-core` and its browser builds are
installed). `AGENTSURF_BROWSER` / `options.browser` picks which one escalation uses; `engine(...)`
pins any of them per session. The three share the chrome engine's in-page helpers and extractor,
so their output is identical. If a real browser is shown a bot wall (`browserWall`: Google's
`/sorry`, challenge interstitials) on an automatic GET, the runtime retries once in the next
installed browser. Playwright does not route redirect hops, so the firefox/webkit engines check a
hop as the browser follows it and retire the page if the guard refuses it (chrome refuses the hop
before it is sent).

### The ghost engine and its DOM

Each live page is a child process under Node's permission model (`child.ts`), with a heap limit, a CPU budget per task
and no network of its own: every request goes to the parent (`engine.ts`), which applies the guard, cookies and CORS.
Inside it the page gets a V8 context of its own, and `own.ts` evaluates our DOM **in that context**: `dom/events`,
`nodes`, `select`, `parse`, `css`, `html`, `forms`, `window`, `xpath`, `page`, then `surface.ts` (fetch, observers, timers).

- The page's global is a plain V8 global (`vm.constants.DONT_CONTEXTIFY`), not an object behind interceptors. In a loop
  over a global variable that is about 250 times faster.
- DOM objects are the page's own objects. There are no wrappers to cross on each call, and nothing of the page process's
  realm for a page to hold: only primitives and copied bytes pass through `host` (`test/ghost.isolation.test.ts`).
- A waiting process has the next page's context built already, so a page does not wait for it.
- State on nodes sits under symbols, live collections are computed when read and kept until the tree changes (`K.ver`),
  selectors are compiled once, and the cascade is indexed by id, class and tag.
- There is no layout. The extractor judges off-screen and clipped text from the computed style (`cascade` in
  `src/inpage/extract.ts`), container size queries are asked of the window, and observers report everything visible.

`AGENTSURF_GHOST_DOM=jsdom` runs the same engine on jsdom, from a source checkout only, to compare the two
([bench/apps](../bench/apps/README.md)). How the parts of the DOM fit
together is in [its contract](../src/engines/ghost/dom/CONTRACT.md).

### The lightpanda engine

[Lightpanda](https://github.com/lightpanda-io/browser) is a separate program (Zig + V8: JavaScript
and a DOM, no layout, no pixels; AGPL-3.0). agentsurf never bundles it and runs only its release
binary as its own process. `src/engines/lightpanda` finds or installs the binary (`binary.ts`,
pinned release and sha256) and runs it (`process.ts`); `engine.ts` is the chrome engine with a
capability profile (`LIGHTPANDA_CAPS`: no `pixels`, `layout`, `coords`, `download`, `emulate`,
`pdf`; `upload` and `intercept` yes), registered as tier `lightpanda`. Measurements are in
[research/LIGHTPANDA.md](research/LIGHTPANDA.md).

- **Process model.** One shared `lightpanda serve` per variant, on a unix socket in a `0700`
  directory (TCP only where unix sockets do not exist, because a TCP port lets any local user read
  cookies). One CDP connection per session page: a Lightpanda connection holds one browser
  context, and cookies are isolated between connections. The server stops after its last page
  closes plus an idle time (default 60 s); if it dies, every connection closes and the next call starts it again.
- **Variants.** The *open* server is for sessions whose guard allows private addresses. The
  *strict* server runs with `--block-private-networks`, for every other session. Cloud metadata
  ranges (`169.254.0.0/16`, `100.100.100.200`, `192.0.0.192`, `168.63.129.16`, two AWS IPv6
  addresses) are always blocked in both, with `--block-cidrs`. This is in addition to the guard,
  because Lightpanda resolves names again after Node checked them.
- **Guard.** Fetch interception works for documents, redirect hops, subresources and XHR/fetch, so
  `ctx.guard.checkUrl` applies as in chrome. WebSocket upgrades are not paused (same as chrome);
  only the process-level blocks cover them.
- **Flags every server gets.** `--load-resources stylesheet` (external CSS is off by default, and
  CSS-hidden text would read as visible), `--disable-metrics`. Never a cookie jar or shared HTTP
  cache on disk. `LIGHTPANDA_DISABLE_TELEMETRY=true` is forced on every launch, and the child sees
  a filtered environment.
- **Hidden text.** Lightpanda's `getComputedStyle` reports only inline values for opacity,
  font-size and clip, so the extractor runs with `styleRules` there: it reads those from inline
  styles and stylesheet rules itself, so text hidden that way is not shown to the model.
- **Proxy.** Only a plain http(s) proxy without credentials; otherwise the engine is unavailable
  and `ghost` fills the slot.

## Writes

`src/writes` keeps a ledger per session (`Ledger`, handed to the engines as `SessionCtx.writes`): what the agent's steps sent and what came back.

- **Engines report, the ledger decides.** Every engine that sees requests before they leave calls `leaving()` (wire and ghost through `sending()`, chrome and lightpanda
  in `PageDriver.leaves()`), then `answered()` or `failed()`. `leaving()` answers with a number, `stop` or `hold`. This is the one exception to "engines never decide policy":
  they carry the answer out, they do not make it.
- **A receipt needs a sign of an act** (`actOf()` in `src/writes/act.ts`), and so does the stop before a repeat. Approval does not: the guard sees every request.
- **The runtime opens the window.** `aroundStep()` wraps every step in `execStep`: what the acted-on document sends during it, and shortly after, is that step's.
- **Rules live in the guard.** `checkStep({ verb: 'request', … })` classifies a request by address, method, fields and what its body names (`classifyRequest`). The rules by
  button name run before it, unchanged; an approval given there covers the request.
- **Holding.** Only in a browser that ends with this process does a script's request stay paused: Chrome sends a paused request when the debugging session goes away. A form
  submission is answered with 204 and sent later as it was, because a paused navigation freezes the page.
- **Asking** goes through `AskPerson` (next but one section). For a request the guard answers with a refusal that carries `ask()`: the runtime calls it once the step has ended and
  the page is free again, the engine's timer around the held request waits meanwhile, and a *yes* sends that request. If the page gave up during the question, the *yes* holds for
  one request with exactly that content. Without a way to ask, the refusal carries the token.

Measurements and limits: [research/SAFE-WRITES.md](research/SAFE-WRITES.md).

## Sessions are data

A session is a JSON record in a `Store` (cookies, current `Page`, ref table, seen-set, history,
guard state). A worker loads it, runs the program, and saves it. Any worker can serve any call for
a session whose current page is in the `wire` tier. Sessions with a live `ghost`/`lightpanda`/`chrome` page
prefer the worker that holds it; if that worker is gone the page is re-opened from cookies and URL
and the agent is told that in-page state was reset.

Forking a session is copying its record.

`agentsurf run` is a process per call; a helper process (`src/helper`) keeps the runtime between calls that have the same
settings, so live pages survive there too ([research/STAY-OPEN.md](research/STAY-OPEN.md)).

## Protocol versions, and asking the person

`src/server/mcp.ts` serves two generations of MCP side by side, chosen per request. A request with a version in
`params._meta` (2026-07-28, `modern.ts`) stands alone; anything else belongs to a version with an `initialize` handshake.
Over HTTP the new version has no protocol sessions, so the server mints session names (`default~<96 random bits>`) that the
agent passes back.

**The interface for a question is one function**, `AskPerson` in `src/guard/ask.ts`: a `Question` in, an `Answer` out, and only
`'yes'` lets a step go on. `McpCore` supplies it per run (`AskingRunOptions.ask`) when the client can show a form; the guard calls
it from `checkStep()`. Code that judges the real request instead of the button calls `guard.checkStep()` with what is sent
(or `ask` itself), and needs no knowledge of MCP. Without an `ask`, the guard refuses with a token.

- The run waits in memory at the step it reached; nothing is replayed. `requestState` is a random key to that waiting run,
  tied to the tenant and to the call's arguments. That is why a server with several workers does not ask.
- The run's time limit stands still during a question (`RunClock`). An engine's own timer around a paused request does not:
  whoever holds a request must stop that timer itself.
- After a yes on a live page the runtime reads the page again and refuses if the step is no longer the approved one.
- "Yes" is one exact value of a required field without a default. An accepted empty form is not an approval: clients exist
  that accept forms by themselves.
- Page text reaches the question only through `pageWords()`.

## Conventions for all code

- TypeScript run directly by Node ≥ 22.15 (type stripping). **Erasable syntax only**: no `enum`,
  no parameter properties, no namespaces, no decorators. ESM. Relative imports carry the `.ts`
  extension. Use `import type` for types.
- No runtime dependencies unless your brief names one. Node built-ins are fine
  (`node:http`, `node:crypto`, `node:sqlite`, `fetch`, `WebSocket`, …).
- Errors that an agent should see are `AwError(code, message, hint?)`. Messages are short and say
  what to do next.
- Tests use `node:test` and live in `test/<module>.<topic>.test.ts`. Servers in tests listen on
  port `0`. Tests must not depend on the public internet unless named `*.live.test.ts`.
- Every module directory has an `index.ts` that exports its public surface.
- Do not edit files outside the directories you own. Do not edit `src/types.ts`, `src/tree.ts`,
  `src/blocks.ts`, `package.json` or `tsconfig.json`; ask for the change in your final report.

## Directory ownership

```
src/tree.ts types.ts blocks.ts parse.ts compile.ts render.ts tokens.ts dsl.ts session.ts runtime.ts cli.ts   core
src/inpage/        in-page extractor shared by ghost and chrome
src/net/           wire engine: HTTP client, cookie jar, shared page cache, politeness
src/engines/chrome CDP client, launcher, context pool, Chromium engine
src/engines/ghost  JS-without-pixels engine
src/engines/lightpanda  optional Lightpanda engine: binary install and discovery, serve process, caps
src/engines/playwright  Firefox and WebKit engines (optional playwright-core)
src/readers/       JSON, feeds, CSV, markdown, PDF, embedded data → blocks
src/writes/        ledger of what was sent: receipts, repeats, requests held for approval
src/guard/         policy, SSRF, secrets, data-flow, Web Bot Auth
src/store/         memory, file, sqlite, redis stores
src/server/        MCP (stdio + streamable HTTP), REST, metrics, inspector UI
src/search/        web search providers
src/sitesearch.ts findsearch.ts   a site's own search: where it is, and whether a page answers it (research/SITE-SEARCH.md)
src/atlas/         site knowledge
src/extract/       record extraction and pagination
src/watch/         subscriptions
src/helper/        the background process that keeps pages open between `agentsurf run` calls
bench/sites/       local fixture web ("the farm") with ground truth
bench/baselines/   other tools, installed and wrapped for comparison
```

### Readiness and identity on first navigation

An interactive `open(url); expect('visible text')` can use an installed Lightpanda for
a text-only read. A loaded page with idle networking, a quiet DOM and no busy indicator can
end its wait early when a bounded text sample contains the requested phrase. The phrase stays
in the runtime. The normal assertion still runs on the compiled page. A missing sample falls
back to the ordinary wait. Negative assertions, counts, tests and programs with later actions
keep the ordinary readiness rules.

Loading a profile invalidates same-page reuse. On the exact origins with imported localStorage,
automatic navigation starts in a script engine so the application can restore the account.
A cookie-only profile can still use HTTP. An explicitly pinned HTTP session gets a warning
when it cannot apply stored data. A loaded profile can be expired. Verify the account on a
protected page before acting.
