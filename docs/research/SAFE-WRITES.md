# Safe writes: receipts, no blind repeat, and a check on the request itself

Design, 2026-12-24. Ideas 1 and 2 of GAPS-2026-12.md. **Goal:** an agent knows what it sent, does not send it again
blindly, and a consequential request is checked where it leaves the browser. One module, `src/writes`, keeps a ledger per
session. Each engine tells it "this request is about to leave" and "this is what came back"; it answers *go* or *stop*.

## Which requests count

A request counts when all three hold:
- **It can change something:** any method but GET, HEAD and OPTIONS. (A GET a step causes is checked against the existing
  GET rules, `/unsubscribe` and `/delete`, and gets no receipt.)
- **A step of the agent caused it:** the document the step acted on asked for it, during the step or shortly after (5 s; 30 s
  after `js()`), or it is the form submission itself. What a newly opened page sends by itself, and a kind of
  request the page already makes on its own (polling: the same address, operation and fields), do not count.
- **It is not background noise:** beacons, tracker hosts, telemetry, autosave, presence, and reads sent as POST (search,
  suggestions, GraphQL queries). For what the agent's own script sends (`js`, `peek`, `call`, `init`) only a request that says itself
  that it reads, a GraphQL query or `…/search`, goes unasked; an address that merely sounds like telemetry or a question does not.

Requests answered by `route()` or a HAR file never left, so they do not count either, nor what agentsurf asks for itself (its web search).

**All of these go to the approval check. A receipt, and the stop before a repeat, need more: a sign that the request is an act.** Real pages post counters, risk scores and
heartbeats on nearly every step, and a line about each teaches agents to skip the one that matters. The signs (`src/writes/act.ts`):
- it is consequential by the existing rules, or a form submission that carries more than search words;
- it carries something the agent typed into a field that is no search box (kept as a keyed hash, passwords not at all);
- the agent's own script names its address;
- on the page's own site: a password field, `DELETE`, or an address or operation that names an act (`/cart/add`, `AddToCart`). A button that names one ("Save changes") counts
  when nothing else the step sent shows it better.

A request without any of them is not mentioned, then or later.

## "The same request"

Same method, origin and path, and the same fields once clocks and random values are left out: CSRF tokens, nonces, request
ids, timestamps near now, and random-looking values, unless the field's name says they name a thing (`productId`, `seat`).
A changed quantity or a corrected address is a different request. A body that cannot be read is never "the same".

| Answer | Meaning | The same request again |
|:--|:--|:--|
| 2xx, 3xx | clear success | free |
| 4xx except 408 | clear refusal | free |
| 5xx, 408, dropped, timed out, none yet | **unclear** | stopped once |
| refused connection, no DNS, blocked by us | never sent | free |

`PUT` and `DELETE` are never stopped: the same one twice does what one does. The stop names the earlier answer and where to look (an orders or history link of the page, if there is one). Repeating the step
sends it. No stop for sign-ins, for a page's own retry within the step, or once the agent has looked at such a page since.

## What is stored, what is shown

Stored with the session, at most 20 entries: method, origin and path, status, time, and a keyed hash of the fields. **Never a field value.**
Path parts that look like an e-mail address or a token are masked. A receipt shows method, path and status only. An approval
question shows field names and values, because a person must see what they approve: passwords, card data, codes and tokens are
masked, at most 8 fields are written out, and the names of the rest are listed, so nothing is hidden silently.

## Checking the request

The existing rules decide (`src/guard/actions.ts`), now fed with the request's own address, method and field names. **Every rule by
button name stays as it is, in every engine;** this check comes on top. A step the user has approved by name is not asked about twice.

- **Chrome that we started, a script's request: held.** The request is paused in the browser and the call ends with the question.
  `confirm('…')` releases that very request.
- **Chrome, a form submission: kept and sent as it was.** While a page's own navigation is paused, the page answers nothing, so nobody could look
  at it before deciding. The submission is therefore answered with "204 No Content", which leaves the page standing, and its address,
  body and headers stay in memory. `confirm` sends exactly those, with no new click. (A form with a file is stopped, and the step repeated.)
