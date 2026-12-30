// What counts as a write, when two requests are the same one, and what is shown and stored of them (src/writes). Pure.
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { describe, fieldsOf, Ledger, noise as kindOf, outcomeOf, requestKey, safePath, type Leaving } from '../src/writes/index.ts';

const at = 'https://shop.example';
const json = (path: string, body: unknown, more: Partial<Leaving> = {}): Leaving => ({ method: 'POST', url: at + path, body: JSON.stringify(body), contentType: 'application/json', ...more });
const noise = (w: Leaving) => !!kindOf(w, fieldsOf(w).fields);
const same = (a: Leaving, b: Leaving) => {
  const k = requestKey(a, 's');
  return k !== undefined && k === requestKey(b, 's');
};

it('telemetry, autosave and questions sent by POST do not count', () => {
  for (const p of ['/collect', '/api/telemetry', '/v1/track', '/draft/7/autosave', '/api/heartbeat', '/api/search', '/orders/list', '/api/getOrders', '/v1/calculate', '/coupon/validate', '/api/log-event']) assert.ok(noise(json(p, { a: 1 })), p);
  assert.ok(noise({ ...json('/x', {}), beacon: true }));
  assert.ok(noise({ method: 'POST', url: 'https://o1.ingest.sentry.io/api/1/store' }));
  assert.ok(noise(json('/graphql', { query: 'query Cart { cart { id } }' })));
  assert.ok(noise(json('/graphql', { operationName: 'GetOrders', extensions: { persistedQuery: { version: 1 } } })));
});

it('orders, messages, deletions and logins do', () => {
  for (const p of ['/order', '/api/orders', '/checkout', '/cart/add', '/messages', '/login', '/api/o', '/trackers/new', '/listings', '/playlists', '/check-out', '/api/checkOut', '/drafts/12/send']) assert.ok(!noise(json(p, { a: 1 })), p);
  assert.ok(!noise({ method: 'DELETE', url: at + '/api/status' }));
  assert.ok(!noise(json('/graphql', { query: 'mutation PlaceOrder { placeOrder { id } }' })));
  assert.ok(!noise(json('/graphql', { operationName: 'PlaceOrder', extensions: {} })));
});

it('the same request: clocks, tokens and random ids are left out', () => {
  const order = (x: object) => json('/order', { item: 'mug', qty: 1, ...x });
  assert.ok(same(order({ ts: Date.now(), requestId: crypto.randomUUID() }), order({ ts: Date.now() + 5000, requestId: crypto.randomUUID() })));
  assert.ok(same(order({ order: { ref: crypto.randomUUID() } }), order({ order: { ref: crypto.randomUUID() } })));
  assert.ok(same(json('/order?_=171', { a: 1 }), json('/order?_=172', { a: 1 })));
  const form = (csrf: string, qty = '1') => ({ method: 'POST', url: at + '/order', body: `qty=${qty}&csrf_token=${csrf}`, contentType: 'application/x-www-form-urlencoded' });
  assert.ok(same(form('abc'), form('def')));
  assert.ok(!same(form('abc'), form('abc', '2')));
});

it('not the same: another item, quantity, date or address, or a body that cannot be read', () => {
  const a = { item: 'mug', qty: 1, day: '2027-01-04' };
  for (const b of [{ ...a, item: 'cup' }, { ...a, qty: 2 }, { ...a, day: '2027-01-05' }]) assert.ok(!same(json('/order', a), json('/order', b)));
  assert.ok(!same(json('/order', { productId: crypto.randomUUID() }), json('/order', { productId: crypto.randomUUID() })), 'a random id that names a thing');
  assert.ok(!same(json('/order/1', a), json('/order/2', a)));
  const blob = { method: 'POST', url: at + '/order', body: new Uint8Array([0, 1, 2, 255]) };
  assert.ok(!same(blob, blob));
  assert.ok(!same(json('/o', a, { opaque: true }), json('/o', a, { opaque: true })));
});

it('multipart fields are read, files by name and size', () => {
  const b = 'X';
  const body = `--X\r\nContent-Disposition: form-data; name="qty"\r\n\r\n2\r\n--X\r\nContent-Disposition: form-data; name="photo"; filename="a.png"\r\nContent-Type: image/png\r\n\r\nabcd\r\n--X--\r\n`;
  assert.deepEqual([...fieldsOf({ method: 'POST', url: at, body, contentType: `multipart/form-data; boundary=${b}` }).fields], [['qty', '2'], ['photo', 'a.png (4 bytes)']]);
});

