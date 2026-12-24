# WebMCP: the tools a page publishes for agents

Measured on 2026-12-24. How to use them is in the [guide](../GUIDE.md#tools-a-page-publishes); this page is about which names exist,
what was broken, and whether a shop's own tools help an agent.

**In short.** agentsurf saw the tools of 0 of 9 shops that publish them, and now sees all 9. With one line that names the tools, an agent solved 37 of 40 shopping
runs against 30 without it, and no task went worse; tokens were about the same. That is not proof: four tasks decide it. The agent called a tool in only 11 of the
40. The line stays on.

## The names in use

| Name | Where it is | How tools are read |
|---|---|---|
| `navigator.modelContext` | the first name. Neither Chromium build below has it, with or without flags | it has no list, so agentsurf's shim keeps what the page registers |
| `document.modelContext` | Chromium 159 and Chrome for Testing 161: absent on an ordinary page, present behind a flag and on pages with a valid origin-trial token, which is what the shops send | `getTools()`, `executeTool(tool, args)` |
| `window.toolManager` + `ToolSource` | the [draft of 2026-12-24](https://webmachinelearning.github.io/webmcp/). Chrome for Testing 161 has `toolManager` with experimental features on, but no `ToolSource`; there `document.modelContext` still lists the tools. Chrome 162 canary has both behind a flag | `new ToolSource(window).tools`, `tool.execute(args)` |

The draft also moved a tool's description and schemas into `naturalLanguageProperties` and replaced the yes/no hints with
`effectHint: unknown | none | modifies | consequential`.

One adapter knows all of this: [`src/engines/chrome/webmcp.ts`](../../src/engines/chrome/webmcp.ts). When a name changes, that is the only file to change.

**To look again:** `AGENTSURF_LIVE_TESTS=1 node --test test/webmcp.live.test.ts` opens three shops and calls one search. It fails when a shop
or the browser changed, and prints which names the page has. It is not part of the normal test run. Last run 2026-12-24: 3 of 3 passed.

## Can agentsurf see them? Twelve live shops

`node bench/webmcp/shops.ts <hosts>`, the same script on the code before (c241ea9) and after. "The page" is the page's own `getTools()`.

| Shop | The page | Before | After |
|---|---|---|---|
| wyze.com, allbirds.com, tentree.com, beardbrand.com, deathwishcoffee.com, taylorstitch.com, brooklinen.com, ridge.com, rothys.com | 12 tools each | none | 12 each, said by a normal `open()` |
| chubbiesshorts.com, gymshark.com | none | none | none |
| bombas.com | refused our request | none | none |

All nine publish the same 12 tools with the same names, so this is nine shops but one implementation (the set Shopify gives its shops). It says little
about sites that write their own.

## Do they help? Twenty shopping tasks, on two machines

**Setup.** `node bench/webmcp/run.ts`, then `report.ts`. Find a product in one variant, say its price, put one in the cart, stop. Claude Haiku through `claude -p`,
isolated as in `bench/baselines/run-agent.ts`. Six shops. The arms "on" and "off" differ only in the line on open (`AGENTSURF_PAGE_TOOLS=0` removes it);
they ran one directly after the other, taking turns to go first. Success is read from the shop: the cart holds that variant, once, and nothing else, and the
price in the answer is the cart's. Nothing was bought, no checkout was opened and no personal data typed.

**Two sets.** Each has all 20 tasks once with the line and once without.

| | Set A (caladan) | Set B (giedi-prime) |
|---|---|---|
| Tasks, prompts of "on" and "off", scoring, order of the arms | the same | the same |
| Model, Claude Code | claude-haiku-5-5, 2.1.358 | the same |
| Server "connected" in the first message | 50 of 50 runs | 40 of 40 runs |
| Refused for asking too often | 0 | 0 |
| **Different:** agentsurf build | cf41657 (by the time of its first run; the rows do not record it) | b308e02: also about forty commits of other work, among them a small change to the tool description, and the fixes to `call()` |
| **Different:** time, 24 December | 14:32 to 15:03 | 16:08 to 16:32 |

Within a set both arms had the same build, so the pairs are fair. Together they are two repeats of 20 tasks, not 40 tasks: the intervals and p-values below count
each task once.

| On against off | Set A | Set B | Together |
|---|---|---|---|
| Succeeded | 18 / 14 of 20 | 19 / 16 of 20 | **37 / 30 of 40** |
| Solved by one arm only | 4 / 0 | 3 / 0 | 7 / 0, on 4 tasks: p = 0.13 |
| Tool calls, mean | 8.0 / 8.9 | 7.1 / 8.2 | 7.5 / 8.5; difference −1.0 (−2.7 to 0.8) |
| Input tokens, mean | 101,369 / 109,337 | 79,818 / 101,174 | 90,594 / 105,256; difference −14,662 (−50,082 to 16,373) |
| Input tokens, median | 64,910 / 77,314 | 69,626 / 80,914 | 67,082 / 78,170 |
| of these not from the cache, mean | 13,883 / 14,083 | 11,955 / 14,287 | 12,919 / 14,185; difference −1,266 (−3,241 to 769) |
| Output tokens, mean | 1,519 / 1,556 | 1,212 / 1,522 | 1,366 / 1,539; difference −173 (−562 to 146) |

**What this shows.** With the line no task went worse in either set, and over both together nothing cost more on average. Every interval for the two sets together includes zero, so
neither a saving nor a better success rate is proven. In set B alone the token intervals leave zero out; set A does not repeat that.

**The line is mostly ignored.** The agent called a tool in 11 of the 40 "on" runs. In the other 29, tools cannot explain any difference, and yet "on" was ahead there
too (26 against 23 solved): that is how much luck these numbers hold. In the 11, all succeeded against 7 without the line, for about the same tokens (157,910 against 150,780).

**The four tasks that decide it:**
- *Two on Death Wish Coffee, in both sets.* The product page puts a subscription first, and one-time purchase is easy to miss. The four "off" runs ended with an empty cart
  or a subscription in it. Two "on" runs used `create_cart`, which adds a normal purchase; the other two switched the cart to "One-time only" by hand, without tools.
- *A Wyze camera, in both sets.* Both "off" runs took a similarly named model. One "on" run got it right with tools, one without.
- *A Beardbrand T-shirt, in set A.* The shop's search does not return it. The "on" run used the shop's tools and in the end tried the product's address itself. In set B both failed.

So four of the seven wins used tools and three did not.

### When the agent is told to use them

Set A has a third arm on the first ten tasks: the prompt also says "This shop publishes tools for agents: use tools() and call() instead of clicking".

| Ten tasks, set A | Told | Line on | Line off |
|---|---|---|---|
| Succeeded | 9 | 9 | 6 |
| Tool calls, mean | 6.8 | 9.5 | 8.2 |
| Input tokens, mean | 57,618 | 139,115 | 96,003 |
| Not from the cache, mean | 8,189 | 17,079 | 14,033 |
| Output tokens, mean | 918 | 1,820 | 1,484 |

Told against off, 9 of 10 tasks took fewer input tokens (p = 0.02). This is the best sign that the tools themselves are worth something: the weak spot is that agents do not reach for them.
It is one run of ten tasks, made after the others and not in turn with them, and a user would not write that sentence.

**Which build is measured.** Both sets are from before safe writes were merged. Afterwards only `create_cart` was tried again: on two shops, twice each, old build
against new, with the same answers. In one more try the shop reloaded its page during the call, so the answer was lost although the cart was right; agentsurf now says so.

## What it costs

| Text | Tokens (agentsurf's estimate) | When |
|---|---|---|
| the line, page read without a browser | 21 | once per site and session |
| the line with names | 40 | once per site and session |
| `tools()` on these shops | 575 | when asked; 1,100 at most |
| an answer | 1,500 at most | per call |

A page without tools gets no text. In the browser it gets one small script at load and one question per read, asked while the page is being read. A page that
shows signs of registering tools gets up to 0.8 s more. Time was not measured: the machine was busy.

## The default: on

The rule was to switch the line off if it cost more tokens than it saved. It did not: over both sets every average was lower with it, though none
provably, no task was lost, and the text is 21 to 61 tokens per site. `AGENTSURF_PAGE_TOOLS=0` turns the line off.

**Worth trying next:** wording that gets the tools used. A page read without a browser says only that there are some, without names, and that is what most
runs saw first.

## Trust

Names, descriptions, schemas, answers and error messages are the site's text: cleaned, cut to length, labelled, and left out when they read like orders to an agent.
A call is judged by the guard like a button press. A tool that calls itself harmless gains nothing; one that calls itself consequential waits for approval.

- **A harmless name does not hide an order.** What a tool sends is judged once more as it leaves the browser ([safe writes](SAFE-WRITES.md)), and held when it
  looks like an order. Approving a call by its name covers what it sends, so nobody is asked twice.
- **What this cannot see:** a request whose address and fields look as harmless as the tool's name.
- **A false alarm on every one of these shops:** the description of `show_variant` is withheld, as something that reads like instructions to an agent. Its name and
  parameters are shown and it can be called. The check is shared with the rest of agentsurf and was not loosened for this.

## Not tested

- Sites with tools they wrote themselves, or on another platform.
- Models other than Haiku. A stronger one may use the tools more, or need them less.
- The draft's `ToolSource` in the normal test run: the test browser does not have it, so a test page imitates it. The same test passed once
  against the real one in Chrome 162 canary, on another machine; that was not repeated.
- Tools inside frames (agentsurf does not read them), and tools behind a sign-in.
- A real purchase, or `proceed_to_checkout`: the approval is tested on local pages only.
