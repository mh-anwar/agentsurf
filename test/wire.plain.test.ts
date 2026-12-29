import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseHtml, parsePlainHtml } from '../src/parse.ts';

test('plain HTML preserves entity runs, text boundaries, attributes and implied closes', () => {
  for (const html of [
    '<!doctype html><main><h1>A &amp; B</h1><p>x<!-- comment -->y<?pi?>z<br>next',
    '<table><tr><td colspan=2>One<tr><td>Two<td>&#x1f600;</table>',
    '<ul><li><A HREF="/a?b&amp;c" href="/ignored">first</a><li>next</ul>',
  ]) assert.deepEqual(parsePlainHtml(html), parseHtml(html));
});

test('documents needing metadata, visibility, picture or depth handling use the full parser', () => {
  for (const html of [
    '<title>News</title>', '<p hidden>secret', '<div class="sr-only">text', '<p style="display:none">hidden',
    '<img src="a">', '<a data-bg="/b">text</a>', '<style>p{display:none}</style>', '<script>1</script>',
    '<div>'.repeat(601),
  ]) assert.equal(parsePlainHtml(html), undefined);
});
