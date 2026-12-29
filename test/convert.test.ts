// agentsurf test --from-playwright: golden translations of small Playwright specs (src/test/convert.ts).
// No browser: the output is compared as text, then read back by the test-file parser and the step parser.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codePattern, convertPlaywright, quote, reLiteral } from '../src/test/convert.ts';
import { parseTestFile } from '../src/test/parse.ts';
import { parseProgram } from '../src/dsl.ts';
import { testCommand } from '../src/test/cli.ts';
import { lintTestText } from '../src/test/lint.ts';

const conv = (src: string, file = 'spec.ts') => convertPlaywright(src, { file, cwd: '/proj' });
/** the output without its first line (which names the spec) */
const body = (text: string) => text.split('\n').slice(1).join('\n');

/** every step line is a statement agentsurf reads, the static check finds nothing (but fixture values a setup must
 * print), and the file is one agentsurf parses */
function readsBack(text: string) {
  assert.deepEqual(lintTestText(text).filter((i) => !/is set by nothing/.test(i.message)), []);
  for (const line of text.split('\n')) {
    // mail(...) is a step of test files only (the runner reads it, not the agent's step parser)
    if (!line.trim() || line.startsWith('#') || line.startsWith('mail(')) continue;
    assert.doesNotThrow(() => parseProgram(line), `step does not parse: ${line}`);
  }
  return parseTestFile(text, 'out.aw');
}

test('sign-in journey: goto, getByLabel, getByRole, heading, toHaveURL', () => {
  const r = conv(`
import { test, expect } from '@playwright/test';

test('sign in', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill('a@b.co');
  await page.getByLabel('Password').fill("it's secret");
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
  await expect(page).toHaveURL(/\\/dashboard/);
  await expect(page).toHaveTitle('Dashboard');
});
`);
  assert.equal(
    body(r.text),
    `
## sign in
open('/login')
fill('Email', 'a@b.co')
fill('Password', 'it\\'s secret')
click('Sign in', role='button')
expect('Today', role='heading', level=1)
expect(url_regex='/\\/dashboard/')
expect(title='Dashboard')
`,
  );
  assert.deepEqual([r.tests, r.steps, r.todos], [1, 7, 0]);
  const [tc] = readsBack(r.text);
  assert.equal(tc.name, 'sign in');
  assert.equal(tc.steps.length, 7);
  assert.equal(tc.steps[2].src, "fill('Password', 'it\\'s secret')");
});

test('describe, hooks and test.use become headers, emulate/headers steps and inlined hook steps', () => {
  const r = conv(`
import { test, expect, devices } from '@playwright/test';
test.use({ baseURL: 'http://localhost:3000', storageState: 'auth/admin.json', viewport: { width: 390, height: 844 } });
test.describe('cart', () => {
  test.use({ locale: 'fr-FR', timezoneId: 'Europe/Paris', colorScheme: 'dark', extraHTTPHeaders: { 'X-Test': '1' }, trace: 'on', javaScriptEnabled: false });
  test.beforeEach(async ({ page }) => {
    await page.goto('/shop');
  });
  test.afterEach(async ({ page }) => {
    await page.getByRole('button', { name: 'Empty cart' }).click();
  });
  test('adds an item', async ({ page }) => {
    await page.getByRole('button', { name: 'Add' }).click();
  });
  test.describe('checkout', () => {
    test.use({ ...devices['iPhone 13'] });
    test('pays', async ({ page }) => {
      await page.getByRole('button', { name: 'Pay' }).click();
    });
  });
});
test.beforeAll(async () => { await seed(); });
`);
  assert.equal(
    body(r.text),
    `# base: http://localhost:3000
# profile: auth/admin.json
# TODO: test.beforeAll(async () => { await seed(); })

## cart › adds an item
# TODO: test.use({ javaScriptEnabled: false })
emulate(390, 844)
emulate(locale='fr-FR', tz='Europe/Paris', dark=1)
headers('X-Test: 1')
open('/shop')
click('Add', role='button')
# from test.afterEach (agentsurf stops at a failing step, so these run only after a pass)
click('Empty cart', role='button')

## cart › checkout › pays
# TODO: test.use({ javaScriptEnabled: false })
emulate(390, 844)
emulate(locale='fr-FR', tz='Europe/Paris', dark=1)
headers('X-Test: 1')
emulate('iPhone 13')
open('/shop')
click('Pay', role='button')
# from test.afterEach (agentsurf stops at a failing step, so these run only after a pass)
click('Empty cart', role='button')
`,
  );
  const cases = readsBack(r.text);
  assert.deepEqual(cases.map((c) => [c.name, c.base, c.profile]), [
    ['cart › adds an item', 'http://localhost:3000', 'auth/admin.json'],
    ['cart › checkout › pays', 'http://localhost:3000', 'auth/admin.json'],
  ]);
});

