# Changelog

## 0.8.0 (unreleased)

- Sign in through Yggdrasil in AgentSurf’s own sandboxed Chromium with `signin('agent')` ([#50](https://github.com/mh-anwar/agentsurf/pull/50)). No extension is required.
- Try `agentsurf demo button` for an offline JavaScript example. The README now gives separate setup and verification commands for Claude Code and Codex.
- Continue through long find results and keep table headers with the rows they describe.
- Reopen relative HTML files after the temporary server stops. For a saved session that has expired, open the original file again before interacting.
- Preview or cancel a file transfer without a money transfer prompt. Actual transfers, financial form fields and transfer endpoints still require approval.
- Use `agentsurf help native-messaging` to check which parts of an extension can be previewed as a page.
- Pair a single Firefox document on supported desktops. Paired Chromium profiles ask before using a new site. Browser helper reuse respects the desktop and SSH environment.

### Upgrading from 0.7.0

After publication, run `npx -y agentsurf@0.8.0 setup --dry-run` and check the client list.
If you used setup, repeat it without `--dry-run`, keeping any previous `--agent` selection.
For a global install, run `npm install -g agentsurf@0.8.0`. For a pinned MCP command, update its package version.
Restart the client and run `agentsurf demo button` with the updated installation.
Expect a new approval prompt when a paired Chromium profile visits a new site.
See the [Firefox instructions](docs/FIREFOX.md) for optional pairing.

Yggdrasil is optional. Existing installations need no sign-in configuration.
To opt in, install Yggdrasil with `ygg surface` available, connect your password manager and start `ygg approve`.
Review the [sign-in and storage guidance](README.md#sign-in-with-yggdrasil) before approving the connection.
Leave `AGENTSURF_YGG_AGENT` unset for manual sign-in. Setting it enables automatic sign-in and selects Chromium by default.
