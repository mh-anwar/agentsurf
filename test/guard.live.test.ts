// Consequential steps on live pages: a click, Enter or a choice in a script engine (ghost, Lightpanda, Chrome) goes to
// the guard's step check as a wire submit does, so a checkout's "Place order" is refused until the user confirms it,
// whichever engine has the page. Ordinary clicks (links, "Show more", "Add to cart", a search) still go straight
// through. Each case runs against a local shop that records every POST it receives.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createRuntime, type RuntimeImpl } from '../src/runtime.ts';
import { createJar, createWireEngine, encodeForm } from '../src/net/index.ts';
import { createGuard, defaultPolicy } from '../src/guard/index.ts';
import { MemoryStore } from '../src/store/index.ts';
import { readBody, mineEmbedded } from '../src/readers/index.ts';
import { createGhostEngine } from '../src/engines/ghost/index.ts';
import { createChromeEngine, findBrowser } from '../src/engines/chrome/index.ts';
import { createLightpandaEngine } from '../src/engines/lightpanda/engine.ts';
import { findLightpanda } from '../src/engines/lightpanda/binary.ts';
import type { Engine } from '../src/types.ts';

const fallback = join(homedir(), '.cache', 'agentsurf-lightpanda', '1.0.7', 'lightpanda-x86_64-linux');
const LP = findLightpanda(process.env)?.path ?? (existsSync(fallback) ? fallback : undefined);

const page = (body: string) => `<!doctype html><html><head><title>Shop</title></head><body><main><h1>Shop</h1>${body}</main></body></html>`;
const post = (path: string, label: string) =>
  `<button onclick="fetch('${path}',{method:'POST',body:'x'}).then(()=>document.querySelector('main').insertAdjacentHTML('beforeend','<p>Done: ${label}</p>'))">${label}</button>`;

const PAGES: Record<string, string> = {
  '/form': page(`<form method="post" action="/checkout/place"><label>Name <input name="name"></label><button>Place order</button></form>`),
  '/pay': page(`<p>Total $42</p>${post('/api/charge', 'Pay $42')}`),
  '/send': page(`<p>To: Sam</p>${post('/api/p2p', 'Send money')}`),
  '/icon': page(
    `<p>Cart total $42</p><button aria-label="Place order" onclick="fetch('/api/o',{method:'POST'}).then(()=>document.querySelector('main').insertAdjacentHTML('beforeend','<p>Done</p>'))"><svg width="10" height="10"><rect width="10" height="10"/></svg></button>`,
  ),
  '/enter': page(`<form method="post" action="/api/step2"><label>Card number <input name="cardnumber"></label><label>CVC <input name="cvc"></label><button>Continue</button></form>`),
  '/continue': page(`<div><label>Card number <input id="cc" autocomplete="cc-number"></label><label>Security code <input id="cvv"></label>${post('/api/next', 'Continue')}</div>`),
  '/select': page(`<label>Account actions <select onchange="fetch('/api/act',{method:'POST',body:this.value})"><option>Choose…</option><option>Delete account</option></select></label>`),
  '/browse': page(
    `<p><a href="/orders">Your orders</a></p><p id="more" hidden>More items here</p><button onclick="document.getElementById('more').hidden=false">Show more</button>` +
      post('/api/cart', 'Add to cart') +
      `<form action="/search"><label>Search <input name="q"></label><button>Go</button></form>`,
  ),
  '/orders': page('<p>No orders yet</p>'),
  '/search': page('<p>Results</p>'),
};

let srv: Server;
let base = '';
const posts: string[] = [];