test('locators: test id, placeholder, css, scopes, filter({ hasText }), nth, first, exact', () => {
  const r = conv(`
test('locators', async ({ page }) => {
  const row = page.getByRole('row').filter({ hasText: 'Keyboard' });
  await row.getByRole('button', { name: 'Add' }).click();
  const dialog = page.getByRole('dialog', { name: 'Report a problem' });
  await dialog.getByRole('textbox', { name: 'What went wrong' }).fill('It froze');
  await dialog.getByLabel('Details').fill('more');
  await page.getByTestId('qty').fill('2');
  await page.getByTestId('save').click();
  await page.getByPlaceholder('Coupon').fill('SAVE10');
  await page.getByPlaceholder('Coupon').press('Enter');
  await page.locator('#terms').check();
  await page.locator('text=Help').click();
  await page.getByRole('link', { name: 'More' }).nth(1).click();
  await page.getByRole('link', { name: 'More' }).first().hover();
  await page.getByText('Exactly this', { exact: true }).click();
  await page.locator('nav').getByRole('link', { name: 'Home' }).click();
  await page.getByTestId('card').getByRole('button', { name: 'Open' }).click();
});
`);
  assert.equal(
    body(r.text),
    `
## locators
click('Add', role='button', in='row:Keyboard')
fill('What went wrong', 'It froze', role='textbox', in='dialog:Report a problem')
fill('more', label='Details', in='dialog:Report a problem')
fill('qty', '2')
click(testid='save')
fill('Coupon', 'SAVE10')
press('Enter', 'Coupon')
check(css='#terms')
click('Help')
click('More', role='link', nth=2)
hover('More', role='link', nth=1)
click('Exactly this', exact=1)
click('Home', role='link', in='css=nav')
click('Open', role='button', in='css=[data-testid="card"]')
`,
  );
  assert.equal(r.todos, 0);
  readsBack(r.text);
});

