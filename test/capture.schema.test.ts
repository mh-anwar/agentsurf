import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { timelineSchema as schema } from '../src/capture/schema.ts';
import { parseTimeline, settings } from '../src/capture/timeline.ts';

const defaults = settings({});

test('the capture schema describes the event shapes and limits accepted by the parser', () => {
  assert.equal(schema.type, 'array');
  assert.equal(schema.items.type, 'object');
  assert.equal(schema.items.additionalProperties, false);
  assert.deepEqual(schema.items.required, ['at']);
  const props = schema.items.properties;
  const actions = schema.items.oneOf.map(choice => choice.required);
  assert.deepEqual(actions, [['press'], ['down'], ['up'], ['click']]);
  assert.deepEqual(Object.keys(props), ['at', ...actions.flat()]);
  assert.equal(props.at.type, 'number');
  assert.equal(props.at.minimum, 0);
  assert.deepEqual(props.click.items, { type: 'number', minimum: 0 });
  assert.equal(props.click.minItems, 2);
  assert.equal(props.click.maxItems, 2);
  for (const prop of [props.press, props.down, props.up]) assert.deepEqual(prop.allOf, [{ $ref: '#/definitions/key' }]);

  const events = Array(schema.maxItems).fill({ at: 0, press: 'Space' });
  assert.equal(parseTimeline(events, defaults).length, schema.maxItems);
  assert.throws(() => parseTimeline([...events, events[0]], defaults), /timeline events/);
  for (const example of schema.examples) assert.equal(parseTimeline(example, defaults).length, example.length);
});

test('editor completions, case-insensitive aliases and single keys agree with capture', () => {
  const { anyOf, minLength, maxLength } = schema.definitions.key;
  const names = anyOf.flatMap(choice => choice.enum ?? []);
  const patterns = anyOf.flatMap(choice => choice.pattern ? [new RegExp(choice.pattern, 'u')] : []);
  function accepts(key: string) {
    return key.length >= minLength && key.length <= maxLength &&
      (names.includes(key) || patterns.some(regex => regex.test(key)));
  }
  const aliases = ['return', 'esc', 'del', 'ins', 'spacebar', 'up', 'down', 'left', 'right', 'pgup', 'pgdn',
    'pgdown', 'ctrl', 'cmd', 'command', 'win', 'super', 'option', 'opt', 'F01'];
  const keys = [...names, ...aliases].flatMap(key => [key, key.toLowerCase(), ' ' + key.toUpperCase() + ' ']);
  assert.ok(names.includes('ArrowRight') && names.includes('Space') && names.includes('Shift'));
  for (const key of [...keys, 'a', '1', '+', ' ', '!', 'é', 'あ', ' '.repeat(31) + 'a']) {
    assert.ok(accepts(key), JSON.stringify(key));
    parseTimeline([{ at: 0, press: key }], defaults);
  }
  for (const key of ['', '  ', ' '.repeat(32) + 'a', 'Ctrl+a', 'Shift+Tab', ' + ', 'F0', 'F13', 'Ctrol', 'ArroRight', '🧩']) {
    assert.equal(accepts(key), false, JSON.stringify(key));
    assert.throws(() => parseTimeline([{ at: 0, press: key }], defaults));
  }
});

test('the Node bundle embeds the complete schema without loading docs from disk at runtime', async () => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../src/capture/schema.ts', import.meta.url))],
    format: 'esm', platform: 'node', target: 'node22', write: false, bundle: true, minify: true,
  });
  const bundled = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text));
  assert.deepEqual(bundled.timelineSchema, schema);
});
