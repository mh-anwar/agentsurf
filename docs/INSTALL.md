# Installing agentsurf

You need [Node](https://nodejs.org) 22.15+ on the 22.x line, or Node 23.8 or newer. Chrome is optional: it is found by itself and used when a page needs it.

**Every agent on your machine, in one step:**

```sh
npx -y agentsurf setup
```

It adds agentsurf to the agents it finds, backs up each config file before the first change, and says what to do next.
`--agent cursor,codex` limits it, `--dry-run` shows what would change, `npx -y agentsurf uninstall` takes it out.
What it registers starts in about 0.2 s, because it does not go through `npx`.

**One agent.** Each of these starts the server with `npx -y agentsurf mcp`, with nothing installed first:

| Agent | Install |
|:--|:--|
| Claude Code | `claude mcp add --scope user agentsurf -- npx -y agentsurf mcp` |
| Claude Code, as a plugin with the skill | `/plugin marketplace add mh-anwar/agentsurf`, then `/plugin install agentsurf@agentsurf` |
| Codex | `codex mcp add agentsurf -- npx -y agentsurf mcp` (see [Codex](#codex)) |
| Codex, as a plugin with the skill | `codex plugin marketplace add mh-anwar/agentsurf`, then `codex plugin add agentsurf@agentsurf` |
| Cursor | [install link](#cursor) |
| VS Code | [install link](#vs-code) |
| Gemini CLI | `gemini extensions install https://github.com/mh-anwar/agentsurf` |
| opencode | `opencode mcp add --global agentsurf -- npx -y agentsurf mcp` |
| GitHub Copilot CLI | `copilot mcp add agentsurf -- npx -y agentsurf mcp` |
| Claude Desktop | double-click `agentsurf.mcpb` from the [latest release](https://github.com/mh-anwar/agentsurf/releases/latest) |
| Agents with a shell and no MCP | `npx skills add mh-anwar/agentsurf` |
| Anything else that speaks MCP | [the config below](#any-other-mcp-client) |

## Any other MCP client

```json
{
  "mcpServers": {
    "agentsurf": { "command": "npx", "args": ["-y", "agentsurf", "mcp"] }
  }
}
```

On Windows, a client that says it cannot find `npx` needs `"command": "cmd", "args": ["/c", "npx", "-y", "agentsurf", "mcp"]`.

## Codex

Codex gives a server 10 seconds to start. The very first `npx` start downloads the package, which can take longer on a slow
connection or on Windows. `agentsurf setup` avoids that, or allow more time in `~/.codex/config.toml`:

```toml
[mcp_servers.agentsurf]
command = "npx"
args = ["-y", "agentsurf", "mcp"]
startup_timeout_sec = 90
```

## Cursor

Link (GitHub does not make `cursor://` links clickable; a website can):

```
cursor://anysphere.cursor-deeplink/mcp/install?name=agentsurf&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImFnZW50c3VyZiIsIm1jcCJdfQ%3D%3D
```

## VS Code

[Install in VS Code](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522agentsurf%2522%252C%2522type%2522%253A%2522stdio%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522agentsurf%2522%252C%2522mcp%2522%255D%257D), or from a shell:

```sh
code --add-mcp '{"name":"agentsurf","type":"stdio","command":"npx","args":["-y","agentsurf","mcp"]}'
```

## Check it

```sh
npx -y agentsurf doctor --check wire,ghost
```

This follows a link and clicks a scripted button on a temporary local page. Add
`,chrome`, `,firefox`, `,webkit` or `,lightpanda` to test other engines.
Full browser checks also capture a screenshot in memory. Each check runs in a
fresh session. Local checks ignore remote browsers, proxy settings, credential
commands and the saved session store. Engine switches such as `--no-browser` still apply.

- `agentsurf doctor --offline` lists local engines without opening a page.
- `agentsurf doctor` also checks the network by opening example.com.
- `agentsurf doctor --check wire,ghost,chrome --json` works in CI. Check
  `ok` and each entry in `engines` for its installation status, test result,
  duration and any recovery hint. A failed requested check exits with code 1.
  Invalid check names exit with 2. Optional engines outside the list can be absent.

For an [example you can edit](STARTER.md), run `agentsurf init`.

## What was tested, and how

Last checked on 2026-12-24, each time with an empty home folder.

| Agent | Tested | Not tested |
|:--|:--|:--|
| Claude Code 2.1.356 | `mcp add`: connected. `setup`: connected. Plugin and marketplace: `claude plugin validate --strict`, installed from a local copy | |
| Codex 0.180.0 | `mcp add`, plugin and marketplace from a local copy: Codex started the server and listed its tool. `setup`: listed | |
| opencode 2.6.7 | `mcp add` wrote the entry. `setup`: connected | opencode 1.x |
| Gemini CLI 0.74.1 | `setup`: connected. Extension installed from a local copy. `gemini mcp list` gives a server 5 s and can say "Disconnected" on the first `npx` start; a session waits 60 s | |
| GitHub Copilot CLI | `mcp add` wrote the entry that `setup` also writes | a session (needs a sign-in) |
| Claude Desktop | the `.mcpb` passes Anthropic's validator and its server starts as the manifest says | installing it in the app, and the app's own Node version |
| Cursor, VS Code, Windsurf | the files `setup` writes, and that the links decode to the documented format | the apps themselves |
| Linux, macOS, Windows | every push: the packed package through `npx`, `setup`, the entry it wrote, `uninstall` ([CI](../.github/workflows/ci.yml)) | |

The plugin, the Gemini extension, the skill and the `.mcpb` need this repository's `main` branch or a release to have these files.