test('matchers: state, count, text, value, attribute, hidden, soft, timeout', () => {
  const r = conv(`
test('matchers', async ({ page }) => {
  await expect(page.getByRole('status')).toContainText('1 item');
  await expect(page.getByRole('alert')).toHaveText('Wrong email or password.');
  await expect(page.getByLabel('Quantity')).toHaveValue('2');
  await expect(page.getByRole('checkbox', { name: 'Gift wrap' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Gift wrap' })).toBeChecked({ checked: false });
  await expect(page.getByRole('checkbox', { name: 'Kiosk' })).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Pay' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Save' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Save' })).not.toBeEnabled();
  await expect(page.getByRole('textbox', { name: 'Email' })).toBeFocused();
  await expect(page.getByRole('listitem')).toHaveCount(3);
  await expect(page.getByRole('region', { name: 'QR code scanner' })).toHaveCount(0);
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByText('Out of stock')).not.toBeVisible();
  await expect(page.getByText('Loading')).toBeHidden({ timeout: 10000 });
  await expect(page.getByText('Saved')).toHaveCount(0);
  await expect(page.getByTestId('total')).toHaveText(/\\$\\d+\\.\\d\\d/);
  await expect(page.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('textbox', { name: 'Notes' })).toBeEmpty();
  await expect.soft(page.getByText('Welcome')).toBeVisible();
  await expect(page.getByText('Your report was sent.').last()).toBeVisible();
  await expect(page.locator('.toast').first()).toBeVisible();
  await expect(page.getByText('1 student', { exact: true })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Mouse' })).toBeVisible();
  await expect(page.getByRole('row', { name: /Ada Lovelace 3/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Send/i })).toBeVisible();
  await expect(page.getByText(/Saved\\. Staff see/)).toBeVisible();
  await expect(page.getByText(/New code in [12]:\\d\\d/)).toBeVisible();
  await expect(page.getByPlaceholder('Search')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Orders', exact: true })).toBeVisible();
});
`);
  assert.equal(
    body(r.text),
    `
## matchers
expect(role='status', text='1 item')
expect(role='alert', text='Wrong email or password.')
expect(label='Quantity', value='2')
expect(role='checkbox', name='Gift wrap', checked=1)
expect(role='checkbox', name='Gift wrap', checked=0)
expect(role='checkbox', name='Kiosk', checked=0)
expect(role='button', name='Pay', disabled=1)
expect(role='button', name='Save', enabled=1)
expect(role='button', name='Save', disabled=1)
expect(role='textbox', name='Email', focused=1)
expect(role='listitem', n=3)
expect(role='region', name='QR code scanner', n=0)
expect(role='dialog', hidden=1)
expect(not='Out of stock')
expect(not='Loading', timeout=10)
expect(not='Saved')
expect(testid='total', text='/\\$\\d+\\.\\d\\d/')
expect(role='link', name='Home', attr='aria-current=page')
expect(role='textbox', name='Notes', empty=1)
expect('Welcome', soft=1)
expect('Your report was sent.')
expect(css='.toast', nth=1)
expect('1 student', exact=1)
expect('Mouse', in='row')
expect(role='row', name='Ada Lovelace 3')
expect(role='button', name='/^Send/i')
expect('Saved. Staff see')
expect(css='body', text='/New code in [12]:\\d\\d/')
expect(css='[placeholder="Search"]')
expect(role='heading', name='Orders', exact=1)
`,
  );
  assert.equal(r.todos, 0);
  readsBack(r.text);
});

test('page steps: reload, back, viewport, keyboard, dialogs, URL patterns, waits, screenshots', () => {
  const r = conv(`
test('page', async ({ page }) => {
  await page.goto('/a', { waitUntil: 'networkidle' });
  await page.reload();
  await page.goBack();
  await page.goForward();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.keyboard.press('Escape');
  page.on('dialog', (d) => d.accept());
  page.once('dialog', async (dialog) => { await dialog.dismiss(); });
  await page.waitForURL('**/home');
  await expect(page).toHaveURL(/\\/orders\\/\\d+$/);
  await expect(page).toHaveURL('http://localhost:3000/cart');
  await expect(page).toHaveURL(/checkout/);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'x.png', fullPage: true });
  await expect(page).toHaveScreenshot('home.png', { maxDiffPixelRatio: 0.02 });
  await page.getByRole('link', { name: 'More' }).dblclick();
  await page.getByRole('row', { name: 'Ada' }).click({ button: 'right' });
  await page.getByLabel('Country').selectOption({ label: 'Canada' });
  await page.getByLabel('Grade').selectOption('3');
  await page.getByLabel('Remember me').setChecked(false);
  await page.getByLabel('Name').clear();
  await page.click('#save');
  await page.fill('input[name=q]', 'usb');
});
`);
  assert.equal(
    body(r.text),
    `
## page
open('/a')
reload()
back()
forward()
emulate(375, 812)
press('Escape')
dialog('accept')
dialog('dismiss')
expect(url='*/home')
expect(url_regex='/\\/orders\\/\\d+$/')
expect(url='http://localhost:3000/cart')
expect(url_regex='/checkout/')
# (page.waitForLoadState('networkidle'): not needed, agentsurf steps wait for what they need)
# (page.waitForTimeout(500): not needed, agentsurf steps wait for what they need)
shot(full=1, save=1)
screenshot('home', threshold=0.02)
click('More', role='link', double=1)
click('Ada', role='row', button='right')
select('Country', 'Canada')
select('Grade', '3')
uncheck('Remember me')
fill('Name', '')
click(css='#save')
fill('usb', css='input[name=q]')
`,
  );
  assert.equal(r.todos, 0);
  readsBack(r.text);
});

