# The second round of work against the first, on the third development sample, 2026-12-25

**Question.** Does `hill/leap` (#20) do better than its base (`c3b1808`, #19) on the 60 `dev-v3` tasks, and does it make anything worse?

**Setup.** As in the [baseline](../webbench-dev-v3-2026-12-24/README.md): Claude Haiku as the agent, Claude Opus as the judge, 25 turns, 300 s. Three runs of each task and version, old and new
back to back in turn. 720 of 720 runs finished.

| 180 runs each | c3b1808 | e2ea0dd | | c3b1808 | 23f5712 | |
|:--|--:|--:|:--|--:|--:|:--|
| Passed | 94 = 52% | 101 = 56% | no difference shown | 109 = 61% | 99 = 55% | no difference shown |
| Input tokens, mean | 117,914 | 125,062 | no difference shown | 131,010 | 124,669 | no difference shown |
| Calls, mean | 9.0 | 9.2 | no difference shown | 9.5 | 9.5 | no difference shown |
| Seconds, mean | 33.3 | 39.7 | **worse** (p = 0.005) | 37.7 | 37.4 | no difference shown |
| ... inside agentsurf | 19.0 | 24.9 | **worse** (p = 0.002) | 22.2 | 22.8 | no difference shown |

**On these tasks the second round changes nothing that can be shown:** 203 of 360 passed with the old version, 200 with the new. What it was built for (double orders, pictures in screenshots, pages that stay
open between calls, hidden text) does not come up in them and was measured on its own (`docs/research`).

**The first check found it slower.** Opening the same page took as long as before; ten sites made up nearly all of the difference. Two causes were in the code and are fixed in `23f5712`: a search was held to its
time limit only in its last steps (kroger.com: five page loads, 31 s), and every wait on the same bot check took the full 10 s.

**The second check found lists cut short,** in both versions: `records('cereal', pages=15)` stopped at the first page without items, after 9 of 15, and only said "over 9 pages". Fixed after the check, in `79d4a16`.

**Read with care.** The first check ran on one machine, two tasks at a time (load 1); the second on two machines, 14 at a time (load 4), after its first 90 runs. Compare within a check, not between them. Two failures of the
new version in the second check are the model's content filter, which blocked song lyrics.
