// The static check of test files (src/test/lint.ts): no browser, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { VERBS } from '../src/dsl.ts';
import { EXPECT_KEYS } from '../src/checks/keys.ts';
import { EXTRA_VERBS, HEADER_KEYS, lintFiles, lintTestText } from '../src/test/lint.ts';
import { findTestFiles, testCommand } from '../src/test/cli.ts';

const msgs = (text: string, opts = {}) => lintTestText(text, opts).map((i) => `${i.line}: ${i.message}`);

test('a clean file has no problems', () => {
  assert.deepEqual(msgs("# base: http://x\n## a\nopen('/'); fill('Email','a@b.co'); click('Go')\nexpect('Welcome', role='heading', level=1); expect(url='/home')\n"), []);
  assert.deepEqual(msgs("open('/x'); expect(not='Error', soft=1)"), []);
});

test('unknown verbs, with a suggestion', () => {
  assert.deepEqual(msgs("## a\nopen('/'); clik('Go')\nexpec('x')"), ["2: unknown verb 'clik' (did you mean click?)", "3: unknown verb 'expec' (did you mean expect?)"]);
  assert.deepEqual(msgs("frobnicate('x')"), ["1: unknown verb 'frobnicate'"]);
  // verbs the runtime adds, and the test runner's own
  assert.deepEqual(msgs("overflow(); audit(); exec('node x.mjs', as='a'); request('/x', status=200); mail(to='a@b.c'); snapshot('s'); screenshot('s'); as('p', profile='f.json')"), []);
});

