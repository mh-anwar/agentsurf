# Site trails: the second agent on a site (2026-12-24)

Design first, results below. `src/sitemem` (addresses that worked, off by default) saved nothing on our benchmark; this
is about steps instead.

## What a fresh agent loses calls on

36 runs of Claude Haiku with an empty memory, on the 18 tasks of `bench/trails/tasks.ts`: 3.6 calls a task. Read by hand:

- **Failed steps do not repeat between tasks.** They were confirmations asked for on purpose (checkout, "Remove"), waits
  for a text the page words differently, and a wrong kind of control. A table of "wrong name → right name" would have had
  nothing to correct.
- **What costs calls is looking at the next page.** Agents open, look, then send all steps for the page they saw in one
  call. They stop where the page changes, because they do not know what comes: a wizard's second step, the dialog after
  "Add to cart", the fields that "Add another term" adds.

So a trail says what lies *behind* the page. Names on the page itself are in the reply already; repeating them is noise.

## What counts as success

Judged from what steps returned, never from what the agent says. Steps are kept as *legs*: the steps made on one page as
it stood, up to the step after which a control was used that was not there before. A leg is learned when its steps ran
without an error, the page changed, no new alert appeared, and a reading step after it had something to show, all in calls
that ended well. A step that failed is never in it. `back()`, or opening the same address again, takes the last leg back.

## What is stored

Per tenant and site, in files under `AGENTSURF_HOME/trails` (mode 0600), never in a shared store such as Redis: at most 24
legs a site, 200 sites, 30 days after the last use. A leg is a list of verb + name of a control, counts, a date, and which leg
came next. No addresses, no page text, no values:

- `fill('Email', …)`, `select('Topic', …)`: what was typed or chosen is dropped before anything is kept.
- One of many (a product, a category, a year, a radio button) is a *value* too: kept as "one of a list", without its name.
- A name is kept only if it is short, plain label text: no digits of three or more, no address, no word the agent typed,
  nothing that scores as an instruction. A leg with a control that cannot be named ends there.
- Nothing from a session that signed in, typed a password or a stored secret, or uses the user's own browser; nothing from
  a page with a password or card field, or with a "Sign out" control.

## When it is shown

At most two lines in a session per site, at the end of a call, when (1) every control of a leg is on the page now, exactly
as named, and (2) what followed that leg has names to tell. After a failed step, a leg of the page itself is enough.

`note: worked here before (from memory, may be outdated): fill('Username', …); click('Next') → select('Topic', …); click('Next')`

It never runs anything. A trail ends before a step that buys, pays, orders, sends, publishes, deletes, books or
subscribes, and before a form that sends something unless its button only goes on ("Next", "Search", "Apply").

## How it could mislead

- **Outdated.** Step names behind the page cannot be checked until the agent is there. A told name that then is not found
  deletes the leg; the cost is one failed step.
- **Wrong for this task.** The agent follows the earlier errand instead of its own. Told and not used four times: silent.
- **Hostile.** A page chooses its button names. It can only place a few plain words, in quotes, on its own site, and only
  after an agent used that very control.
- **Tokens.** About 40 to 80 for a line, and the time an agent takes to think about it.
