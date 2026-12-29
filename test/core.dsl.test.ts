import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseProgram, splitStatements, cleanSelector, cssOf } from '../src/dsl.ts';

const p = (s: string) => parseProgram(s).map((x) => [x.verb, ...x.args, ...(Object.keys(x.opts).length ? [x.opts] : [])]);

test('call syntax with single quotes', () => {
  assert.deepEqual(p("open('shop.example/x'); fill('Search', 'usb hub'); submit(); find('price under $30')"), [
    ['open', 'shop.example/x'], ['fill', 'Search', 'usb hub'], ['submit'], ['find', 'price under $30'],
  ]);
});

test('numeric refs in every spelling', () => {
  assert.deepEqual(p("click(12); click('12'); click(@12); click('@e12'); click([12]); click(#12)"), [
    // quoted digits are still the number, and remembered as quoted: a control that reads "12" is preferred to number 12
    ['click', 12], ['click', 12, { _quoted: true }], ['click', 12], ['click', 12], ['click', 12], ['click', 12],
  ]);
});

test('shell syntax and newlines', () => {
  assert.deepEqual(p('open news.ycombinator.com\nfind show hn\nclick 14\nfill 5 hello world\nclick Sign in'), [
    ['open', 'news.ycombinator.com'], ['find', 'show hn'], ['click', 14], ['fill', 5, 'hello world'], ['click', 'Sign in'],
  ]);
});

test('a bare url is open', () => {
  assert.deepEqual(p('https://example.com/a?b=1;c=2'), [['open', 'https://example.com/a?b=1;c=2']]);
  assert.deepEqual(p('example.com'), [['open', 'example.com']]);
});

test('urls with semicolons, colons and equals inside quotes survive', () => {
  assert.deepEqual(p("open('https://example.com/a;b?x=1&y=2#frag'); read()"), [['open', 'https://example.com/a;b?x=1&y=2#frag'], ['read']]);
  assert.deepEqual(p('open https://example.com/a?x=1&y=2'), [['open', 'https://example.com/a?x=1&y=2']]);
});

test('playwright spellings', () => {
  assert.deepEqual(p("await page.goto('https://x.test'); await page.getByRole('button', { name: 'Sign in' }).click(); await page.getByLabel('Email').fill('a@b.c'); await page.keyboard.press('Enter')"), [
    ['open', 'https://x.test'], ['click', 'Sign in'], ['fill', 'Email', 'a@b.c'], ['press', 'Enter'],
  ]);
  assert.deepEqual(p("page.click('text=Log in'); page.fill('input[name=\"q\"]', 'cats'); page.locator('#submit-btn').click(); page.goBack()"), [
    ['click', 'Log in'], ['fill', 'cats', { css: 'input[name="q"]' }], ['click', { css: '#submit-btn' }], ['back'],
  ]);
  assert.deepEqual(p("expect(page.getByText('Order placed')).toBeVisible()"), [['expect', 'Order placed']]);
  assert.deepEqual(p("await expect(page.locator('h1')).toHaveText('Welcome')"), [['expect', { css: 'h1', text: 'Welcome' }]]);
});

test('named arguments', () => {
  assert.deepEqual(p("click('Add to basket', near='Sapiens'); click('Add', {near: 'Sapiens'}); find('x', budget=400)"), [
    ['click', 'Add to basket', { near: 'Sapiens' }], ['click', 'Add', { near: 'Sapiens' }], ['find', 'x', { budget: 400 }],
  ]);
});

test('aliases', () => {
  assert.deepEqual(p("navigate('a.test'); type(3, 'x'); snapshot(); screenshot(); goBack(); sleep(500); assert('ok')"), [
    ['open', 'a.test'], ['fill', 3, 'x'], ['view'], ['shot'], ['back'], ['wait', 500], ['expect', 'ok'],
  ]);
});

test('press accepts either argument order', () => {
  assert.deepEqual(p("press('Enter', 5); press(5, 'Enter')"), [['press', 'Enter', 5], ['press', 'Enter', 5]]);
});

test('quotes inside values and escapes', () => {
  assert.deepEqual(p(`fill('Comment', "it's fine; really"); fill(3, 'say \\'hi\\'')`), [['fill', 'Comment', "it's fine; really"], ['fill', 3, "say 'hi'"]]);
});

test('pipes between steps', () => {
  assert.deepEqual(p("open example.com | find 'pricing'"), [['open', 'example.com'], ['find', 'pricing']]);
});

test('unknown verb gives a suggestion', () => {
  assert.throws(() => parseProgram("clik(3)"), (e: any) => /did you mean click/.test(e.hint));
  assert.throws(() => parseProgram("frobnicate('x')"), /unknown verb/);
  assert.throws(() => parseProgram("   "), /empty program/);
});

