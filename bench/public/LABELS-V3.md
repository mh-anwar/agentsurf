# How runs are labelled by hand, to check the v3 judge

Written before any baseline run was read.

**Which runs.** Runs of `dev-v3` with an answer, all tools mixed and shuffled by seed; the first 50 are labelled (at least 40 are needed). Runs without an
answer are failed without the judge, so they would only flatter the agreement.

**What the labeller sees.** Task, start page, page at the end, answer, and the tool output the judge gets. Not the tool's name, nor the judge's verdict or
reason. Output formats differ, so a labeller who knows the tools can often guess; the label must not depend on it.

**How.** Label `pass` or `fail`, with a few words why, from the rules the judge has (`judgePromptV3` in `judge.ts`):

1. List the parts of the task: place, filter, order, count, each fact asked for.
2. For each part, find the line of the output, the address or the control that shows it. Search the whole output, not only its end.
3. Check every specific fact in the answer against the output. One made-up fact that the task asked for is a fail.
4. `pass` only if every part is met. An honest "not there" passes only when the site itself shows it and the nearest thing is given.
5. A run that could go either way gets the label that seems right, and the mark `close`.

**What is then computed.** Agreement, Cohen's kappa, and the two kinds of error (judge passes what the label fails, and the reverse), also per tool, since an error that
falls on one tool alone would bias a comparison.

**When the judge is wrong.** The first 25 labels may be used to change the instructions; the other 25 only to measure. Labels are not changed to fit the judge.
If a label turns out to be a plain misreading, it is corrected in a separate column with the reason, and both figures are reported. After a change of
instructions every run is judged again (`--rejudge`) before any table is made.