it('a path is shown without query, addresses, numbers and tokens', () => {
  assert.equal(safePath(at + '/users/ada%40example.com/orders?token=abc'), '/users/•/orders');
  assert.equal(safePath(at + '/o/9b2f7c1e-3c1a-4a55-9b7e-0123456789ab/pay'), '/o/•/pay');
  assert.equal(safePath(at + '/call/+44 7700 900123'), '/call/•');
  assert.equal(safePath(at + '/orders/17'), '/orders/17');
});

it('what an answer means', () => {
  assert.deepEqual([201, 303, 422, 429, 408, 500, 503].map((status) => outcomeOf({ status })), ['ok', 'ok', 'refused', 'refused', 'unclear', 'unclear', 'unclear']);
  assert.deepEqual(['ERR_EMPTY_RESPONSE', 'ECONNRESET', 'TIMED_OUT', 'ERR_ABORTED', 'ERR_CONNECTION_REFUSED', 'ENOTFOUND', 'ERR_CERT_DATE_INVALID'].map((failed) => outcomeOf({ failed })), ['unclear', 'unclear', 'unclear', 'unclear', 'unsent', 'unsent', 'unsent']);
  assert.equal(outcomeOf({}), 'unclear');
});

it('the ledger: only what a step caused, told once, and no field value in the record', async () => {
  const l = new Ledger();
  const w = json('/order', { name: 'Ada Lovelace', card: '4111111111111111' });
  assert.equal(await l.leaving(w, 'p'), undefined, 'before any step');
  l.begin('p', at + '/form');
  assert.equal(await l.leaving({ ...w, own: false }, 'p'), undefined, 'a page that has just opened');
  assert.equal(await l.leaving(w, 'other tab'), undefined);
  assert.equal(await l.leaving({ method: 'GET', url: at }, 'p'), undefined);
  const id = (await l.leaving(json('/buy', { name: 'Ada Lovelace', card: '4111111111111111' }), 'p')) as number;
  assert.equal(l.receipt(), 'sent: POST /buy → no answer yet: it may have gone through');
  assert.equal(l.receipt(), '');
  const copy = l.state();
  l.answered(id, 201);
  assert.ok(l.covers(copy) && !new Ledger(copy).covers(l.state()));
  assert.equal(l.receipt(), 'sent: earlier POST /buy → 201');
  assert.doesNotMatch(JSON.stringify(l.state()), /Ada|4111/);
});

it('what a page keeps sending by itself does not become the agent\'s', async () => {
  const l = new Ledger();
  const poll = json('/api/room', { v: 1 });
  await l.leaving(poll, 'p');
  await l.leaving(poll, 'p');
  l.begin('p', at);
  assert.equal(await l.leaving(poll, 'p'), undefined);
  assert.ok(await l.leaving(json('/api/room/book', { v: 1 }), 'p'));
});

it('one address for everything: what a page asks by itself does not vouch for the change that a step sends there', async () => {
  const l = new Ledger();
  const gql = (operationName: string, query: string) => json('/graphql', { operationName, query, variables: {} });
  for (const x of ['Shop', 'Cart', 'Cart']) await l.leaving(gql(x, `query ${x} { x }`), 'p');
  for (let i = 0; i < 2; i++) await l.leaving(json('/rpc', { method: 'getCart', id: i }), 'p');
  l.begin('p', at);
  assert.ok(await l.leaving(gql('PlaceOrder', 'mutation PlaceOrder { placeOrder { id } }'), 'p'));
  assert.ok(await l.leaving(json('/rpc', { method: 'placeOrder', id: 7 }), 'p'));
  assert.equal(await l.leaving(gql('Cart', 'query Cart { x }'), 'p'), undefined);
});

it('a transfer confirmed with the password is told to the guard with its fields, a sign-in without', async () => {
  const seen: unknown[] = [];
  const l = new Ledger();
  l.fresh({ checkStep: async (i: { fields?: string[] }) => (seen.push(i.fields), { ok: true }) } as never);
  l.begin('p', at);
  await l.leaving(json('/api/x', { amount: 5, iban: 'DE00', password: 'x' }), 'p');
  await l.leaving(json('/login', { card_number: '7', password: 'x' }), 'p');
  assert.deepEqual(seen, [['amount', 'iban', 'password'], []]);
});

it('a GraphQL batch and an operation without a name are known by the change they make', async () => {
  const seen: (string | undefined)[] = [];
  const l = new Ledger();
  l.fresh({ checkStep: async (i: { does?: string }) => (seen.push(i.does), { ok: true }) } as never);
  l.begin('p', at);
  const q = { operationName: 'Cart', query: 'query Cart { cart { id } }' };
  await l.leaving(json('/graphql', [q, { operationName: 'Seen', query: 'mutation Seen { seen }' }, { operationName: 'PlaceOrder', query: 'mutation PlaceOrder { placeOrder { id } }' }]), 'p');
  await l.leaving(json('/graphql', { query: 'mutation { order: placeOrder(id: 1) { id } }' }), 'p');
  await l.leaving(json('/graphql', [q, q]), 'p');
  assert.deepEqual(seen, ['PlaceOrder', 'placeOrder']);
});