test('comments and numbering are ignored', () => {
  assert.deepEqual(p("// first\n1. open('a.test')\n# then\n2. read()"), [['open', 'a.test'], ['read']]);
});

test('splitStatements respects brackets and quotes', () => {
  assert.deepEqual(splitStatements("a('x;y'); b({k: 'v;w'})\nc()"), ["a('x;y')", "b({k: 'v;w'})", 'c()']);
});

test('cleanSelector', () => {
  assert.equal(cleanSelector('text=Sign in'), 'Sign in');
  assert.equal(cleanSelector('button:has-text("Buy now")'), 'Buy now');
  assert.equal(cleanSelector('[aria-label="Close"]'), 'Close');
  assert.equal(cleanSelector('#search-input'), 'search input');
});

test('js("…"): a quote escaped inside a string of the code survives (JSON pasted into the step)', () => {
  const step = String.raw`js("document.querySelectorAll(\"[data-x=\\\"menu\\\"]\").length")`;
  assert.equal(parseProgram(step)[0].args[0], String.raw`document.querySelectorAll("[data-x=\"menu\"]").length`);
  // a regex keeps its backslashes
  assert.equal(parseProgram(String.raw`js('/\d+\\/.test("a1")')`)[0].args[0], String.raw`/\d+\\/.test("a1")`);
});

test('nesting is capped: a tower of brackets or calls is an error, never a stack overflow', () => {
  const tooDeep = (e: unknown) => e instanceof Error && e.name === 'AwError' && /nested more than \d+ levels/.test(e.message) && !!(e as any).hint;
  assert.throws(() => parseProgram('a('.repeat(2000)), tooDeep);
  assert.throws(() => parseProgram(`click(${'['.repeat(2000)}1${']'.repeat(2000)})`), tooDeep);
  assert.throws(() => parseProgram(`click(${'{a:'.repeat(2000)}1${'}'.repeat(2000)})`), tooDeep);
  // what a real step nests (a locator inside expect, an object inside it) is far below the cap
  assert.deepEqual(p("expect(page.getByRole('button', { name: 'Save' })).toBeVisible()"), [['expect', 'Save']]);
});

test('a number that would not print back as written stays text: leading zeros, trailing decimal zeros, long ids', () => {
  assert.deepEqual(p("fill('Zip', 02134); fill('Zip', '02134'); fill(3, 007); fill('Price', 10.50); fill('Qty', 12); fill('Ratio', 0.5)"), [
    ['fill', 'Zip', '02134'], ['fill', 'Zip', '02134'], ['fill', 3, '007'], ['fill', 'Price', '10.50'], ['fill', 'Qty', 12], ['fill', 'Ratio', 0.5],
  ]);
  assert.deepEqual(p("fill('Card', 4111111111111111111111); fill(5, 02134)"), [['fill', 'Card', '4111111111111111111111'], ['fill', 5, '02134']]);
  // shell style too
  assert.deepEqual(p('fill Zip 02134'), [['fill', 'Zip', '02134']]);
  // a step that takes a quantity still gets one
  assert.deepEqual(p('wait(2.50); scroll(600.0); wait(3)'), [['wait', 2.5], ['scroll', 600], ['wait', 3]]);
});

