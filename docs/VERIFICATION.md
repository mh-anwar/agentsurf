# What agentsurf verifies

Run `npm run verify` with the project's Node version. CI runs the same command after the type check.
It needs no accounts, browser or external verification service. The [explicit-state checker](../scripts/verify/protocols.ts)
executes production TypeScript and fails on a counterexample. The state counts below include the independent
monitor's history where needed.

## Stored sign-in

The [login controller](../src/guard/login.ts) takes one observation and returns one effect or a terminal
decision. After an effect the runtime locates the fields again. The checker starts at `start` with an
empty effect history and explores all 512 assignments of nine Boolean observations at every reachable
state. The observations cover a challenge, a refusal, origin and destination permission, presence of a
sign-in link, presence of username and password fields, availability of a username, and whether the
last field still matches. A page may change any of these between effects.

For each transition the monitor checks that

- a recognized challenge stops for human verification, and a rejection stops the run
- filling or submitting requires both an allowed page and an allowed form destination
- a submit follows the corresponding fill and requires the field to still match
- no effect repeats and no further action follows the final submission
- a submitted result requires a password submission and a page with no password field.

There are five possible effects. Since an effect cannot repeat, every path ends within five effects
and one terminal decision. The monitor also requires six successful paths covering password-only,
combined and username-first forms, each with or without a preceding sign-in link. The current model
reaches **20 states and 10,240 transitions**.

This proof assumes the observations are accurate at decision time. DOM extraction, changes between
observation and browser dispatch, site scripts, actual network destinations and challenge recognition
are outside the proof. A submission does not establish account ownership. Verify a protected result.
[Browser and HTTP tests](../test/login.test.ts) cover representative integrations, including approval
on a separate origin, a changing form and same-address expiry.

## One-time step approvals

The checker explores two independent [StepGate](../src/guard/actions.ts) instances, each with two
consequential operations, a payment and an account deletion. The four token values are opaque.
At every state each session may receive any of those four values or attempt either operation.
A separate monitor represents expected permissions as a set of session and operation pairs.

The checker restores the gates from their persisted records at each boundary, compares each decision
with the monitor, and requires equal concrete states to have equal remaining permissions. Repeated
confirmations before a use do not accumulate. A successful use consumes the permission. A different
session or operation cannot consume it. The search terminates at a fixed point of **4,225 states and
50,700 transitions**. Merging equal states covers arbitrarily long histories within this finite model.

The model includes serial transitions and restoration from the latest record. It excludes concurrent
writes, old-record rollback, standing policy approvals, human elicitation, more operations than the
pending queue can hold, and the construction or strength of tokens. A confirmation presented again
after use is a new approval in this protocol. The gate cannot prove a human supplied it.

## Checks on the checker

The command must also reject three intentionally unsafe variants. One ignores verification prompts,
one ignores destination permission, and one returns a consumed approval to the queue. The variants
exist only in the verification script. These checks establish that the stated properties distinguish
those faults. They do not prove the rest of agentsurf correct.

## Typed input boundaries

The same command runs a bounded exhaustive check of the typed builder through the production parser.
Each input goes into a positional field value, an assertion option and a search term in a single
three-step program. The parsed verbs, argument counts, option keys, targets and values must match
the expected program exactly.

The check covers each of the 65,536 individual UTF-16 code units (including lone surrogates) and
30,941 strings of zero to four tokens over a 13-token alphabet of delimiters, escapes, spacing and
command fragments. The two sets overlap. Longer strings, the semantics of dynamic selectors, browser
actions, and untrusted raw DSL programs are outside this check.

## Images and fonts during navigation

Chrome can report a paused image or font before the main navigation commits. The checker
runs all 5,040 orderings of one commit and two events per asset (interception and network
notification) for a previous image, a new image and a new font. It exercises the production
asset tracker. Exactly the two new assets must remain available to retry. The next navigation
must clear them.

This covers main-frame events with distinct loader and request IDs. Subframe navigation,
absent network notifications and browser cache behavior are outside the finite model.
A separate Chrome test delays the commit callback until a placeholder is issued and verifies
the real image is retrieved exactly once when JavaScript requests its dimensions.

## Navigation planning

The [navigation checker](../scripts/verify/navigation.ts) enumerates every suffix of zero
through four steps over 16 parsed instructions after an open. An independent monitor
remembers the first browser requirement before a boundary. In all **69,905 programs** the
production planner must return that requirement, or none when the scan stopped first.
The alphabet covers switching tabs, accounts and engines, navigating, clicking a link,
heading and text assertions, a field value that resembles a command, and all six reasons
to select a browser. The model covers these instruction forms only. It cannot predict
a site's event handlers or a future call. [Integration tests](../test/firstopen.test.ts)
exercise engine pins, denied navigation, delayed scripts and a one-use page.
