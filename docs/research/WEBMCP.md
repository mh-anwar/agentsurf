# WebMCP: the tools a page publishes for agents

Measured on 2026-12-24. How to use them is in the [guide](../GUIDE.md#tools-a-page-publishes); this page is about which names exist,
what was broken, and whether a shop's own tools help an agent.

**In short.** agentsurf saw the tools of 0 of 9 shops that publish them, and now sees all 9. In 20 paired shopping tasks the line that
names the tools cost nothing measurable. It did not prove a saving either: the agent called a tool in only 5 of the 20. The line stays on.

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

## Do they help? Twenty shopping tasks, twice each

**Setup.** `node bench/webmcp/run.ts`, then `report.ts`. Find a product in one variant, say its price, put one in the cart, stop. Claude Haiku through `claude -p`,
isolated as in `bench/baselines/run-agent.ts`. Six shops. The two arms differ only in the line on open (`AGENTSURF_PAGE_TOOLS=0` removes it);
they ran one after the other, taking turns to go first. Success is read from the shop: the cart holds that variant, once, and nothing else, and the
price in the answer is the cart's. In all 40 runs the server was connected and no request was refused for asking too often. Nothing was bought and no personal data typed.

| Mean per task | Line on | Line off | Difference (95% interval) | On lower / higher |
|---|---|---|---|---|
| Succeeded | 19 of 20 | 16 of 20 | 3 only on, 0 only off; p = 0.25 | |
| Tool calls | 7.1 | 8.2 | −1.1 (−2.2 to 0.1) | 11 / 8 |
| Input tokens, all turns | 79,818 | 101,174 | −21,356 (−42,313 to −1,278) | 11 / 9 |
| of these not from the cache | 11,955 | 14,287 | −2,332 (−4,525 to −270) | 11 / 9 |
| Output tokens | 1,212 | 1,522 | −310 (−571 to −70) | 12 / 8 |

**Do not read this as "saves 21% of the tokens".** On single tasks it was close to a coin toss (11 to 9); a few long runs make the mean. And the agent
often ignored the line:

| Split afterwards by what the "on" run did | Pairs | Succeeded, on / off | Input tokens, on / off |
|---|---|---|---|
| called a tool | 5 | 5 / 3 | 140,678 / 201,384 |
| called none | 15 | 14 / 13 | 59,532 / 67,771 |

Tools cannot explain the difference in the lower row: that is luck between runs, and it shows how large luck is here. The upper row
is where tools can matter, but it is five pairs, picked after the fact, and tasks that were long anyway.

**The three tasks that only "on" solved**, read one by one:
- *Two on Death Wish Coffee: the tools.* The "off" runs found only a "Start a new subscription" button on the page and rightly did not press it. `create_cart`
  added the product as a normal purchase. This is the clearest benefit seen: a way that the page did not show.
- *One on Wyze: luck.* The "off" run put a similarly named camera in the cart. The "on" run did not use a tool either.

The one task both failed (a Beardbrand T-shirt) is a product the shop's own search does not return.

**Which build.** The tasks ran on commit b308e02, before safe writes were merged. Afterwards only `create_cart` was tried again: on two shops, twice each, old build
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

The rule was to switch the line off if it cost more tokens than it saved. It did not: no measure was worse with it, no task was lost, and the text is 21 to 61 tokens
per site. A saving is likely where tools get used but is not shown by 20 pairs. `AGENTSURF_PAGE_TOOLS=0` turns the line off.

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
