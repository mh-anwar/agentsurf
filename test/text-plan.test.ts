import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { textPlan } from '../src/engines/text/plan.ts';

const put = (expr: string, id = 'status') => "document.getElementById('" + id + "').textContent = " + expr;
const json = (body: string) => "fetch('/items').then(r => r.json()).then(data => {" + body + "})";

describe('bounded text script plans', () => {
  it('projects only the requested fields in document assignment order', () => {
    const plan = textPlan(`
      fetch('/items').then(r => r.json()).then((data) => {
        document.getElementById('out').textContent = 'Activity ready: ' + data.event;
        document.querySelector("#item-count").textContent = data.items[0].count + 1 + " items";
      });
    `)!;
    assert.equal(plan.url, '/items');
    assert.equal(plan.format, 'json');
    assert.deepEqual(plan.ids, ['out', 'item-count']);
    assert.deepEqual(plan.render({ event: 'Dispatched', items: [{ count: 4 }] }), ['Activity ready: Dispatched', '5 items']);
    assert.deepEqual(plan.render({ event: '<b>In queue</b>', items: [{ count: '4' }] }), ['Activity ready: <b>In queue</b>', '41 items']);
  });

  it('supports text responses and a single expression body', () => {
    const plan = textPlan('fetch("stock").then((reply) => reply.text()).then(x => ' + put('"Stock: " + x') + ')')!;
    assert.equal(plan.format, 'text');
    assert.equal(plan.url, 'stock');
    assert.deepEqual(plan.render('15'), ['Stock: 15']);
  });

  it('handles quoted text, escapes and null without any request', () => {
    const plan = textPlan(put("'can\\'t\\n' + 'is; // text'") + ';' + put('null', 'a') + ';' + put('true + 2 + " cats"', 'b'))!;
    assert.equal(plan.url, undefined);
    assert.deepEqual(plan.render(undefined), ["can't\nis; // text", '', '3 cats']);
    assert.deepEqual(textPlan(json(put('data')))?.render(null), ['']);
  });

  it('declines the entire script on an unsupported statement, scope or token', () => {
    const valid = put("'done'");
    const script = json(put('data.name'));
    for (const bad of [
      '', '/*' + valid + '*/', '//' + valid, valid + ' // trailing', 'if(false)' + valid, valid + ';go()',
      'const document = {}; ' + valid, 'window.' + valid, valid + '\n' + put('1', 'a'), valid + ';' + valid,
      valid.replace('textContent', 'innerHTML'), valid.replace('getElementById', 'querySelector'),
      put('location.href'), put('user()'), put('`template`'), put("'raw\nnewline'"), put("'\\x41'"),
      put('01'), put('1++2'), json(''), json(put('data.fn()')), json(put('data?.name')), json(put('other.name')),
      script.replace('r.json', 'response.json'), script.replace('r.json', 'r.blob'), script.replace('r =>', 'r\n=>'),
      script.replace('r =>', 'r = >'), script.replace('data =>', 'data\u2028=>'), script.replaceAll('data', 'document'),
      script.replaceAll('data', 'return'), script.replaceAll('data', 'true'), script.replaceAll('data', 'let'),
      script.replace("'/items'", 'endpoint'), script.replace("'/items'", "'/a', {}"), script.replace('/items', '/\\nb'),
      script.replace('json()', 'text()'), script + ';' + script, script + '.catch(handle)', script + ' @',
    ]) assert.equal(textPlan(bad), undefined, bad);
  });

  it('rejects the whole result on missing, inherited, accessor or non-scalar data', () => {
    const plan = textPlan(json(put("'first'") + ';' + put('data.name', 'b')))!;
    for (const input of [{}, null, { name: [] }, { name: {} }, { name: Number.NaN }, Object.create({ name: 'inherited' }),
      { get name() { throw Error('must not be invoked'); } }]) {
      assert.equal(plan.render(input), undefined);
    }
    assert.equal(textPlan(json(put('data.constructor.name')))!.render({}), undefined);
    assert.equal(textPlan(json(put('data.__proto__.name')))!.render({}), undefined);
    assert.deepEqual(plan.render({ name: false }), ['first', 'false']);
  });

  it('bounds script size, paths, expressions, target count and aggregate output', () => {
    assert.equal(textPlan(put('1').padEnd(8193)), undefined);
    assert.equal(textPlan(json(put('data' + '.x'.repeat(9)))), undefined);
    assert.equal(textPlan(put(Array(17).fill('1').join('+'))), undefined);
    const many = Array.from({ length: 17 }, (_, i) => put('1', 'a' + i)).join(';');
    assert.equal(textPlan(many), undefined);
    const plan = textPlan(json(put('data') + ';' + put('data', 'b')))!;
    assert.equal(plan.render('a'.repeat(32768))?.length, 2);
    assert.equal(plan.render('a'.repeat(32769)), undefined);
    assert.equal(textPlan(json(put('data + data')))!.render('a'.repeat(32769)), undefined);
  });
});

it('requires a complete invoked async block, correct bindings and a literal GET', () => {
  const start = `(async () => { const response = await fetch('/status'); const data = await response.json();`;
  const end = put('data.stock') + '; })();';
  const inline = `(async () => { const data = await (await fetch('/status')).json();`;
  for (const page of [start + end, inline + end]) {
    assert.deepEqual(textPlan(page)?.render({ stock: 7 }), ['7']);
  }
  for (const invalid of [
    start.replace('async ', 'async\n') + end, start + end.replace(')();', ');'),
    start.replace('response.json', 'other.json') + end, start.replaceAll('response', 'data') + end,
    start.replace('const data', 'const fetch') + put('fetch.stock') + '; })()',
    inline.replace('(await', '(') + end, inline.replace("'/status'", "'/status',{}") + end,
  ]) assert.equal(textPlan(invalid), undefined, invalid);
});
