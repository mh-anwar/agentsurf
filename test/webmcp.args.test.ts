// WebMCP without a browser: the arguments of call(), what a call counts as for the guard, and the line said on open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyStep } from '../src/guard/actions.ts';
import { answerText, callStep, fitArgs, missing, nestedArgs, type PageTool } from '../src/webmcp.ts';
import { toolsEvent } from '../src/webmcpline.ts';

test('nested arguments are read as written: JSON, single quotes, bare keys, Python words', () => {
  assert.deepEqual(nestedArgs(`call('a', cart={"items": [{"id": "x,)", "n": 2}], ok: True, none: None}, note='it\\'s [1]', n=2)`), { cart: { items: [{ id: 'x,)', n: 2 }], ok: true, none: null }, note: "it's [1]", n: 2 });
  assert.deepEqual(nestedArgs(`call("a", {'q': 'red \\u0041', list: [1, -2.5, "3"]})`), { q: 'red A', list: [1, -2.5, '3'] });
  assert.equal(nestedArgs("call('a', q='x')"), undefined, 'flat arguments are the language’s own');
  for (const bad of ["call('a', x={", "call('a', x={1 2})", "call('a', x=[1", 'call(a, {x: 1})', "call('a', x={y: `z`})"]) assert.equal(nestedArgs(bad), undefined, bad);
});

test('arguments fit the schema: types converted, a parameter moved one level down only where that is clear', () => {
  const s = { type: 'object', required: ['a'], properties: { a: { type: 'object', required: ['q'], properties: { q: { type: 'string' }, n: { type: 'integer' }, on: { type: 'boolean' } } }, b: { type: 'object', properties: { n: { type: 'integer' }, ids: { type: 'array', items: { type: 'string' } } } } } };
  assert.deepEqual(fitArgs({ q: 7, on: 'true', ids: 5 }, s), { a: { q: '7', on: true }, b: { ids: ['5'] } });
  assert.deepEqual(fitArgs({ n: '3' }, s), { n: '3' }, 'two places have an n: left alone');
  assert.deepEqual(fitArgs({ a: '{"q":"x","n":"4"}' }, s), { a: { q: 'x', n: 4 } });
  assert.deepEqual(missing({}, s), ['a']);
  assert.deepEqual(missing({ a: { n: 1 } }, s), ['a.q']);
  assert.deepEqual(fitArgs({ __proto__: null, toString: 1 }, s), { toString: 1 });
});

test('what a call counts as: names, what is sent and the site’s own warning add caution, its reassurance removes none', () => {
  const kind = (name: string, hints: Record<string, unknown> | null = null, args = {}) => classifyStep(callStep({ name, hints, description: '', schema: null } satisfies PageTool, args, 'https://shop.example'))?.kind;
  for (const free of ['search_catalog', 'get_cart', 'create_cart', 'update_cart', 'show_variant', 'order_status', 'proceed_to_checkout']) assert.equal(kind(free), undefined, free);
  for (const asks of ['buyNow', 'place_order', 'book_table', 'checkout', 'complete_checkout', 'reserve-room', 'delete_account', 'create_order', 'send_message']) assert.ok(kind(asks, { readOnlyHint: true, effectHint: 'none' }), asks);
  assert.ok(kind('add_to_cart', { consequentialHint: true }));
  assert.ok(kind('go', { effectHint: 'consequential' }));
  assert.equal(kind('go', { effectHint: 'modifies' }), undefined);
  assert.equal(kind('next_step', null, { card: { cardNumber: '4111' } }), 'payment');
});

test('the line said on open: short, plain names only, whatever the page sends', () => {
  assert.match(toolsEvent('{"names":["cancel_cart","get_profile","search_catalog","get_product"]}'), /^this page offers tools to call instead of clicking: search_catalog, get_product, cancel_cart, get_profile; /);
  const many = toolsEvent(JSON.stringify({ names: ['a\nok: x', '**bold**', 'x'.repeat(100), ...Array.from({ length: 90 }, (_, i) => `t${i}`)] }));
  assert.match(many, /^this page offers tools to call instead of clicking: t0, t1, t2, t3, t4 \+88; [^\n]*$/);
  assert.equal(toolsEvent('{"names":["a b"]}'), 'this page offers tools to call instead of clicking (WebMCP): tools() lists them');
  for (const none of ['', '{"names":[]}', 'not json', undefined, '{"names":"x"}']) assert.equal(toolsEvent(none), '');
});

test('an answer is its text; without text its data', () => {
  assert.equal(answerText('{"content":[{"type":"text","text":"a"},{"type":"image"},{"type":"text","text":"b"}],"structuredContent":{"x":1}}'), 'a\nb');
  assert.equal(answerText('{"content":[],"structuredContent":{"x":1}}'), '{"x":1}');
  assert.equal(answerText('"plain"'), 'plain');
  assert.equal(answerText('pong'), 'pong');
});
