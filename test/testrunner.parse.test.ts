// Parser-only tests (no browser): `# each:` as a cross product, `# after-open:` hooks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTestFile } from '../src/test/parse.ts';

test('# each: several names are a cross product', () => {
  const cross = parseTestFile("## ${width}px\n# each: width in 390, 1440\n# each: path in /home, /students\nopen('${path}'); emulate(${width}, 900)\n## named ${path} at ${width}\n# each: width in 390, 1440\n# each: path in /a\nopen('${path}')\n", 'f.aw');
  assert.deepEqual(cross.map((c) => c.name), ['390px [/home]', '390px [/students]', '1440px [/home]', '1440px [/students]', 'named /a at 390', 'named /a at 1440']);
  assert.equal(cross[3].steps[0].src, "open('/students')");
  assert.equal(cross[3].steps[1].src, 'emulate(1440, 900)');
  // one name on several lines is still one dimension
  assert.deepEqual(parseTestFile('# each: p in a\n# each: p in b, c\nopen("${p}")', 'f.aw').map((c) => c.name), ['f [a]', 'f [b]', 'f [c]']);
  // a test's own each of a new name crosses with the file's (it no longer drops them)
  assert.deepEqual(parseTestFile("# each: path in /a, /b\n## page ${path} loads\nopen('${path}')\n## other\n# each: who in x\nopen('/a')\n", 'f.aw').map((c) => c.name), ['page /a loads', 'page /b loads', 'other [/a, x]', 'other [/b, x]']);
});

test('# after-open: runs after every open() and reload(), on the open line', () => {
  const t = "# after-open: expect(axe=0)\n# after-open: expect(role='heading'); expect(requests=0)\n## a\nopen('/x'); click('Go')\nreload()\n## b\n# after-open: expect(console=0)\nopen('/y')\n## c\n# after-open:\nopen('/z')\n## d ${p}\n# each: p in 1, 2\nopen('/${p}')\n";
  const h = parseTestFile(t, 'f.aw');
  assert.deepEqual(h[0].steps.map((s) => s.src), ["open('/x')", 'expect(axe=0)', "expect(role='heading')", 'expect(requests=0)', "click('Go')", 'reload()', 'expect(axe=0)', "expect(role='heading')", 'expect(requests=0)']);
  assert.deepEqual(h[0].steps.map((s) => s.line), [4, 4, 4, 4, 4, 5, 5, 5, 5]);
  assert.deepEqual(h[1].steps.map((s) => s.src), ["open('/y')", 'expect(console=0)']);
  assert.deepEqual(h[2].steps.map((s) => s.src), ["open('/z')"]);
  assert.deepEqual(h[3].steps.map((s) => s.src), ["open('/1')", 'expect(axe=0)', "expect(role='heading')", 'expect(requests=0)']);
});

test('# each: values reach # viewport: and # engine:; an each without values is an error', () => {
  const c = parseTestFile("## w ${w}\n# each: w in 390, 1440\n# viewport: ${w}x800\nopen('/')\n", 'f.aw');
  assert.deepEqual(c.map((x) => x.viewport), ['390x800', '1440x800']);
  assert.throws(() => parseTestFile("# each: w in ,\nopen('/')\n", 'f.aw'), /has no values/);
  assert.throws(() => parseTestFile("# each: w in\nopen('/')\n", 'f.aw'), /is not "name in value/);
});

test("hook steps are tagged 'after-open'; a test's own # each: merges by name with the file's", () => {
  const h = parseTestFile("# after-open: expect('ok')\nopen('/x')\n", 'f.aw');
  assert.deepEqual(h[0].steps.map((s) => s.hook), [undefined, 'after-open']);
  const t = "# each: width in 390, 1440\n# each: path in /a, /b\n## same ${path}\n# each: path in /c\nopen('${path}')\n## new ${p}\n# each: p in x\nopen('/${p}')\n";
  const c = parseTestFile(t, 'f.aw').map((x) => x.name);
  // same name replaces the file's values (2 widths x 1 path); a new name crosses with both of the file's
  assert.deepEqual(c, ['same /c [390]', 'same /c [1440]', 'new x [390, /a]', 'new x [390, /b]', 'new x [1440, /a]', 'new x [1440, /b]']);
});
