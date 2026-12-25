# Blocking ads, trackers and pop-ups

Measured 2026-12-25. The question: agentsurf already refused 53 ad and tracker hosts. Does a longer list help an agent?

**The list** (`src/engines/chrome/blocklist.ts`, 220 hosts) is our own. The front pages of 249 sites, drawn at random from the first 10,000 of the [Tranco](https://tranco-list.eu) list N4ZGW without
the sites of any benchmark, were opened in Chromium with the 53 hosts blocked, and what they still loaded from other companies was read by hand. In: hosts that only serve ads, tracking, error and
session recording, or newsletter, survey and push pop-ups. It drops 2,597 of the 24,357 requests those pages still made, on 119 of the 249 sites.

**Left out on purpose:** consent managers, tag managers, A/B tests, bot checks, video players, chat, sign-in and maps. Pages wait for them, or agents need them. A site's own hosts are never dropped
while it is the page that is open. "Sponsored" rows stay: in a shop they are products.

**Result.** The 60 sites of dev-v3 (not used for the list), 53 hosts against 220, in turn, 3 times each on two machines, opened and read in Chrome, no model:

| 360 page loads each | 53 hosts | 220 hosts |
|:--|--:|--:|
| Open and read, mean | 4.12 s | 4.02 s (-0.10 [-0.15, -0.04], faster on 41 of 60 sites) |
| Failed | 0 | 0 |
| Pages that speak of an ad blocker | 4 | 6 |

Every line that was there each time before was looked for after: only "Advertisement - Continue Reading Below", which the page view now leaves out, and three lines that change by themselves were missing.

**How much more there is to get.** The 3,580 hosts of Peter Lowe's list were tried the same way for comparison, on one slower machine: -0.34 s of 5.95 [-0.69, -0.07]. That list is not shipped (its licence is
not ours). Cookie and consent lines are at most 1.6% of what agents read in the dev-v3 runs, newsletter and app prompts 1.3%, ad labels 0.8%, so cleaning pages further saves little.
