---
title: What I learned building a browser for AI agents
published: false
tags: ai, mcp, webdev, opensource
canonical_url:
---

[agentsurf]({{site}}) is a browser for AI agents, made to give the model less to read. This is what the measurements say, including the parts that do not favour it.

## Every trip costs a full read

An agent works in turns. The model asks for an action, the tool answers, and the model reads everything again to decide on the next step: the task, the tool definitions, and all the replies so far.

I recorded one small task with two tools. The question was which poetry book in a practice shop is the cheapest, what it costs and how many are in stock. With Playwright MCP the model made {{demo.playwright-mcp.calls}} calls in {{demo.playwright-mcp.turns}} turns and read {{demo.playwright-mcp.tokens}} tokens. With agentsurf it made {{demo.agentsurf.calls}} calls in {{demo.agentsurf.turns}} turns and read {{demo.agentsurf.tokens}}. Both answers were right.

You might expect one tool to flood the model with page text. That is not what happened: the replies were short on both sides. The first turn already differed, {{demo.playwright-mcp.first}} tokens against {{demo.agentsurf.first}}, because {{playwright-mcp.tools}} tool definitions take more room than one. Then every further turn read all of it again.

So agentsurf has one tool, and a call is a short program:

```
open('https://books.toscrape.com'); click('Poetry'); find('£')
```

## Page views cost tokens because they are complete

When an agent does ask to see a page, most tools print the accessibility tree: every element, its role and its reference. Over {{pages.of}} live pages the median was {{playwright-mcp.page}} tokens for Playwright MCP and {{chrome-devtools-mcp.page}} for Chrome DevTools MCP.

That is thorough, and it stays in the conversation, so it is read again on every later turn. agentsurf prints an overview, {{agentsurf.page}} tokens in the median, and lets the agent ask for more. This is a trade: if the first look leaves out what matters, the agent needs another call.

## Tool time and model time are different problems

A task takes as long as the model thinks plus as long as the tool works. Fewer turns cut the first part. They do nothing for the second, and they can make it worse, because several steps in one call also wait one after the other.

On {{tasks.of}} live-web tasks agentsurf needed the fewest calls, {{agentsurf.calls}} in the median against {{playwright-mcp.calls}} for Playwright MCP. It was still slower: {{agentsurf.seconds}} s per task against {{playwright-mcp.seconds}} s. Lightpanda, a browser engine written for machines, took {{lightpanda-mcp.seconds}} s.

So fewer calls did not mean less time. Trying a light engine first and a real browser second also costs time whenever the light one is not enough.

## A click that does nothing should say so

In the recording, agentsurf tried to click a "next" link that does not exist. The reply said that nothing matched, so the model looked again and saw that there was only one page. It lost a turn but not the answer.

The worse case is a step that seems to work: a dead button, a form that the browser refuses to send, a sort menu that changes nothing. If the tool reports success, the model builds on it. So agentsurf checks whether a step had an effect and says when it had none.

## Tokens are not dollars

agentsurf read {{agentsurf.tokens}} tokens per task and Playwright MCP {{playwright-mcp.tokens}}, which is {{playwright-mcp.ratio}} times as many. The cost was {{agentsurf.cost}} against {{playwright-mcp.cost}}, which is {{playwright-mcp.costRatio}} times as much. Most of what is read again comes from a cache at a lower price.

Fewer tokens still help when the context is short or a task is long. But a headline about tokens is not a headline about money.

## What the numbers do not show

All six tools passed {{tasks.lowest}} to {{tasks.highest}} of the {{tasks.of}} tasks. With one run per task that is a tie, and I make no claim about accuracy. I used one small model, {{model}}, on one day, and I ran the test on my own tool. Every answer, verdict and count is [in the repository]({{tasks.raw}}).

If you want to try it:

```
npx -y agentsurf setup
```

The site has [a page for each of the other tools]({{site}}compare/) that says when you should use that one instead.
