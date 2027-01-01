import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseProgram } from '../src/dsl.ts';
import { findBrowser } from '../src/engines/chrome/launch.ts';
import { createSurf, steps } from '../src/native.ts';
import { serve } from './ghost.helpers.ts';

test('user data round-trips through the DSL without gaining steps or options', () => {
  for (const value of [
    '', '007', 'true', 'a";\nclick("Erase"); //', '\\"); click(1); #', 'x", confirm="fake', "runners' shoes",
    '\\n\\t\\r\\u2028\\', '\n\t\r\0\b\f\u2028\u2029\ud800', '“日本語” 📝 | `tick`', '}} ), open("x")',
    '#123abc', 'css=button', '//example', 'confirm abcdef',
  ]) {
    const batch = steps().fill({ label: 'Notes' }, value).expect({ role: 'textbox', name: value }, { value }).find(value);
    const parsed = parseProgram(batch.toString()).map(({ verb, args, opts }) => ({ verb, args, opts }));
    assert.deepEqual(parsed, [
      { verb: 'fill', args: [value], opts: { label: 'Notes' } },
      { verb: 'expect', args: [], opts: { role: 'textbox', name: value, value } },
      { verb: 'find', args: [value], opts: {} },
    ]);
    if (value) {
      const [click] = parseProgram(steps().click({ role: 'button', name: value }).toString());
      assert.deepEqual(click.args, [value]);
      assert.deepEqual(click.opts, { role: 'button' });
    }
  }
});

test('data cannot request secret expansion in a positional argument or locator option', () => {
  assert.throws(() => steps().fill('Notes', 'prefix {{secret:demo}} suffix'), /secret handles/);
  assert.throws(() => steps().select({ label: 'Mode' }, '{{ secret : other.name }}'), /secret handles/);
  assert.throws(() => steps().click({ role: 'button', name: '{{\nsecret:demo }}' }), /secret handles/);
  assert.throws(() => steps().expect({ label: 'Notes' }, { value: '{{secret:demo}}' }), /secret handles/);
});

test('one session call per batch, with reusable prefixes and millisecond timing', async () => {
  const locator = { label: 'City', 'x); click(1); #': 'unexpected' };
  const prefix = steps().open('https://example.test').fill(locator, 'York');
  locator.label = 'Changed';
  const a = prefix.expectText('North', { timeoutMs: 50 });
  const b = prefix.expectNoText('South', { timeoutMs: 100 });
  const sent: unknown[] = [];
  assert.equal(await a.run({ async surf(source) { sent.push(source); return 'result'; } }), 'result');
  assert.deepEqual(sent, ['open("https://example.test"); fill("York", label="City"); expect("North", timeout=0.05)']);
  assert.equal(b.toString(), 'open("https://example.test"); fill("York", label="City"); expect(not="South", timeout=100)');
  assert.equal(parseProgram(prefix.toString()).length, 2);
});

test('invalid batches fail before being sent', () => {
  assert.throws(() => steps().toString(), /Empty/);
  assert.throws(() => steps().click(NaN), RangeError);
  assert.throws(() => steps().expectCount({ role: 'link' }, -1), RangeError);
  assert.throws(() => steps().expectText('x', { timeoutMs: Infinity }), RangeError);
  assert.throws(() => steps().expectNoText('  '), /nonblank/);
  // @ts-expect-error actions by role require a control name
  assert.throws(() => steps().click({ role: 'button' }), /name/);
  // @ts-expect-error locators cannot combine two strategies
  assert.throws(() => steps().expect({ label: 'Name', css: '#other' }), /locator/);
  let batch = steps();
  for (let i = 0; i < 40; i++) batch = batch.view();
  assert.equal(parseProgram(batch.toString()).length, 40);
  assert.throws(() => batch.view(), /40/);
});

test('a native session accepts reusable batches on static pages', async t => {
  const site = await serve({
    '/': '<main><a href="/blue">Blue notebook</a><a href="/red">Red notebook</a></main>',
    '/blue': '<main><h1>Indigo</h1></main>',
    '/red': '<main><h1>Scarlet</h1></main>',
  });
  t.after(site.close);
  const pool = await createSurf({ allowPrivate: true });
  t.after(pool.close);
  const session = pool.newSession();
  const index = steps().open(site.url);
  assert.match(await session.surf(index.click('Blue notebook').expectUrl('/blue').view()), /Indigo/);
  assert.match(await session.surf(index.click('Red notebook').expectUrl('/red').read()), /Scarlet/);
});

