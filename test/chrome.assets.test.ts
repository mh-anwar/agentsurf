import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CdpSession } from '../src/engines/chrome/cdp.ts';
import { createChromeEngine, findBrowser } from '../src/engines/chrome/index.ts';
import { serve } from './ghost.helpers.ts';
import { makeCtx } from './chrome.helpers.ts';

test('an intercepted image arriving before the navigation event is recoverable', { skip: !findBrowser() }, async t => {
  const site = await serve({
    '/': '<link rel="icon" href="data:,"><main>Card<img src="/photo.svg" alt="Card image"></main>',
    '/photo.svg': (_, res) => {
      res.setHeader('Content-Type', 'image/svg+xml');
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"></svg>');
    },
  });
  t.after(site.close);
  // Hold only the commit callback until the image has received its placeholder.
  // The actual page, network, interception and real image retry run in Chrome.
  const { on, send } = CdpSession.prototype;
  let deliver: (() => void) | undefined;
  let reordered = false;
  t.mock.method(CdpSession.prototype, 'on', function(this: CdpSession, name: string, handler: (p: any) => void) {
    if (name !== 'Page.frameNavigated') return on.call(this, name, handler);
    return on.call(this, name, p => {
      if (p.frame.url === site.url + '/') deliver = () => handler(p);
      else handler(p);
    });
  });
  t.mock.method(CdpSession.prototype, 'send', function(this: CdpSession, name: string, args?: Record<string, unknown>, timeout?: number) {
    if (name === 'Fetch.fulfillRequest' && args?.body && deliver) {
      deliver();
      deliver = undefined;
      reordered = true;
    }
    return send.call(this, name, args, timeout);
  });

  const engine = createChromeEngine({ images: false, noSandbox: false });
  t.after(() => engine.close());
  const ctx = makeCtx('early');
  await engine.open(ctx, { url: site.url + '/' });
  assert.ok(reordered);
  assert.deepEqual(site.hits, ['GET /']);
  const width = await engine.act(ctx, { do: 'js', code: 'document.images[0].naturalWidth' });
  assert.equal(String(width.value), '300');
  assert.deepEqual(site.hits, ['GET /', 'GET /photo.svg']);
});
