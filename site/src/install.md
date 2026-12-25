# Install agentsurf: instructions for an AI agent

agentsurf gives you a browser through one MCP tool named `web`. A call takes several steps, for example
`open('news.ycombinator.com'); find('agent')`. Your user asked you to set it up. It needs Node 22.15 or newer.

1. Run `npx -y agentsurf setup --dry-run` and tell your user which files it would change.
2. Run `npx -y agentsurf setup`. It copies agentsurf to `~/.agentsurf`, adds an MCP server named `agentsurf` to the
   coding agents it finds, and backs up each config file first. To limit it to one agent, add `--agent` and one
   of `claude-code`, `claude-desktop`, `cursor`, `codex`, `vscode`, `windsurf`, `gemini`, `opencode`, `copilot-cli`.
3. Check it: `~/.agentsurf/bin/agentsurf doctor`.
4. The `web` tool appears after your MCP servers reload, usually in a new session. Until then, and in agents without MCP,
   run the same programs from a shell: `~/.agentsurf/bin/agentsurf run "open('news.ycombinator.com'); find('agent')"`.
5. Tell your user in one line that agentsurf is installed and whether a restart is needed.

If your client is not one that `setup` knows, add this to its MCP configuration:

```json
{{mcp}}
```

To undo everything: `~/.agentsurf/bin/agentsurf uninstall`.

The tool's description lists every step. The full reference is
{{repo}}/blob/main/docs/GUIDE.md