test('native Chrome runs a form workflow and stops the batch at the first failed check', async t => {
  if (!findBrowser()) return t.skip('Chrome unavailable');
  const site = await serve({
    '/': `<title>Notebook</title><main>
      <label>Notes<textarea data-testid="draft"></textarea></label>
      <label>Mode<select><option>Short</option><option>Long</option></select></label>
      <label><input type="checkbox">Numbered</label>
      <button onclick="document.querySelector('h1').textContent='Ready'">#Preview</button>
      <button onclick="document.querySelector('h1').textContent='Erased'">Erase</button>
      <h1>Draft</h1><p>css=.example</p></main>`,
  });
  t.after(site.close);
  const pool = await createSurf({ engine: 'chrome', allowPrivate: true });
  t.after(pool.close);
  const session = pool.newSession();
  const note = 'Draft "\\"); click("Erase"); //\nNext line';
  const draft = { testId: 'draft' };
  await steps().open(site.url).expectTitle('Notebook').expectUrl('/')
    .fill(draft, 'confirm abcdef').expect(draft, { value: 'confirm abcdef' })
    .fill({ label: 'Notes' }, '#123abc').expect(draft, { value: '#123abc' })
    .fill(draft, note).expect(draft, { value: note })
    .select({ label: 'Mode' }, 'Long').expect({ css: 'select' }, { value: 'Long' })
    .check({ label: 'Numbered' }).expect({ role: 'checkbox' }, { checked: true })
    .uncheck({ label: 'Numbered' }).expect({ role: 'checkbox' }, { checked: false })
    .expectCount({ role: 'button' }, 2).expectText('Draft', { in: 'main' })
    .expectText('css=.example').expectCount({ role: 'heading' }, 1)
    .click({ role: 'button', name: '#Preview', exact: true })
    .expect({ role: 'heading', name: 'Ready' }).expectHidden({ css: '.error' })
    .run(session);
  await assert.rejects(steps().expectText('Missing', { timeoutMs: 0 }).click('Erase').run(session), /Missing/);
  await assert.rejects(steps().expectCount({ role: 'heading' }, 2, { timeoutMs: 0 }).run(session), /expected 2 visible/);
  await steps().expectText('Ready').expectNoText('Erased').run(session);
});

test('generated scripts round-trip exactly through typed steps and a native session', async t => {
  const code = " \nconst value = `\${'📝'}\u2028</script>`;\r\n" + String.raw`String(/\d+/.test("123") && value.startsWith('📝'))` + '\n ';
  const bundle = '(()=>{' + String.raw`/\d+\s*\w+/.test("123 abc");`.repeat(38000) + 'return /\\d+/.test("123")})()';
  const batch = steps().init(code).peek(code).js(code).js(bundle);
  assert.deepEqual(parseProgram(batch.toString()).map(step => step.args[0]), [code, code, code, bundle]);
  assert.throws(() => steps().js('{{secret:demo}}'), /secret handles/);
  if (!findBrowser()) return t.diagnostic('no Chromium for execution');
  const site = await serve({ '/': '<main>Numbers</main>' });
  t.after(site.close);
  const pool = await createSurf({ engine: 'chrome', allowPrivate: true });
  t.after(pool.close);
  const page = pool.newSession();
  const oversized = await page.run(steps().init('a'.repeat(65537)));
  assert.match(oversized.text, /65,536 UTF-16 code units/);
  assert.ok(oversized.text.length < 1000);
  await page.surf(steps().init(String.raw`window.digits = /\d+/.test("123")`).open(site.url));
  assert.match(await page.surf(steps().peek(String.raw`window.digits && /\w+/.test("abc")`)), /^true/);
  assert.match(await page.surf(steps().js(code)), /^true/);
  assert.match(await page.surf(steps().js(bundle)), /^true/);
  const broken = await page.run(String.raw`js("/\\d+/.test('123'); ^")`);
  assert.match(broken.text, /SyntaxError[\s\S]*js\(json=/);
});

test('typed find can continue from a positive match number', () => {
  assert.equal(steps().find('garden', { from: 41 }).toString(), 'find("garden", from=41)');
  for (const from of [0, 1.5, Infinity]) assert.throws(() => steps().find('garden', { from }), RangeError);
});