test('expect() option keys, with a suggestion', () => {
  assert.deepEqual(msgs("open('/'); expect(rol='button', name='Save')"), ["1: expect(): unknown option 'rol' (did you mean role?)"]);
  assert.deepEqual(msgs("expect('x', timeoutt=3)"), ["1: expect(): unknown option 'timeoutt' (did you mean timeout?)"]);
  assert.match(msgs("expect('x', zzzzzzzz=3)")[0], /unknown option 'zzzzzzzz' \(it takes /);
  assert.deepEqual(msgs("exec('x', ass='a')"), ["1: exec(): unknown option 'ass' (did you mean as?)"]);
  // the keys the checks read are all known
  assert.deepEqual(msgs("expect(axe=0, tags='wcag2a', impact='serious', disable='x', exclude='y'); expect(requests=0, allow='f', allow_status='401', all=1); expect(same='m', of='nav a'); expect(checked='Kiosk'); expect(download='x.csv')"), []);
});

test('${vars} that nothing can set', () => {
  assert.deepEqual(msgs("open('${nope}')"), ['1: ${nope} is set by nothing (no "# each:", as=, built-in or "# setup:" provides it)']);
  assert.deepEqual(msgs("# each: path in /a, /b\n## t ${path}\nopen('${path}')"), []);
  assert.deepEqual(msgs("## t ${path}\n# each: path in /a\nopen('${path}')"), []);
  assert.equal(msgs("## a\n# each: p in /a\nopen('${p}')\n## b\nopen('${p}')").length, 1);
  assert.deepEqual(msgs("open('${base}/x'); fill('A', '${today+3}'); open('${worker}'); js('1', as='v'); fill('B', '${v}')"), []);
  assert.deepEqual(msgs("mail(to='a@b.c', as='m'); fill('C', '${m.code}'); fill('C', '${mail.code}'); expect('${download.name}'); open('${response.location}')"), []);
  assert.equal(msgs("fill('C', '${v}'); js('1', as='v')").length, 1, 'as= counts only for later steps');
  assert.match(msgs("expect('${other+3}')")[0], /only \$\{today\+N\}/);
  // a setup command may print anything: no complaint
  assert.deepEqual(msgs("# setup: node seed.mjs\nopen('${whatever}')"), []);
  assert.deepEqual(msgs("open('${whatever}')", { externalSetup: true }), []);
  assert.match(msgs("# each: path in /a\nopen('${paht}')")[0], /did you mean path/);
});

test('# headers: unknown, malformed, misplaced', () => {
  assert.deepEqual(msgs("# timout: 5\nopen('/')"), ["1: unknown header '# timout:' (did you mean timeout?)"]);
  assert.deepEqual(msgs("# Note: this is a comment about the file\n# The same journeys as the other file: yes\nopen('/')"), []);
  assert.deepEqual(msgs("# timeout: soon\nopen('/')"), ["1: # timeout: 'soon' is not a number of seconds (30, 2.5, 500ms)"]);
  assert.deepEqual(msgs("# engine: crome\nopen('/')"), ["1: # engine: 'crome' is not one of auto, chrome, ghost, lightpanda, wire, firefox, webkit (did you mean chrome?)"]);
  assert.deepEqual(msgs("# each: path /a\nopen('/')"), ['1: # each: \'path /a\' is not "name in value, value, …"']);
  assert.equal(msgs("# console: loud\nopen('/')").length, 1);
  assert.deepEqual(msgs("# base http://x:3000\nopen('/')"), ["1: '# base …' is read as a comment: a header needs a colon, '# base: http://x:3000'"]);
  assert.deepEqual(msgs("## a\nopen('/')\n# profile: parent\nclick('x')"), ['3: # profile: comes after a step and is ignored: headers go above the steps']);
  assert.deepEqual(msgs("# setup:\nopen('/')"), ['1: # setup: has no command']);
  assert.ok(HEADER_KEYS.includes('after-open') && HEADER_KEYS.includes('expect-timeout'));
});

test('# after-open: steps are checked too', () => {
  assert.deepEqual(msgs("# after-open: expec(axe=0)\nopen('/')"), ["1: unknown verb 'expec' (did you mean expect?)"]);
});

test('problems come back as file:line: message, all at once', () => {
  const out = lintFiles([{ file: 'a.aw', text: "clik('x')\nexpect(rol='x')" }, { file: 'b.aw', text: "open('/')" }]);
  assert.equal(out.length, 2);
  assert.ok(out[0].startsWith('a.aw:1: ') && out[1].startsWith('a.aw:2: '));
});

test('agentsurf test --check lints without starting anything', async () => {
  const dir = join(process.cwd(), 'node_modules', '.cache', 'lint-test');
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(join(dir, 'bad.aw'), "open('/'); clik('x')\n");
    writeFileSync(join(dir, 'good.aw'), "open('/')\n");
    const out: string[] = [];
    const io = { out: (s: string) => out.push(s), err: (s: string) => out.push(s) };
    assert.equal(await testCommand(['--check', join(dir, 'good.aw')], io), 0);
    assert.match(out.pop()!, /1 file ok/);
    assert.equal(await testCommand(['--check', join(dir, 'bad.aw')], io), 2);
    assert.match(out.pop()!, /bad\.aw:1: unknown verb 'clik' \(did you mean click\?\)/);
    // a normal run stops on it too, before any browser
    assert.equal(await testCommand([join(dir, 'bad.aw')], io), 2);
    assert.match(out.pop()!, /nothing was run/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── no drift between the lists and the code that reads the keys ──

const src = (f: string) => readFileSync(join(import.meta.dirname, '..', 'src', f), 'utf8');

test('every verb a runtime registers is known to the check', () => {
  const internal = new Set(['expect_loc', 'expect_checks', 'shot_more']);
  const files = ['checks/index.ts', 'checks/expectloc.ts', 'sitemap/index.ts', 'docs/index.ts', 'programs/index.ts', 'schedule/index.ts', 'extract/index.ts', 'extract/pages.ts', 'pictures/index.ts'];
  for (const f of files) for (const m of src(f).matchAll(/rt\.register\('(\w+)'/g)) if (!internal.has(m[1])) assert.ok(VERBS.has(m[1]) || EXTRA_VERBS.has(m[1]), `${m[1]} (${f}) is not in VERBS or EXTRA_VERBS of src/test/lint.ts`);
});

test('every key expect() reads is in EXPECT_KEYS', () => {
  const read = new Set<string>();
  const grab = (text: string) => {
    for (const m of text.matchAll(/\bo\.([a-z_]+)\b/g)) read.add(m[1]);
  };
  grab(src('checks/expectloc.ts'));
  const rt = src('runtime.ts');
  grab(rt.slice(rt.indexOf('async expect(rc, step)'), rt.indexOf('async click(rc, step)')));
  const ix = src('checks/index.ts');
  const from = ix.indexOf('async function expectChecks');
  grab(ix.slice(from, ix.indexOf('// ────', from)));
  for (const m of src('test/runner.ts').matchAll(/step\.opts\.(\w+)/g)) read.add(m[1]);
  read.delete('attach'); // shot(attach=), not expect
  const missing = [...read].filter((k) => !EXPECT_KEYS.has(k));
  assert.deepEqual(missing, [], 'keys read by expect() but missing from src/checks/keys.ts');
});

test('the options the runner reads for exec, request, as, mail are accepted', () => {
  const r = src('test/runner.ts');
  const check = (verb: string, re: RegExp) => {
    const keys = [...r.matchAll(re)].map((m) => m[1]);
    assert.ok(keys.length, `${verb}: the runner reads some options`);
    for (const k of keys) assert.equal(lintTestText(`${verb}('x', ${k}=1)`).filter((i) => /unknown option/.test(i.message)).length, 0, `${verb}(${k}=)`);
  };
  check('exec', /\bex\.opts\.(\w+)/g);
  check('request', /\bq\.opts\.(\w+)/g);
  check('as', /\ba\.opts\.(\w+)/g);
  check('mail', /\bml\.opts\.(\w+)/g);
});

// ── zero false positives on the files in this repo ──

test('every .aw file in the repo is clean', () => {
  const root = join(import.meta.dirname, '..');
  const found: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      if (n.startsWith('.') || n === 'node_modules' || n === 'dist') continue;
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(aw|awtest)$/i.test(n)) found.push(p);
    }
  };
  walk(root);
  assert.ok(found.length >= 1, 'at least the scoreboard suite');
  assert.deepEqual(lintFiles(found.map((file) => ({ file: file.slice(root.length + 1), text: readFileSync(file, 'utf8') }))), []);
  assert.ok(findTestFiles([join(root, 'bench')]).length >= 1);
});
