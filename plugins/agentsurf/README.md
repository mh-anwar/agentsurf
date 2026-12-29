# agentsurf plugin

Open a page and find the answer in one call. The plugin gives your agent one MCP tool, `web`.

With Node 22.15+ (22.x) or Node 23.8 or newer, try `npx -y agentsurf demo` before installing. Look for `Saturday 10 am to 4 pm`.

## Claude Code

Run these commands in Claude Code.

```text
/plugin marketplace add mh-anwar/agentsurf
/plugin install agentsurf@agentsurf
```

## Codex

Run these commands in a shell.

```sh
codex plugin marketplace add mh-anwar/agentsurf
codex plugin add agentsurf@agentsurf
```

## Check the connection

Start a new session and ask the agent to call `web` with these arguments. Look for a line about documentation examples.

```json
{"run":"open('example.com'); find('documentation')"}
```

The plugin starts `npx -y agentsurf mcp`. The first start downloads the package from npm.
The server fetches requested pages and returns results to your agent. Session data, including cookies,
is stored in `~/.agentsurf`. Screenshots require Chrome.

The bundled skill also explains how to run the same steps from a shell with `npx -y agentsurf run`.

[Install options](https://agentsurf.mohammadanwar.dev/install/) · [Source and issues](https://github.com/mh-anwar/agentsurf)
