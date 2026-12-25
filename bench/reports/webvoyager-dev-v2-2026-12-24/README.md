# 0.1.2 against 23e83ff on the development tasks, 2026-12-24

**Question.** Did a day of work on speed make whole tasks faster, and did it cost anything?

70 `dev` tasks of `bench/public/sample-v2.json`, both builds back to back, three runs each (420 runs), Claude Haiku as the agent, Claude Opus
as the judge. The tasks were open during development, so this compares two builds; it says nothing about other tools.

| Mean per task | 0.1.2 | 23e83ff | Difference [95% interval] | p | Verdict |
|:--|--:|--:|:--|--:|:--|
| Passed | 77% | 80% | +3 points [-2, +9] | 0.304 | no difference shown |
| Input tokens | 41,985 | 43,635 | +4% [-3,371, +6,591] | 0.532 | no difference shown |
| Calls | 4.4 | 4.4 | 0% [-0.4, +0.4] | 1.000 | no difference shown |
| Total seconds | 18.0 | 15.6 | -13% [-3.6, -1.2] | <0.001 | better |
| Tool seconds | 9.8 | 7.2 | -27% [-3.7, -1.6] | <0.001 | better |

**One run is not enough.** After the first of the three runs the same table said that 23e83ff read 29% more tokens (p = 0.021) and showed no gain in
time. Two more runs were added because of that, which is a second look: read the p-values with that in mind. The second run leaned the other way on tokens.

`earlier-9b49824.jsonl` is one run of 0.1.2 against a commit halfway (140 runs): 19.9 to 16.4 s per task (p = 0.012), tool time 11.7 to 8.0 s.

The rows have every answer, verdict and count; page text and local paths are left out. Compute the table with `paired()` of `bench/public/stats.ts`.
