# Where agentsurf is listed, and how

Checked on 2026-12-24. "Page" means the rule was read on the directory's own page or repository that day; "reported" means it
comes from [a third-party comparison](https://brandlisted.com/mcp-server-directories/) and should be checked before relying on it.

## Do these first, in this order

Only the owner can do them: they need the owner's accounts.

**1. Let GitHub publish to npm** (no token is stored anywhere)

1. Sign in on [npmjs.com](https://www.npmjs.com) → your picture → **Packages** → **agentsurf** → **Settings** → **Trusted Publisher** → **GitHub Actions**.
2. Organization or user `mh-anwar`, Repository `agentsurf`, Workflow filename `release.yml`, Environment name `release`.
3. Under **Allowed actions**, tick **npm publish**. Without it npm only stages a release.
4. Save, and release within 2 days: npm drops a new connection that has not been used by then. It does not check the fields when saving; a typo shows up as a failed publish.
5. After the first release that worked: same page → **Publishing access** → **Require two-factor authentication and disallow tokens** → **Update Package Settings**, then delete old automation tokens.

**2. Optional: approve each release by hand.** GitHub → the repository → **Settings** → **Environments** → **release** (**New environment** if it is
not there) → **Required reviewers** → add yourself → **Save protection rules**.

**3. Release.** On an up-to-date `main`:

```sh
npm version patch
git push --follow-tags
```

`npm version` writes the number into every file that states it. The tag starts [release.yml](../.github/workflows/release.yml): CI, npm, the MCP
registry, the GitHub release with `agentsurf.mcpb`. The registry needs a new version: it looks for `mcpName` in the npm
package, which 0.1.2 does not have. If a step fails, fix the cause and use **Re-run failed jobs**.

**4. Gemini's gallery.** GitHub → the repository → the gear next to **About** → **Topics** → add `gemini-cli-extension` → **Save changes**.

**5. Glama**, then **awesome-mcp-servers**, which asks for the Glama link. See the table.

## All of them

| Where | How it takes submissions | Automatic? | What the owner does | Source |
|:--|:--|:--|:--|:--|
| [MCP registry](https://registry.modelcontextprotocol.io) | `mcp-publisher publish` with `server.json` | Yes, in release.yml | Nothing after step 1 | Page |
| [npm](https://www.npmjs.com/package/agentsurf) | `npm publish` | Yes, in release.yml | Step 1 | Page |
| [mcp.directory](https://mcp.directory/submit) | Reads the MCP registry; also a form with the GitHub URL | Yes, from the registry | To claim it: email the address on the submit page | Page |
| [Gemini CLI extensions](https://geminicli.com/extensions/browse/) | Daily crawl of repositories with the topic and `gemini-extension.json` in the root | Yes, after step 4 | Step 4 | Page |
| [skills.sh](https://www.skills.sh) | Appears once people run `npx skills add mh-anwar/agentsurf` | Yes | Nothing | Page |
| Claude Code marketplace in this repository | `/plugin marketplace add mh-anwar/agentsurf` | Yes, from `main` | Nothing | Page |
| [Glama](https://glama.ai/mcp/servers) | **Add Server** with the GitHub URL. `glama.json` here names the maintainer | No | Sign in with GitHub → **Add Server** → the repository URL → claim it | Button seen; steps reported |
| [awesome-mcp-servers](https://github.com/punkpeye/awesome-mcp-servers) (99k stars) | Pull request: one line, alphabetical, with the Glama link in our README | Could be scripted | Open the pull request, after Glama | Page |
| [Claude directory](https://claude.ai/directory/manage) | Developer portal; reads the plugin folder from GitHub. No longer takes `.mcpb` files | Updates only | Paid Claude plan. **Submit new** → **Plugin bundle** → Repository `mh-anwar/agentsurf`, Plugin path `plugins/agentsurf` → **Validate** → fill in the steps → **Submit for review**; when it passes, **Publish**. First add a square icon of 512 px or more as `plugins/agentsurf/.claude-plugin/icon.png`: the listing takes it only once | Page |
| [Cursor marketplace](https://cursor.com/marketplace/publish) | Form with the repository link, reviewed by people | No | Sign in → paste `https://github.com/mh-anwar/agentsurf` | Page |
| [GitHub MCP Registry](https://github.com/mcp) | Curated. Being in the MCP registry is not enough | No | After the registry entry exists, email partnerships@github.com | Reported |
| [Cline marketplace](https://github.com/cline/mcp-marketplace/issues/new?template=mcp-server-submission.yml) | Issue form: repository URL, 400×400 PNG, why; weighs community adoption. Last change to that repository: June 2025 | No | Let Cline install it from our README once, then file the issue | Page |
| [mcpservers.org](https://mcpservers.org/submit) (also wong2/awesome-mcp-servers, which takes no pull requests) | Form. Free: within 2 weeks. $39: within a day | No | Fill in the form, registry name `io.github.mh-anwar/agentsurf`, plan **Free** | Page |
| [awesome-claude-code](https://github.com/hesreallyhim/awesome-claude-code/issues/new?template=recommend-resource.yml) (60k stars) | Issue form in the browser. Must be sent by a person; tools and `gh` get you blocked | No, forbidden | Fill in the form yourself, one plain sentence, no sales talk | Page |
| [awesome-web-agents](https://github.com/steel-dev/awesome-web-agents) | Pull request titled `Add: agentsurf`, with the template and who you are to the project | Could be scripted | Open the pull request | Page |
| [awesome-opencode](https://github.com/awesome-opencode/awesome-opencode) (11k stars) | Pull request | Could be scripted | Read its rules first; not checked | Exists |
| [cursor.directory](https://cursor.directory) | Form | No | Sign in and submit | Not checked: it blocks scripts |
| [mcpmarket.com](https://mcpmarket.com/submit) | Form | No | Submit | Not checked: it blocks scripts |
| [LobeHub](https://lobehub.com/mcp) | Unknown | Unknown | Look for a submit button | Not checked |

## Not worth it, or closed

| Where | Why |
|:--|:--|
| [mcp.so](https://mcp.so/submit) | Paid: $69 or $99 per listing |
| [Docker MCP catalog](https://github.com/docker/mcp-registry) | The repository that took submissions is archived |
| [PulseMCP](https://www.pulsemcp.com) | Reported closed to submissions; expected to read the MCP registry when it opens again |
| [Smithery](https://smithery.ai) | Its submit page is gone; reported closed since 2026-10-31 |
| [OpenAI plugin directory](https://platform.openai.com/plugins) | Plugins with a local server are for approved partners only. Installing from this repository works without it |
| anthropics/claude-plugins-official | Takes no third-party plugins any more; the Claude directory above replaced it |
| appcypher/awesome-mcp-servers | Archived |

## Traps

- A GitHub release must keep **two or more files**. Gemini CLI installs a release's only file as if it were the extension.
- `plugins/agentsurf/mcp.json` must keep its `$schema` line: without it Codex drops the server without a word. The schema allows no other keys.
- Claude Code and Codex users keep the old plugin until the version in its `plugin.json` changes. `npm version` does that.
