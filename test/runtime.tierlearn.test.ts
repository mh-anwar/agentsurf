// What the atlas learns about a page's starting tier stays with the pages it was learned on: a few script-built pages
// do not send a site's static pages to the browser, and a redirect does not teach the site it lands on.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRuntime, type RuntimeImpl } from '../src/runtime.ts';
import { createJar, createWireEngine, encodeForm } from '../src/net/index.ts';
import { createGuard, defaultPolicy } from '../src/guard/index.ts';
import { MemoryStore } from '../src/store/index.ts';
import { createAtlas } from '../src/atlas/index.ts';
import { readBody, mineEmbedded } from '../src/readers/index.ts';
import { parseHtml } from '../src/parse.ts';
import type { Engine, Loaded, Tier } from '../src/types.ts';

// a short scripted page: wire sees an empty mount point, the light engine a heading and nothing else; chrome reads it
const SHELL = '<!doctype html><html><head><title>App</title><script src="/app.js"></script></head><body><div id="root"></div></body></html>';
const STATIC = `<!doctype html><html><head><title>About</title></head><body><main><h1>About us</h1><p>${'We make kettles and toasters. '.repeat(30)}</p></main></body></html>`;

const servers: http.Server[] = [];
let site = '';
let other = '';
const opened: { tier: Tier; url: string }[] = [];

function fake(tier: Tier): Engine {
  return {
    tier,
    available: async () => true,
    async open(_ctx, req): Promise<Loaded> {
      opened.push({ tier, url: req.url });
      // the redirect is followed in every engine, as a browser would
      const url = req.url === `${other}/go` ? `${site}/app/landing` : req.url;
      const scripted = new URL(url).pathname.startsWith('/app');
      const main = scripted && tier !== 'chrome' ? '<main><h1>Loading</h1></main>' : `<main><h1>Read by ${tier}</h1><p>${'content '.repeat(60)}</p></main>`;
      const html = `<!doctype html><html><head><title>${tier}</title><script src="/app.js"></script></head><body>${main}</body></html>`;
      return { url, status: 200, method: 'GET', contentType: 'text/html', doc: parseHtml(html), bytes: html.length, ms: 5 };
    },
    live: () => true,
    release: async () => {},
    close: async () => {},
  };
}

async function serve(handler: http.RequestListener): Promise<string> {
  const s = http.createServer(handler);
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

function mk(atlas: ReturnType<typeof createAtlas>): RuntimeImpl {
  const policy = defaultPolicy('local');
  return createRuntime({
    store: new MemoryStore(),
    engines: { wire: createWireEngine({ polite: false }), ghost: fake('ghost'), chrome: fake('chrome') } as never,
    createJar,
    createGuard: (s) => createGuard(policy, s),
    encodeForm,
    readBody,
    mineEmbedded,
    atlas,
  });
}

const runtimes: RuntimeImpl[] = [];
before(async () => {
  site = await serve((req, res) => {
    const p = new URL(req.url!, 'http://x').pathname;
    res.writeHead(200, { 'content-type': 'text/html' }).end(p.startsWith('/app') ? SHELL : STATIC);
  });
  other = await serve((req, res) => {
    const p = new URL(req.url!, 'http://x').pathname;
    if (p === '/go') return void res.writeHead(302, { location: `${site}/app/landing` }).end();
    res.writeHead(200, { 'content-type': 'text/html' }).end(STATIC);
  });
});
after(async () => {
  await Promise.all(runtimes.map((r) => r.close()));
  for (const s of servers) s.close();
});

let n = 0;
async function tierOf(rt: RuntimeImpl, url: string): Promise<Tier[]> {
  const at = opened.length;
  const r = await rt.run('tl' + ++n, `open('${url}')`);
  assert.equal(r.ok, true, r.text);
  return [r.stats.tier as Tier, ...opened.slice(at).map((o) => o.tier)];
}

test("a site's script-built pages do not send its static pages to the browser", async () => {
  const atlas = createAtlas(new MemoryStore(), { flushEveryMs: 0 });
  const rt = mk(atlas);
  runtimes.push(rt);
  // the scripted page needs chrome every time (wire shell, ghost hollow)
  for (let i = 0; i < 4; i++) assert.equal((await tierOf(rt, `${site}/app/item/${i}`))[0], 'chrome');
  // …and the next page of that kind starts there: what was learned is used
  assert.deepEqual(await tierOf(rt, `${site}/app/item/9`), ['chrome', 'chrome']);
  // a static page of the same site still starts (and stays) on the wire
  assert.deepEqual(await tierOf(rt, `${site}/about`), ['wire'], 'the static page was sent to a browser');
  assert.deepEqual(await tierOf(rt, `${site}/`), ['wire']);
});

test('a redirect teaches the URL that was opened, not the site it lands on', async () => {
  const atlas = createAtlas(new MemoryStore(), { flushEveryMs: 0 });
  const rt = mk(atlas);
  runtimes.push(rt);
  // other/go redirects to the site's scripted landing page, in every engine
  for (let i = 0; i < 4; i++) assert.equal((await tierOf(rt, `${other}/go`))[0], 'chrome');
  // the URL that was opened learned it…
  assert.deepEqual(await tierOf(rt, `${other}/go`), ['chrome', 'chrome']);
  // …the site the redirect landed on did not: its pages start on the wire
  assert.deepEqual(await tierOf(rt, `${site}/about`), ['wire'], 'a redirect from another site moved this one to the browser');
  assert.deepEqual(await tierOf(rt, `${site}/app/fresh`), ['chrome', 'ghost', 'chrome'], 'its scripted page starts on the wire and climbs');
});
