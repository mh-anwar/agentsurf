# handoff() by link: a design (2026-12-24)

Design only; nothing here is built. **Short answer:** possible, and both clients tested can show such a link. But a bare
one-time link is not enough: the MCP specification forbids it, and it would be remote control of a signed-in page for whoever
opens it first. Build it only with a second check (a number shown on the phone, typed into the client), only on a network the
user already has (a tailnet or their own address), and off by default. It suits sign-in **codes**, not passwords or passkeys.

*Verified* means run here or read in the specification. *Reported* means a product's own documentation. *Inference* is marked.

## What it is for

A page in agentsurf's windowless browser wants a code from an SMS or an app. Today `handoff()` says that nobody can see the page
and points to `engine('mine')`, the user's own browser. That stays the better answer at a desk. The link is for an agent on
a server and a person with only a phone.

## How it would go

1. `handoff('Enter the code from your bank')` stops the run, as a purchase question does (`src/guard/ask.ts`), with a **URL question**.
2. The person opens the link. The page shows agentsurf's name, the site's address, the task, and one button, "Open". Loading the
   page does nothing: chat apps and mail scanners load links by themselves. Pressing "Open" uses the link up.
3. The phone shows a **two-digit number**, and nothing of the page yet. The client asks a second question: "Which number does your
   phone show?" The right number opens the view; a wrong one ends the handoff.
4. The phone shows the tab as a live picture, with a keyboard field, tap and scroll. Above it, always: the real address of
   the tab, the time left, "Stop".
5. "Done" ends the view, and the run goes on with the new page. The agent learns that something was done, not what was typed.

## What the specification demands (verified)

From [Elicitation, 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation):

- Servers "MUST NOT provide a URL which is pre-authenticated to access a protected resource". A link that opens a signed-in page is that.
- The server "MUST verify the identity of the user who opens the URL before accepting information".
- Secrets must not be asked for in a form. Typing the code into the *page* respects this; typing it into the client would not.
- `accept` only means the person agreed to open the link. When it is finished is for the server to know.

The number in step 3 answers the first two: the link alone opens nothing, and the person at the client proves they hold the phone.

## Threat model

What is protected: the signed-in tab, what is typed, and the user's network. Worst case: a stranger acts as the user on their bank.

| Threat | What stops it | What is left |
|:--|:--|:--|
| Someone else gets the link (a log, a shared screen, chat history) | 128 random bits; 2 minutes to open; one use; the number | The thief opens it first: the user finds it used, is shown no number, and ends it |
| The thief also gets the number accepted | They see a number, but it must be typed into the user's client | The user is talked into reading out a stranger's number |
| **The agent opens the link itself** (it has a shell) | The link goes to the client, never into a tool result; the number goes back beside the arguments, where the agent cannot write | An agent that can read the client's own files or screen |
| Link previews and scanners | Loading does nothing; the secret sits after `#`, so it reaches no server log | none known |
| A page made to look like the bank | The tab's real address stands outside the picture; the task is marked as the agent's words | People read addresses badly |
| A page that attacks the viewer | The phone gets pixels only, never the page's HTML; strict content policy, no framing | Flaws in the phone's image decoder |
| Reaching more than the tab | No address bar, new tabs, downloads, uploads or clipboard; the guard still checks every address | A tap can follow a link inside the tab |
| The typed code reaches the model | Fields touched during the handoff are masked in the page view, `js()`, network log, HAR and pictures; no agent step runs meanwhile | The site prints the code back in its text: the exact string is masked there too |
| The tunnel's operator reads along | Only the user's own network by default | With a public tunnel its operator can see picture and typing |
| It is left open | 5 minutes in all, one viewer; it ends with the run, the client or the server | |

**A cost no mechanism removes:** it teaches people to type a bank's code into a page that is not the bank's. Hence off by default,
codes only, and wording that says so.

## What will not work

- **Passkeys and security keys** are tied to the site's address, and the phone is on ours. (*Inference* from how WebAuthn works.)
- **Password managers** and the phone's code suggestions may not offer to fill in, for the same reason. Passwords belong in `login()`.
- **Bot checks** still see a windowless browser on a server's address; a person's taps may not be enough.

## Reaching the phone

| Way | Who can reach it | Verdict |
|:--|:--|:--|
| `localhost` | this machine | only when person and server share it, where `engine('mine')` is better |
| Home network, plain HTTP | everyone on it, unencrypted | no |
| [Tailscale Serve](https://tailscale.com/kb/1312/serve) | the user's tailnet, HTTPS, "Available within your tailnet"; adds headers naming the user | **first choice**; the name can replace the number |
| The user's own address (`AGENTSURF_HANDOFF_URL`) | as they set it up | yes, HTTPS required |
| [Cloudflare quick tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/) | the internet | never by itself: "for testing and development", no uptime guarantee, no server-sent events |
| A relay of ours, encrypted end to end | the internet | later, if ever: a service to run and to defend |

agentsurf must never open a tunnel or change a network setting unasked. If no way is configured, `handoff()` says what it says today.

## Clients

| Client | Link question | How we know |
|:--|:--|:--|
| Claude Code 2.1.358, terminal | shows message and full address: "Open in browser", "I'm done, continue", "Decline" | verified with a throwaway server, 2026-07-28 over stdio |
| Codex 0.180.0 | passes message and address to its app; `accept` comes back | verified through its app-server; its terminal screen for links was not looked at |
| VS Code (Copilot) | yes, during an active turn; cancelled in Autopilot | [reported](https://code.visualstudio.com/api/extension-guides/ai/mcp) |
| Cursor | "Elicitation: Supported", link mode not named | [reported](https://cursor.com/docs/mcp) |
| Zed | not yet | [reported](https://zed.dev/docs/ai/mcp) |
| Claude Code in the cloud | a card with "Open link" and "I'm done, continue" | [reported](https://code.claude.com/docs/en/mcp) |

Two consequences:

- "Open in browser" opens it on the machine the client runs on, not on the phone. The text must say "open this on your phone".
  A QR code needs a place to be drawn, which the question does not have.
- **No fallback that prints the link.** The gaps report suggested one. Printed, the link lands in the model's context and
  the transcript, and the agent could open it. A client without link questions gets today's answer.

## Effort: L

| Part | Size | Notes |
|:--|:--|:--|
| Question kinds `link` and `number` beside `approval` | S | the waiting run, time limit and `requestState` exist (`src/server/mcp.ts`) |
| Small web server: link, number, one viewer, limits | M | its own port; `agentsurf serve` with several workers is left out |
| Picture out, touch and text in, over CDP | M | `Page.startScreencast`, `Input.*`; real browsers only |
| The phone page | M | zoom, keyboard, weak links; try on iOS and Android |
| Masking everything the agent could read afterwards | M | the riskiest part: page view, `js()`, HAR, network log, pictures, session record |
| Tests and an outside security review | M | below |

## Proof before it ships

- Ten local sign-ins that ask for a code, with a scripted person: finished or not, against today.
- The typed code is searched for in every output, log, HAR, picture text and session record. One hit is a failure.
- Attacks: the link opened twice, by a preview bot, after its time, with a wrong number, by an agent with a shell, by a second
  viewer; the client gone; the server restarted.
- Five people with their own phones: do they notice when the address shown is not the site they expected?

## Recommendation

Do not build it yet. Merge the held request (hill/safe-writes) first: both stop a run on a live page and should share that code.
Then build it for a tailnet or the user's own address only. If most users work at a desk, `engine('mine')` serves them better
at no new risk; count how often `handoff()` fails for want of a window before starting.
