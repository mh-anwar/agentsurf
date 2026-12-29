# What agentsurf counts

agentsurf counts installs, so that we know whether anybody uses it and which versions are still out there.

The first time you use it, and then the first time on each later day, it sends one message to `agentsurf.mohammadanwar.dev`. Before the first one it says so in the terminal.

This is all of it:

| Field | Example | Meaning |
|:--|:--|:--|
| `kind` | `install` | `install` for the first message, `active` after that |
| `version` | `0.6.0` | agentsurf's version |
| `os` | `linux` | operating system |
| `node` | `24` | major version of Node |
| `via` | `mcp` | an MCP server or the command line |
| `week`, `month` | `true` | the first message of this week, of this month |
| `age` | `3` | weeks since the first use, up to 13 |

There is no id, so messages cannot be joined to each other or to a person. It never sends the sites you visit, your programs, page contents, file names or your settings.

On our side a message adds one to a total for that day, and the message itself is not kept. Like any website, ours sees the IP address a request comes from. It is used to refuse floods, and we do not store it. Cloudflare runs the server for us. The code is [`src/telemetry.ts`](../src/telemetry.ts) and [`site/worker.mjs`](../site/worker.mjs).

## Turning it off

```sh
agentsurf telemetry off
```

`AGENTSURF_TELEMETRY=0` and `DO_NOT_TRACK=1` work too. `agentsurf telemetry` says whether it is on, and `AGENTSURF_TELEMETRY_DEBUG=1` prints the message instead of sending it.

It is always off in CI, in test runs, in a source checkout, and for programs that import agentsurf as a library.

What agentsurf remembers for this is in `~/.agentsurf/telemetry.json`.
