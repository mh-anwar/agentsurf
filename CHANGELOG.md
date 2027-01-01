# Changelog

## 0.8.0 (unreleased)

- Sign in through Yggdrasil in AgentSurf’s own sandboxed Chromium with `signin('agent')` ([#50](https://github.com/mh-anwar/agentsurf/pull/50)). No extension is required.
- When `ygg` is on PATH, the browser tool tells agents to use Yggdrasil and never ask for a password. A login form includes a reminder ([#72](https://github.com/mh-anwar/agentsurf/pull/72), [#73](https://github.com/mh-anwar/agentsurf/pull/73)).
- After manual sign-in, continue in the same live session without repeating the agent name. AgentSurf still checks access on every restore and save ([#73](https://github.com/mh-anwar/agentsurf/pull/73)).
- A sign-in waits while Yggdrasil asks you, up to two minutes for an approval and 90 seconds for a phone code. If nobody answers, the agent is told so ([#75](https://github.com/mh-anwar/agentsurf/pull/75)). Setup gives Codex six minutes for a call to AgentSurf and keeps a limit you set yourself ([#76](https://github.com/mh-anwar/agentsurf/pull/76)).
- Save Yggdrasil profiles separately by agent name and recheck access before restoring or saving one ([#62](https://github.com/mh-anwar/agentsurf/pull/62)). Agent names are self-reported.
- `ygg agents stop` cancels sign-ins, deletes managed sessions and closes their tabs in running AgentSurf processes. Ordinary tabs stay open. This does not sign out sessions on a website’s server ([#64](https://github.com/mh-anwar/agentsurf/pull/64)).
- Recognized purchases, payments, transfers, cancellations and deletions in a Yggdrasil session require a one-time answer in the Yggdrasil window on Linux or in `ygg approve`. Without an answer, AgentSurf refuses the step. In these sessions `js()`, `peek()`, `call()`, `route()`, `init()`, `rehearse()` and profile exports are unavailable ([#65](https://github.com/mh-anwar/agentsurf/pull/65)). After a refusal the agent is told that your answer was no ([#71](https://github.com/mh-anwar/agentsurf/pull/71)).
- A failed final lookup on an explicit session expiry screen can now explain how to continue in one line. The step still fails ([#67](https://github.com/mh-anwar/agentsurf/pull/67)).
- The built-in page engine reports a fatal heap failure even when the operating system takes time to close the process ([#68](https://github.com/mh-anwar/agentsurf/pull/68)).
- Try `agentsurf demo button` for an offline JavaScript example. The README gives separate setup, verification and removal instructions for Claude Code and Codex ([#56](https://github.com/mh-anwar/agentsurf/pull/56)).
- In interactive Chrome, a click right after a fill waits up to three seconds for a missing suggestion ([#60](https://github.com/mh-anwar/agentsurf/pull/60)).
- When a widget replaces a text input during automatic typing, Chrome stops sending keys to the removed input and can retry the same field in one insertion ([#61](https://github.com/mh-anwar/agentsurf/pull/61)).
- Run the local examples in `bench/local-tasks.ts` and `bench/dynamic-pages.ts` from a source checkout to measure calls, output size and completion.
- Continue through long find results and keep table headers with the rows they describe.
- Reopen relative HTML files after the temporary server stops. For a saved session that has expired, open the original file again before interacting.
- Controls labelled `Preview file transfer` or `Cancel file transfer` no longer trigger transfer approval from the label alone. Financial fields and transfer destinations still get checked.
- Use `agentsurf help extension` or `agentsurf help native-messaging` to check which parts of an extension can be previewed as a page.
- Try experimental single-document Firefox sharing on a local Linux desktop with a private pairing dialog. Paired Chromium profiles ask before using a new site. Browser helper reuse respects the desktop and SSH environment.

### Upgrading from 0.7.0

After publication, run `npx -y agentsurf@0.8.0 setup --dry-run` and check the client list.
If you used setup, repeat it without `--dry-run`, keeping any previous `--agent` selection.
For a global install, run `npm install -g agentsurf@0.8.0`. For a pinned MCP command, update its package version.
If you use Codex, run setup again so that it waits long enough for your answers.
Restart the client and run `agentsurf demo button` with the updated installation.
Expect a new approval prompt when a paired Chromium profile visits a new site.
See the [Firefox instructions](docs/FIREFOX.md) for optional pairing.

Yggdrasil is optional. If you use it, **update it to 0.2.0 or later**.
Close old sessions before upgrading both tools. Saved Yggdrasil sessions start fresh, so sign in again.
After `ygg agents allow`, start a new session. If AgentSurf restarts or releases the tab, resume with the original agent name, for example `agent('codex'); view()`.

To opt in, install Yggdrasil with `ygg surface` available, connect your password manager and open **Requests** in `ygg open` or start `ygg approve`.
Review the [sign-in and storage guidance](README.md#sign-in-with-yggdrasil) before approving the connection.
Leave `AGENTSURF_YGG_AGENT` unset for manual sign-in. Setting it enables automatic sign-in and selects Chromium by default.