test('for…of over plain values is # each:; tuples and objects are one test per value; loops inside a test are written out', () => {
  const r = conv(`
const PAGES = ['/home', '/students'];
for (const path of ['/a', '/b']) {
  test(\`loads \${path}\`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });
}
for (const width of [390, 1440]) {
  test('fits', async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
  });
}
for (const [width, height] of [[390, 844], [1440, 900]] as const) {
  test(\`sweep at \${width}px\`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    for (const p of PAGES) {
      await page.goto(p);
      await checkDesign(page, p);
    }
  });
}
[{ who: 'alice', pw: 'x1' }, { who: 'bob', pw: 'y2' }].forEach(({ who, pw }) => {
  test(\`signs in as \${who}\`, async ({ page }) => {
    await page.getByLabel('User').fill(who);
    await page.getByLabel('Password').fill(pw);
  });
});
`);
  assert.equal(
    body(r.text),
    `
## loads \${path}
# each: path in /a, /b
open('\${path}')
expect(role='heading', level=1)

## fits
# each: width in 390, 1440
emulate(\${width}, 900)

## sweep at 390px
emulate(390, 844)
open('/home')
# TODO: await checkDesign(page, p);  (inside a loop: once for each of its 2 values)
open('/students')

## sweep at 1440px
emulate(1440, 900)
open('/home')
# TODO: await checkDesign(page, p);  (inside a loop: once for each of its 2 values)
open('/students')

## signs in as alice
fill('User', 'alice')
fill('Password', 'x1')

## signs in as bob
fill('User', 'bob')
fill('Password', 'y2')
`,
  );
  const cases = readsBack(r.text);
  assert.deepEqual(cases.map((c) => c.name), ['loads /a', 'loads /b', 'fits [390]', 'fits [1440]', 'sweep at 390px', 'sweep at 1440px', 'signs in as alice', 'signs in as bob']);
  assert.equal(cases[2].steps[0].src, 'emulate(390, 900)');
});

test('fixtures, constants and test.step: ${name} for fixture values, constants inlined, step titles as comments', () => {
  const r = conv(`
const NOTE = 'froze';
test('report', async ({ page, world, baseURL }) => {
  const note = \`The history page \${NOTE} \${world.sid}\`;
  await test.step('staff sends', async () => {
    await page.goto(baseURL + '/students');
    await page.getByLabel('What went wrong').fill(note);
  });
  await expect(page.getByText(note)).toBeVisible();
  await page.getByLabel('Email').fill(world.email);
});
`);
  assert.equal(
    body(r.text),
    `# TODO: fixture 'world' is not converted: a # setup: command that prints email=…, sid=… lines gives the tests \${email}, \${sid}

## report
# step: staff sends
open('\${base}/students')
fill('What went wrong', 'The history page froze \${sid}')
expect('The history page froze \${sid}')
fill('Email', '\${email}')
`,
  );
  assert.equal(r.todos, 1);
  readsBack(r.text);
});

