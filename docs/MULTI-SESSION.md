# Test one account on two devices

Use `fork()` once the first page has finished signing in. The second device starts
with a blank page, a copy of the account cookies and local storage, and its own
browser context. Both devices can use the same account at the same time.

This example assumes a synthetic app where **Enter demo** signs in, the account
page shows **North team**, and each device saves a local draft.

```ts
import { test } from 'node:test';
import { chromium, createSurfTest } from 'agentsurf/test';

test('local drafts stay on each device', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const desktop = await createSurfTest(browser, {
    allowPrivate: true,
    context: { baseURL: 'http://127.0.0.1:3000' },
  });
  await desktop.page.goto('/');
  await desktop.surf("click('Enter demo'); expect('North team')");

  const phone = await desktop.fork({
    allowPrivate: true,
    context: { viewport: { width: 390, height: 844 } },
  });
  await phone.page.goto('/account');
  await Promise.all([
    desktop.surf("fill('Draft', 'Desktop copy')"),
    phone.surf("expect('North team'); fill('Draft', 'Phone copy')"),
  ]);
  await desktop.surf("expect(label='Draft', value='Desktop copy')");
  await phone.surf("expect(label='Draft', value='Phone copy')");
});
```

- **What gets copied?** The live context's cookies and local storage for all
  origins, kept in memory. Pass `indexedDB: true` to `fork` if the app stores
  account state there. Treat both fixtures as signed in. A server-side logout
  can invalidate the account on both devices.
- **What stays separate?** Tabs, session storage, routes, permissions, approvals,
  and later changes to browser storage. The child inherits only `baseURL` from
  the parent's context settings. Pass any other settings in `context`. Opt in to
  local server access or [mock actions](LOCAL-TESTS.md) separately for each fixture.
  A bare `await desktop.fork()` blocks `surf` navigation to loopback addresses,
  even if the parent allowed them.
- **When is the copy made?** Each fixture processes `surf()` and `fork()` in call
  order. Await direct `page` and `context` work before forking. For example,
  await the response that sets a cookie if sign-in continues in the background.
  `js()` and `peek()` run on that fixture's attached page. Use
  `await phone.surf("peek('document.title')")` to read its title.
- **Who owns each device?** Closing one fixture waits for its queued calls and
  leaves the other running. In a shared worker, register `t.after(desktop.close)`
  and `t.after(phone.close)` in each test. Here the browser belongs to a single
  test, so closing it releases both devices.

Typed fixtures reject `rehearse()` and `rehearse=1` before running a batch,
including calls to saved programs. Use native Chrome sessions for rehearsal.

To start as a guest, call `createSurfTest(browser)` again. To use the native
API without a Playwright dependency, see [native sessions](GUIDE.md#native-typescript-sessions).
