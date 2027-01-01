# Getting agentsurf into a developer’s first test

Start with developers who use a coding agent to check a web app. Give them one
question with a checkable answer, then a test they can break and fix themselves.
A directory listing helps them find the tool. The first useful result tells us
whether to keep investing in that channel.

## What people can get today

Checked against the public **0.7.0** release on 2026-12-31. Use the release
for demos so that a newer checkout cannot silently change the result.

| Channel | What was verified | What to do next |
| --- | --- | --- |
| [Project site](https://agentsurf.mohammadanwar.dev/) and [README](../README.md) | Both lead to the library demo. | Point developers to the [editable tests](STARTER.md) after the demo. |
| [npm](https://registry.npmjs.org/agentsurf/0.7.0) and [MCP Registry](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.mh-anwar%2Fagentsurf/versions/0.7.0) | Both identify `io.github.mh-anwar/agentsurf`. The registry points to npm package `agentsurf` at 0.7.0 over stdio. | Check the package and server versions after each release. |
| [GitHub release](https://github.com/mh-anwar/agentsurf/releases/tag/v0.7.0) | Includes `agentsurf-0.7.0.tgz` and `agentsurf.mcpb`. | Send Claude Desktop users to the bundle and CLI users to npm. |
| [Glama](https://glama.ai/mcp/servers/mh-anwar/agentsurf) and [Gemini CLI gallery](https://geminicli.com/extensions/) | Both list the project. GitHub already has the [topic and root manifest Gemini indexes](https://geminicli.com/docs/extensions/releasing/). | Recheck the repository link and install command after changes. Skip duplicate submissions. |
| [Claude Code, Codex, Cursor and VS Code](INSTALL.md) | The project ships direct installation instructions. A repository plugin and an approved marketplace listing are separate things. | Try the chosen client in a clean profile before applying for review. |
| [Shell skill](../plugins/agentsurf/skills/agentsurf/SKILL.md) | The repository contains the skill. The [skills.sh page](https://www.skills.sh/mh-anwar/agentsurf/agentsurf) displayed a 404 even though the HTTP response was 200. | Link to the repository. [Discovery follows installs](https://www.skills.sh/docs/faq). Check the visible page before announcing a listing. |

## A launch example to reproduce

**Short directory description**

> Run browser steps in one MCP call or CLI command and check the result with an assertion.

**For the project site or a release note**

> When does the library open on Saturday? Run `npx -y agentsurf@0.7.0 demo`.
> Watch one command open a local page, follow the hours link, check the day and
> return `Saturday 10 am to 4 pm`. You can try it without an account, a browser
> download or a change to your coding agent’s settings.
>
> [Turn the example into two tests](https://github.com/mh-anwar/agentsurf/blob/v0.7.0/docs/STARTER.md).
> Change Sunday’s hours and see which check catches it.

**For a short screen recording or a live walkthrough**

Use a fresh project outside the agentsurf checkout with Node 22.15+ on the 22.x
line or Node 23.8+. The first command can download the package. Set
`DO_NOT_TRACK=1` to disable [install counts](TELEMETRY.md).

```sh
npx -y agentsurf@0.7.0 demo
npx -y agentsurf@0.7.0 init
npx -y agentsurf@0.7.0 test agentsurf-example --verbose
```

1. Show the Saturday answer, then **2 passed**. The first test reads the page.
   The second clicks a button and checks what its JavaScript displays.
2. Change `Sunday closed` to `Sunday noon to 4 pm` in `agentsurf-example/library.html`.
   Repeat the last command. Show **1 failed, 1 passed**, the stale assertion at
   `library.aw:7` and the new hours in the excerpt.
3. Update the expectation in `agentsurf-example/library.aw` and rerun. Finish on
   **2 passed**. Crop out paths, session URLs and unrelated terminal history.

For performance questions, link to the [WebBench report](../bench/reports/webbench-sealed-v3/README.md).
That run used commit `56f741f`. Across 232 tasks, median input was 73,252 tokens
with agentsurf and 234,782 with Playwright MCP. The study found no clear timing
advantage or pass-rate difference on sites open to all three tools. Keep those
limits with any comparison.

## Where to try next

Search each destination for `mh-anwar/agentsurf` and check for pending submissions
before sending anything. Record a live listing URL separately from an application.

1. **Web-agent developers.** Start with [Awesome Web Agents](https://github.com/steel-dev/awesome-web-agents#dev-tools).
   Its audience already builds browser workflows. Follow the [contribution rules](https://github.com/steel-dev/awesome-web-agents/blob/main/CONTRIBUTING.md).
   Add one entry at the end of Dev Tools, title the PR `Add: agentsurf`, disclose
   affiliation and link the demo and test guide in the template.

   ```md
   - [agentsurf](https://github.com/mh-anwar/agentsurf) - Runs navigation, clicks and assertions in one MCP call or CLI command.
   ```

2. **Developers choosing an MCP server.** [Awesome MCP Servers](https://github.com/punkpeye/awesome-mcp-servers#browser-automation)
   [requires a Glama backlink](https://github.com/punkpeye/awesome-mcp-servers/blob/main/CONTRIBUTING.md).
   The README already links to the listing. Mention that in the PR and add one
   alphabetical Browser Automation entry. [MCP.directory](https://mcp.directory/submit)
   also discovers registry entries. If absent, use the repository URL, npm name
   and short description above.
3. **Developers installing inside Cursor.** Check that the [marketplace manifest](../.cursor-plugin/marketplace.json)
   resolves to the [plugin](../plugins/agentsurf/.cursor-plugin/plugin.json).
   [Test locally](https://forum.cursor.com/t/how-do-i-upload-my-plugin-after-filling-out-the-form-there-are-no-buttons-am-i-doing-something-wrong/155138)
   and verify a real `web` result in Cursor. Then use the [publisher form](https://cursor.com/marketplace/publish)
   with the public repository URL. Keep the [direct install](INSTALL.md#cursor)
   available while review is pending.
4. **A technical discussion with the maker.** Consider [Show HN](https://news.ycombinator.com/showhn.html)
   for a first hands-on introduction when the maker can answer questions. Link
   to the runnable repository and explain a design trade-off. Skip routine
   version announcements. [HN requires human-written text](https://news.ycombinator.com/newsguidelines.html).
   The maker should write the submission and replies independently.

## Decide which channel earned another week

Start with a small opt-in group from the README as a baseline. Repeat with
volunteers from one new channel at a time, using the same release and prompts.
Ask where they found the project. Keep a separate private study file per
self-reported source, with one group per person. Never collect their browsing
history, test files or client configuration.

| When | What counts | What to report per source |
| --- | --- | --- |
| Week 1 | A volunteer gets the Saturday answer from the demo. | Successful volunteers / enrolled volunteers |
| Week 1 | Without coaching, they change the Sunday hours, catch the failure and fix the assertion. | Successful volunteers / demo successes |
| Week 2 | They add a new test on a synthetic page and demonstrate it catches a deliberate change. | Returning volunteers with a new verified test / week-one demo successes |

Use [the offline scorer](ADOPTION.md#score-an-opt-in-study-offline) with task IDs
1, 2 and 3 and a stable participant number within each study. Record retries
under the same task ID. Tally the second step separately because the scorer
counts first successes and returns. Report counts alongside rates and mark a
zero denominator as unavailable. [Install counts](TELEMETRY.md) cannot identify
a referral or a verified result.

If several volunteers stall at the same step, fix it and rerun the walkthrough
before expanding. When counts are small, treat differences as leads to investigate.
Spend the next week on the channel that brought back people with verified new tests.

## Release maintenance

For a new publisher or a changed workflow, check [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/).
Use GitHub Actions, owner `mh-anwar`, repository `agentsurf`, workflow filename
`release.yml`, environment `release` and direct `npm publish` permission.
The release environment can require a reviewer.

For an approved patch on current `main`, `npm version patch` updates manifests
and tags the commit. `git push --follow-tags` triggers [release.yml](../.github/workflows/release.yml).
It runs CI, publishes the tested npm package, updates the MCP Registry and
attaches both files to the GitHub release. If a later job fails, check what
already shipped before retrying the failed jobs.

Keep both release assets for Gemini CLI installation, the `$schema` in
[the Codex MCP config](../plugins/agentsurf/mcp.json) and matching versions in
the plugin manifests. The [earlier directory survey](https://github.com/mh-anwar/agentsurf/blob/v0.7.0/docs/DISTRIBUTION.md)
contains more leads. Recheck their policies before relying on them.