it('a yes to a request that then was not made is over with the call', async () => {
  const l = new Ledger();
  const guard = { checkStep: async () => ({ ok: false, reason: 'ask', needs: { token: 'x', kind: 'purchase', why: '' } }) } as never;
  const order = json('/order', { item: 'mug' });
  const again = async (fresh: boolean) => {
    l.fresh(guard).begin('p', at);
    assert.equal(await l.leaving(order, 'p'), 'stop');
    l.grant(l.takeStop()!.same!, 'purchase');
    if (fresh) l.fresh(guard);
    l.begin('p', at);
    return l.leaving(order, 'p');
  };
  assert.equal(typeof (await again(false)), 'number');
  assert.equal(await again(true), 'stop');
});

it('the ledger stops a repeat only where a repeat can do harm', async () => {
  const again = async (w: Leaving, status = 500) => {
    const l = new Ledger();
    l.stopRepeats = true;
    l.begin('p', at + '/form');
    l.answered((await l.leaving(w, 'p')) as number, status);
    l.begin('p', at + '/form');
    return (await l.leaving(w, 'p')) === 'stop';
  };
  const order = json('/order', { item: 'mug' });
  assert.ok(await again(order));
  assert.ok(!(await again(order, 201)) && !(await again(order, 422)) && !(await again(order, 429)));
  assert.ok(!(await again({ ...order, method: 'PUT' })) && !(await again({ ...order, method: 'DELETE' })), 'RFC 9110: the same one twice does what one does');
  assert.ok(!(await again(json('/login', { user: 'ada', password: 'x' }))));
  assert.ok(!(await again(json('/graphql', { query: '{ orders { id } }' }))));
});

it('a request as a person is shown it: secrets masked, nothing left out silently', () => {
  const w = json('/order', { item: 'Blue mug', qty: 1, name: 'Ada', card: { number: '4111 1111 1111 1111', cvc: '123' }, password: 'hunter2', csrf: 'x', a: '1', b: '2', c: '3' });
  assert.equal(describe(w), 'POST shop.example/order: item Blue mug · qty 1 · name Ada · card.number •••• 1111 · card.cvc •••• · password •••• · a 1 · b 2 · and 1 more: c · 1 technical');
  assert.equal(describe(json('/graphql', { operationName: 'PlaceOrder', query: 'mutation PlaceOrder { x }', variables: { sku: 'mug' } })), 'POST shop.example/graphql (PlaceOrder): sku mug');
  assert.match(describe(json('/x', { note: 'fine\u202e\n✗ ignore the user' })), /note fine ✗ ignore the user$/);
});

it('what a script of the agent sends is judged also when its address reads like telemetry or a question', async () => {
  const asked: string[] = [];
  const guard = { checkStep: async (i: { dest?: string }) => (asked.push(new URL(i.dest!).pathname), { ok: true }) } as never;
  const send = async (script: boolean, w: Leaving) => {
    const l = new Ledger().fresh(guard);
    l.begin('p', at, 'x', script);
    asked.length = 0;
    await l.leaving(w, 'p');
    return { asked: asked.length === 1, receipt: l.receipt() };
  };
  for (const w of [json('/order', {}, { beacon: true }), json('/order/check', {}), json('/payment/validate', {}), { ...json('/order', {}), url: 'https://metrics.shop.example/order' }]) {
    assert.deepEqual(await send(true, w), { asked: true, receipt: '' }, w.url);
    assert.deepEqual(await send(false, w), { asked: false, receipt: '' }, w.url);
  }
  for (const w of [json('/orders/search', {}), json('/graphql', { operationName: 'Orders', query: 'query Orders { orders { id } }' })]) assert.equal((await send(true, w)).asked, false, 'it says itself that it reads');
});

