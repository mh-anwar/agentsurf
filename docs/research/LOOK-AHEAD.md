# Fewer turns: looking ahead, and the page around a thin answer

An agent needs 5.4 turns for a task of the development set. Two ideas to save some were measured on 2026-12-24, and **neither is
in the code**:

- **Look ahead**: when `find()` misses, read the most promising linked pages and answer from them. Replayed, it would save about
  0.07 turns a run, 0.26 with perfect picking. Not built.
- **The page around a thin answer**: when `find()` says little, show the page it came from in the same reply. Built (commit
  `71a2618`), tried twice on 16 tasks, no gain that could come from it, removed. The full run was not made; the reasons are below.

## Why agents take another turn

210 recorded runs of `new2` (70 tasks of `dev-v2`, three each, 2026-12-24, Haiku), 924 calls. Each of the 714 calls after a
run's first was put in one group by a script, from the call, the reply before it and the addresses in both. A sample of the
groups was read by hand; the script's borders are rough, so take the second decimal lightly.

| What caused the turn | Turns | Per run | Tool s | Model s | Context re-read, tokens |
|:--|--:|--:|--:|--:|--:|
| an answer, then another page (list to detail, next item) | 252 | 1.20 | 1.7 | 1.3 | 9,144 |
| **asks the same page again, after an answer** | 113 | 0.54 | 0.4 | 1.1 | 8,137 |
| a step failed (ambiguous or missing target, a wait that ran out) | 94 | 0.45 | 1.7 | 1.5 | 10,541 |
| miss, then a guessed address | 64 | 0.30 | 1.6 | 1.0 | 7,495 |
| **asks the same page again, after a miss** | 55 | 0.26 | 0.3 | 0.9 | 8,411 |
| searches again in other words | 54 | 0.26 | 2.6 | 1.1 | 8,467 |
| acts on the same page (click, form, js, each) | 35 | 0.17 | 1.6 | 1.6 | 9,591 |
| miss, then a link or click | 31 | 0.15 | 1.4 | 1.1 | 9,470 |
| first search, form, change of engine | 16 | 0.08 | | | |
| all | 714 | 3.40 | 1.4 | 1.2 | 8,927 |

Tool s and model s are means per turn; model s is the time between the reply before and the call. "Asks the same page
again" is `read()`, `view()`, `find()` with other words, `records()` or `links()` on the page the reply before was about.
Checking an answer already seen is inside that group: it could not be told apart by script.

## Looking ahead after a miss

