# Sample v3: rules, written before they were applied

**Source.** WebBench (Halluminate), <https://huggingface.co/datasets/Halluminate/WebBench> at `48b35267b72544a6cc7fb13fab4ad947be22c3b0`,
the same file as <https://github.com/Halluminate/WebBench> at `ea7a1628443321363989f354401f0653e0cba6f4`. Licence: MIT, on both.
`data/WebBench_tasks.csv` is an unmodified copy, `data/LICENSE-WebBench.txt` its licence. 2,647 tasks, 447 sites, no reference answers.

**Why not another set.**

| Set | Tasks / sites | Terms | Decision |
|:--|:--|:--|:--|
| Online-Mind2Web | 300 / 136 | CC-BY-4.0, but the file is only given to a signed-in Hugging Face account that accepted its conditions | Not used: only the owner can accept. Not taken from a mirror either |
| Mind2Web 2 | 130 | CC-BY-4.0, same gate | Not used, same reason |
| BU Bench V2.1 | 200 | no licence on the repository; its authors ask that decrypted tasks are not published | Not used |
| LexBench-Browser | 210 / 107 | Apache-2.0 repository | Half its tasks are for sites meant to be used from mainland China |
| ClawBench | 281 / 163 | Apache-2.0 | Bookings, orders and applications: what our rules drop |
| AssistantBench | 214 | Apache-2.0 | Open questions with no start site; measures search more than the browser |
| WebBench | 2,647 / 447 | MIT, no gate | **Used** |

## Order of work

1. **Sites are split first**, by seed, before any task is looked at: 3 in 7 to `dev`, 4 in 7 to `sealed`. A site is a registrable
   domain (`siteGroup` in `shards.ts`). Rules were written from tasks of the `dev` side only.
2. **Tasks are dropped by a model** (Claude Opus, no tools) that sees the start address, the task and today's date, and answers with a task's id
   and one code from the list below. Nothing else it says is kept. What it kept is judged a second time in a new shuffled order; a drop in either pass counts.
   It is told nothing about any browser tool, and no result of any tool is used anywhere in the drawing.
3. **Sites are dropped by a probe** that is none of the tools compared: one plain HTTP request and one visit of stock headless Chromium to the
   start address, from the machine that runs the benchmark.
4. **The draw.** Per site, the kept tasks are shuffled by seed and the first is taken; a site gives a second task only if a part would otherwise be short.
   Sites are taken in seeded order until `dev` has 60 tasks and `sealed` 80.

## Drop codes for tasks (the first that applies)

| Code | The task... |
|:--|:--|
| `account` | needs signing in, an account, a subscription or a trial, or says to log in |
| `payment` | needs paying, or going past a basket into a checkout |
| `lasting` | sends, posts, submits, books, subscribes, votes or stores anything at the site or with a person. Searching, filtering, calculators, opening pages and putting something in an anonymous basket are not lasting |
| `personal` | needs facts about the user that it does not give |
| `date` | can only be done for a day, season or event that is over today. A past year in a title or a historical fact is fine; so is "latest", "today", "tomorrow", and a day without a year that comes again |
| `file` | is only done when a file is saved to disk. Finding a document and reporting what it says is not that |
| `media` | needs watching, listening or judging a picture |
| `live` | needs something that may not exist at the moment of asking (a match being played, a flash sale) |
| `vague` | names no outcome that two careful graders would agree on ("explore", "find something interesting") |
| `easy` | takes fewer than three steps after the start page has opened. Steps: a search, opening a page, a filter or sort, using a form or calculator, going to a next page. Reading is no step |

## Drop codes for sites

| Code | |
|:--|:--|
| `known` | one of WebVoyager's sites: agentsurf was developed on them |
| `dead` | the address does not resolve, answers 404, 410 or 5xx to both probes, or now leads to another site |
| `refused` | **both** probes were refused: status 401, 402, 403, 407, 429 or 451, a robot check, or a page with under 200 characters of text in Chromium together with a refused request. A site that lets one of the two through stays, because getting in is part of what a tool does |

Probes are repeated once, minutes apart, before a site is dropped.

## Who may read what

`sample-v3.json` and the filter's output hold ids, sites and codes, never task text: the runner looks the text up in the CSV. **Do not look up the text of
`sealed-v3` ids.** The runner does not print it, nor the judge's reasons.

## Extended on 2026-12-24, after the baseline on `dev-v3`

`sample-v3-all.json` holds every sealed task that passed the rules above: 232 on 120 sites, the frozen 80 first and unchanged, then each site's second task, third, and so on, in the seeded order.
The reason is the power calculation, which needs no sealed task. Nobody has read or run any of them.

## Added on 2026-12-24, after the draw and before the baseline

The rule for `refused` keeps a site that lets in one of the two probes. Of the sites drawn, stock headless Chromium was let in and plain HTTP too at 38 of 60 in `dev-v3` and
63 of 80 in `sealed-v3`; only plain HTTP at 19 and 16; only Chromium at 3 and 1. **This favours a tool that can fetch pages without Chromium, as agentsurf does.** Getting in is part of the
job, but it is not the same as working a page well. So every v3 comparison reports accuracy twice: on all tasks, and on the tasks whose site let both probes in
(`data/webbench-sites.jsonl`, latest look: status under 400, no robot check, and at least 200 characters in Chromium). The second is the fairer measure of the tools' handling of
pages. This was decided from the probe alone. Two smoke tasks had been run by then, and one of them (the same site answering 403 to two tools) is what prompted the count.