test('a quote that does not close, or closes early, is an error that points at the place', () => {
  const quote = (at: RegExp) => (e: any) => e.name === 'AwError' && e.code === 'bad_request' && /quote problem/.test(e.message) && at.test(e.message) && /double quotes/.test(e.hint);
  // an apostrophe with letters on both sides can be nothing else: no closing quote is followed by a letter
  assert.deepEqual(p("open('a.test'); fill('Name','O'Brien'); click('Buy')"), [['open', 'a.test'], ['fill', 'Name', "O'Brien"], ['click', 'Buy']]);
  assert.throws(() => parseProgram("click('Buy"), quote(/quote ' at character 7 is never closed/));
  assert.throws(() => parseProgram('fill("Name", "say "hi" now")'), quote(/character 19/));
  // the fixes it names work, and an apostrophe inside a word of a bare (shell) step is just an apostrophe
  assert.deepEqual(p(`fill('Name', "O'Brien"); fill('Name', 'O\\'Brien'); click(Don't); fill 5 it's fine`), [
    ['fill', 'Name', "O'Brien"], ['fill', 'Name', "O'Brien"], ['click', "Don't"], ['fill', 5, "it's fine"],
  ]);
  // code keeps its own quotes
  assert.deepEqual(p(`js(document.title.replace(/'/g, ''))`).map((x) => x[0]), ['js']);
  assert.deepEqual(p(`js document.querySelector("a[title='x']").click()`).map((x) => x[0]), ['js']);
});

test('tokens left over after a step are an error, not dropped', () => {
  const left = (what: RegExp) => (e: any) => e.name === 'AwError' && e.code === 'bad_request' && what.test(e.message) && /one step per statement/.test(e.hint);
  assert.throws(() => parseProgram("open('a.test') click('Buy')"), left(/cannot read click after open/));
  assert.throws(() => parseProgram('click Buy (now)'), left(/cannot read Buy after click/));
  assert.throws(() => parseProgram("click('Buy'))"), left(/cannot read \) after click/));
  assert.throws(() => parseProgram("click('Buy') 'now'"), left(/cannot read "now" after click/));
  // a comment after a finished call is a comment; a chain is still one step; js keeps the rest of its line
  assert.deepEqual(p("click(5)  # filled by hand\nfill('a #1', 'b') // not a comment inside the quotes\nread() # it's done"), [['click', 5], ['fill', 'a #1', 'b'], ['read']]);
  assert.deepEqual(p("page.getByRole('button', { name: 'Save' }).first().click()"), [['click', 'Save']]);
  assert.deepEqual(p('js document.querySelector("a").click()').map((x) => x[0]), ['js']);
});

test('a comma between two calls separates steps, and only there', () => {
  assert.deepEqual(p("open('a.test'), click('Buy')"), [['open', 'a.test'], ['click', 'Buy']]);
  assert.deepEqual(p("await page.goto('a.test'), await page.getByText('Buy').click(), read()"), [['open', 'a.test'], ['click', 'Buy'], ['read']]);
  assert.deepEqual(splitStatements("a('x, y'), b({k: 'v'}, 1)"), ["a('x, y')", "b({k: 'v'}, 1)"]);
  // commas inside arguments and quotes stay where they are
  assert.deepEqual(p("fill('Name', 'Ada, Countess')"), [['fill', 'Name', 'Ada, Countess']]);
  // after something that is not a finished call there is no way to tell what was meant: an error
  assert.throws(() => parseProgram("open('a.test'), 'Buy'"), /cannot read , after open/);
  assert.throws(() => parseProgram("open('a.test'), click"), /cannot read , after open/);
});

test('a CSS selector is the element (css=), not the words in its name', () => {
  assert.deepEqual(p("click('#buy-now'); click('.card .btn'); click('css=nav a'); page.locator('#buy-now').click(); hover('a:nth-child(2)')"), [
    ['click', { css: '#buy-now' }], ['click', { css: '.card .btn' }], ['click', { css: 'nav a' }], ['click', { css: '#buy-now' }], ['hover', { css: 'a:nth-child(2)' }],
  ]);
  // the value stays the value, even when it is digits
  assert.deepEqual(p("fill('#zip', '02134'); fill('input[name=q]', '12'); select('select.country', 'US'); check('#terms'); fill(label='Zip', '12')"), [
    ['fill', '02134', { css: '#zip' }], ['fill', '12', { css: 'input[name=q]' }], ['select', 'US', { css: 'select.country' }], ['check', { css: '#terms' }], ['fill', '12', { label: 'Zip' }],
  ]);
  // locator() is always CSS (a bare tag too); in a quoted target a bare tag is a word
  assert.deepEqual(p("page.locator('nav a').click(); page.locator('ul li > a.x').click(); click('button'); click('Sign in')"), [
    ['click', { css: 'nav a' }], ['click', { css: 'ul li > a.x' }], ['click', 'button'], ['click', 'Sign in'],
  ]);
  // text, numbers and engines that find text are not CSS
  assert.deepEqual(p("click('#12'); click(#12); click('Total: $5.00'); click('e.g.'); click('Save & close'); click('button:has-text(\"Buy now\")'); click('text=Log in')"), [
    ['click', 12], ['click', 12], ['click', 'Total: $5.00'], ['click', 'e.g.'], ['click', 'Save & close'], ['click', 'Buy now'], ['click', 'Log in'],
  ]);
  assert.deepEqual(p("expect(page.locator('#total')).toBeVisible()"), [['expect', { css: '#total' }]]);
  // what has no css= form is refused with the form that works
  assert.throws(() => parseProgram("click('//div[@id=\"x\"]')"), (e: any) => /XPath is not supported/.test(e.message) && /css=/.test(e.hint));
  assert.throws(() => parseProgram("drag('#a', '#b')"), (e: any) => /not a CSS selector/.test(e.message) && /drag\(12, 15\)/.test(e.hint));
  assert.throws(() => parseProgram("press('Enter', '.search')"), /not a CSS selector/);
  assert.equal(cssOf('Sign in'), undefined);
});

test("Playwright's expect(…).not / .toX(): written as this DSL's form, or refused; never expect('Total') for its opposite", () => {
  // the negative assertion that used to run as its inverse
  assert.deepEqual(p("expect(page.getByText('Total')).not.toBeVisible()"), [['expect', { not: 'Total' }]]);
  assert.deepEqual(p("await expect(page.getByText('Total')).toBeHidden()"), [['expect', { not: 'Total' }]]);
  assert.deepEqual(p("expect(page.getByText('Total')).not.toBeHidden()"), [['expect', 'Total']]);
  assert.deepEqual(p("expect(page.getByText('Total')).toBeVisible({ timeout: 10000 })"), [['expect', 'Total', { timeout: 10000 }]]);
  assert.deepEqual(p("expect(page.locator('#total')).not.toBeVisible(); expect(page.locator('#total')).toBeVisible()"), [['expect', { css: '#total', hidden: 1 }], ['expect', { css: '#total' }]]);
  // text, state, count, address
  assert.deepEqual(p("expect(page.locator('.toast')).toHaveText('Saved'); expect(page.locator('.toast')).not.toContainText('Error'); expect(page.getByText('Cart')).not.toHaveText('Empty')"), [
    ['expect', { css: '.toast', text: 'Saved' }], ['expect', { not: 'Error', in: 'css=.toast' }], ['expect', { not: 'Empty' }],
  ]);
  assert.deepEqual(p("expect(page.getByLabel('Kiosk')).toBeChecked(); expect(page.getByRole('button', { name: 'Save' })).not.toBeDisabled(); expect(page.locator('#email')).toBeFocused(); expect(page.getByText('Pay')).toBeEnabled()"), [
    ['expect', { name: 'Kiosk', checked: 1 }], ['expect', { name: 'Save', disabled: 0 }], ['expect', { css: '#email', focused: 1 }], ['expect', { name: 'Pay', enabled: 1 }],
  ]);
  assert.deepEqual(p("expect(page.getByLabel('Email')).toHaveValue('a@b.co'); expect(page.locator('li.item')).toHaveCount(3); expect(page.getByText('Item')).toHaveCount(2); expect(page.locator('a.nav')).toHaveAttribute('aria-current', 'page')"), [
    ['expect', { name: 'Email', value: 'a@b.co' }], ['expect', { css: 'li.item', n: 3 }], ['expect', 'Item', { n: 2 }], ['expect', { css: 'a.nav', attr: 'aria-current=page' }],
  ]);
  assert.deepEqual(p("expect(page).toHaveURL('/cart'); expect(page).toHaveTitle('Cart'); expect.soft(page.getByText('Hi')).toBeVisible()"), [
    ['expect', { url: '/cart' }], ['expect', { title: 'Cart' }], ['expect', 'Hi', { soft: 1 }],
  ]);
  // what has no form here is an error that says which form to write, not a dropped matcher
  const refused = (e: any) => e.name === 'AwError' && /expect\(not='text'\)/.test(e.hint) && /expect\(role='button', name='Save', disabled=1\)/.test(e.hint);
  assert.throws(() => parseProgram("expect(page).not.toHaveURL('/login')"), (e: any) => refused(e) && /no negative url/.test(e.message));
  assert.throws(() => parseProgram("expect(page.getByText('x')).toBeInViewport()"), (e: any) => refused(e) && /toBeInViewport\(\) has no form/.test(e.message));
  assert.throws(() => parseProgram("expect(page.getByText('x')).not.toHaveCount(0)"), refused);
  assert.throws(() => parseProgram("expect(page.getByText('x')).toHaveText(['a', 'b'])"), refused);
  assert.throws(() => parseProgram("expect(page.getByText('x')).not"), refused);
  // plain expect() is untouched
  assert.deepEqual(p("expect('Total'); expect(not='Error'); expect(page.getByText('Order placed')).toBeVisible()"), [['expect', 'Total'], ['expect', { not: 'Error' }], ['expect', 'Order placed']]);
});

test('only json= decodes generated JavaScript, with exactly one string required', () => {
  const code = String.raw`String(/\d+/.test("123"))`;
  assert.deepEqual(p(String.raw`js("String(/\d+/.test(\"123\"))")`), [['js', code]]);
  for (const verb of ['js', 'peek', 'init']) {
    assert.deepEqual(p(verb + '(json = ' + JSON.stringify(code) + ')'), [[verb, code]]);
    for (const raw of ['false', '""', '"a", "b"', '"\\d"', "'a'"]) {
      assert.throws(() => p(verb + '(json=' + raw + ')'), /JSON string/);
    }
  }
});
