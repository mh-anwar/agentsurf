# Share one open Firefox tab

`agentsurf firefox-tab-local` is an experimental Linux launcher with a dedicated Firefox toolbar popup. It works with the page already in front of the person. It has no browser launcher, debugging connection, persistent grant or automatic fallback. The existing `engine('firefox')` Playwright engine and Chromium extension are separate.

## Developer setup

1. For development, use Firefox’s **This Firefox → Load Temporary Add-on** in `about:debugging` and select `firefox/manifest.json` or the unsigned preview XPI. Firefox removes this temporary installation on restart. Permanent Release installations need a [Mozilla-signed XPI](https://extensionworkshop.com/documentation/publish/self-distribution/). The extension uses plain bundled files. To assemble an unsigned test package from the repository root, run `(cd firefox && zip ../AgentSurf-Firefox-preview.xpi manifest.json popup.html popup.js document.js)`.
2. On the owner's Linux desktop, the local agent launches `agentsurf firefox-tab-local` with stdin open. From a checkout with dependencies installed, the entry point is `node src/cli.ts firefox-tab-local`. The launcher requires an unlocked, active local systemd-logind session, a matching Wayland socket or local X11 display, and a system copy of Zenity. It declines headless or SSH launches. It sends a one-use code to the dialog through a private pipe. Closing the dialog before pairing cancels the request.
3. On a regular HTTP or HTTPS page, choose **Share one Firefox tab** in the toolbar, verify the displayed site, enter the code within 90 seconds and click **Share this tab**. Keep the popup open while the local client works. The dialog closes when paired.
4. Choose **Stop sharing** or close the popup at any time. A tab switch, navigation, connection loss or five-minute deadline also ends sharing. Start a fresh process and pair again to continue. Returning a tab leaves it open.

**Embedded hosts only.** The separate `agentsurf firefox-tab` command retains its original private stderr channel for a host with its own trusted pairing UI. The host must isolate stderr from agent output and logs. Never invoke it as a fallback for a failed desktop prompt. Never put a code in chat, a command argument or a prompt.

## Local client

Launch one process per session on the Firefox device. Wait for `{"event":"shared"}` on stdout. Send one JSON object per line on stdin, waiting for a `result` event before each new command. A refused or stale operation returns `ok: false`. Invalid requests return an `error` event. End with `stop` or EOF. The final event is `stopped`.

```jsonl
{"action":"read"}
{"action":"scroll","direction":"down"}
{"action":"read"}
{"action":"click","id":3}
{"action":"stop"}
```

A read offers up to 24 short visible headings, paragraphs, links and buttons for local review. Only **Send this text** returns those items to the client. Use an ID from the latest approved read. Scrolling or clicking invalidates old IDs. Each click needs a separate approval and a fresh check of the original visible element. Only same-origin links and non-form buttons are candidates. Page handlers can still perform unexpected actions, so review each choice. A click that navigates can end the session before a result arrives. Never automatically replay it.

The popup shares the page origin with the paired loopback process for policy checks. The client receives approved labels and action outcomes. The extension omits form controls, editable content, hidden elements, subframes, URL destinations and common secret patterns. Text can still contain private information or hostile instructions. Review it before sending. Treat returned content as untrusted data. The protocol offers no script execution, typing, screenshot, network inspection, storage, cookie or profile access.

Only local mode is supported. The command honors the browser-disable flag, host allow/deny lists and private-address policy. Read-only mode disables clicks. Hosted mode and external policy files fail closed. The temporary extension has no access to privileged Firefox pages, private windows or restricted sites. The focused synthetic checks in `test/firefox-dialog.test.ts` use a fake desktop with no browser or network. The separate checks in `test/firefox-tab.test.ts` use simulated WebExtension APIs with the real loopback protocol.
