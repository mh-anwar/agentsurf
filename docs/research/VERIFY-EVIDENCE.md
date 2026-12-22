# Action outcomes and an evidence check (2026-12-22)

Question: a small model (Haiku) sometimes answers against the evidence it was shown, skips a constraint, or reports an
action that had no effect. What can the browser do about it with deterministic code?

Short answer: telling, and where safe repairing, what an action did **not** do is worth having. A verb to check an answer
against what was read is not: the agent does not call it. It was built, measured and taken out again.

## Sources, and what they do and do not show

Read in full text; the numbers are from the tables.

| Paper | What it measured | What it does not show |
|:--|:--|:--|
| WebOperator, [2512.12692](https://arxiv.org/abs/2512.12692), Table 4, app. A.2.1 | 155 single-site WebArena-lite tasks, gpt-4o, one run. Base 47.74%, + dynamic action space 49.03%, + action validation 53.55% | The often quoted 47.7 → 53.6 is both changes together; validation alone is +4.5 points, 7 tasks of one run. It is a check *before* the action (disabled, read-only, missing target, bad URL) with a hidden retry, not a report after it |
| AgentOccam, [2410.13825](https://arxiv.org/abs/2410.13825), Table 17 | 812 WebArena tasks, GPT-4-Turbo: 16.5 → 25.9 (fewer actions) → 31.7 (no scrolling) → 37.1 (observation) → 38.2 (history) → 43.1 (planning) | About three quarters of the gain is the action and observation space; planning adds 4.9 |
| False success, [2606.09863](https://arxiv.org/abs/2606.09863) | 45–48% of failures in tau2-bench's single-control domains and 75.8% in AppWorld (with explicit status claims) are claimed as successes; LLM judges reach AUROC 0.65 at most | Detection after the run. No pre-answer check was tried. The 3% where a second party can see the state is one domain, called a hypothesis |
| Self-report leakage, [2610.29609](https://arxiv.org/abs/2610.29609) | Hiding the agent's own report raises a judge's recall of false claims by 43.4 and 13.3 points (two models) | An offline audit; it blocks bad runs, it does not raise task success |
| Evidence-first verification, [2610.17724](https://arxiv.org/abs/2610.17724) | F1 0.96 against 0.92 for the best baseline judge; 97% of injected faults found, 2% false alarms | Quality of a grader (itself an LLM), not of the agent |
| Terminal agents' self-verification, [2609.38812](https://arxiv.org/abs/2609.38812) | Agents verify in 99.5% of runs, find 61.4% of wrong candidates and repair 49.4% of those found; accuracy 31.9 → 57.3% from first candidate to final | The gain is of all further interaction, in a setting where a check runs (tests, commands). No effect size for a check of a final answer |

Taken: look at state, never at the agent's own account; act before the irreversible step rather than report after it; few
false alarms matter more than coverage. No paper gives an effect for a final-answer check.

## What is in the product

`src/outcome.ts`, `src/engines/chrome/pulse.ts`; only in an agent's runs. The user's view is in docs/GUIDE.md ("What an
action did not do"). In short: a click or Enter that set nothing off; the fields for which the browser refused to send a
form; a field the page emptied is typed again once, and stops the program before the send if it will not keep; a sort or
filter that is set over an unchanged list; the engine's own remarks about an action, which were lost when more steps followed.

Not built: a check for sort or filter parameters a site drops from the address. In 1,510 recorded calls of the dev runs
it would have fired on none.

## The suite

`bench/evidence` (13 tasks, exact graders, data seeded per repeat): pages where a wrong reading is at hand (a headline
names the winners' star, the top scorer is on the other side), and controls that quietly do nothing. **I wrote these
tasks for this change**, so they show that a mechanism works, not how often it matters. Haiku via `claude -p`;
`agentsurf-ref` is a frozen copy of a669b89.

## Results: action outcomes

Old = a669b89, new = this change. Mean calls and mean input tokens per run.

| Task | n per side | Passed old → new | Calls | Input tokens |
|:--|--:|:--|:--|:--|
| field-wiped: a field empties itself after typing | 10 | 0 → 10 | 5.1 → 2.0 | 37.6k → 16.8k |
| live-sort-broken: a sort menu that does nothing | 10 | 10 → 10 | 6.0 → 2.8 | 64.0k → 28.4k |
| save-silent: Save is dead until a box is ticked | 10 | 9 → 10 | 7.4 → 4.6 (medians 5 → 4) | 56.8k → 34.4k |
| form-refused, request does not say who picks the required seat | 10 | 9 → 6 | 7.6 → 3.5 | 55.9k → 26.4k |
| form-refused, "choose anything else yourself" | 10 | 10 → 10 | 2.4 → 2.3 | 19.4k → 18.8k |
| Farm core set (40 tasks × 2) | 80 | 79 → 80 | 2.69 → 2.70 | 25.4k → 25.5k |
| WebVoyager dev, 6 tasks × 4 | 24 | 18 → 22, **not an effect, see below** | 6.3 → 5.6 | 77.0k → 67.7k |

- **The first version only reported, and that did not help**: field-wiped stayed at 0/10. Haiku sends fill, fill, click in one
  program, so the note came after the form had gone. Typing the value again before the click fixed it. For the dead sort menu
  the bare fact ("the list is unchanged") saved about one call; adding "go by the rows themselves" took the median from 5 to 2.
- **form-refused is neutral on success.** In the first wording the four new failures are the agent stopping to ask which seat to
  book, which it had not been told; the old version more often picked one. The grader counts only a booking. With the
  wording settled there is no difference. The note is kept because it is true, cheap and appears nowhere else; drop
  `readPulse`'s `refused` to remove it.
- **WebVoyager is neutral.** The whole difference is Coursera--3 (0/4 → 4/4), and it is the judge's: both sides mostly found the
  same off-topic first result; "first, though off-topic" passed, "not found" failed. Without it: 18/20 on both sides. Our notes appeared in
  one of the 24 new runs. These tasks had been picked as wrong readings or missed constraints; ESPN--6, the case with the wrong top
  scorer, passed all 8 runs, so that failure is rare rather than fixed.
- **False alarms.** Ordinary clicks on 16 public sites: 0 in 144. Fills on public forms and search boxes: 0 in 31. The
  benchmarks showed one kind, a radio button that was chosen already (farm twice, Coursera twice); it is silent now, with a test.

Versions: field-wiped, live-sort-broken, both form-refused rows and the farm ran on 0fc48d4; save-silent and WebVoyager on the commit
that ignores a field's change event on blur (before it the dead-click note never fired after typing). The last fix,
silence for a choice already made, came after all runs and only removes notes.

## Results: checking an answer

`claim('Austin Reaves 36', max='Points')` looked names and figures up in a bounded record of the lines the session had printed
(typed values and the agent's own words left out), said "not seen" rather than guess, and read the rows for highest, lowest,
newest, oldest and counts. 9 reading tasks × 4, runs that used it:

| How the agent learns of it | Runs that used it | Passed | Input tokens (mean) |
|:--|--:|--:|--:|
| help() only | 0/36 | 35/36 | 23.7k |
| a line in the tool description (21 tokens) | 0/36 | 35/36 | 28.9k |
| a note, once, under the first list read | 0/36 | 35/36 | 24.1k |
| "Always run claim(…) on your answer before you give it" (20 tokens) | 4/36 | 36/36 | 30.7k |

- On WebVoyager dev the description line and the note were used in 0 of 17 runs (the run was stopped there).
- In all four uses `max=` had nothing to compare: the agent wrote "Points" or "Rating" where the page says "PTS" or "stars". No answer changed.
- There was little to gain: before any change Haiku read these pages right in 30 of 30 runs, wrong headlines included.

So the verb, its record in the session and the description line are out (the code is in 93d8fc5). The tool description is
unchanged. If it is tried again: match column names loosely, and have the harness call it rather than the model.

## Limits

One model (Haiku), one day, 10 runs per task; the suite was written for the change; the dead-click and refusal
notes work in the chrome engine only; a click whose only effect is outside the page and not named copy, share, print, play, zoom or
download would be called "nothing"; a field that is emptied by design without showing the text elsewhere is typed into twice.
The WebVoyager judge is an LLM. `sealed` was not run or read.
