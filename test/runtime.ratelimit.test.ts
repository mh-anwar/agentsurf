// A 429 is the site rate limiting us, not a bot wall: it is not escalated to a browser, it is never worded as the
// site refusing automated visitors, and the agent is told how long the site asks it to wait. A challenge page served
// with a 429 (Cloudflare's) is still a wall.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRuntime, type RuntimeImpl } from '../src/runtime.ts';
import { createJar, createWireEngine, encodeForm } from '../src/net/index.ts';
import { detectBotWall } from '../src/net/botwall.ts';
import { createGuard, defaultPolicy } from '../src/guard/index.ts';
import { MemoryStore } from '../src/store/index.ts';
import { readBody, mineEmbedded } from '../src/readers/index.ts';
import { parseHtml } from '../src/parse.ts';
import type { Engine, Loaded, Tier } from '../src/types.ts';

let srv: http.Server;
let base = '';
const opened: Tier[] = [];

function fake(tier: Tier): Engine {
  return {
    tier,
    available: async () => true,
    async open(_ctx, req): Promise<Loaded> {
      opened.push(tier);
      const html = `<!doctype html><html><head><title>${tier}</title></head><body><main><h1>Too many requests</h1></main></body></html>`;
      return { url: req.url, status: 429, method: 'GET', contentType: 'text/html', doc: parseHtml(html), bytes: html.length, ms: 5 };
    },
    live: () => true,
    release: async () => {},
    close: async () => {},
  };
}

let rt: RuntimeImpl;
let bare: RuntimeImpl; // wire only: nowhere to escalate to
before(async () => {
  srv = http.createServer((req, res) => {
    const p = new URL(req.url!, 'http://x').pathname;
    if (p === '/api') return void res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '120' }).end('{"error":"slow down"}');
    if (p === '/page') return void res.writeHead(429, { 'content-type': 'text/html' }).end('<!doctype html><html><head><title>429 Too Many Requests</title></head><body><h1>Too Many Requests</h1></body></html>');
    if (p === '/denied') return void res.writeHead(402, { 'content-type': 'text/html' }).end('<!doctype html><html><head><title>Access blocked</title></head><body><h1>Access blocked</h1><p>HTTP 402</p></body></html>');
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const policy = defaultPolicy('local');
  rt = createRuntime({
    store: new MemoryStore(),
    engines: { wire: createWireEngine({ polite: false }), ghost: fake('ghost'), chrome: fake('chrome') } as never,
    createJar,
    createGuard: (s) => createGuard(policy, s),
    encodeForm,
    readBody,
    mineEmbedded,
  });
  bare = createRuntime({ store: new MemoryStore(), engines: { wire: createWireEngine({ polite: false }) } as never, createJar, createGuard: (s) => createGuard(policy, s), encodeForm, readBody, mineEmbedded });
});
after(async () => {
  await rt.close();
  await bare.close();
  srv.close();
});

test('a bare 429 is not a bot wall; a challenge served with a 429 still is', () => {
  assert.equal(detectBotWall({ status: 429, headers: { 'retry-after': '30' }, text: '{"error":"rate limited"}', mime: 'application/json' }), undefined);
  assert.equal(detectBotWall({ status: 429, headers: {}, text: '<html><title>Too Many Requests</title><h1>Too Many Requests</h1></html>', mime: 'text/html' }), undefined);
  const cf = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
  assert.equal(detectBotWall({ status: 429, headers: { server: 'cloudflare' }, text: cf, mime: 'text/html' }), 'cloudflare');
  assert.equal(detectBotWall({ status: 429, headers: {}, text: '<html><body><div class="g-recaptcha"></div>Please complete the security check</body></html>', mime: 'text/html' }), 'captcha');
});

for (const [path, wait] of [['/api', /wait 120 s|2 min/], ['/page', undefined]] as const) {
  test(`429 on ${path}: reported as rate limiting, not escalated, not called a refusal`, async () => {
    const at = opened.length;
    const r = await rt.run('rl' + path, `open('${base}${path}')`);
    assert.deepEqual(opened.slice(at), [], 'no browser was opened for a rate limit');
    assert.doesNotMatch(r.text, /refuses automated|bot wall/i);
    assert.match(r.text, /rate.limit/i);
    assert.match(r.text, /429/);
    if (wait) assert.match(r.text, wait);
  });
}

test('a short 402 is a block, told as such, and not opened in a browser', async () => {
  assert.equal(detectBotWall({ status: 402, headers: {}, text: '<html><title>Access blocked</title><h1>Access blocked</h1></html>', mime: 'text/html' }), '402 blocked');
  assert.equal(detectBotWall({ status: 402, headers: {}, text: '<html><body><p>' + 'recipe '.repeat(400) + '</p></body></html>', mime: 'text/html' }), undefined);
  const at = opened.length;
  const r = await rt.run('denied', `open('${base}/denied')`);
  assert.deepEqual(opened.slice(at), [], 'a 402 was not escalated to a browser');
  assert.match(r.text, /HTTP 402/);
  assert.match(r.text, /refused the page/);
  assert.doesNotMatch(r.text, /check for humans/);
});

test('429 with nowhere to escalate: still rate limiting, never "refuses automated visitors"', async () => {
  const r = await bare.run('rl-bare', `open('${base}/api')`);
  assert.doesNotMatch(r.text, /refuses automated|bot wall/i);
  assert.match(r.text, /rate.limit/i);
  assert.match(r.text, /wait 120 s|2 min/);
});
