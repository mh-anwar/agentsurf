# Chrome request interception: why it is on, and how far it is narrowed

Before: `Fetch.enable {patterns:[{urlPattern:'*'}]}` in `src/engines/chrome/page.ts` paused every request of every
page in Node (one CDP round trip each, ~0.05-0.25 s per suite, plus CPU).

## Every reason interception is on (`ChromePage.onPaused`, `onAuth`)

| # | Reason | Needs pausing? | Can it be narrowed? |
|---|--------|----------------|---------------------|
| 1 | Main-document guard: `checkUrl(open/redirect/submit)`, 204 on refusal, preapproved URLs | Yes, Document requests | Pattern `resourceType: Document` |
| 2 | Navigation reshaping (`navOverride`: POST body, headers) | Yes, Document | Same pattern |
| 3 | Subresource guard: `checkUrl(sub)` once per origin (allow/deny lists, scheme, credentials, internal names, DNS to private/metadata addresses) | Yes, every type (an `<img>` or `fetch()` to 169.254.169.254 is a blind request). The verdict needs DNS, so a static `Network.setBlockedURLs` list cannot replace it; Network events fire after the request is sent | **No** while a real guard is attached |
| 4 | Dropped types: Font, Media, TextTrack, Ping, CSPViolationReport, Prefetch, Image when images are off | Yes (no browser-side switch per type) | Pattern per `resourceType` |
| 5 | Tracker hosts (`TRACKER_HOSTS`, `blockHosts`) | No: pure host match | In the narrowed mode only: `Network.setBlockedURLs` for the exact host (`http://host/*`, `https://host/*`, anchored), and a Fetch pattern `*://*.host/*` for subdomains (paused, matched by the parsed host in Node). Under full interception: in Node as before |
| 6 | `route()` mocks / aborts / delays | Yes, any URL a pattern may match | Full interception while a route exists |
| 7 | `auth()` basic-auth answers (`Fetch.authRequired`, `handleAuthRequests`) | Yes | Full interception while `net.auth` is set (we do not rely on patterns scoping `authRequired`) |
| 8 | Downloads | No (`Browser.setDownloadBehavior` + `Page.downloadWillBegin`) | n/a |
| 9 | Popups (`pool.ts`, closing windows) | Separate session, unaffected | n/a |
| 10 | The bytes of a PDF opened as a page (`keepPdf`): asked later, Chrome gives its viewer's HTML. They are never fetched a second time: `Network.loadNetworkResource` is not intercepted, so its redirects would go round the guard (`test/chrome.pdf.test.ts`) | Yes, Document **responses**, one more round trip per document | Pattern `resourceType: Document, requestStage: Response` |

`Network.*` (requests, HAR, settle logic) is independent of Fetch and unchanged.

## Change

New `src/engines/chrome/intercept.ts` (pure): `fetchPatterns`, `interceptAll`, `trackerBlockPatterns`, `hasExoticHosts`.
`ChromePage.begin()` now calls `syncInterception(ctx)` on every call (cheap when nothing changed; re-issues
`Fetch.enable` / `Network.setBlockedURLs` only when the signature differs, so route()/auth() added mid-session take
effect on the next call). `init()` still starts with `*` (`ALL_REQUESTS`), so nothing loads un-narrowed before the
session's guard is known; the page's remembered signature starts as that same list, so a page under a real guard
never re-sends `Fetch.enable`.

Modes:
- Real guard attached (always, in production: `createGuard`): `*` as before, and trackers refused in Node as before
  (no browser block list: it would also refuse a top-level navigation to a tracker host, which this mode lets
  through). **Security is unchanged by design**: the per-origin subresource SSRF/deny check cannot be moved off the
  request path.
- The guard object `permissiveGuard()` made (tests; marked by identity, `markPermissive` / `isPermissive` in
  src/types.ts, so a wrapper such as `{ ...guard, checkUrl }` that may check more counts as enforcing) and no
  routes/auth: only Document + dropped types are paused, plus `*://*.tracker/*` for tracker subdomains; the exact
  tracker hosts go to the browser's block list. This is where the round trips disappear.
- Any `route()`, `auth()` or a tracker host that is not a plain domain: `*`, tracker blocking in Node as before.

## Behaviour changes

- Guard: none. Every check that ran still runs; permissive guards allowed everything anyway.
- Narrowed mode only: the tracker block list also refuses a top-level navigation to an exact tracker host
  (`net::ERR_BLOCKED_BY_CLIENT`); previously main documents were exempt from the tracker rule. A navigation to a
  tracker subdomain is paused and let through, as before. With a real guard nothing changed.
- Block patterns are anchored (scheme + exact host at the start of the URL): a glob such as `*://*.host/*` would also
  refuse `https://site/r?u=https://x.host/`, since CDP's `*` spans `/`. Subdomains are therefore paused instead, and a
  URL that only names a tracker in its path is let through by Node's host check.
- `counters.trackers` no longer counts browser-refused requests (it is only ever incremented, nothing reads it).
- Playwright engine untouched.

## Limits / future

Real saving in production needs a cheaper subresource guard (e.g. a Chrome-side DNS rule rejecting private ranges, or
`--host-resolver-rules` plus a proxy that applies `makeSsrfLookup`); that is a larger change and not done here.

## TEST PLAN (not run here: owner rule, no browser/e2e)

1. Pure: `node --test test/chrome.intercept.test.ts` (run, passes), `npx tsc --noEmit` (passes).
2. Guard tests that must still pass (non-browser): `test/guard.ssrf.test.ts`, `guard.policy.test.ts`,
   `guard.actions.test.ts`, `guard.flow.test.ts`, `guard.secrets.test.ts`, `guard.inject.test.ts`, `guard.botauth.test.ts`.
3. Browser tests touching the changed path: `chrome.netcontrol.test.ts` (routes, auth, headers: full-interception path),
   and the chrome SSRF/subresource guard cases in the fixture suite (refused sub-origin notes, 204 on blocked navigation).
4. Fixture check: page loading a script/image from `googletagmanager.com` and a tracker `fetch()`: request count shows
   them refused (`ERR_BLOCKED_BY_CLIENT`), no console "problem" for them; add `route('*googletagmanager*', status=200)`
   and confirm the route answers (blocklist must be lifted); `route(off=1)` restores blocking.
5. Timing A/B: scoreboard/fixture suite with `permissiveGuard` (or a counter on `Fetch.requestPaused` events) before vs
   after; expect paused events to drop to documents + dropped types in the permissive mode and trackers to vanish from
   Node in the guard mode.
6. Verify the assumption that `Fetch.authRequired` fires only under full interception is covered (auth sets `*`), and
   that a pre-`begin()` load window does not exist for reused pages.
