# Pages that stay open between `agentsurf run` calls

Over MCP one process serves every call, so a page stays as the agent left it. `agentsurf run` was a process per call: a
new browser, the page opened again from its address, and everything done in it lost ("in-page state was reset"). Now the
first call starts a small background helper that holds the sessions' pages and the browser; later calls talk to it.
Code: `src/helper`, and `src/run.ts` for the calling side.

## What we compared

| | For | Against |
|:--|:--|:--|
| The HTTP server (`agentsurf serve`) on a private socket | exists; tested | made for many tenants: bearer keys, signed session ids, limits. It has no stderr, no "the caller has gone" that stops the program, no hand-over between versions. All of that would be new, and one server has one policy, one environment and one working directory |
| One helper, each call's settings sent along | least memory | dozens of places read the environment or the working directory, some deep in an engine or at import. One missed place is one call running under another's rules, and nothing would show it |
| Leave only the browser running, connect to it from each call | small | a call still costs a start of the whole program, and what the runtime knows of a live page (node ids, listeners, console errors, workers held for the guard) is lost with each process. The guard sits in that process: between calls the page would run without it |
| **One helper per set of settings** (chosen) | a call's rules are the rules of a process started with exactly its environment, folder, flags and policy; nothing has to be passed correctly | callers with different settings each have a browser; limited to four helpers |

## How it works

* **Name.** A keyed hash of the environment (less a list of variables that only describe the terminal or the agent; an
  unknown one counts), folder, flags, user, groups, umask, Linux namespaces, and the policy *as the caller loaded it*, with
  its secrets: an edited policy file is another helper. The second half of the name is the program: version, Node, script.
  A call only looks for its own name. The policy goes to the new helper through a pipe; it never reads one itself.
* **Private.** A unix socket in a 0700 folder, `AGENTSURF_HOME/run`. The caller refuses a folder or socket that is not its
  user's or is open to others. Both sides prove that they can read a token in the folder before anything else is said.
  Never a TCP port. On Windows there is no helper: Node cannot limit who opens a named pipe.
* **One at a time.** Starting and ending happen under an SQLite lock, which the system releases if its holder dies. "Is one
  running?" is answered by connecting. Of two started at once, the second sees the first and leaves.
* **Never in the way.** Until the helper says it has the call, any trouble means a new helper or a run without one. Silent
  for 5 s when connected to, or for 15 s during a call (it gives a sign of life every 2 s): it is killed and replaced. If
  it dies during a call, a program of nothing but opening and looking is run again; for any other the caller is told that its
  steps may have run, because a payment must not be sent twice.
* **Nothing held.** Its own process group, and `/dev/null` in place of every file the caller's shell had open.
* **Limits.** It ends after 10 idle minutes. Above 8 pages or 2,000 MB it closes the page used longest ago, which is
  opened again as before. A fifth helper ends the one used longest ago, if it is idle.
* **Other processes.** A session's record says which save it is. If somebody else ran the session in between, the page held
  here is closed and opened again from the record.
* **A small client.** Loading the whole program took most of a short call, so the launcher loads `dist/client.mjs` (26 KB) and the
  rest only when the call has to run without a helper.

**Work ahead of the next call** (prefetching while the agent thinks): set `Helper.afterAnswer(session, signal)`. It runs
once the answer has been sent; the signal says that the session's next call has come. The runtime stays the ordinary one.

## Measurements

MEASUREMENTS
