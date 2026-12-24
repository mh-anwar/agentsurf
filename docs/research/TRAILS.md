# Site trails: the second agent on a site (2026-12-24)

**Not part of agentsurf.** Measured on 2026-12-24 without a gain, so the code was not merged. It is on the branch [`hill/trails`](https://github.com/mh-anwar/agentsurf/tree/hill/trails) (`7e3a6f5`), with the benchmark and its raw rows.

**Result: it works as built and saves nothing, so it stays off.** Design first, results below. `src/sitemem` (addresses that worked, off by default) saved nothing on our benchmark; this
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

## Results

273 measured runs after 36 teaching runs, on latveria at load 7 to 10 of 8 cores (rows: `bench/reports/trails-2026-12-24/`).
Means per task, difference to `empty` with its 95% interval:

| | empty | repair | ahead |
|:--|--:|:--|:--|
| runs told something | 0/75 | 12/75 | 30/75 |
| passed | 72/75 | 72/75 | 72/75 |
| calls | 3.40 | 3.29 (-0.40 to +0.15, p 0.53) | 3.40 (-0.31 to +0.31, p 0.94) |
| calls with a failed step | 0.47 | 0.51 (-0.04 to +0.13, p 0.56) | 0.41 (-0.16 to +0.05, p 0.47) |
| input tokens | 27,785 | 26,792 (-3,474 to +1,027) | 28,261 (-1,800 to +2,794) |
| seconds | 8.72 | 8.67 (-0.55 to +0.46) | 8.69 (-0.94 to +1.07) |

No difference shown on any measure, for either form. **By the rule above both stay off.** In the groups: on the seven held-out tasks `repair` used
more input tokens (+2,118, p 0.03, the one "worse" among some hundred comparisons, so it may be chance); on the pages where a first try tends to miss, the
group named for `repair`, calls went from 2.83 to 3.00 (p 0.25). The three failures per arm are one task and the grader's fault (see the README of the rows).

**Why `repair` saves nothing**, from reading every run in which it was told: it was followed. After 9 of 10 such hints the next call used the right
control. But of 11 like misses without a memory, 9 were also put right in the next call: the error already says "that is an input, not a select" or
"Closest: [Search for Teams]1". The failed call itself is spent either way. The hint could only save what the error message leaves open, and that is little.

**Why `ahead` saves nothing**: it is not acted on. All three wizard runs were told the names on the next page and still went page by page, 4 calls as without.

**Harm of a wrong memory** (`stale`, 16 tasks, told in 39 of 48 runs): nothing shown: calls 3.75 → 3.83 (-0.40 to +0.52), failed steps 0.50 → 0.56
(-0.17 to +0.31), passes the same. No agent used an outdated name. The cost sits where a repair points at the wrong control: on the four
tasks with such pages calls went 3.25 → 3.83 and failed steps 1.08 → 1.58 (p 0.38 both, too few to tell). No agent typed the month into the
field it was wrongly pointed at; some looked again or repeated their mistake.

**What this does not show.** One small model; tasks of 1 to 12 calls, on 7 live sites and one local farm; two teachers per task, where a site used for weeks
would hold more; an effect under about a third of a call would not have been seen. The 18 first tasks had been looked at while building.

**What would help instead**: the first failed call. `select('Add/Subtract', 'Subtract')` fails in the browser on an option called "(–) Subtract", though the
plain-HTTP path takes an option that contains the words. That is a fix for everybody, without a memory.
