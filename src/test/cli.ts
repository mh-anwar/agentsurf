// `agentsurf test`: find test files, run them, print a report an agent can afford to read.

import { existsSync, globSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { createAgentsurf } from '../index.ts';
import { parseConditions, parseConditionSpec, planConditions, type ConditionOpts } from '../conditions.ts';
import { loadTierMemory, saveTierMemory } from './memory.ts';
import { AwError } from '../types.ts';
import { flushHars } from '../har.ts';
import { convertPlaywright } from './convert.ts';
import { lintFiles } from './lint.ts';
import { expandConditions, parseTestFile, type TestCase } from './parse.ts';
import { stageReport } from './artifacts.ts';
import { formatReport, summarize, testLine } from './report.ts';
import { recordCase, runAll, type RunOptions, type TestResult } from './runner.ts';
import { formatTotals, resetTotals, tracing } from '../trace.ts';
import { watchResources } from './resources.ts';
import { githubAnnotations, parseReporters, writeJunit } from './reporters.ts';
import { durationKey, durationsPath, inFileOrder, orderLongestFirst, readDurations, resolveOrder, writeDurations } from './order.ts';
import { lastFailedKey, lastFailedPath, parseShard, readLastFailed, shardCases, writeLastFailed } from './shard.ts';
import { startServer, type RunningServer } from './server.ts';
import { expandRepeats, mergeRepeats } from './retry.ts';

const TEST_HELP = `agentsurf test - end-to-end tests in agentsurf programs, failures in a few lines

  agentsurf test [paths|globs]       run *.aw / *.awtest files (default: ./tests, else .)
        --base URL                  resolve relative open('/x') against it (also AGENTSURF_BASE; overrides "# base:")
        --workers N                 tests in parallel (default 3)
        --grep TEXT                 only tests whose "file name" contains TEXT (the name after # each: values: --grep /admin/home picks one page)
        --grep-test TEXT            only tests whose "## " title as written, or its name with the "# each:" value ("page [/a]"), contains TEXT
        --setup CMD  --teardown CMD shell commands run once for the whole run; name=value lines setup prints are \${name} in
                                    every test of every file. \${worker} is the worker's number, 0 to N-1 (AW_WORKER in commands)
        --bail                      stop after the first failure
        --retries N                 rerun a failed test in a fresh session (its own # setup: again), up to N more times; one that
                                    then passes is reported as "~ flaky (passed on attempt 2): <first error>"
        --repeat N                  run every test N times (flake hunting); some runs failing = flaky, all failing = failed
        --fail-on-flaky             a flaky test fails the run (exit 1); the summary counts flaky tests apart either way
        --update                    accept new or changed snapshot('name') baselines
        --ci                        a missing snapshot baseline fails instead of being written
        --json                      machine-readable result (each test: engine, engines, emulation, ms, failure, evidence;
                                    with --retries/--repeat: attempts, flaky, firstFailure, runs, failedRuns)
        --verbose                   one line per test, with the engine that ran it, printed as each test ends
        --report-file FILE.html     one offline HTML report with embedded screenshots (64 MiB of images max)
        --report DIR                write DIR/index.html: every test's result with a full-page screenshot of where it ended
                                    (and of every shot(full=1, attach='label') step in between)
        --quiet                     no "… 12/46 done" lines on stderr while a long run is going
        --engine NAME               load every page in chrome | ghost | lightpanda | wire | firefox | webkit (overrides "# engine:")
        --no-browser  --no-ghost  --no-chrome  --no-lightpanda   switch an engine off     --browser chrome|firefox|webkit   the real browser to use
        --throttle SPEED            every test on a slow link: 2g | slow3g | slow4g | fast4g | offline, or down/up/latency: 1.5mbps/500kbps/200ms
        --cpu N|mid|low             every test on a slow CPU: N times slower, mid = 4, low = 6
        --device NAME               every test on this device: 'iPhone 15', 'Pixel 8', …
        --matrix 'A; B; C'          run every test once per condition, e.g. 'fast; slow3g cpu=4; offline' (fast = no throttling; the condition
                                    is in the test's name). offline: the first open() loads, then the network is gone. These run in chrome;
                                    limits nobody set (5 s per expect, 60 s per test) grow with the throttling
        --har FILE                  answer every test's requests from a recorded HAR file, so the run does not need the site; a request
                                    that is not in it fails, saying so (--har-missing pass lets it through)
        --har-update                record instead: the real site answers and the file (--har, or each test's "# har:") is written
        --images                    load page images (on by itself when a test takes screenshots or checks layout, accessibility, requests or performance)
        --check                     only check the files (unknown verbs and expect() options, \${names} nothing sets, bad "#" headers):
                                    no browser starts; a normal run does this check first and stops on a problem
        --no-exec                   refuse "# setup:", "# teardown:" and exec() commands
        --timeout SEC               per-test limit (default 60)
        --excerpt N                 tokens of page shown with a failure (default 200)
        --lazy                      experimental: an action returns once dispatched and the next step catches up with it
                                    (also AGENTSURF_TEST_LAZY=1)
  agentsurf test --record out.aw "open('/'); click('Sign in'); expect('Welcome')" [--base URL] [--profile NAME]
                                    run the program; if it passes (and passes again in a fresh session), write it as a test
                                    with numbered targets replaced by their visible labels
  agentsurf test --from-playwright tests/login.spec.ts [-o tests/login.aw] [--navigation-wrappers visit,goTo]
                                    translate a Playwright Test spec into a test file (stdout without -o); what it
                                    cannot translate is kept as "# TODO: <the statement>" lines
                                    --navigation-wrappers maps named helpers taking (page, address) to open(address)

  CI:          --reporter junit[=FILE]|github  also write JUnit XML (default junit.xml, in --output-dir DIR if given) and/or print
                                    GitHub Actions ::error annotations (comma-separate: --reporter junit=r.xml,github)
        --shard i/n                 run the i-th of n deterministic slices of the tests (a file with file-level # setup:/# teardown: stays whole)
        --order longest|file        longest known test first (default while the memory is on; durations in node_modules/.cache/agentsurf/durations.json)
                                    or file order (default with AGENTSURF_TEST_MEMORY=0); AGENTSURF_TEST_ORDER. Reports stay in file order
        --last-failed               run only the tests that failed in the previous run (stored in node_modules/.cache/agentsurf/last-failed.json)
        --server CMD --wait-url URL start CMD (own process group), wait until URL answers, stop it after the run; an already-answering
                                    URL is reused unless --no-reuse-server;  --server-timeout SEC (default 60)

  Test file:   # base: http://localhost:3000  (also # profile: parent, # timeout: 30, # engine: chrome)
               # expect-timeout: 5                 how long one assertion waits (then "# timeout:" is only the whole test's limit)
               # soft: on                          a failing expect does not end the test; all failures are reported together
               # har: shop.har                   requests are answered from this recording, next to the test file
                                                 (also: # har: shop.har, missing=pass, match=url); --har-update records it
               # emulate: slow3g cpu=4 device='iPhone 15'    emulate()'s options for the whole test
               # conditions: fast; slow3g cpu=4; offline     run it once per condition (what --matrix does for all)
               # each: path in /home, /help        the test runs once per value, \${path} standing for it (also in its name)
               # profile: \${profile}              a sign-in file that a setup command wrote and printed as profile=/path.json
               # setup: node scripts/seed.mjs      shell commands; name=value lines they print become \${name}
               # teardown: node scripts/clean.mjs  (top of file: once per file; under a ## test: for that test)
               # setup: import app/world.mjs#makeWorld   in-process: called with (base, {name, vars}); returns the values
               ## sign in works
               open('/login'); fill('Email','a@b.co'); submit(); expect('Welcome'); expect(url='/dashboard')
               open('file:./page.html')           a local page next to this test file, independent of --base
  Commands:    exec('node scripts/otp.mjs', as='otp', retry=10); fill('Code', '\${otp}')
               mail(to='\${email}', wait=30); open('\${mail.link}')   newest message in a local Mailpit (AGENTSURF_MAILPIT=http://127.0.0.1:54324);
                                                                       also \${mail.subject}, \${mail.code}, \${mail.text}
  Assertions:  expect('text')  expect('Item', n=3)  expect(not='Error')  expect(url='/cart')  expect(title='Cart')
               expect(role='heading', level=1)  expect(axe=0, tags='wcag2a,wcag2aa', impact='serious', disable='…', exclude='…')
               expect(overflow=0)  expect(audit=0)  expect(console=0)  expect(requests=0, allow='favicon', allow_status='401')
               expect(lcp=2500, cls=0.1, tbt=200, requests_max=50, kb=500)   performance budgets, "at most" (also ttfb, fcp, inp; perf() shows them)
               expect(same='menu', of='nav a')   the same text in every test of the run that says so    expect(…, soft=1)
               snapshot('name')   compare the page's text view with __aw_snapshots__/ (--update to accept)
  Exit code 0 when everything passes, 1 on a failure, 2 on bad usage.
`;

interface TestFlags {
  paths: string[];
  str: Record<string, string>;
  bool: Set<string>;
}

const BOOL = new Set(['lazy', 'quiet', 'images', 'bail', 'update', 'ci', 'json', 'verbose', 'help', 'v', 'no-ghost', 'no-lightpanda', 'no-browser', 'no-chrome', 'no-exec', 'record', 'last-failed', 'no-reuse-server', 'check', 'fail-on-flaky', 'har-update']);
const VALUE = new Set(['from-playwright', 'navigation-wrappers', 'out', 'grep-test', 'setup', 'teardown', 'report', 'report-file', 'base', 'workers', 'grep', 'timeout', 'excerpt', 'engine', 'browser', 'record', 'profile', 'name', 'reporter', 'output-dir', 'shard', 'order', 'server', 'wait-url', 'server-timeout', 'retries', 'repeat', 'throttle', 'cpu', 'device', 'matrix', 'har', 'har-missing']);

function parseTestArgs(argv: string[]): TestFlags {
  const f: TestFlags = { paths: [], str: {}, bool: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('=');
      const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (eq > 0) f.str[name] = a.slice(eq + 1);
      else if (BOOL.has(name)) f.bool.add(name);
      else if (i + 1 < argv.length) f.str[name] = argv[++i];
      else f.bool.add(name);
    } else if (a === '-v') f.bool.add('verbose');
    else if (a === '-o' && i + 1 < argv.length) f.str.out = argv[++i];
    else f.paths.push(a);
  }
  return f;
}