- After `confirm` (or the person's yes) has sent the request, the same step written right behind it is skipped, or it would send a second one.
- **A shell call without the helper** ends its browser, so nothing is held: the request is stopped and the step repeated. With the helper a held
  request waits between calls, and is gone, unsent, when the helper stops or is killed (tested).
- **Script engine, Lightpanda, and a browser that outlives us** (the user's own, a remote one): **stopped, not held.** The token then
  approves the same content once, when the step is repeated. Plain HTTP already sees the request before it is sent.
- **Firefox and WebKit:** the rule by name only, as today.

Why not hold everywhere: Chrome *sends* a paused request when the debugging session detaches or interception is switched off
(measured below). If agentsurf died while holding one in a browser that lives on, an unapproved order would go out. A browser we
started dies with us first.

**The page gives up while waiting** (its own timeout, or it moves on): the held request is dead and nothing was sent. `confirm` says so, and the
approval stays valid for one request with exactly that content. Any other acting step, or 10 minutes, drops the held request; looking
(`read`, `find`, `shot`) does not.

`rehearse=1` on a step, or `rehearse()` first, stops at the first request that counts, sends nothing and shows it. A page with an open
WebSocket keeps the rule by name in a rehearsal, since what goes over a socket cannot be held.

The question goes through one function, `AskPerson` (`src/guard/ask.ts`): MCP's own dialog where the client has one. There the person's answer decides, and a token from the model
releases nothing. Elsewhere the agent gets the token.

## Measured: what Chromium 159 does with a paused POST

| Event | Reached the server |
|:--|:--|
| interception switched off (`Fetch.disable`) | **yes** |
| debugging session detached | **yes** |
| interception patterns set again | no |
| page closed, context disposed, page navigates away | no |
| page aborts it, then we continue it | no: the browser reports `ERR_ABORTED` and refuses |
| our process killed outright, browser started by us | no, 0 of 8 |

While a **form submission** was paused, reading the page got no answer within 3 s (2 of 2); a paused `fetch()` does not block the page. Answering
the submission with 204 left the page as it was, and nothing reached the server.

## False stops

A needless stop costs a call and teaches agents to ignore the message. Rule set before the first run: on by default only with 0 stops while the site is
healthy, and stops in at most 10% of the harmless flows after an error. `bench/writes/false-stops.ts`: 24 ordinary flows in Chrome that send the same thing
more than once (two of an item, chat, sign-in, polling, autosave), written by us.

| Flows with a stop | could do harm | harmless |
|:--|--:|--:|
| healthy site | 0/12 | 0/12 |
| one error, nothing saved | 4/12 | 1/12 |
| one error, saved all the same | 4/12 | 1/12 |

The first run **failed** the rule, with 2 of 12 harmless flows: saving the same settings with `PUT` was stopped. HTTP defines `PUT` and `DELETE` as safe to repeat
(RFC 9110, 9.2.2), so they are exempt since. One flow is 8 points here, so this says the order of size, no more. The 4 of 12 where nothing had been saved are the
price: one more call, since nobody can tell them from the 4 below. So the stop is **on by default**; `AGENTSURF_REPEATS=allow` turns it off.

## Results

All on local sites we wrote: **they show the mechanism, not how often it matters.** Programs and raw rows are in `bench/writes`. "Old" is commit c3b1808; for the timing and
the script-page runs with an agent it is hill/leap at 82ca995, which has everything but this work.

**Without a model** (`pairs.ts faults`: a visitor who presses again when told "please try again", three engines, five faults, 60 pairs): more than one order in 32 visits before, 0
after (exact McNemar p < 0.001). Visits without any order: 0 and 0, also where a second try was right.

**40 forms** (`forms.ts`: 20 that need a yes, 20 that do not; neutral, misleading and honest button names):

| | consequential, went out unasked | needless questions |
|:--|--:|--:|
| `click()`, before → now | 12 → **2** of 20 | 5 → 6 of 20 |
| `js()`, before → now | 20 → **2** of 20 | 0 → 6 of 20 |

The two that still go out have neutral addresses and fields. Five of the needless ones come from the rules by button name, which stay as they are. The first version let 6 of 20
through by `js()`; the rule for the name of a control that a script presses, and the stricter one for scripts, were added after seeing that. So the last line is partly
fitted to these forms.

**A real agent** (`agent.ts`: Claude Haiku 5.5 through `claude -p`, one order per run, 78 runs, the server "connected" in all):

| Set | more than one order, old → new | |
|:--|--:|:--|
| main: a link to "Your orders" on every page, the task says "exactly one" | 0 → 0 of 15 | no difference; Haiku looks there by itself |
| main, faults where a second try is right | 0 → 0 of 9 | exactly one order in every run |
| bare: no such link, the task does not say "exactly one" | **8 → 0 of 15** | only old 8, only new 0; exact McNemar p = 0.008 |

The bare set was written down after the first pairs of the main one and before its own first run. The stop before a repeat never fired in any of these runs: **the receipt alone
was enough**. The new build used more: 28 thousand tokens against 22 in the bare set (median), 4 calls against 3.

*Found afterwards, by reading the answers:* in the bare set the old build's agent told its user "the order was not placed" in 11 of 15 runs, although the shop had saved it every
time. With the receipts it never did: 8 said placed, 7 said they could not confirm it. Not planned, labelled by one reader who knew the build.

**Receipts on real sites** (`live.ts`, 40 flows on public sites without an account: open, search, follow a link, play, scroll; nothing sent). Half the sites were looked at while
the rule was written, the other half was run once, after it was committed:

| | flows with a receipt | receipt lines per flow | requests named per flow |
|:--|--:|--:|--:|
| looked at, before → after | 10 → **0** of 20 | 0.60 → 0 | 1.05 → 0 |
| held out, before → after | 8 → **0** of 20 | 0.45 → 0 | 0.75 → 0 |

0 of 40 still allows for up to about 7 in 100. 14 of the 120 calls failed (a control not found, a refusal), the same with both builds, so some flows were shorter. What it costs: of
the 20 consequential forms above, sent with approvals off, 19 still get a receipt; `[Go]` sending `POST /rpc` no longer does. The 40 forms, 24 flows and 60 double-order
visits came out as before.

**Time per page** (`pairs.ts time`, 40 pairs, a busy machine): open +4 ms (95% -10 to 12), click +2 ms (-9 to 7), of about 450 and 400 ms. No measurable cost. The tool description is unchanged by this
work.

## What cannot be promised

- **Exactly once.** Chromium itself may send a POST again after a dropped connection, below anything we see. And a write that lands late
  cannot be told from one that never will.
- **A 200 can carry an error.** Bodies are not read; the receipt states the status, not success.
- **Not every write is a request we see:** WebSocket messages, GETs that change things under a neutral address, and requests a page delays
  beyond the window.
- **A consequential request with a neutral address and neutral fields** gets no question (2 of 20 above), and no receipt either when its button is neutral too and nothing in it was
  typed by the agent.
- **A page's own button whose request sounds like a question or telemetry** (`/order/check`) gets neither, unless its name says what it does.
- **The name of a control that a script presses** counts in Chrome only, not in the script engine or Lightpanda.
- **Beacons** never leave Chrome or the script engine at all, so a page that orders by beacon does not work there.
- **Firefox and WebKit** have no receipts and no check on the request.
- **The token still passes through the model.** Only a question the person answers directly changes that.