before(async () => {
  srv = createServer((req, res) => {
    const path = new URL(req.url!, 'http://x').pathname;
    if (req.method === 'POST') {
      posts.push(path);
      req.resume();
      return void res.writeHead(200, { 'content-type': 'text/html' }).end(page(`<p>Order placed</p>`));
    }
    const html = PAGES[path];
    if (!html) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/html' }).end(html);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
after(() => srv?.close());

const ENGINES: { tier: 'ghost' | 'lightpanda' | 'chrome'; make?: () => Engine; skip: string | false }[] = [
  { tier: 'ghost', make: () => createGhostEngine(), skip: false },
  { tier: 'lightpanda', make: () => createLightpandaEngine({ bin: LP }), skip: !LP ? 'lightpanda is not installed' : false },
  { tier: 'chrome', make: () => createChromeEngine({ noSandbox: false }), skip: !findBrowser() ? 'no Chromium' : false },
];

/** [page, the program after open(), what the guard should call it, only on this engine] */
const CONSEQUENTIAL: [string, string, RegExp, string?][] = [
  ['/form', "fill('Name', 'Sam'); click('Place order')", /purchase/],
  ['/pay', "click('Pay $42')", /payment/],
  ['/send', "click('Send money')", /transfer/],
  ['/icon', "click('Place order')", /purchase/],
  ['/enter', "fill('Card number', '4111111111111111'); fill('CVC', '123'); press('Enter', 'CVC')", /payment/],
  ['/continue', "fill('Card number', '4111111111111111'); fill('Security code', '123'); click('Continue')", /payment/],
  ['/select', "select('Account actions', 'Delete account')", /deletion/],
  // found by the in-page locator (Chrome), not through the page view
  ['/pay', "click('Pay $42', in='main')", /payment/, 'chrome'],
];

for (const e of ENGINES) {
  describe(`consequential steps in ${e.tier} need a confirmation`, { skip: e.skip }, () => {
    let rt: RuntimeImpl;
    let n = 0;
    before(() => {
      const policy = defaultPolicy('local');
      rt = createRuntime({
        store: new MemoryStore(),
        engines: { wire: createWireEngine({ polite: false }), [e.tier]: e.make!() } as never,
        createJar,
        createGuard: (st) => createGuard(policy, st),
        encodeForm,
        readBody,
        mineEmbedded,
      });
    });
    after(() => rt?.close());

    for (const [path, prog, kind, only] of CONSEQUENTIAL) {
      if (only && only !== e.tier) continue;
      it(`${path}: ${prog} is refused, then runs once confirmed`, async () => {
        const s = `${e.tier}-${++n}`;
        const from = posts.length;
        const refused = await rt.run(s, `engine('${e.tier}'); open('${base}${path}'); ${prog}`);
        assert.equal(refused.ok, false, refused.text);
        assert.match(refused.text, kind);
        const token = /confirm\('([0-9a-f]{8})'\)/.exec(refused.text)?.[1];
        assert.ok(token, refused.text);
        assert.deepEqual(posts.slice(from), [], 'nothing reached the server');
        const last = prog.split('; ').at(-1)!;
        const done = await rt.run(s, `confirm('${token}'); ${last}; wait(200)`);
        assert.equal(done.ok, true, done.text);
        assert.equal(posts.length, from + 1, `one POST after the confirmation: ${posts.slice(from)}`);
        // the token was spent: the same step again is refused
        const again = await rt.run(s, last);
        assert.equal(again.ok, false, again.text);
      });
    }

    it('ordinary clicks go straight through: a link, Show more, Add to cart, a search', async () => {
      const from = posts.length;
      const r = await rt.run(
        `${e.tier}-browse`,
        `engine('${e.tier}'); open('${base}/browse'); click('Show more'); expect('More items here'); click('Add to cart'); expect('Done: Add to cart'); fill('Search', 'socks'); press('Enter', 'Search'); expect('Results'); open('${base}/browse'); click('Your orders'); expect('No orders yet')`,
      );
      assert.equal(r.ok, true, r.text);
      assert.deepEqual(posts.slice(from), ['/api/cart']);
    });
  });
}

describe('what a step sends', () => {
  const S = 'https://shop.example';
  const card = ['cardNumber', 'cc-exp', 'cvc'];
  it('a card form makes any submit a payment; its coupon, back and cancel buttons stay ordinary', async () => {
    const { classifyStep } = await import('../src/guard/actions.ts');
    assert.equal(classifyStep({ verb: 'click', origin: S, label: 'Continue', fields: card })?.kind, 'payment');
    assert.equal(classifyStep({ verb: 'submit', origin: S, label: 'Next', dest: S + '/api/v2/step', method: 'POST', fields: ['billing[card_no]'] })?.kind, 'payment');
    for (const label of ['Apply coupon', 'Back', 'Cancel', 'Save card for later']) assert.equal(classifyStep({ verb: 'click', origin: S, label, fields: card }), null, label);
    assert.equal(classifyStep({ verb: 'click', origin: S, label: 'Continue', fields: ['amount', 'recipient_iban'] })?.kind, 'transfer');
    assert.equal(classifyStep({ verb: 'click', origin: S, label: 'Continue', fields: ['amount'] }), null);
    assert.equal(classifyStep({ verb: 'submit', origin: S, label: 'Sign in', dest: S + '/login', method: 'POST', fields: ['email', 'password'] }), null);
  });
});
