// Do live shops still publish tools the way src/engines/chrome/webmcp.ts reads them? Opt-in: it opens real sites.
//   AGENTSURF_LIVE_TESTS=1 node --test test/webmcp.live.test.ts
// When this fails, a shop or the browser changed: the message says which of the names the page has now
// (docs/research/WEBMCP.md has the names and how to look). One page per shop, one read-only call, nothing in a cart.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createAgentsurf } from '../src/index.ts';

const live = process.env.AGENTSURF_LIVE_TESTS === '1';
const SHOPS = ['www.wyze.com', 'www.allbirds.com', 'www.tentree.com'];
const NAMES = `JSON.stringify({toolManager: typeof window.toolManager, ToolSource: typeof window.ToolSource, 'document.modelContext': typeof document.modelContext, 'getTools': typeof document.modelContext?.getTools, 'executeTool': typeof document.modelContext?.executeTool, tokens: document.querySelectorAll('meta[http-equiv="origin-trial" i]').length, title: document.title})`;

let rt: Awaited<ReturnType<typeof createAgentsurf>>;
before(async () => {
  if (live) rt = await createAgentsurf({ store: 'memory:', atlas: false });
});
after(() => rt?.close());
const run = async (s: string, p: string) => (await rt.run(s, p)).text;

for (const shop of SHOPS) {
  test(`${shop} publishes tools and agentsurf reads them`, { skip: !live && 'set AGENTSURF_LIVE_TESTS=1' }, async () => {
    const plain = await run(`${shop} wire`, `open('https://${shop}/')`);
    const list = await run(shop, `engine('chrome'); open('https://${shop}/'); tools()`);
    const now = `${shop} changed, was refused, or the browser did. The page has now: ${await run(shop, `peek(${JSON.stringify(NAMES)})`)}\ntools() said: ${list.slice(-600)}`;
    assert.match(plain, /this page offers tools/, `${shop}: a normal open() says nothing about tools: ${plain.slice(0, 300)}`);
    for (const name of ['search_catalog', 'get_product', 'create_cart', 'update_cart', 'get_cart']) assert.match(list, new RegExp(`^${name}\\(`, 'm'), `no ${name}. ${now}`);
    if (shop === SHOPS[0]) {
      const r = await run(shop, "call('search_catalog', query='camera')");
      assert.match(r, /search_catalog answered[^\n]*\n[\s\S]*ProductVariant\/\d+/, `search_catalog no longer answers as it did: ${r.slice(0, 600)}\n${now}`);
    }
  });
}
