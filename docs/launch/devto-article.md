---
title: What I learned building a browser for AI agents
published: false
tags: ai, mcp, webdev, opensource
canonical_url:
---

[agentsurf](https://mh-anwar.github.io/agentsurf/) is a browser for AI agents, made to give the model less to read. This is what the measurements say, including the parts that do not favour it.

## Every trip costs a full read

An agent works in turns. The model asks for an action, the tool answers, and the model reads everything again to decide on the next step: the task, the tool definitions, and all the replies so far.

I recorded one small task with two tools. The question was which poetry book in a practice shop is the cheapest, what it costs and how many are in stock. With Playwright MCP the model made 6 calls in 5 turns and read 64k tokens. With agentsurf it made 3 calls in 4 turns and read 29k. Both answers were right.

You might expect one tool to flood the model with page text. That is not what happened: the replies were short on both sides. The first turn already differed, 11.1k tokens against 5.0k, because 25 tool definitions take more room than one. Then every further turn read all of it again.

So agentsurf has one tool, and a call is a short program:

```
open('https://books.toscrape.com'); click('Poetry'); find('£')
```

## Page views cost tokens because they are complete

When an agent does ask to see a page, most tools print the accessibility tree: every element, its role and its reference. Over 10 live pages the median was 10.0k tokens for Playwright MCP and 7.6k for Chrome DevTools MCP.

That is thorough, and it stays in the conversation, so it is read again on every later turn. agentsurf prints an overview, 1.0k tokens in the median, and lets the agent ask for more. This is a trade: if the first look leaves out what matters, the agent needs another call.

## Tool time and model time are different problems

A task takes as long as the model thinks plus as long as the tool works. Fewer turns cut the first part. They do nothing for the second, and they can make it worse, because several steps in one call also wait one after the other.

On 41 live-web tasks agentsurf needed the fewest calls, 4 in the median against 8 for Playwright MCP. It was still slower: 19 s per task against 16 s. Lightpanda, a browser engine written for machines, took 13 s.

So fewer calls did not mean less time. Trying a light engine first and a real browser second also costs time whenever the light one is not enough.

## A click that does nothing should say so

In the recording, agentsurf tried to click a "next" link that does not exist. The reply said that nothing matched, so the model looked again and saw that there was only one page. It lost a turn but not the answer.

The worse case is a step that seems to work: a dead button, a form that the browser refuses to send, a sort menu that changes nothing. If the tool reports success, the model builds on it. So agentsurf checks whether a step had an effect and says when it had none.

## Tokens are not dollars

agentsurf read 40k tokens per task and Playwright MCP 109k, which is 2.7 times as many. The cost was $0.0031 against $0.0049, which is 1.6 times as much. Most of what is read again comes from a cache at a lower price.

Fewer tokens still help when the context is short or a task is long. But a headline about tokens is not a headline about money.

## What the numbers do not show

All six tools passed 27 to 29 of the 41 tasks. With one run per task that is a tie, and I make no claim about accuracy. I used one small model, Claude Haiku 5.5, on one day, and I ran the test on my own tool. Every answer, verdict and count is [in the repository](https://github.com/mh-anwar/agentsurf/tree/main/bench/reports/webvoyager-sealed-2026-12-22).

If you want to try it:

```
npx -y agentsurf setup
```

The site has [a page for each of the other tools](https://mh-anwar.github.io/agentsurf/compare/) that says when you should use that one instead.