const SKIP_DIRS = new Set(['node_modules', '__aw_snapshots__', '.git', 'dist']);
const isTestFile = (p: string) => /\.(aw|awtest)$/i.test(p);

function walk(dir: string, out: string[]) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (isTestFile(e.name)) out.push(p);
  }
}

export function findTestFiles(paths: string[]): string[] {
  const roots = paths.length ? paths : [existsSync('tests') ? 'tests' : '.'];
  const out: string[] = [];
  for (const r of roots) {
    if (/[*?{[]/.test(r)) out.push(...globSync(r).filter((p) => isTestFile(p) && statSync(p).isFile()));
    else if (!existsSync(r)) throw new Error(`no such file or directory: ${r}`);
    else if (statSync(r).isDirectory()) walk(r, out);
    else out.push(r);
  }
  return [...new Set(out.map((p) => resolve(p)))].sort();
}

export async function testCommand(argv: string[], io: { out: (s: string) => void; err: (s: string) => void } = { out: (s) => console.log(s), err: (s) => console.error(s) }): Promise<number> {
  const f = parseTestArgs(argv);
  if (f.bool.has('help')) {
    io.out(TEST_HELP);
    return 0;
  }
  // a flag that does nothing is worse than an error: the run would not be what was asked for
  const unknown = [...Object.keys(f.str), ...f.bool].filter((k) => !BOOL.has(k) && !VALUE.has(k));
  if (unknown.length) {
    io.err(`agentsurf test: unknown option${unknown.length > 1 ? 's' : ''} ${unknown.map((k) => '--' + k).join(', ')} (agentsurf test --help lists them)`);
    return 2;
  }
  if (f.bool.has('navigation-wrappers') || (f.str['navigation-wrappers'] !== undefined && f.str['from-playwright'] === undefined)) {
    io.err('use --navigation-wrappers visit,goTo with --from-playwright FILE');
    return 2;
  }
  if (f.str['from-playwright'] !== undefined) return fromPlaywright(f, io);
  const portable = f.str['report-file'];
  if (f.bool.has('report') || f.bool.has('report-file') || f.str.report === '' ||
      (portable !== undefined && (f.str.report !== undefined || !/\.html$/i.test(portable)))) {
    io.err('Choose --report DIR or --report-file FILE.html');
    return 2;
  }
  const env = process.env;
  // a test's own `agentsurf run` commands start clean and leave nothing running (src/helper)
  env.AGENTSURF_STAY_OPEN ??= '0';
  // --lazy: actions return once dispatched and the next step catches up (experimental; docs/research/LAZY-ACTIONS.md)
  if (f.bool.has('lazy')) env.AGENTSURF_TEST_LAZY = '1';
  const engine = f.str.engine?.toLowerCase();
  const opts: RunOptions = {
    engine: engine && engine !== 'auto' ? engine : undefined,
    exec: !f.bool.has('no-exec'),
    base: f.str.base ?? env.AGENTSURF_BASE,
    workers: Math.max(1, Number(f.str.workers ?? env.AGENTSURF_TEST_WORKERS ?? 3) || 3),
    bail: f.bool.has('bail'),
    update: f.bool.has('update'),
    ci: f.bool.has('ci') || (!!env.CI && env.CI !== '0' && env.CI !== 'false'),
    timeoutMs: (Number(f.str.timeout) || 60) * 1000,
    timeoutSet: !!Number(f.str.timeout),
    excerptTokens: Math.max(200, Number(f.str.excerpt) || 200),
    verbose: f.bool.has('verbose'),
    runSetup: f.str.setup ? [f.str.setup] : undefined,
    runTeardown: f.str.teardown ? [f.str.teardown] : undefined,
  };

  let reporters: ReturnType<typeof parseReporters>;
  let shard: { index: number; total: number } | undefined;
  let repeat = 1;
  let conditions: ConditionOpts | undefined;
  try {
    for (const name of ['throttle', 'cpu', 'device', 'matrix']) if (f.bool.has(name) || f.str[name] === '') throw new Error(`--${name} needs a value`);
    const flags = ['throttle', 'cpu', 'device'].filter((k) => f.str[k] !== undefined);
    if (flags.length) conditions = parseConditionSpec(flags.map((k) => `${k}='${f.str[k]}'`).join(' '));
    const all = f.str.matrix !== undefined ? parseConditions(f.str.matrix).map((c) => c.opts) : [];
    if ([conditions, ...all].some((c) => planConditions(c).start || planConditions(c).offline)) {
      const other = opts.engine && opts.engine !== 'chrome' ? `--engine ${opts.engine}` : f.bool.has('no-chrome') ? '--no-chrome' : /^(firefox|webkit|safari)$/i.test(f.str.browser ?? '') ? `--browser ${f.str.browser}` : '';
      if (other) throw new Error(`throttling and device emulation need chrome, which ${other} rules out`);
    }
    const count = (name: string, min: number) => {
      const v = f.str[name];
      if (v === undefined) return undefined;
      if (!/^\d+$/.test(v) || Number(v) < min) throw new Error(`--${name} takes a whole number${min ? ` of at least ${min}` : ''}, not '${v}'`);
      return Number(v);
    };
    if (f.bool.has('har') || f.str.har === '') throw new Error('--har needs a file');
    const missing = f.str['har-missing'];
    if (f.bool.has('har-missing') || (missing !== undefined && !/^(pass|refuse)$/.test(missing))) throw new Error('--har-missing takes pass or refuse');
    if (f.str.har || missing || f.bool.has('har-update')) opts.har = { file: f.str.har && resolve(process.cwd(), f.str.har), update: f.bool.has('har-update'), missing };
    opts.retries = count('retries', 0);
    repeat = count('repeat', 1) ?? 1;
    reporters = parseReporters(f.str.reporter, f.str['output-dir']);
    shard = f.str.shard ? parseShard(f.str.shard) : undefined;
    if (f.str.order && !/^(longest|file)$/i.test(f.str.order)) throw new Error(`--order wants longest or file (got "${f.str.order}")`);
    if (f.str.server && !f.str['wait-url']) throw new Error('--server needs --wait-url URL (what to wait for)');
  } catch (e) {
    io.err(`agentsurf test: ${(e as Error).message}${e instanceof AwError && e.hint ? ` (${e.hint})` : ''}`);
    return 2;
  }

  let wantImages = f.bool.has('images');
  const browser = f.str.browser?.toLowerCase() === 'safari' ? 'webkit' : f.str.browser?.toLowerCase();
  const mk = () =>
    createAgentsurf({
      store: 'memory:',
      cache: false,
      atlas: false,
      // a test file is the person's own program: a sign-in file its setup wrote may be loaded, and its steps are not asked about twice
      profileFiles: true,
      // Images cost time and memory and most page checks do not look at them, so a run loads them only when it
      // asks for something that does: a screenshot, a layout or accessibility check, a request check (--images forces it)
      env: { ...process.env, AGENTSURF_IMAGES: process.env.AGENTSURF_IMAGES ?? (wantImages ? '1' : '0'), AGENTSURF_CONFIRM: process.env.AGENTSURF_CONFIRM ?? 'never', AGENTSURF_SETTLE: process.env.AGENTSURF_SETTLE ?? 'test' },
      budget: opts.excerptTokens,
      ...(f.bool.has('no-ghost') ? { ghost: false } : {}),
      ...(f.bool.has('no-lightpanda') ? { lightpanda: false } : {}),
      ...(f.bool.has('no-browser') ? { chrome: false, firefox: false, webkit: false } : {}),
      ...(f.bool.has('no-chrome') ? { chrome: false } : {}),
      ...(browser === 'chrome' || browser === 'firefox' || browser === 'webkit' ? { browser } : {}),
    });

  if (f.str.record !== undefined || f.bool.has('record')) {
    // agentsurf test --record out.aw "program"   (--record may also come first: out.aw is then its value)
    const [file, ...rest] = f.str.record !== undefined ? [f.str.record, ...f.paths] : f.paths;
    const program = rest.join(' ');
    if (!file || !program.trim()) {
      io.err('usage: agentsurf test --record out.aw "open(\'/\'); click(\'Sign in\'); expect(\'Welcome\')" [--base URL] [--profile NAME]');
      return 2;
    }
    const rt = await mk();
    try {
      const name = f.str.name ?? basename(file).replace(/\.(aw|awtest)$/i, '').replace(/[-_]+/g, ' ');
      const r = await recordCase(rt, name, program, { ...opts, file, profile: f.str.profile });
      if (!r.ok) {
        io.out(`✗ not recorded: ${r.message}`);
        return 1;
      }
      writeFileSync(file, r.text!);
      io.out(`✓ recorded ${file} (${r.text!.trim().split('\n').filter((l) => l && !l.startsWith('#')).length} steps, replayed once in a fresh session)`);
      return 0;
    } catch (e) {
      io.err(`✗ ${(e as Error).message}`);
      return 2;
    } finally {
      await rt.close();
    }
  }

  let files: string[];
  try {
    files = findTestFiles(f.paths);
  } catch (e) {
    io.err((e as Error).message);
    return 2;
  }
  const cwd = process.cwd();
  const rel = (p: string) => (p.startsWith(cwd + '/') ? p.slice(cwd.length + 1) : p);
  // the static check first: a typo fails here in milliseconds, with every problem named as file:line, not after a browser start
  const problems = lintFiles(files.map((file) => ({ file: rel(file), text: readFileSync(file, 'utf8') })), { externalSetup: !!f.str.setup });
  if (problems.length) {
    io.out(`${problems.length} problem${problems.length > 1 ? 's' : ''} in the test files (nothing was run):\n${problems.join('\n')}`);
    return 2;
  }
  if (f.bool.has('check')) {
    io.out(`${files.length} file${files.length === 1 ? '' : 's'} ok`);
    return 0;
  }
  let cases: TestCase[] = [];
  const bad: TestResult[] = [];
  for (const file of files) {
    try {
      cases.push(...expandConditions(parseTestFile(readFileSync(file, 'utf8'), rel(file)), { flags: conditions, matrix: f.str.matrix }));
    } catch (e) {
      bad.push({ file: rel(file), name: basename(file), line: 1, ok: false, ms: 0, steps: 0, failure: { line: 1, step: '', message: (e as Error).message, excerpt: '' } });
    }
  }
  // snapshots live next to the file; keep paths real for them
  for (const c of cases) c.file = resolve(cwd, c.file);
  const grep = f.str.grep?.toLowerCase();
  if (grep) cases = cases.filter((c) => `${rel(c.file)} ${c.name}`.toLowerCase().includes(grep));
  const grepTest = f.str['grep-test']?.toLowerCase();
  if (grepTest) {
    const all = cases;
    // an exact name wins over a substring, so `--grep-test "login"` is one test even when "login again" exists
    const exact = cases.filter((c) => [c.title ?? c.name, c.name].some((t) => t.toLowerCase() === grepTest));
    cases = exact.length ? exact : cases.filter((c) => [c.title ?? c.name, c.name].some((t) => t.toLowerCase().includes(grepTest)));
    if (!cases.length && !bad.length) {
      const names = [...new Set(all.map((c) => c.name))];
      io.out(`no tests match --grep-test "${f.str['grep-test']}"${names.length ? '; available: ' + names.slice(0, 20).map((n) => `"${n}"`).join(', ') + (names.length > 20 ? `, … ${names.length - 20} more` : '') : ''}`);
      return 1;
    }
  }
  if (opts.har?.update && !opts.har.file && cases.length && !cases.some((c) => c.har)) {
    io.err('agentsurf test: --har-update has no file to write: add --har FILE, or "# har: FILE" to a test file');
    return 2;
  }
  const reportOutput = portable || f.str.report;
  const prepareReport = () => reportOutput ? stageReport(resolve(cwd, reportOutput), !!portable) : undefined;
  function publish(report: ReturnType<typeof stageReport> | undefined, summary: ReturnType<typeof summarize>) {
    if (!report) return '';
    try {
      const warning = report.publish(summary);
      if (warning) io.err(warning);
      return `\nreport: ${report.path}`;
    } catch (error) {
      summary.ok = false;
      summary.reportError = `could not write the report: ${(error as Error).message}`;
      io.err(summary.reportError);
      return '';
    } finally {
      report.cleanup();
    }
  }
  // A successful empty selection still replaces the previous HTML. Do not start the app or browser.
  function emptyRun(message: string) {
    const summary = summarize([], 0);
    summary.executions = 0;
    const path = publish(prepareReport(), summary);
    io.out(reportOutput && f.bool.has('json') ? JSON.stringify(summary, null, 2) : message + path);
    return summary.ok ? 0 : 1;
  }
  const failedStore = lastFailedPath(cwd);
  if (f.bool.has('last-failed')) {
    const prev = new Set(failedStore ? readLastFailed(failedStore) : []);
    cases = cases.filter((c) => prev.has(lastFailedKey(rel(c.file), c.name)));
    if (!cases.length && !bad.length) {
      return emptyRun('no failed tests from the previous run');
    }
  }
  if (shard) {
    cases = shardCases(cases, shard.index, shard.total);
    if (!cases.length && !bad.length) {
      return emptyRun(`shard ${shard.index}/${shard.total}: no tests`);
    }
  }
  if (!cases.length && !bad.length) {
    if (files.length && !grep) return emptyRun('no tests match');
    io.out(files.length ? 'no tests match' : 'no test files found (*.aw, *.awtest)');
    return 1;
  }
  // --repeat N: each test N times, next to each other (a file's tests stay together for its setup); merged after the run
  // (each repeat its own copy: results are put back in file order by object)
  if (repeat > 1) cases = expandRepeats(cases, repeat);

  // longest-first, applied after the shard (the shard partition is by name, so it never depends on past timings)
  const order = resolveOrder(f.str.order, env);
  const durFile = order.mode === 'longest' ? durationsPath(cwd, env, order.explicit) : undefined;
  const fileOrder = cases;
  if (durFile && cases.length > 1) cases = orderLongestFirst(cases, readDurations(durFile), (c) => durationKey(rel(c.file), c.name));
  // reordered: no setup lookahead with several workers (runner.ts lookaheadOn); the same order as the files: it stays
  opts.order = cases.some((c, i) => c !== fileOrder[i]) ? 'longest' : 'file';
  if (cases.some((c) => !!c.console || c.steps.some((st) => /\b(?:screenshot|shot|overflow|audit|record|perf)\s*\(|\b(?:requests|requests_max|console|overflow|overflow_px|no_overflow|audit|axe|lcp|cls|kb)\s*=/.test(st.src)))) wantImages = true;
  const t0 = performance.now();
  if (tracing()) resetTotals();
  let server: RunningServer | undefined;
  // Ctrl-C or a SIGTERM ends the process without its 'exit' event: the --server command (its own process group, so the terminal's
  // Ctrl-C never reached it) and the browsers have to be stopped here. A second signal kills at once.
  let stopServer: ((graceMs?: number) => Promise<void>) | undefined;
  let closeRuntime: (() => Promise<void>) | undefined;
  const onSignal = (sig: NodeJS.Signals) => {
    unwatchSignals();
    const code = sig === 'SIGINT' ? 130 : 143;
    setTimeout(() => process.exit(code), 8000).unref();
    void Promise.allSettled([closeRuntime?.(), stopServer?.(1000)]).then(() => process.exit(code));
  };
  const unwatchSignals = () => {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  if (f.str.server) {
    try {
      server = await startServer({ cmd: f.str.server, waitUrl: f.str['wait-url'], timeoutMs: (Number(f.str['server-timeout']) || 60) * 1000, reuse: !f.bool.has('no-reuse-server'), onSpawn: (stop) => (stopServer = stop) });
      if (!f.bool.has('quiet')) io.err(server.reused ? `server: ${f.str['wait-url']} already answers, reusing it` : `server: ${f.str['wait-url']} is up`);
    } catch (e) {
      unwatchSignals();
      io.err(`agentsurf test: ${(e as Error).message}`);
      return 1;
    }
  }
  const watch = watchResources();
  const rt = await mk().catch(async (e) => {
    unwatchSignals();
    await server?.stop();
    throw e;
  });
  closeRuntime = () => rt.close();
  // which engine each site needed, remembered between runs (a week at most) so a suite does not re-learn it every time
  const mem = env.AGENTSURF_TEST_MEMORY;
  const memory = opts.engine || mem === '0' ? undefined : mem && mem !== '1' ? resolve(cwd, mem) : existsSync(join(cwd, 'node_modules')) ? join(cwd, 'node_modules', '.cache', 'agentsurf', 'engines.json') : undefined;
  const tierMemory = memory ? loadTierMemory(memory, rt) : undefined;
  let report: ReturnType<typeof stageReport> | undefined;
  let results: TestResult[];
  let resources: ReturnType<typeof watch.stop>;
  // A long run is not silent: with --verbose each test's line is printed as it ends; otherwise stderr gets a count
  // every 15 s (stdout stays the report an agent reads).
  const live = f.bool.has('verbose') && !f.bool.has('json');
  let done = 0;
  let failedSoFar = 0;
  const beat = f.bool.has('quiet') || live ? undefined : setInterval(() => io.err(`… ${done}/${cases.length} done${failedSoFar ? `, ${failedSoFar} failed` : ''} (${Math.round((performance.now() - t0) / 1000)}s)`), 15_000);
  beat?.unref();
  try {
    report = prepareReport();
    if (report) opts.report = report.staging;
    const ran = await runAll(rt, cases, opts, (r) => {
      done++;
      if (!r.ok) failedSoFar++;
      if (live) io.out(testLine({ ...r, file: rel(r.file) }));
    });
    // the report keeps file order whatever order the tests ran in; tests --bail never started are left out
    results = inFileOrder(fileOrder, cases, ran);
  } catch (error) {
    report?.cleanup();
    throw error;
  } finally {
    if (beat) clearInterval(beat);
    // measured before the browser is closed: after that its processes are gone from the tree
    resources = watch.stop();
    if (memory && tierMemory) saveTierMemory(memory, rt, tierMemory);
    unwatchSignals();
    await rt.close();
    if (opts.har?.update) for (const line of await flushHars()) io.err(`har: wrote ${rel(line)}`);
    await server?.stop();
  }
  const executions = repeat > 1 ? results.reduce((n, r) => n + (r.skipped ? 0 : r.attempts ?? 1), 0) : undefined;
  if (repeat > 1) results = mergeRepeats(results);
  if (durFile && results) try {
    writeDurations(durFile, results.filter((r) => !r.skipped && r.ms > 0).map((r) => ({ key: durationKey(rel(r.file), r.name), ms: r.ms })));
  } catch {}
  // AGENTSURF_TEST_TRACE: the run's step time per phase, and per phase for each verb
  if (tracing()) process.stderr.write(formatTotals());
  results = [...bad, ...results].map((r) => ({ ...r, file: rel(r.file) }));
  const ms = Math.round(performance.now() - t0);
  const failOnFlaky = f.bool.has('fail-on-flaky');
  const s = summarize(results, ms, { failOnFlaky });
  if (executions !== undefined) s.executions = executions;
  if (resources) s.resources = resources;
  const reportPath = publish(report, s);
  if (failedStore) try {
    writeLastFailed(failedStore, results.map((r) => lastFailedKey(r.file, r.name)), results.filter((r) => !r.ok || (failOnFlaky && r.flaky)).map((r) => lastFailedKey(r.file, r.name)));
  } catch {}
  for (const r of reporters) {
    if (r.name === 'junit') {
      try {
        writeJunit(s, r.path!);
        io.err(`junit: ${r.path}`);
      } catch (e) {
        io.err(`could not write the junit report: ${(e as Error).message}`);
      }
    }
  }
  const annotations = reporters.some((r) => r.name === 'github') ? githubAnnotations(s) : [];
  if (annotations.length) io.out(annotations.join('\n'));
  io.out(f.bool.has('json') ? JSON.stringify(s, null, 2) : formatReport(s, { verbose: f.bool.has('verbose'), streamed: live }) + reportPath);
  return s.ok ? 0 : 1;
}

/** agentsurf test --from-playwright spec.ts [-o out.aw] */
function fromPlaywright(f: TestFlags, io: { out: (s: string) => void; err: (s: string) => void }): number {
  const spec = f.str['from-playwright'];
  if (!spec || f.paths.length) {
    io.err('usage: agentsurf test --from-playwright tests/login.spec.ts [-o tests/login.aw]');
    return 2;
  }
  let source: string;
  try {
    source = readFileSync(spec, 'utf8');
  } catch (e) {
    io.err(`agentsurf test: cannot read ${spec}: ${(e as Error).message}`);
    return 2;
  }
  let r: ReturnType<typeof convertPlaywright>;
  try {
    const navigationWrappers = f.str['navigation-wrappers']?.split(',').map((v) => v.trim());
    if (navigationWrappers?.some((v) => !/^[a-zA-Z_$][\w$]*$/.test(v))) throw new Error('--navigation-wrappers takes comma-separated function names');
    r = convertPlaywright(source, { file: spec, navigationWrappers });
  } catch (e) {
    io.err(`agentsurf test: ${(e as Error).message}`);
    return 2;
  }
  const summary = `converted ${r.steps} step${r.steps === 1 ? '' : 's'} in ${r.tests} test${r.tests === 1 ? '' : 's'}, ${r.todos} TODO${r.todos ? ' (lines starting "# TODO:" keep what was not converted)' : ''}`;
  if (f.str.out) {
    try {
      writeFileSync(f.str.out, r.text);
    } catch (e) {
      io.err(`agentsurf test: cannot write ${f.str.out}: ${(e as Error).message}`);
      return 2;
    }
    io.out(`${summary}\nwrote ${f.str.out}`);
  } else {
    io.out(r.text.replace(/\n$/, ''));
    io.err(summary);
  }
  return 0;
}