The recorded calls of 108 runs were replayed without a model and the page after each call was kept (13 sites less
Allrecipes, which refuses this network; Amazon's misses were left out, its pages were mostly a check for robots).
82 misses were followed by another page. For each, up to three linked pages of the same site were ranked by the words
missed, link text, address and general page roles (specs, pricing, help, ...), and fetched by plain GET.

| Of 82 misses | |
|:--|--:|
| the page the agent opened next was linked from the current one | 28 |
| it was among the three picked | 9 |
| the words were on one of the three | 21 |
| ... and that was what the agent needed (read by hand) | 8 |

So this look-ahead saves about 8 turns in 108 runs, **0.07 a run**; with perfect picking 28, 0.26 a run. The mark set
beforehand was 0.4. All eight are Apple's `/specs/` pages and one product page, on 3 of the 70 tasks. In 13 of 21 cases
the passage would have been about something else ("submission" on arXiv's donation page), which costs tokens and can
mislead. The other misses are followed by addresses that no link on the page leads to: a guess, a search, another site.

Speed was not the obstacle: a page took 133 ms in the median and 531 ms at p90.

## The page around a thin answer

`find('stars')` on a list of repositories answers with twelve lines saying "Star" and not one count. The agent then reads
the page. The reply before such a turn is short: of the calls that end in a look, those under 60 tokens were followed by
the same page in 55%, those over 500 in about 20%.

Simulated on the saved pages, once per page: which words of the final answer did the second look bring, and would the
page, up to a limit, have held them?

| Reply under | Page shown up to | Shown, in 108 runs | Agent came back | Words covered | Fully (80%+) | Tokens added |
|--:|--:|--:|--:|--:|--:|--:|
| 300 | 900 | 106 | 30 | 77% | 15 of 22 | 552 |
| 400 | 600 | 143 | 36 | 53% | 11 of 23 | 411 |
| **400** | **900** | 143 | 36 | 75% | 15 of 23 | 579 |
| 400 | 1200 | 143 | 36 | 78% | 16 of 23 | 732 |
| 600 | 900 | 182 | 42 | 65% | 15 of 27 | 612 |

Starting at the page's title did better than starting at the best match (64%) or half and half (59%). Cutting long lines
changed nothing.

What was built first (`src/around.ts` in `06883c6`, since removed): when an agent's call ends in a `find()` and the reply is under 400 tokens, the page
follows from its title on, up to 900 tokens, within the call's budget. The same for `records()` and `links()` that found
nothing; when they list something, the other rows under the list would blur which ones match. Once per page, and not when
60% of the page's text has been shown. `read()` goes on where it stopped. Nothing is fetched; page, history and numbers
stay. Not in test runs.

**What to expect.** At most 36 first returns in 108 runs, 0.33 turns a run, for about 770 more tokens a run. That is an
upper bound from recorded behaviour, itself below 0.4: an agent may come back all the same.

## Live comparison

### Plan, written before the run

- **Builds.** old = `c3b1808`, new = this branch. `bench/public/run.ts`, split `dev-v2` (70 tasks), 1 repeat, 2 shards, both builds back
  to back on each task. Machine: latveria or giedi-prime, whichever has the lower load at the start; machine and load are recorded.
- **What decides.** Model turns, tool calls and input tokens per task, paired by task (bootstrap interval and sign-flip test of
  `bench/public/stats.ts`). Every machine is loaded by other work, which hardly touches these three. Seconds are reported with the
  load and decide nothing.
- **Kept only if** turns or calls fall with p < 0.05, input tokens per task do not rise, and passes do not drop. Otherwise the
  code goes.
- **More repeats.** If turns or tokens come out unclear, repeats 2 and 3 are added, for both builds. One repeat has misled this
  project before (+29% tokens that were noise).
- **Timeouts.** Above about 3% of the runs, the run stops and waits for a quieter hour; its rows are not used.
- **Waste.** For every reply that got the page: was it followed by the final answer or by another page (used), or by another look
  at the same page (wasted)? Counted on a few tasks first. If waste dominates there, a smaller size is tried before the full run.

### Changes to the plan, before the full run

- latveria was taken although giedi-prime's load was a little lower (49 on 12 cores against 55 on 8): giedi-prime had 3 GB of memory
  available, latveria 20 GB.
- "Used" was defined too kindly above. An added page counts as used only when the final answer comes next. Another page next is
  what the agent mostly does anyway.

### Trials on 16 tasks

One repeat, latveria, load 55 to 70 on 8 cores, no timeouts. These choose a size; they are too small to prove anything.

| Version | Turns old / new | Calls | Input tokens | Passed | Pages added | Final answer next | Same page again next |
|:--|--:|--:|--:|--:|--:|--:|--:|
| 900 tokens, after answers and misses | 5.75 / 6.06 | 4.75 / 5.06 | 49,403 / 66,598 | 14 / 13 | 23 | 4 | 2 |
| 500 tokens, only after answers (`71a2618`) | 6.13 / 5.44 | 5.13 / 4.44 | 65,257 / 51,653 | 11 / 14 | 10 | 3 | 2 |

**First version.** Waste dominates, and calls that only look at the same page again did not fall (old 8, new 12). The saved pages
say the same when split: after a miss the page covered 2 of 5 returns for 65 pages shown; after an answer, 500 tokens covered 10
of 17 for 72 shown, 900 covered 15 of 17. So the second version adds 500 tokens and only after answers. The most it can save is
then about 0.09 turns a run.

**Second version.** Load up to 85 on 8 cores, no timeouts. The totals look better, but no difference is shown (turns p = 0.38, tokens
p = 0.19), and the gain is not where the feature is:

| Tasks of the second trial | Tasks | Turns, new less old | Input tokens, new less old |
|:--|--:|--:|--:|
| the new build added a page | 8 | -0.12 | -6,484 |
| it added none, so both builds behave the same | 8 | -1.25 | -20,725 |

In the first group one task (-8 turns) carries the mean; of the other seven, five got longer and two stayed the same. Looks at the
same page again did not fall here either (old 10, new 11). The old build alone needed 49,403 tokens a run in one trial and 65,257 in
the other, on the same 16 tasks: that is the size of the noise.

### Result: removed, without the full run

The plan's full run of 70 tasks was **not made**. Two reasons:

- It could hardly have met the condition for keeping the code. The most to be saved is about 0.09 turns a run, while the interval on
  16 tasks was 2.5 turns wide; 70 tasks narrow that to about 1.2.
- The five-hour limit of the subscription, shared by all agents of the owner, stood at 82%, with no extra usage allowed.

So this is "no gain shown", not "shown to be useless". Whoever wants the number can run the plan above on `71a2618`.

## What is left to try

- **An answer, then another page** is the largest group (1.20 turns a run): a list, then one item of it. The agent chooses, so only
  something that makes the choice unnecessary helps, such as the matching lines of the top items in the same reply. Not measured.
- **Failed steps** (0.45) cost the most context per turn. Not looked into here.
- Agents come back to a page to check or complete an answer even when they have been shown the page. A saving that relies on them not
  doing so has to be measured on agents, not on saved pages: the simulation promised more than the trials gave.
