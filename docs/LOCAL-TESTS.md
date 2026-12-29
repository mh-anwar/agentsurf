# Testing a checkout or message form on your machine

Use a disposable app that records mock payments or messages locally. Check that its
backend, redirects and integrations use test data and cannot perform real transactions.
An app on localhost may still call a real service.

## A typed browser fixture

Give `createSurfTest` the exact origin of **one** app you control. Use the address
your test server returns, including the port. No confirmation tokens are needed for
its mock actions. A regular fixture still asks for approval, even with
`allowPrivate: true`.

```ts
import { chromium, createSurfTest } from 'agentsurf/test';

// The mock checkout displays “Receipt saved” after its local POST succeeds.
const origin = 'http://127.0.0.1:3000';
const browser = await chromium.launch();
try {
  const checkout = await createSurfTest(browser, { trustedTestOrigin: origin });
  try {
    await checkout.surf(`open('${origin}/checkout'); click('Pay'); expect('Receipt saved')`);
  } finally {
    await checkout.close();
  }
} finally {
  await browser.close();
}
```

Use HTTP or HTTPS with `localhost`, a 127.x.x.x address or `[::1]`. Paths, queries,
credentials, wildcard hosts and lists are rejected. Omit `allowPrivate` when setting
`trustedTestOrigin`. The fixture permits only that origin for `surf` URLs and blocks
direct requests to other origins through the browser's HTTP routing. A different
port, scheme or hostname counts as another origin. Serve scripts, images and the API
at the same origin for these tests. You can still open `about:blank` to reset the
page. A direct `open()` from a blank page to your app follows the same approval
rules as a later visit, even for paths like `/delete`.

The permission belongs to one fixture. A [fork](MULTI-SESSION.md)
needs its own opt-in, for example `await checkout.fork({ trustedTestOrigin: origin })`.
Other fixtures, the CLI and MCP sessions retain their usual approval rules.

Use this only for trusted test code and servers. Browser routing cannot contain an
untrusted app. Redirects can be followed before the browser reports them. WebSockets,
custom routes, direct browser APIs and the server's own connections can also reach
other services. Keep real credentials out of the fixture.

## An existing test file

For a trusted [`.aw` test](GUIDE.md#testing-with-agentsurf), `agentsurf test` already treats the file as
approval for its steps. That applies across origins. Review the file and its target
before running it. Set `AGENTSURF_CONFIRM=consequential` to restore prompts there.
