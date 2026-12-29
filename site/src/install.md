# Install agentsurf: instructions for an AI agent

agentsurf needs Node 22.15 or newer. If the agentsurf MCP server already provides `web`, check it with
`{{trial.mcp}}`. Expect a matching line about documentation examples.

For a one-off task, `{{trial.cli}}` runs the same steps without changing agent settings.
Use the setup steps below only when the user asks to install agentsurf.

1. Run `npx -y agentsurf setup --dry-run` and tell your user which files it would change.
2. Run `npx -y agentsurf setup`. It copies agentsurf to `~/.agentsurf`, adds an MCP server named `agentsurf` to the
   coding agents it finds, and backs up each config file first. To limit it to one agent, add `--agent` and one
   of `claude-code`, `claude-desktop`, `cursor`, `codex`, `vscode`, `windsurf`, `gemini`, `opencode`, `copilot-cli`.
3. Check it: `~/.agentsurf/bin/agentsurf doctor`.
4. The `web` tool appears after your MCP servers reload, usually in a new session. Until then, and in agents without MCP,
   use the shell command above. Once connected, verify the same result through `web`.
5. Tell your user in one line that agentsurf is installed and whether a restart is needed.

If your client is not one that `setup` knows, add this to its MCP configuration:

```json
{{mcp}}
```

To undo everything: `~/.agentsurf/bin/agentsurf uninstall`.

For more steps call `web` with `{"run":"help()"}`. The full reference is
{{repo}}/blob/main/docs/GUIDE.md