test('what is not converted stays as a TODO line with the statement as written; the rest goes on', () => {
  const r = conv(`
import { readFileSync } from 'node:fs';
test.describe.configure({ mode: 'serial' });
test('mixed', async ({ page, context }) => {
  await context.addCookies([{ name: 'sid', value: 'x', url: 'http://a' }]);
  const email = \`parent-\${Date.now()}@test.example\`;
  await page.getByLabel('Your email').fill(email);
  await page.evaluate(() => {
    localStorage.clear();
  });
  if (process.env.CI) {
    await page.reload();
  }
  await page.getByRole('button', { name: /^(Save|Send)$/ }).click();
  await page.locator('div:has-text("x")').click();
  await expect(page.getByRole('list')).toHaveText(['a', 'b']);
  await expect(page).not.toHaveURL('/login');
  await page.route('**/api', (r) => r.abort());
  const n = await page.getByRole('row').count();
  try { await page.goto('/x'); } catch {}
  await page.getByRole('button', { name: 'Done' }).click();
});
test.fixme('later', async ({ page }) => {
  await page.goto('/later');
});
`);
  assert.equal(
    body(r.text),
    `# (test.describe.configure({ mode: 'serial' }): agentsurf runs every test on its own)

## mixed
# TODO: await context.addCookies([{ name: 'sid', value: 'x', url: 'http://a' }]);
# TODO: const email = \`parent-\${Date.now()}@test.example\`;  (the steps below use \${email}: a # setup: line or exec('…', as='email') sets it)
fill('Your email', '\${email}')
# TODO: await page.evaluate(() => { localStorage.clear(); });
# TODO: if (process.env.CI) { await page.reload(); }
# TODO: await page.getByRole('button', { name: /^(Save|Send)$/ }).click();
# TODO: await page.locator('div:has-text("x")').click();
# TODO: await expect(page.getByRole('list')).toHaveText(['a', 'b']);
# TODO: await expect(page).not.toHaveURL('/login');
# TODO: await page.route('**/api', (r) => r.abort());
# TODO: const n = await page.getByRole('row').count();
# TODO: try { await page.goto('/x'); } catch {}
click('Done', role='button')

## later
# skip: on
open('/later')
`,
  );
  assert.deepEqual([r.tests, r.steps, r.todos], [2, 3, 11]);
  const cases = readsBack(r.text);
  assert.equal(cases[1].skip, true);
  assert.equal(cases[0].steps.length, 2);
});

test('helpers: agentsurf string quoting and plain-text regexes', () => {
  assert.equal(quote("it's"), "'it\\'s'");
  assert.equal(quote('a\\d b'), "'a\\d b'");
  assert.equal(quote('a\\nb'), "'a\\\\nb'");
  assert.equal(quote('line\nnext'), "'line\\nnext'");
  assert.equal(reLiteral('Saved\\. Staff'), 'Saved. Staff');
  assert.equal(reLiteral('\\/login'), '/login');
  assert.equal(reLiteral('New code in [12]'), undefined);
  assert.equal(reLiteral('\\d+'), undefined);
  assert.equal(reLiteral('^Delete$', { anchors: true }), 'Delete');
  // the quoted string reads back as the original
  const [st] = parseProgram(`fill('x', ${quote("it's a \\d pattern")})`);
  assert.equal(st.args[1], "it's a \\d pattern");
});

