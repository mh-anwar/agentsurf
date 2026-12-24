# Site trails: the second agent on a site (2026-12-24)

Design first, results below. `src/sitemem` (addresses that worked, off by default) saved nothing on our benchmark; this
is about steps instead.

## What a fresh agent loses calls on

36 runs of Claude Haiku with an empty memory, on the first 18 tasks of `bench/trails/tasks.ts`: 3.6 calls a task. Read by hand:

- **Most failed steps do not repeat**: confirmations asked for on purpose (checkout, "Remove") and waits for a text the
  page words differently. **A few do**: `select('Year', '2010')` where the years are links, `select('Month', …)` where it is
  a text field. Those come back run after run.
- **The rest is looking at the next page.** Agents open, look, then send all steps for the page they saw in one call, and
  stop where the page changes: a wizard's second step, the dialog after a click.

So there are two forms, switched and measured apart:

- **repair**: a step failed because of the control it names, and something else worked in its place on that page before:
  `in place of that step, fill(46, …) on [Month] worked here before (from memory)`. Said only when the call failed.
- **ahead**: on arriving at a page, the steps made there before and what came behind it.

In real use agents followed a hint about the next step after a failure in 8 of 12 cases, and notes on calls that worked in 7 of 43.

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
- For a step that failed: a hash of its verb and words, to know it again. A hash of short words can be guessed by someone who
  can read the file; the words themselves are not in it. Pages are recognised by hashes of their field and button names.
- Nothing from a session that signed in, typed a password or a stored secret, or uses the user's own browser; nothing from
  a page with a password or card field, or with a "Sign out" control.

## When it is shown

`repair`: a step failed on its control, the same step failed on this kind of page before, and what then worked is on the
page now; it is told with its number. Or the name is known from a page behind this one: the steps that led there. Or, after a
missing text too: the steps that worked on this page. `ahead`: every control of a leg is on the page now, exactly as named, and what followed
it has names to tell. At most two lines of steps a site and session, and never a session's own steps back to it.

It never runs anything. A trail ends before a step that buys, pays, orders, fills a cart, sends, publishes, deletes, books or
subscribes, and before a form that sends something unless its button only goes on ("Next", "Search", "Apply").

## How it could mislead

- **Outdated.** Step names behind the page cannot be checked until the agent is there. A told name that then is not found
  deletes the leg; the cost is one failed step.
- **Wrong for this task.** The agent follows the earlier errand instead of its own. Told and not used four times: silent.
- **Hostile.** A page chooses its button names. It can only place a few plain words, in quotes, on its own site, and only
  after an agent used that very control.
- **Tokens.** About 40 to 80 for a line, and the time an agent takes to think about it.

## How it is measured, written before the numbers

`bench/trails/measure.sh`: two agents per teaching task fill a memory; then fresh Haiku agents do 25 *different* tasks on the
same sites, three times per arm, the arms of a pair next to each other: `empty`, `repair`, `ahead`. Seven of the tasks were written
after the last look at transcripts (held-out). `stale` is a wrong memory: outdated names behind the page, repairs that point at another control.
Statistics: `bench/public/stats.ts`, the task as the unit.

**Rule for the default**, per form: on only if calls or failed steps come out "better" over all tasks and nothing comes out "worse". Else it
stays off. A form that is rarely told cannot show much over all tasks; the group "pages where a first try tends to miss" was named
beforehand for `repair`, and is reported as what it is, a group.