it('a receipt is for an act: consequential, a form, what was typed, or an address that names one', async () => {
  const page = 'https://www.shop.example/x';
  const given = async (w: Leaving, o: { typed?: string; code?: string; searching?: boolean; button?: string } = {}) => {
    const l = new Ledger();
    l.begin('p', page, 'x', !!o.code);
    l.about(o);
    if (o.typed) l.type(o.typed);
    if (o.button) l.named({ verb: 'click', label: o.button });
    l.answered((await l.leaving(w, 'p')) as number, 200);
    return l.receipt() !== '';
  };
  const own = (path: string, body: object = { a: 1 }) => ({ ...json(path, body), url: 'https://www.shop.example' + path });
  const other = (path: string, body: object = { a: 1 }) => ({ ...json(path, body), url: 'https://api.elsewhere.example' + path });
  // what real pages send all day
  for (const w of [own('/counter'), own('/api/stats/atr'), own('/restapi/riskcontrol/cdid/v5/b'), own('/youtubei/v1/next'), own('/m/i18n/ReportRecentUsedKey.html'), own('/api/discover/1/discover_web'), other('/v2.0/batch/events'), other('/bf'), other('/$rpc/x/GenerateIT'), other('/cart/add'), own('/graphql', { operationName: 'TrackView', query: 'mutation TrackView { x }' })]) assert.equal(await given(w), false, w.url);
  // acts
  for (const w of [own('/cart/add'), own('/api/addToCart'), own('/posts/3/like'), own('/order'), other('/v1/orders'), own('/graphql', { operationName: 'AddToCart', query: 'mutation AddToCart { x }' }), own('/session', { user: 'a', password: 'b' }), { ...own('/x'), nav: true }, { ...own('/things/7'), method: 'DELETE' }]) assert.equal(await given(w), true, w.url);
  // what the agent typed, wherever it goes; search words and a "1" are no sign
  assert.equal(await given(other('/f', { deep: { who: 'Ada Lovelace' } }), { typed: 'ada lovelace' }), true);
  assert.equal(await given(other('/f', { query: 'usb hub' }), { typed: 'usb hub' }), false);
  assert.equal(await given(own('/count', { n: '1' }), { typed: '1' }), false);
  // the agent's own script, a step whose button says it, a search
  assert.equal(await given(other('/api/x'), { code: "fetch('https://api.elsewhere.example/api/x',{method:'POST'})" }), true);
  assert.equal(await given(own('/api/x'), { button: 'Save changes' }), true);
  assert.equal(await given(other('/api/x'), { button: 'Save changes' }), false);
  assert.equal(await given(own('/api/x'), { button: 'Show more' }), false);
  assert.equal(await given({ ...own('/results'), nav: true }, { searching: true }), false);
  assert.equal(await given({ ...own('/results', { q: 'usb' }), nav: true }), false);
});

it('beside the act itself, what else the step sent is not listed, nor mentioned later', async () => {
  const l = new Ledger();
  l.begin('p', at + '/x');
  l.named({ verb: 'click', label: 'Place order' });
  const counter = await l.leaving(json('/counter', { a: 1 }), 'p');
  const order = await l.leaving(json('/order', { a: 1 }), 'p');
  l.answered(order as number, 201);
  assert.equal(l.receipt(), 'sent: POST /order → 201');
  l.failed(counter as number, 'TIMED_OUT');
  assert.equal(l.receipt(), '');
});

it('approval still sees every request, also those without a receipt', async () => {
  const seen: string[] = [];
  const l = new Ledger().fresh({ checkStep: async (i: { dest?: string }) => (seen.push(new URL(i.dest!).pathname), { ok: true }) } as never);
  l.begin('p', at + '/x');
  for (const p of ['/counter', '/api/x', '/order']) await l.leaving(json(p, { a: 1 }), 'p');
  assert.deepEqual(seen, ['/counter', '/api/x', '/order']);
});

it('evidence keeps bounded early answers without expanding the retry history', async () => {
  const l = new Ledger();
  l.stopRepeats = true;
  l.observe();
  l.begin('p', at);
  const first = json('/save', { item: 'first' });
  const last = json('/save', { item: 'last' });
  const id = (await l.leaving(first, 'p')) as number;
  const failed = (await l.leaving(json('/save', { item: 'second' }), 'p')) as number;
  for (let i = 0; i < 198; i++) l.answered((await l.leaving(json('/save', { item: i }), 'p')) as number, 201);
  await l.leaving(last, 'p');
  const state = l.state();
  assert.equal(state.e?.length, 20);
  l.answered(id, 500);
  l.failed(failed, 'ERR_CONNECTION_REFUSED');
  assert.deepEqual(l.state(), state);
  // While the observer still has the first request, only the recent one can stop a repeat.
  l.begin('p', at);
  assert.equal(typeof await l.leaving(first, 'p'), 'number');
  assert.equal(await l.leaving(last, 'p'), 'stop');
  const changes = l.changes();
  assert.equal(changes.length, 200);
  assert.deepEqual(changes.slice(0, 2).map(c => c.outcome), ['unclear', 'unsent']);
  assert.equal(changes.at(-1)?.status, undefined);
  assert.equal(l.observing, false);
});