test('a spec that is not TypeScript at all still converts what it can', () => {
  const r = conv(`test('t', async ({ page }) => {\n  await page.goto('/');\n  @@@ nonsense\n  await page.getByRole('button', { name: 'Go' }).click();\n});\n`);
  assert.match(r.text, /open\('\/'\)/);
  assert.match(r.text, /# TODO: @@@ nonsense/);
  assert.match(r.text, /click\('Go', role='button'\)/);
});

test('agentsurf test --from-playwright writes the file and prints the summary', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aw-convert-'));
  try {
    const spec = join(dir, 'login.spec.ts');
    writeFileSync(spec, `test('sign in', async ({ page }) => {\n  await page.goto('/login');\n  await page.evaluate(() => 1);\n});\n`);
    const out: string[] = [];
    const err: string[] = [];
    const io = { out: (s: string) => out.push(s), err: (s: string) => err.push(s) };
    assert.equal(await testCommand(['--from-playwright', spec, '-o', join(dir, 'login.aw')], io), 0);
    assert.match(out.join('\n'), /^converted 1 step in 1 test, 1 TODO/);
    assert.match(readFileSync(join(dir, 'login.aw'), 'utf8'), /## sign in\nopen\('\/login'\)\n# TODO: await page\.evaluate\(\(\) => 1\);/);
    out.length = 0;
    assert.equal(await testCommand(['--from-playwright', spec], io), 0);
    assert.match(out.join('\n'), /## sign in/);
    assert.match(err.join('\n'), /converted 1 step in 1 test, 1 TODO/);
    assert.equal(await testCommand(['--from-playwright', join(dir, 'missing.spec.ts')], io), 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** a project on disk: files by relative path; the spec converted with the project as the working directory */
function project(files: Record<string, string>, spec: string) {
  const dir = mkdtempSync(join(tmpdir(), 'aw-convert-proj-'));
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  try {
    return convertPlaywright(readFileSync(join(dir, spec), 'utf8'), { file: join(dir, spec), cwd: dir });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const HARNESS = `
import { type BrowserContext, expect, type Page, test as base } from "@playwright/test";
// @ts-ignore
import { makeWorld } from "../app/world.mjs";
type World = { email: string; sid: string };
export const test = base.extend<{ world: World }>({
    world: async ({ baseURL }, use) => use(await makeWorld(baseURL!)),
});
export { expect };
export async function signInAs(context: BrowserContext, sid: string, baseURL: string) {
    await context.clearCookies();
    await context.addCookies([{ name: "sid", value: sid, url: baseURL }]);
}
export function watchErrors(page: Page) {
    const errors: string[] = [];
    page.on("console", (m) => {
        if (m.type() === "error") errors.push(m.text());
    });
    page.on("response", (r) => {
        if (r.status() >= 400) errors.push(r.url());
    });
    return errors;
}
export function consoleOnly(page: Page) {
    const seen: string[] = [];
    page.on("pageerror", (e) => seen.push(e.message));
    return seen;
}
export async function newestMail(baseURL: string, to: string): Promise<{ Subject: string; Text: string }> {
    let found: { Subject: string; Text: string } | undefined;
    await expect
        .poll(async () => {
            const list = await (await fetch(\`\${baseURL}/mailpit/api/v1/search?query=\${encodeURIComponent(\`to:"\${to}"\`)}\`)).json();
            if (!list.messages?.length) return false;
            found = await (await fetch(\`\${baseURL}/mailpit/api/v1/message/\${list.messages[0].ID}\`)).json();
            return true;
        }, { timeout: 15_000 })
        .toBe(true);
    return found!;
}
export async function login(page: Page, email: string, password = "pw") {
    await page.goto("/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
}
export async function seedAndLogin(page: Page, email: string) {
    await page.evaluate(() => localStorage.clear());
    await login(page, email);
}
`;
const WORLD = `export async function makeWorld(base) { return { email: 'a@b.co', sid: 'x' }; }\n`;

test('a harness: a fixture made by a module function is # setup: import, under the tests that use it', () => {
  const r = project(
    {
      'app/world.mjs': WORLD,
      'e2e/harness.ts': HARNESS,
      'e2e/a.spec.ts': `import { expect, test } from "./harness";
test("uses the world", async ({ page, world }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(world.email);
});
test("does not", async ({ page }) => {
    await page.goto("/");
});
`,
    },
    'e2e/a.spec.ts',
  );
  assert.equal(
    body(r.text),
    `
## uses the world
# setup: import app/world.mjs#makeWorld
open('/login')
fill('Email', '\${email}')

## does not
open('/')
`,
  );
  assert.equal(r.todos, 0);
  const [a, b] = readsBack(r.text);
  assert.deepEqual(a.setup, ['import app/world.mjs#makeWorld']);
  assert.equal(b.setup, undefined);
});

test('a worker-scoped fixture is a file-level # setup:', () => {
  const r = project(
    {
      'world.ts': `export default async function make(base: string) { return {}; }\n`,
      'a.spec.ts': `import { test as base } from "@playwright/test";
import make from "./world";
const test = base.extend<{}, { acct: { id: string } }>({
  acct: [async ({}, use) => use(await make()), { scope: "worker" }],
});
test("t", async ({ page, acct }) => {
  await page.goto(\`/u/\${acct.id}\`);
});
`,
    },
    'a.spec.ts',
  );
  assert.match(r.text, /^# setup: import world\.ts\n/m);
  assert.match(r.text, /## t\nopen\('\/u\/\$\{id\}'\)/);
  assert.equal(r.todos, 0);
});

test('a harness: error watchers, a Mailpit reader, helpers written out or kept as one TODO', () => {
  const r = project(
    {
      'app/world.mjs': WORLD,
      'e2e/harness.ts': HARNESS,
      'e2e/a.spec.ts': `import { readFileSync } from "node:fs";
import { consoleOnly, expect, login, newestMail, seedAndLogin, signInAs, test, watchErrors } from "./harness";
test("journey", async ({ page, context, world, baseURL }) => {
    const errors = watchErrors(page);
    const crashes = consoleOnly(page);
    await signInAs(context, world.sid, baseURL!);
    await login(page, world.email);
    await seedAndLogin(page, world.email);
    const mail = await newestMail(baseURL!, world.email);
    expect(mail.Subject).toBe("Your code");
    const code = /\\b(\\d{6})\\b/.exec(mail.Text)![1];
    await page.getByLabel("Code").fill(code);
    const word = /\\b(\\w+)\\b/.exec(mail.Text)![1];
    await expect(page.getByRole("status")).toHaveText(\`\${readFileSync("e2e/a.spec.ts").length} bytes\`);
    expect(errors, "no errors").toEqual([]);
    expect(crashes).toHaveLength(0);
});
`,
    },
    'e2e/a.spec.ts',
  );
  const lines = body(r.text).split('\n');
  assert.deepEqual(lines.slice(0, 18), [
    '',
    '## journey',
    '# setup: import app/world.mjs#makeWorld',
    '# TODO: await signInAs(context, world.sid, baseURL!);',
    '# from login()',
    "open('/login')",
    "fill('Email', '${email}')",
    "fill('Password', 'pw')",
    "click('Sign in', role='button')",
    '# TODO: await seedAndLogin(page, world.email);',
    "mail(to='${email}', subject='Your code', wait=15, api='${base}/mailpit')",
    '# (expect(mail.Subject).toBe("Your code"): subject= on mail(...) above)',
    "fill('Code', '${mail.code}')",
    '# TODO: const word = /\\b(\\w+)\\b/.exec(mail.Text)![1];',
    lines[14],
    'expect(console=0, requests=0, all=1)',
    'expect(console=0, all=1)',
    '',
  ]);
  assert.match(lines[14], /^expect\(role='status', text='\d+ bytes'\)$/);
  assert.equal(r.todos, 3);
  readsBack(r.text);
});

test('the spec\'s own helpers and per-page text compared across pages', () => {
  const r = conv(`
import { test, expect } from '@playwright/test';
async function open(page, path) {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}
const twice = async (page) => { await page.reload(); await page.reload(); };
test('menus', async ({ page }) => {
  const menus = {};
  for (const path of ['/a', '/b']) {
    await open(page, path);
    menus[path] = await page.locator('nav a').allInnerTexts();
  }
  for (const path of ['/a', '/b']) expect.soft(menus[path]).toEqual(menus['/a']);
  await twice(page);
});
`);
  assert.equal(
    body(r.text),
    `
## menus
# from open()
open('/a')
expect(role='heading', level=1)
expect(same='menus', of='nav a')
# from open()
open('/b')
expect(role='heading', level=1)
expect(same='menus', of='nav a')
# (expect.soft(menus[path]).toEqual(menus['/a']): expect(same='menus') above compares them, over every test of the run that records 'menus')
# from twice()
reload()
reload()
`,
  );
  assert.equal(r.todos, 0);
  readsBack(r.text);
});

test('codePattern: the regexes that are ${mail.code}', () => {
  assert.equal(codePattern('\\b(\\d{6})\\b'), 1);
  assert.equal(codePattern('\\d{6}'), 0);
  assert.equal(codePattern('[0-9]{4,8}'), 0);
  assert.equal(codePattern('(?:\\d{6})'), 0);
  assert.equal(codePattern('\\d{3}'), undefined);
  assert.equal(codePattern('\\d{6,10}'), undefined);
  assert.equal(codePattern('\\d+'), undefined);
  assert.equal(codePattern('code: (\\d{6})'), undefined);
});

test('configured navigation, URL regexes and scoped names from a constant loop round trip', () => {
  const source = String.raw`
    import { visit } from './helpers';
    const sections = ['Pricing', 'Availability'] as const;
    test('catalog', async ({ page }) => {
      await visit(page, '/catalog');
      await expect(page).toHaveURL(/[?&]q=red(?:\+|%20)chair/i);
      const region = page.getByRole('region', { name: 'Catalog' });
      for (const name of sections) {
        await expect(region.getByRole('link', { name: new RegExp('^' + name) })).toBeVisible();
      }
      await expect(region.getByRole('row', { name: /^Rating/ }).getByText('Best', { exact: false })).toBeVisible();
      expect(await region.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    });
  `;
  assert.match(conv(source).text, /# TODO: await visit/);
  const r = convertPlaywright(source, { navigationWrappers: ['visit'] });
  assert.equal(r.todos, 0, r.text);
  assert.equal(body(r.text), String.raw`
## catalog
open('/catalog')
expect(url_regex='/[?&]q=red(?:\+|%20)chair/i')
expect(role='link', name='/^Pricing/', in='region:Catalog')
expect(role='link', name='/^Availability/', in='region:Catalog')
expect('Best', in='region:Catalog >> row:/^Rating/')
expect(role='region', name='Catalog', overflow_px=1)
`);
  readsBack(r.text);
  assert.equal(parseProgram(r.text.split('\n').find(line => line.startsWith('expect(url_regex'))!)[0].opts.url_regex, String.raw`/[?&]q=red(?:\+|%20)chair/i`);
});

test('non-navigation calls, unsupported patterns and other measurements remain explicit TODOs', () => {
  const r = convertPlaywright(`
    test('unknown', async ({ page }) => {
      await visit(page, '/catalog', { extra: true });
      await visit(page.locator('main'), '/catalog');
      await expect(page).toHaveURL(/path/g);
      await expect(page).toHaveURL(new RegExp('['));
      await expect(page.getByRole('link', { name: new RegExp(dynamic()) })).toBeVisible();
      const card = page.getByTestId('card');
      expect(await card.evaluate(el => el.clientWidth - el.scrollWidth)).toBeLessThanOrEqual(1);
      expect(await card.evaluate(el => el.scrollWidth - other.clientWidth)).toBeLessThanOrEqual(1);
      expect(await card.evaluate(el => { sideEffect(); return el.scrollWidth - el.clientWidth; })).toBeLessThanOrEqual(1);
      await expect(page.getByRole('row', {name:'A >> B'}).getByText('C')).toBeVisible();
    });
  `, { navigationWrappers: ['visit'] });
  assert.deepEqual([r.steps, r.todos], [0, 9], r.text);
});
