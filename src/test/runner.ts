// Runs test cases against one agentsurf runtime. No model, no randomness: every test gets a fresh
// session (empty cookie jar, no history), steps run one at a time so a failure names its line,
// and a failure carries a small excerpt of the page instead of a trace.

import { spawn } from 'node:child_process';
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve as resolvePath } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describeThrottle, planConditions, slowFactor, withConditions } from '../conditions.ts';
import { relativePage } from '../localfiles.ts';
import { replayFetch } from '../har.ts';
import { createJar } from '../net/cookies.ts';
import { parseProgram, type Arg, type Step } from '../dsl.ts';
import { liveId, SESSION_NS, type SessionRecord } from '../session.ts';
import { isBrowser, isLight, type RuntimeImpl } from '../runtime.ts';
import type { Tier } from '../types.ts';
import { squash } from '../tree.ts';
import { baseName, parseTestFile, type TestCase, type TestStep } from './parse.ts';
import { compareScreenshot, SCREENSHOT } from './screenshots.ts';
import { fileOf } from '../checks/shot.ts';
import { parseWidths } from '../checks/shots.ts';
import { pictureInfo, trackFiles, type SettledFile } from '../pictures/files.ts';
import { mergeProblems, PROBLEM_CAP } from '../engines/chrome/problems.ts';
import { problemLines } from '../checks/index.ts';
import { addToTotals, formatBucket, newBucket, traced, tracing } from '../trace.ts';
import { actionFrom, PASSIVE_VERBS, readEvidence, type LastAction } from './evidence.ts';
import { withRetries } from './retry.ts';

export interface RunOptions {
  /** overrides every test's own `# base:` */
  base?: string;
  workers: number;
  bail?: boolean;
  /** accept new/changed snapshots */
  update?: boolean;
  /** missing snapshot baselines fail instead of being written (CI) */
  ci?: boolean;
  /** per-test time limit */
  timeoutMs: number;
  /** --timeout was given: the limit holds as it is on a throttled test too */
  timeoutSet?: boolean;
  /** token budget of the page excerpt shown with a failure */
  excerptTokens: number;
  /** --verbose: also print what js() steps returned */
  verbose?: boolean;
  /** load every page in this engine (overrides `# engine:`) */
  engine?: string;
  /** false: `# setup:`, `# teardown:` and exec() are refused (--no-exec) */
  exec?: boolean;
  /** --setup / --teardown: shell commands run once for the whole run; what setup prints as name=value is `${name}` in every test */
  runSetup?: string[];
  runTeardown?: string[];
  /** --report dir: a full-page screenshot of where each test ended is saved there (tests that ran in a real browser) */
  report?: string;
  /** Start the engines the run will need before its first test (opt-in: AGENTSURF_TEST_PREWARM=1; measured no gain on the scoreboard, Dec 5) */
  prewarm?: boolean;
  /**
   * Same-site pinning (AGENTSURF_TEST_PIN): `static` (default) starts an automatic test in the real browser when another
   * test of the run on its site needs one, as read from the parsed tests before any runs; `dynamic` also when a test
   * of the run had to climb to the browser there; `off` never.
   */
  pin?: PinMode;
  /**
   * The order `cases` come in: 'longest' when --order longest actually reordered them (longest first). Lookahead is
   * then off with two or more workers (see lookaheadOn).
   */
  order?: 'longest' | 'file';
  /** --har FILE: every test's requests are answered from it (over `# har:`); update: recorded instead, to it or to the test's own */
  har?: { file?: string; update?: boolean; missing?: string };
  /** --retries N: a failed test runs again in a fresh session (with its own setup), up to N more times */
  retries?: number;
}

/** What the tests of one run share while it goes on. */
export interface RunState {
  /** sites (origins) where a test of this run needs a real browser: the other tests there start in one */
  browserOrigins: Set<string>;
  /** static: browserOrigins is planRun's and never changes during the run; dynamic: tests that climbed add to it */
  pin: PinMode;
}

export type PinMode = 'static' | 'dynamic' | 'off';

export interface Failure {
  /** 1-based line of the failing step in the test file */
  line: number;
  step: string;
  message: string;
  /** a few lines of the page as it was when the step failed */
  excerpt: string;
  /** at most two lines: requests that failed (or answered 4xx/5xx) and console errors since the action before the failure */
  evidence?: string[];
}

export interface TestResult {
  file: string;
  name: string;
  line: number;
  ok: boolean;
  skipped?: boolean;
  ms: number;
  steps: number;
  failure?: Failure;
  /** snapshot names written or updated in this test */
  wrote?: string[];
  /** the engine the test's last page was on: wire (HTTP, no scripts), ghost or lightpanda (scripts, no real browser), chrome, firefox, webkit */
  engine?: string;
  /** every engine a page of this test was on, in order, when there was more than one */
  engines?: string[];
  /** device, viewport, locale, timezone the test ran with (these force a real browser) */
  emulation?: string;
  /** things the person should know that did not fail the test (a sign-in with no cookies for this host) */
  warnings?: string[];
  /** --report: file name of the screenshot of where the test ended */
  shot?: string;
  /** expect(same=…) of this test: what it saw, compared with the other tests when the run ends */
  same?: { name: string; text: string; line: number; step: string }[];
  /** --report: screenshots the test asked for with shot(attach='label') */
  shots?: { label: string; file: string }[];
  /** --retries / --repeat: how many times the test ran in all (absent when once) */
  attempts?: number;
  /** it failed and then passed (a retry, or another --repeat run) */
  flaky?: boolean;
  /** the failure of a flaky test's first failing run */
  firstFailure?: Failure;
  /** --repeat N: the runs of this test, and how many of them failed */
  runs?: number;
  failedRuns?: number;
}

// ───────────────────────────── hooks ─────────────────────────────
//
// Test setup the page language cannot express (seeding a database, reading a one-time code from a
// local mailbox) is a shell command: `# setup:` / `# teardown:` headers, and the exec() step. They
// exist only in `agentsurf test`, which runs files the user wrote; the agent tool has no such verb.

export interface ExecResult {
  ok: boolean;
  out: string;
  err: string;
  /** exit code, or the signal that ended it */
  code?: number | string;
}

function runShell(cmd: string, env: Record<string, string | undefined>, timeoutMs: number, signal?: AbortSignal): Promise<ExecResult> {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let child;
    try {
      child = spawn(cmd, { shell: true, env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'], signal, timeout: timeoutMs });
    } catch (e) {
      return resolve({ ok: false, out: '', err: (e as Error).message });
    }
    child.stdout!.on('data', (d: Buffer) => (out = (out + d.toString('utf8')).slice(-65_536)));
    child.stderr!.on('data', (d: Buffer) => (err = (err + d.toString('utf8')).slice(-8192)));
    child.once('error', (e) => resolve({ ok: false, out, err: err || e.message }));
    child.once('close', (code, sig) => resolve({ ok: code === 0, out, code: code ?? sig ?? undefined, err: code === 0 ? err : err || (sig ? `killed (${sig}) after ${Math.round(timeoutMs / 1000)} s` : '') }));
  });
}

/** AGENTSURF_TEST_TRACE: a step the runner runs itself (not through the main step path) gets its trace line too */
async function traceStep<T>(verb: string, name: string, src: string, fn: () => Promise<T>): Promise<T> {
  if (!tracing()) return fn();
  const t = await traced(fn);
  addToTotals(verb, t.bucket, t.ms);
  process.stderr.write(`trace ${Math.round(t.ms)}ms ${name} :: ${src.slice(0, 90)}  ${formatBucket(t.bucket, t.ms)}\n`);
  return t.value;
}

/**
 * AGENTSURF_TEST_TRACE: a hook of a test (setup, teardown, exec, a lookahead's wait) is a step of its own in the trace.
 * Its phase is `spawn` for a shell command, `import` for an in-process `import file#export`, or the one given.
 */
function traceHook(what: string, name: string, cmd: string, ms: number, phase?: string): void {
  const b = newBucket();
  b.ms[phase ?? (IMPORT_HOOK.test(cmd.trim()) ? 'import' : 'spawn')] = ms;
  addToTotals(what, b, ms);
  process.stderr.write(`trace ${Math.round(ms)}ms ${what} ${name} :: ${cmd.slice(0, 90)}  ${formatBucket(b, ms)}\n`);
}

const tail = (s: string, n = 3) => s.trim().split('\n').slice(-n).join(' / ').slice(0, 300);

/**
 * Why a command failed, in one line: the error line of a stack trace (`Error: …`, `TypeError: …`, `error: …`)
 * rather than its last lines, then the exit code.
 */
export function whyFailed(r: ExecResult): string {
  const text = `${r.err}\n${r.out}`;
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const errLine = lines.find((l) => /^(?:Uncaught )?(?:[A-Z]\w*)?(?:Error|Exception)\b[:\s]/.test(l) || /^(?:error|fatal|ERROR|FATAL)\b[:\s]/.test(l) || /^AssertionError/.test(l));
  const code = r.code === undefined ? '' : typeof r.code === 'number' ? `exit code ${r.code}` : `killed (${r.code})`;
  const what = errLine ?? (lines.filter((l) => !/^at\s|^\^+$|^Node\.js v|^[{}\[\]();,]*$/.test(l)).slice(-2).join(' / ') || tail(text));
  return [what.slice(0, 300), code].filter(Boolean).join(' — ') || 'no output';
}

/** `name=value` lines a hook prints become ${name} in the tests; a JSON object does too. */
export function varsFrom(out: string): Record<string, string> {
  const vars: Record<string, string> = {};
  const t = out.trim();
  if (t.startsWith('{')) {
    try {
      for (const [k, v] of Object.entries(JSON.parse(t) as Record<string, unknown>)) if (v !== null && typeof v !== 'object') vars[k] = String(v);
      return vars;
    } catch {}
  }
  for (const line of t.split('\n')) {
    const m = /^([A-Za-z_][\w]*)=(.*)$/.exec(line.trim());
    if (m) vars[m[1]] = m[2];
  }
  return vars;
}

/** The scalar fields of an object as `${name}` values (what a JSON object printed by a hook gives). */
function scalarVars(obj: unknown): Record<string, string> {
  const vars: Record<string, string> = {};
  if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj as Record<string, unknown>)) if (v !== null && v !== undefined && typeof v !== 'object' && typeof v !== 'function') vars[k] = String(v);
  return vars;
}

/**
 * `import app/world.mjs` or `import app/world.mjs#makeWorld`: a hook that runs in the runner's own process instead
 * of a shell. The module (path relative to the working directory, like a command's) is loaded once per run; its
 * default export, or the named one, is called with (base, { file, name, vars, worker }) and what it returns (an
 * object, or name=value text) becomes `${name}` values. A command that merely starts with "import" (ImageMagick's)
 * is still a command: the form is exactly `import <file>.mjs|.js|.cjs|.ts|.mts[#export]`.
 */
export const IMPORT_HOOK = /^import\s+(\S+?\.(?:mjs|cjs|js|mts|ts))(?:#([A-Za-z_$][\w$]*))?$/;

const hookModules = new Map<string, Promise<Record<string, unknown>>>();

export interface HookContext {
  base: string;
  file?: string;
  name?: string;
  vars: Record<string, string>;
}

/** What one hook gave: the values it set, or why it failed (one line). */
export interface HookResult {
  ok: boolean;
  vars: Record<string, string>;
  why: string;
}

async function runImportHook(path: string, exportName: string | undefined, ctx: HookContext, timeoutMs: number, signal?: AbortSignal): Promise<HookResult> {
  const url = pathToFileURL(resolvePath(process.cwd(), path)).href;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    let mod = hookModules.get(url);
    if (!mod) hookModules.set(url, (mod = import(url) as Promise<Record<string, unknown>>));
    const m = await mod;
    const fn = exportName ? m[exportName] : m.default;
    if (typeof fn !== 'function') {
      const has = Object.keys(m).filter((k) => typeof m[k] === 'function');
      return { ok: false, vars: {}, why: `${path} has no ${exportName ? `function '${exportName}'` : 'default export function'}${has.length ? ` (it exports ${has.filter((k) => k !== 'default').join(', ') || 'default'}: use import ${path}#${has.find((k) => k !== 'default') ?? 'name'})` : ''}` };
    }
    const limit = new Promise<never>((_ok, no) => {
      timer = setTimeout(() => no(new Error(`still running after ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
      if (signal) {
        onAbort = () => no(new Error('the test ran out of time'));
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }
    });
    const got = await Promise.race([Promise.resolve((fn as (base: string, ctx: Omit<HookContext, 'base'>) => unknown)(ctx.base, { file: ctx.file, name: ctx.name, vars: { ...ctx.vars }, worker: ctx.vars.worker } as Omit<HookContext, 'base'>)), limit]);
    return { ok: true, vars: typeof got === 'string' ? varsFrom(got) : scalarVars(got), why: '' };
  } catch (e) {
    const err = e as Error;
    return { ok: false, vars: {}, why: `${err?.name && err.name !== 'Error' ? err.name + ': ' : ''}${err?.message ?? String(e)}`.split('\n')[0].slice(0, 300) };
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/** One `# setup:` / `# teardown:` / --setup line: a shell command, or an in-process `import file#export`. */
export async function runHook(cmd: string, env: Record<string, string | undefined>, ctx: HookContext, timeoutMs: number, signal?: AbortSignal): Promise<HookResult> {
  const imp = IMPORT_HOOK.exec(cmd.trim());
  if (imp) return runImportHook(imp[1], imp[2], ctx, timeoutMs, signal);
  const r = await runShell(cmd, env, timeoutMs, signal);
  return r.ok ? { ok: true, vars: varsFrom(r.out), why: '' } : { ok: false, vars: {}, why: whyFailed(r) };
}

/**
 * Steps that only a real browser can run (layout, pixels, accessibility, console, uploads, elements by role or state,
 * emulation, clicks at a point, page tools). The light engines (ghost, lightpanda) have no layout and no pixels; this
 * decides where a test starts, so it names every verb they cannot serve.
 */
export const NEEDS_BROWSER = /\b(?:emulate|upload|drop|within|js|peek|route|init|shot|screenshot|pdf|network|console|tools|call|overflow|audit|perf)\s*\(|\b(?:click|scroll|drag)\s*\([^)]*\b(?:x|y|dx|dy)\s*=|\bexpect\s*\([^)]*\b(?:overflow|overflow_px|no_overflow|audit|axe|console|requests|requests_max|ttfb|fcp|lcp|cls|tbt|inp|kb|label|testid|test_id|css|in|focused|checked|unchecked|disabled|enabled|selected|expanded|collapsed|pressed|hidden|visible|value|attr|exact)\s*=|\bexpect\s*\([^)]*\brole\s*=\s*['"](?!heading['"])/;

/**
 * What no light engine can do at all: pixels and layout (screenshots, overflow and accessibility audits, geometry, clicks at a
 * point, device emulation). A test pinned to lightpanda that has one is refused up front; NEEDS_BROWSER is wider (it also
 * holds what the light engines read wrongly or lack, like elements by role, which lightpanda hands to chrome by itself).
 */
const LAYOUT_STEP = /\b(?:emulate|shot|screenshot|pdf|overflow|audit|perf)\s*\(|\b(?:click|scroll|drag)\s*\([^)]*\b(?:x|y|dx|dy)\s*=|\bexpect\s*\([^)]*\b(?:overflow|overflow_px|no_overflow|audit|axe|css|visible|hidden|requests_max|ttfb|fcp|lcp|cls|tbt|inp|kb)\s*=/;

/** Why a test pinned to lightpanda cannot run there (not installed, or it needs layout or pixels), or undefined. */
export async function lightpandaRefusal(rt: Pick<RuntimeImpl, 'available'>, tc: Pick<TestCase, 'console' | 'steps' | 'viewport'>, pinnedBy: string): Promise<string | undefined> {
  if (!(await rt.available('lightpanda'))) return `${pinnedBy} needs the lightpanda engine, which is not installed here (agentsurf lightpanda install, or AGENTSURF_LIGHTPANDA=/path/to/lightpanda; AGENTSURF_LIGHTPANDA=0 turns it off)`;
  const why = tc.console ? '# console: clean needs the browser\'s own console' : tc.viewport ? '# viewport: needs a real viewport' : undefined;
  const bad = why ? undefined : tc.steps.find((st) => LAYOUT_STEP.test(st.src));
  const need = why ?? (bad ? `line ${bad.line} (${bad.src.trim().slice(0, 60)}) needs layout or pixels` : undefined);
  return need ? `${pinnedBy}, but lightpanda has no layout and no pixels and ${need}; use "# engine: auto" or "# engine: chrome" for this test` : undefined;
}

/**
 * How much longer the default limits of a test get: the slowest link and CPU its header, flags or own emulate() steps
 * set (slowFactor in src/conditions.ts). Each assertion's own default follows what is emulated when it runs.
 */
export function testSlowness(tc: Pick<TestCase, 'emulate' | 'steps'>): number {
  let now = withConditions({}, tc.emulate ?? {});
  let slow = slowFactor(now);
  for (const st of tc.steps) {
    if (!/\bemulate\s*\(/.test(st.src)) continue;
    try {
      now = withConditions(now, parseProgram(st.src)[0].opts);
      slow = Math.max(slow, slowFactor(now));
    } catch {} // the step itself says what is wrong with it
  }
  return slow;
}

/** ${today}, ${today+3}, ${today-1}: a date key (YYYY-MM-DD) in AGENTSURF_TZ (else TZ, else this machine's zone). */
export function dateKey(offsetDays: number, tz = process.env.AGENTSURF_TZ || process.env.TZ || undefined): string {
  let today: string;
  try {
    today = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch {
    today = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

function substitute(src: string, vars: Record<string, string>): string {
  return src.replace(/\$\{([A-Za-z_][\w.]*)(?:([+-])(\d+))?\}/g, (_m, name: string, sign?: string, num?: string) => {
    if (name === 'today' && !(name in vars)) return dateKey(sign ? (sign === '-' ? -1 : 1) * Number(num) : 0);
    if (sign) throw new Error(`\${${name}${sign}${num}} : only \${today+N} takes a number of days`);
    if (!(name in vars)) throw new Error(`\${${name}} is not set: a "# setup:" command prints ${name}=value, or exec('command', as='${name}') sets it`);
    return vars[name];
  });
}

const hookEnv = (tc: TestCase, base: string | undefined, vars: Record<string, string>) => ({
  ...process.env,
  AGENTSURF_BASE: base ?? '',
  AGENTSURF_TEST_FILE: tc.file,
  AGENTSURF_TEST_NAME: tc.name,
  ...Object.fromEntries(Object.entries(vars).map(([k, v]) => ['AW_' + k.toUpperCase(), v])),
});

/** What a test's own `# setup:` (or `# teardown:`) lines gave: the values they set, or the line that failed and why. */
export interface CaseHooks {
  ok: boolean;
  vars: Record<string, string>;
  failure?: { src: string; message: string; /** --no-exec: reported even when the test already failed */ refused?: boolean };
}

/** The values a test starts with: the run's and file's shared ones, and ${base}. */
function startVars(shared: Record<string, string>, base: string | undefined): Record<string, string> {
  const vars: Record<string, string> = { ...shared };
  // ${base}: the address tests run against (for an api='${base}/…' or a command)
  if (base && vars.base === undefined) vars.base = base.replace(/\/+$/, '');
  return vars;
}

async function runCaseHooks(cmds: string[] | undefined, what: 'setup' | 'teardown', tc: TestCase, o: RunOptions, base: string | undefined, vars: Record<string, string>, signal?: AbortSignal, traceAs: string = what): Promise<CaseHooks> {
  const now = { ...vars };
  const got: Record<string, string> = {};
  for (const cmd of cmds ?? []) {
    if (o.exec === false) return { ok: false, vars: got, failure: { src: `# ${what}: ${cmd}`, message: `${what} commands are switched off (--no-exec)`, refused: true } };
    const tHook = performance.now();
    const r = await runHook(cmd, hookEnv(tc, base, now), { base: base ?? '', file: tc.file, name: tc.name, vars: now }, 120_000, signal);
    if (tracing()) traceHook(traceAs, tc.name, cmd, performance.now() - tHook);
    if (!r.ok) return { ok: false, vars: got, failure: { src: `# ${what}: ${cmd}`, message: `${what} failed: ${r.why}` } };
    Object.assign(now, r.vars);
    Object.assign(got, r.vars);
  }
  return { ok: true, vars: got };
}

/**
 * A test's own `# setup:` lines, run ahead of the test (the runner's lookahead): `shared` must be exactly what runCase
 * will get. The outcome is handed to runCase, which reports it as if it had run the lines itself. Never rejects.
 */
export function prepareSetup(tc: TestCase, o: RunOptions, shared: Record<string, string>): Promise<CaseHooks> {
  const base = o.base ?? tc.base;
  // traced as setup-ahead: it runs alongside the test before, off this test's path (setup-wait is what it still costs)
  return runCaseHooks(tc.setup, 'setup', tc, o, base, startVars(shared, base), undefined, 'setup-ahead').catch((e) => ({ ok: false, vars: {}, failure: { src: `# setup: ${tc.setup?.[0] ?? ''}`, message: `setup failed: ${(e as Error).message}` } }));
}

/** route(har=…) as this test's first step (`# har:`, --har), or undefined. Each test, and each of its users, has its own part of the file. */
export function harStep(tc: Pick<TestCase, 'file' | 'name' | 'har'>, o: Pick<RunOptions, 'har'>, user = ''): string | undefined {
  const [own = '', ...opts] = (tc.har ?? '').split(/\s*,\s*/);
  if (!o.har?.file && (!own || /^(?:off|none|no)$/i.test(own))) return undefined;
  const given: Record<string, string> = Object.fromEntries(opts.map((x) => x.split(/\s*=\s*/, 2) as [string, string]));
  if (o.har?.missing) given.missing = o.har.missing;
  if (o.har?.update) given.update = '1';
  const har = o.har?.file ? resolvePath(o.har.file) : resolvePath(dirname(tc.file), own);
  // (a scope is a name, not a place for values)
  const scope = `${baseName(tc.file)}: ${tc.name}${user ? ` (${user})` : ''}`.replace(/\$\{/g, '{');
  return stepToSource({ verb: 'route', args: [], opts: { har, ...given, scope }, src: '' });
}

let sessionCounter = 0;

// ───────────────────────────── steps ─────────────────────────────

const q = (a: Arg) => (typeof a === 'string' ? JSON.stringify(a) : String(a));

/** A step as program text (what `--record` writes). */
export function stepToSource(s: Step): string {
  const parts = s.args.map(q);
  for (const [k, v] of Object.entries(s.opts)) parts.push(`${k}=${q(v)}`);
  return `${s.verb}(${parts.join(', ')})`;
}

/** open('/x') against the base; anything with a scheme or a host is left alone. */
export function resolveUrl(url: string, base?: string, testFile?: string): string {
  // Explicitly local fixtures travel with the test, even when a web --base is supplied.
  const local = testFile && relativePage(url, testFile);
  if (local) return local;
  const relative = url.startsWith('/') || url.startsWith('?') || url.startsWith('#') || url.startsWith('.') || url === '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || !relative) return url;
  if (!base) throw new Error(`'${url}' is a relative address and there is no base: add "# base: http://…" to the file or pass --base`);
  return new URL(url, base).toString();
}
const withBase = resolveUrl;

const SNAPSHOT = /^(?:await\s+)?snap(?:shot)?\s*\(\s*(?:(['"`])(.*?)\1)?\s*\)\s*;?$/i;

/** AGENTSURF_TEST_LAZY=1 (or --lazy): lazy actions in test runs (docs/research/LAZY-ACTIONS.md) */
const LAZY_ON = () => /^(1|true|yes|on)$/i.test(process.env.AGENTSURF_TEST_LAZY ?? '');
/** steps that go through the runtime and catch up with a lazy action before they need the page (lazyGate in src/runtime.ts) */
const LAZY_NEXT = new Set(['expect', 'click', 'fill', 'select', 'check', 'uncheck', 'press', 'hover']);

/**
 * May the step before `src` be lazy? Only when `src` is a plain runtime step that catches up itself. Steps the runner
 * handles (exec, request, mail, as, expect(download=), expect(same=), snapshot, screenshot, shot(attach=)) read the
 * session, the files or the server directly, so the action before them must have settled; so must the last step.
 */
export function lazyNext(src: string | undefined): boolean {
  if (!src) return false;
  const t = src.trim();
  if (SNAPSHOT.test(t) || SCREENSHOT.test(t)) return false;
  let parsed: Step[];
  try {
    parsed = parseProgram(t);
  } catch {
    return false;
  }
  if (parsed.length !== 1) return false;
  const st = parsed[0];
  if (!LAZY_NEXT.has(st.verb)) return false;
  return !(st.verb === 'expect' && (st.opts.same !== undefined || st.opts.download !== undefined));
}

// ───────────────────────────── one test ─────────────────────────────

function snapshotPath(tc: TestCase, name: string): string {
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'test';
  return join(dirname(tc.file), '__aw_snapshots__', baseName(tc.file), `${slug(tc.name)}.${slug(name)}.txt`);
}

/** The text view, made stable: no ports, no engine tag. */
function normalizeView(text: string, origins: string[]): string {
  let t = text.replace(/\r/g, '');
  for (const o of origins) if (o) t = t.split(o).join('{origin}');
  t = t.replace(/^(.*? — \S+) \[(?:wire|ghost|lightpanda|chrome|firefox|webkit)\]$/m, '$1');
  return t.split('\n').map((l) => l.trimEnd()).join('\n').trim() + '\n';
}

function lineDiff(want: string, got: string, max = 6): string {
  const a = want.split('\n');
  const b = got.split('\n');
  const out: string[] = [];
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n && out.length < max * 2; i++) {
    if (a[i] === b[i]) continue;
    if (a[i] !== undefined) out.push(`- ${a[i]}`);
    if (b[i] !== undefined) out.push(`+ ${b[i]}`);
  }
  const shown = out.slice(0, max * 2);
  let diffs = 0;
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) diffs++;
  if (diffs * 2 > shown.length) shown.push(`… ${diffs} lines differ in all`);
  return shown.join('\n');
}

/**
 * `prepared`: the outcome of this test's `# setup:` lines, already started by the runner (prepareSetup with the same
 * `shared`); without it the lines run here, first thing.
 */
export async function runCase(rt: RuntimeImpl, tc: TestCase, o: RunOptions, shared: Record<string, string> = {}, prepared?: Promise<CaseHooks>, run?: RunState): Promise<TestResult> {
  rt.keepCap = PROBLEM_CAP; // a test run keeps every closed page's console, for `# console: clean` and all=1
  const t0 = performance.now();
  const res: TestResult = { file: tc.file, name: tc.name, line: tc.line, ok: true, ms: 0, steps: 0 };
  if (tc.skip) {
    res.skipped = true;
    return res;
  }
  const sid = `aw-test-${process.pid}-${++sessionCounter}`;
  const base = o.base ?? tc.base;
  // `# timeout:` is how long assertions wait for a script-rendered page; the test as a whole gets at least the run limit
  // With `# expect-timeout:` the two are separate: that is the wait of one assertion, `# timeout:` the limit of the test.
  const expectMs = tc.expectTimeoutMs ?? tc.timeoutMs;
  const limitMs = o.timeoutSet ? o.timeoutMs : Math.round(o.timeoutMs * testSlowness(tc));
  const testMs = tc.expectTimeoutMs !== undefined ? (tc.timeoutMs ?? limitMs) : Math.max(limitMs, (tc.timeoutMs ?? 0) * 4);
  const deadline = AbortSignal.timeout(testMs);
  const explicitLimit = o.timeoutSet || (tc.expectTimeoutMs !== undefined && tc.timeoutMs !== undefined);
  // `# soft: on` or expect(…, soft=1): a failing assertion is kept and the test goes on; all are reported together
  const soft: { st: TestStep; message: string }[] = [];
  const origins = new Set<string>();
  if (base) try { origins.add(new URL(base).origin); } catch {}

  const vars = startVars(shared, base);
  const tiers: string[] = [];
  // the condition the test runs under (`# emulate:`, --throttle, --matrix …): set before its first step; a lost network after its first page
  const cond = planConditions(tc.emulate);
  const emulated = !!tc.viewport || !!cond.start || cond.offline;
  const pin0 = o.engine ?? tc.engine;
  // only Chrome is emulated: a test pinned to a light engine moves there and says so (firefox, webkit: refused below)
  const engine = emulated && pin0 && pin0 !== 'auto' && !isBrowser(pin0 as Tier) ? 'chrome' : pin0;
  if (engine !== pin0) (res.warnings ??= []).push(`tests pinned to ${pin0} ran in chrome where they are throttled or emulated: ${pin0} cannot be`);
  if (emulated && namedEngines(tc).some((e) => e !== 'chrome')) (res.warnings ??= []).push(`'${tc.title ?? tc.name}' switches engines itself: only its pages in chrome were throttled or emulated`);
  const steps: TestStep[] = [];
  // The engine a page needed is remembered for the tests after this one (and, on disk, for the next run), so the climb
  // wire -> ghost -> browser is paid once per page. A test that compares a stored view keeps the plain climb, so its
  // view never depends on which test ran before it.
  // (a test on a HAR file always climbs the same way too: what it asks for must be what was recorded)
  const harSrc = harStep(tc, o);
  const hinted = !harSrc && followsHints(tc, engine);
  if (hinted) rt.hinted.add(sid);
  // `# console: clean` needs the browser's own console from the first page on; so does a test whose steps can only
  // run in a real browser: starting there saves re-opening the page halfway through the test
  const needs = needsBrowser(tc, undefined);
  if (needs && !engine) steps.push({ line: tc.line, src: 'engine("chrome")' });
  // Another test of this run on the same site needs a real browser (with AGENTSURF_TEST_PIN=dynamic: or had to climb to one): this one starts there
  // too, instead of trying the page without scripts, then in the script engine, then in the browser, each a full
  // load. A test with a stored view (snapshot) keeps its own climb; `# engine: auto` opts out.
  const site = originOf(base);
  const top = topBrowser(rt);
  let pinned = needs || !!engine;
  if (!pinned && hinted && !choosesEngine(tc) && run && run.pin !== 'off' && top && site && run.browserOrigins.has(site)) {
    steps.push({ line: tc.line, src: `engine(${JSON.stringify(top)})` });
    pinned = true;
  }
  // a stored view is made by one engine whatever fills the light slot: lightpanda names links its own way, so a test that
  // compares one starts in ghost (or the browser) when the slot is lightpanda, never there. Unchanged with the ghost slot.
  if (!engine && !pinned && !choosesEngine(tc) && storesView(tc) && lightSlotOf(rt) === 'lightpanda') {
    steps.push({ line: tc.line, src: `engine(${JSON.stringify((await rt.available('ghost')) ? 'ghost' : top ?? 'chrome')})` });
    pinned = true;
  }
  if (engine && engine !== 'auto') steps.push({ line: tc.line, src: `engine(${JSON.stringify(engine)})` });
  if (tc.profile) steps.push({ line: tc.line, src: `profile(${JSON.stringify(tc.profile)})` });
  if (tc.viewport) steps.push({ line: tc.line, src: `viewport(${JSON.stringify(tc.viewport)})` });
  const emulateSrc = cond.start && stepToSource({ verb: 'emulate', args: [], opts: cond.start, src: '' });
  if (emulateSrc) steps.push({ line: tc.line, src: emulateSrc });
  if (harSrc) steps.push({ line: tc.line, src: harSrc });
  steps.push(...tc.steps);
  /** sessions (this test's users) whose network has gone away */
  const cutOff = new Set<string>();

  // as('name'): the sessions of the test's other users, and the one steps run in now
  const others = new Set<string>();
  let cur = sid;
  // the last step that acted on the page: a failure says what went wrong since then (read only when a step fails)
  const started = Date.now();
  let lastAct: LastAction = { src: 'the start', at: started };
  // the acting step last dispatched lazily, until an acting step runs without lazy= (it catches up first)
  let lazyAct: LastAction | undefined;
  const fail = async (st: TestStep, message: string, excerpt?: string) => {
    res.ok = false;
    res.failure = { line: st.line, step: st.hook ? `${st.hook}: ${st.src}` : st.src, message: message.split('\n').map(squash).filter(Boolean).join('\n'), excerpt: excerpt ?? (await pageExcerpt(rt, cur, o.excerptTokens)) };
    // not for hooks and `# console:` (no page step), nor a check that already lists console errors or requests
    if (!st.src.startsWith('#') && !/\b(?:console|requests)\s*=/.test(st.src)) {
      const ev = await readEvidence(rt, cur, lastAct, res.failure.message + '\n' + res.failure.excerpt, started);
      if (ev.length) res.failure.evidence = ev;
    }
  };

  const hook = async (cmds: string[] | undefined, what: 'setup' | 'teardown', ready?: Promise<CaseHooks>): Promise<boolean> => {
    let h: CaseHooks;
    if (ready) {
      // the lookahead started this setup while the test before ran: what is left of it is waited for here
      const tWait = performance.now();
      h = await ready;
      if (tracing() && cmds?.length) traceHook('setup-wait', tc.name, 'looked-ahead # setup: finishing', performance.now() - tWait, 'wait');
    } else h = await runCaseHooks(cmds, what, tc, o, base, vars, deadline);
    Object.assign(vars, h.vars);
    if (h.failure && (h.failure.refused || res.ok)) await fail({ line: tc.line, src: h.failure.src }, h.failure.message, '');
    return h.ok;
  };

  try {
    // pinned to lightpanda (# engine: or --engine) but it is not installed, or the test needs layout or pixels: say so before any step
    if (engine === 'lightpanda') {
      const why = await lightpandaRefusal(rt, tc, o.engine ? '--engine lightpanda' : '# engine: lightpanda');
      if (why) {
        await fail({ line: tc.line, src: o.engine ? '--engine lightpanda' : '# engine: lightpanda' }, why, '');
        return res;
      }
    }
    if (emulated && (engine === 'firefox' || engine === 'webkit')) {
      await fail({ line: tc.line, src: o.engine ? `--engine ${engine}` : `# engine: ${engine}` }, `throttling and device emulation need chrome, and this test is pinned to ${engine}`, '');
      return res;
    }
    if (!(await hook(tc.setup, 'setup', prepared))) return res;
    for (let si = 0; si < steps.length; si++) {
      const st0 = steps[si];
      let st = st0;
      let step: Step;
      const snap = SNAPSHOT.exec(st.src.trim());
      try {
        if (st.src.includes('${')) st = { ...st, src: substitute(st.src, vars) };
        if (/^\s*(?:await\s+)?exec\s*\(/.test(st.src)) {
          // exec('command', as='name', retry=10): run it, keep what it prints; retry= waits for something to arrive (a mail)
          if (o.exec === false) throw new Error('exec() is switched off (--no-exec)');
          const ex = parseProgram(st.src.replace(/^\s*(?:await\s+)?exec\s*\(/, 'find('))[0];
          const cmd = String(ex.args[0] ?? '');
          if (!cmd) throw new Error("exec needs a command: exec('node scripts/otp.mjs', as='otp')");
          const until = Date.now() + Math.min(120, Math.max(0, Number(ex.opts.retry) || 0)) * 1000;
          let r: ExecResult;
          for (;;) {
            const tExec = performance.now();
            r = await runShell(cmd, hookEnv(tc, base, vars), Math.max(1000, (Number(ex.opts.timeout) || 60) * 1000), deadline);
            if (tracing()) traceHook('exec', tc.name, cmd, performance.now() - tExec);
            if (r.ok || Date.now() >= until || deadline.aborted) break;
            await new Promise((done) => setTimeout(done, 500));
          }
          res.steps++;
          if (!r.ok) {
            await fail(st0, `the command failed: ${whyFailed(r)}`, '');
            break;
          }
          // exec('node scripts/sql.mjs …', expect='/history', not='error'): what it prints must (not) contain that ('/re/' for a pattern)
          const printed = r.out.trim();
          const holds = (want: string) => {
            const re = /^\/(.*)\/([a-z]*)$/s.exec(want);
            return re ? new RegExp(re[1], re[2]).test(printed) : printed.toLowerCase().includes(want.toLowerCase());
          };
          const shown = printed.length > 200 ? printed.slice(0, 199) + '…' : printed;
          if (ex.opts.expect !== undefined && !holds(String(ex.opts.expect))) {
            await fail(st0, `the command printed ${shown ? `'${shown}'` : 'nothing'}, expected it to contain '${ex.opts.expect}'`, '');
            break;
          }
          if (ex.opts.not !== undefined && holds(String(ex.opts.not))) {
            await fail(st0, `the command printed '${shown}', which contains '${ex.opts.not}'`, '');
            break;
          }
          if (typeof ex.opts.as === 'string') vars[ex.opts.as] = printed;
          else Object.assign(vars, varsFrom(r.out));
          continue;
        }
        if (/^\s*(?:await\s+)?request\s*\(/.test(st.src)) {
          // request('/api/export', status=403, has='…', not='…', method='POST', body='{…}', redirects=0): an HTTP call with
          // the cookies of the user the test runs as (Playwright's page.request); sets ${response.status}, ${response.text},
          // ${response.location}
          const q = parseProgram(st.src.replace(/^\s*(?:await\s+)?request\s*\(/, 'find('))[0];
          res.steps++;
          const target = String(q.args[0] ?? q.opts.url ?? '');
          if (!target) throw new Error("request needs a URL: request('/api/export', status=200)");
          const url = withBase(target, base);
          const rec = await rt.deps.store.get<SessionRecord>(SESSION_NS, cur);
          const cookie = createJar(rec?.cookies ?? []).header(url);
          const method = String(q.opts.method ?? (q.opts.body !== undefined ? 'POST' : 'GET')).toUpperCase();
          const body = q.opts.body !== undefined ? String(q.opts.body) : undefined;
          const headers: Record<string, string> = {};
          if (cookie) headers.cookie = cookie;
          if (body !== undefined) headers['content-type'] = /^\s*[{[]/.test(body) ? 'application/json' : 'application/x-www-form-urlencoded';
          const real = () => fetch(url, { method, headers, body, redirect: String(q.opts.redirects ?? '') === '0' ? 'manual' : 'follow', signal: deadline });
          const resp = rec?.net?.har ? await replayFetch({ net: rec.net, guard: rt.deps.createGuard(rec.guard, rec.id), signal: deadline }, { url, method, headers, body }, 'other', real) : await real();
          const text = await resp.text();
          vars['response.status'] = String(resp.status);
          vars['response.text'] = text.slice(0, 65536);
          vars['response.location'] = resp.headers.get('location') ?? '';
          const problems: string[] = [];
          const shown = squash(text).slice(0, 160);
          if (q.opts.status !== undefined && String(resp.status) !== String(q.opts.status)) problems.push(`${method} ${target} answered ${resp.status}, expected ${q.opts.status}${resp.headers.get('location') ? ` (redirect to ${resp.headers.get('location')})` : ''}${shown ? `: '${shown}'` : ''}`);
          const holds = (want: string) => {
            const re = /^\/(.*)\/([a-z]*)$/s.exec(want);
            return re ? new RegExp(re[1], re[2]).test(text) : text.toLowerCase().includes(want.toLowerCase());
          };
          if (q.opts.has !== undefined && !holds(String(q.opts.has))) problems.push(`${method} ${target} answered without '${q.opts.has}': '${shown}'`);
          if (q.opts.not !== undefined && holds(String(q.opts.not))) problems.push(`${method} ${target} answered with '${q.opts.not}': '${shown}'`);
          if (problems.length) {
            await fail(st0, problems.join('; '), '');
            break;
          }
          continue;
        }
        if (/^\s*expect\s*\(\s*download\s*=/.test(st.src)) {
          // expect(download='/^export-.*\.xlsx$/'): the last file a step downloaded has that name (substring, or /pattern/)
          const d = parseProgram(st.src)[0];
          res.steps++;
          const want = String(d.opts.download);
          const name = vars['download.name'];
          const re = /^\/(.*)\/([a-z]*)$/s.exec(want);
          const ok = name !== undefined && (re ? new RegExp(re[1], re[2]).test(name) : name.toLowerCase().includes(want.toLowerCase()));
          if (!ok) {
            const message = name === undefined ? `nothing was downloaded (expected '${want}')` : `the download is '${name}', expected '${want}'`;
            if (d.opts.soft !== undefined ? !/^(0|false|no|off)$/i.test(String(d.opts.soft)) : tc.soft) soft.push({ st, message });
            else {
              await fail(st0, message, '');
              break;
            }
          }
          continue;
        }
        if (/^\s*(?:await\s+)?as\s*\(/.test(st.src)) {
          // as('parent', profile='${profile_parent}'): later steps run as another user, in a browser context of their own
          // that stays open (both users at once); as('main') goes back to the test's first user
          const a = parseProgram(st.src.replace(/^\s*(?:await\s+)?as\s*\(/, 'find('))[0];
          const who = String(a.args[0] ?? a.opts.name ?? '').trim();
          if (!who) throw new Error("as needs a name: as('parent', profile='${profile_parent}')");
          res.steps++;
          const next = who === 'main' || who === 'default' ? sid : `${sid}~${who.replace(/[^\w-]/g, '_')}`;
          if (next !== sid && !others.has(next)) {
            others.add(next);
            if (hinted) rt.hinted.add(next);
            const init: string[] = [];
            const pin = steps.find((x) => /^engine\(/.test(x.src));
            if (pin) init.push(pin.src);
            if (a.opts.profile !== undefined) init.push(`profile(file=${JSON.stringify(String(a.opts.profile))})`);
            if (emulateSrc) init.push(emulateSrc);
            if (harSrc) init.push(harStep(tc, o, who)!);
            for (const src of init) {
              const r = await rt.run(next, src, { budget: o.excerptTokens, signal: deadline });
              if (!r.ok) throw new Error(r.text.split('\n')[0].replace(/^✗\s*/, ''));
            }
          } else if (a.opts.profile !== undefined) {
            const r = await rt.run(next, `profile(file=${JSON.stringify(String(a.opts.profile))})`, { budget: o.excerptTokens, signal: deadline });
            if (!r.ok) throw new Error(r.text.split('\n')[0].replace(/^✗\s*/, ''));
          }
          cur = next;
          continue;
        }
        if (/^\s*(?:await\s+)?mail\s*\(/.test(st.src)) {
          // mail(to='${email}', wait=30): the newest message for that address from a local Mailpit; ${mail.subject},
          // ${mail.link}, ${mail.code}, ${mail.text} are then set (as='name' changes the prefix)
          const ml = parseProgram(st.src.replace(/^\s*(?:await\s+)?mail\s*\(/, 'find('))[0];
          res.steps++;
          const got = await readMail({ to: String(ml.opts.to ?? ml.args[0] ?? ''), subject: ml.opts.subject !== undefined ? String(ml.opts.subject) : undefined, waitMs: Math.min(120, Math.max(0, Number(ml.opts.wait ?? 15))) * 1000, api: ml.opts.api !== undefined ? String(ml.opts.api) : process.env.AGENTSURF_MAILPIT, signal: deadline });
          if ('failure' in got) {
            await fail(st0, got.failure, '');
            break;
          }
          const as = typeof ml.opts.as === 'string' ? ml.opts.as : 'mail';
          for (const [k, v] of Object.entries(got)) vars[`${as}.${k}`] = v;
          continue;
        }
        if (SCREENSHOT.test(st.src)) {
          // screenshot('name', widths='375,768', threshold=0.01): compared with a saved picture, like snapshot()
          const sc = parseProgram(st.src)[0];
          res.steps++;
          const v = await compareScreenshot(rt, cur, tc, sc, o, deadline);
          if (v.tier && tiers[tiers.length - 1] !== v.tier) tiers.push(v.tier);
          if (v.wrote) (res.wrote ??= []).push(...v.wrote);
          if (v.failure) {
            await fail(st0, v.failure, '');
            break;
          }
          continue;
        }
        if (snap) step = { verb: 'view', args: [], opts: {}, src: st.src };
        else {
          step = parseProgram(st.src)[0];
          if (step.verb === 'expect' && expectMs && step.opts.timeout === undefined) step = { ...step, opts: { ...step.opts, timeout: expectMs / 1000 } };
          if (step.verb === 'open' && typeof step.args[0] === 'string') step = { ...step, args: [withBase(step.args[0], base, tc.file), ...step.args.slice(1)] };
        }
      } catch (e) {
        await fail(st0, (e as Error).message, '');
        break;
      }
      if (step.verb === 'open' && typeof step.args[0] === 'string') {
        try { origins.add(new URL(step.args[0]).origin); } catch {}
      }
      const isSoft = step.verb === 'expect' && (step.opts.soft !== undefined ? !/^(0|false|no|off)$/i.test(String(step.opts.soft)) : !!tc.soft);
      if (step.verb === 'expect' && step.opts.soft !== undefined) {
        const { soft: _soft, ...rest } = step.opts;
        step = { ...step, opts: rest };
      }
      if (step.verb === 'shot' && step.opts.attach !== undefined) {
        // shot(full=1, attach='after sign-in'): a picture for the --report page (without --report the step does nothing)
        res.steps++;
        if (!o.report) continue;
        const { attach, ...rest } = step.opts;
        let path: string | undefined;
        try {
          path = fileOf(step).path;
        } catch (e) {
          await fail(st, (e as Error).message, '');
          break;
        }
        if ((rest.pdf !== undefined && !/^(0|no|false|off)$/i.test(String(rest.pdf))) || /\.pdf$/i.test(path ?? '')) {
          await fail(st, 'PDFs cannot be attached to a report. Omit pdf= and use a .png screenshot, or remove attach= to save a PDF.', '');
          break;
        }
        try {
          const { r, shots } = await reportShots(rt, cur, o.report, tc.name, deadline, {
            src: stepToSource({ ...step, opts: { ...rest, save: path ?? 1 } }),
            label: String(attach), widths: rest.widths, path,
          });
          if (r.stats.tier && tiers[tiers.length - 1] !== r.stats.tier) tiers.push(r.stats.tier);
          if (!r.ok) {
            await fail(st, firstError(r.text, step.src), '');
            break;
          }
          (res.shots ??= []).push(...shots);
        } catch (e) {
          await fail(st, (e as Error).message, '');
          break;
        }
        continue;
      }
      if (step.verb === 'expect' && step.opts.same !== undefined) {
        // expect(same='menu', of='nav a'): the text of those elements is the same in every test of this run that says so
        res.steps++;
        const v = await traceStep('expect', tc.name, st.src, () => sameAcross(rt, cur, step, deadline));
        if (v.tier && tiers[tiers.length - 1] !== v.tier) tiers.push(v.tier);
        if (v.text !== undefined) (res.same ??= []).push({ name: String(step.opts.same), text: v.text, line: st.line, step: st.src });
        if (v.failure) {
          if (isSoft) soft.push({ st, message: v.failure });
          else {
            await fail(st, v.failure, '');
            break;
          }
        }
        continue;
      }
      const tStep = performance.now();
      const acting = !snap && !PASSIVE_VERBS.has(step.verb);
      if (acting) lastAct = actionFrom(st.src, lazyAct);
      const src = snap ? 'view()' : stepToSource(step);
      // AGENTSURF_TEST_LAZY=1: an action may return once dispatched when the next step is one that catches up with it
      const lazy = LAZY_ON() && !snap && lazyNext(steps[si + 1]?.src);
      if (acting) lazyAct = lazy ? lastAct : undefined;
      const runStep = () => rt.run(cur, src, {
        budget: snap ? 1500 : o.excerptTokens, signal: deadline, label: `line ${st.line}`, lazy, value: step.verb === 'js',
        navigationTimeoutMs: explicitLimit && (step.verb === 'open' || step.verb === 'reload')
          ? Math.max(1, Math.floor(testMs - (performance.now() - t0))) : undefined,
      });
      // AGENTSURF_TEST_TRACE=1: how long each step took and where the time went (src/trace.ts), on stderr
      let r: Awaited<ReturnType<typeof runStep>>;
      if (tracing()) {
        const t = await traced(runStep);
        r = t.value;
        const ms = performance.now() - tStep;
        addToTotals(snap ? 'snapshot' : step.verb, t.bucket, ms);
        process.stderr.write(`trace ${Math.round(ms)}ms ${r.stats.tier ?? ''} ${tc.name} :: ${st.src.slice(0, 90)}  ${formatBucket(t.bucket, ms)}
`);
      } else r = await runStep();
      if (step.verb === 'js' && r.ok) {
        // js('document.cookie', as='c'): the value is kept as ${c}, and shown with --verbose or the trace
        const val = r.value ?? '';
        // js() keeps its arguments as code, so as= is read the way exec()'s is
        let as: unknown;
        try {
          as = parseProgram(st.src.replace(/^\s*(?:await\s+)?js\s*\(/, 'find('))[0]?.opts.as;
        } catch {}
        if (typeof as === 'string') vars[as] = val;
        if (o.verbose || tracing()) process.stderr.write(`  ${tc.name} :: ${st.src.slice(0, 60)} → ${val.slice(0, 400) || '(empty)'}\n`);
      }
      res.steps++;
      // this test climbed to a real browser on its own: with AGENTSURF_TEST_PIN=dynamic the run's later tests on that
      // site start there (which tests that is depends on --order and the workers; static pinning does not)
      if (run?.pin === 'dynamic' && !pinned && hinted && step.verb === 'open' && isBrowser(r.stats.tier as Tier) && typeof step.args[0] === 'string') {
        const at = originOf(step.args[0]);
        if (at) run.browserOrigins.add(at);
      }
      if (r.stats.tier && tiers[tiers.length - 1] !== r.stats.tier) tiers.push(r.stats.tier);
      for (const m of r.text.matchAll(/^note: (profile '.*' has no cookies for .*)$/gm)) (res.warnings ??= []).push(m[1]);
      // a step that downloaded a file: ${download.name}, ${download.path}, ${download.bytes}; expect(download='…') checks it
      for (const m of r.text.matchAll(/downloaded ([^\r\n]+?): ([^\r\n]+?) \((\d+) bytes\)/g)) {
        vars['download.name'] = m[1];
        vars['download.path'] = m[2];
        vars['download.bytes'] = m[3];
      }
      if (!r.ok && isSoft && !deadline.aborted) {
        soft.push({ st, message: firstError(r.text, step.src) });
        continue;
      }
      if (snap) {
        if (!r.ok) {
          await fail(st, firstError(r.text, 'view()'), '');
          break;
        }
        const name = snap[2] || 'page';
        const got = normalizeView(r.text, [...origins]);
        const path = snapshotPath(tc, name);
        if (o.update || !existsSync(path)) {
          if (!o.update && o.ci) {
            await fail(st, `no baseline for snapshot '${name}' (run without --ci, or with --update, to write it)`, '');
            break;
          }
          mkdirSync(dirname(path), { recursive: true });
          const prev = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
          if (prev !== got) {
            writeFileSync(path, got);
            (res.wrote ??= []).push(name);
          }
        } else {
          const want = readFileSync(path, 'utf8');
          if (want !== got) {
            await fail(st, `snapshot '${name}' changed (- baseline, + now; --update accepts it)`, lineDiff(want, got));
            break;
          }
        }
        continue;
      }
      if (!r.ok) {
        await fail(st, firstError(r.text, step.src));
        break;
      }
      if (cond.offline && step.verb === 'open' && !cutOff.has(cur)) {
        cutOff.add(cur);
        const off = await rt.run(cur, 'emulate(offline=1)', { budget: 200, signal: deadline });
        if (!off.ok) {
          await fail(st, firstError(off.text, 'emulate(offline=1)'), '');
          break;
        }
      }
    }
    if (soft.length) {
      const also = (x: { st: TestStep; message: string }) => `also line ${x.st.line}: ${x.st.src} — ${x.message}`;
      if (res.ok) await fail(soft[0].st, [soft[0].message, ...soft.slice(1).map(also)].join('\n'));
      else if (res.failure) res.failure.message += '\n' + soft.map(also).join('\n');
    }
    if (res.ok && tc.console) {
      // `# console: clean`: no console errors (or, with warn, warnings) on any page this test visited
      const allow = tc.console.allow ? `, allow=${JSON.stringify(tc.console.allow)}` : '';
      const src = `expect(console=${tc.console.warn ? "'warn'" : 0}, all=1${allow})`;
      const r = await traceStep('expect', tc.name, src, () => rt.run(cur, src, { budget: o.excerptTokens, signal: deadline }));
      res.steps++;
      if (r.stats.tier && tiers[tiers.length - 1] !== r.stats.tier) tiers.push(r.stats.tier);
      const found: string[] = [];
      if (!r.ok) found.push(firstError(r.text, src));
      // the other users' sessions (as('name')) have consoles of their own; one that never opened a page has none
      for (const other of [sid, ...others]) {
        if (other === cur) continue;
        const rec2 = await rt.deps.store.get<SessionRecord>(SESSION_NS, other).catch(() => undefined);
        if (!rec2?.page || (rec2.page.tier === 'wire' && !rec2.earlier?.length)) continue;
        const who = other === sid ? 'first user' : `as('${other.slice(sid.length + 1)}')`;
        let text: string | undefined;
        const chromeEng = rt.deps.engines.chrome;
        if (!chromeEng?.live?.(other)) {
          // no live browser page left for this user (released, or a script-engine page): count what its closed pages
          // logged, in memory; running expect would re-open the page and count the same lines twice
          const kept = mergeProblems(rec2.earlier ?? [], chromeEng?.takeGone?.(other) ?? []);
          const allowList = (tc.console.allow ?? '').split(',').map((x) => x.trim()).filter(Boolean);
          const { total, lines } = problemLines(kept, { kind: 'console', warn: !!tc.console.warn, allow: allowList, doc: undefined, url: rec2.page.url });
          if (total) text = `console has ${total} ${tc.console.warn ? 'errors or warnings' : total === 1 ? 'error' : 'errors'} in this test:\n  ${lines.join('\n  ')}`;
        } else {
          const r2 = await rt.run(other, src, { budget: o.excerptTokens, signal: deadline });
          if (!r2.ok) text = firstError(r2.text, src);
        }
        if (!text) continue;
        // the name once, on the first line of that user's block; the rest indented under it
        found.push(text.split('\n').map((l, i) => (i ? ' '.repeat(who.length + 2) + l : `${who}: ${l}`)).join('\n'));
      }
      if (found.length) await fail({ line: tc.line, src: `# console: clean${tc.console.warn ? ', warn' : ''}${tc.console.allow ? ', allow=' + tc.console.allow : ''}` }, found.join('\n'), '');
    }
  } finally {
    const tEnd = performance.now();
    if (o.report && tiers.length && ['chrome', 'firefox', 'webkit'].includes(tiers[tiers.length - 1])) {
      // the screen as the test left it, for a person to look at afterwards
      try {
        const { shots } = await reportShots(rt, cur, o.report, tc.name, AbortSignal.timeout(20_000));
        if (shots.length) res.shot = shots[0].file;
      } catch {}
    }
    if (tc.teardown?.length) await hook(tc.teardown, 'teardown');
    if (tiers.length) res.engine = tiers[tiers.length - 1];
    if (tiers.length > 1) res.engines = tiers;
    // the other users' sessions and browser contexts go with the test
    for (const other of others) {
      try {
        const r2 = await rt.deps.store.get<SessionRecord>(SESSION_NS, other);
        await rt.deps.store.del(SESSION_NS, other);
        rt.hinted.delete(other);
        const ids2 = rt.forgetPages(other, [...(r2?.tabs ?? []).map((t) => liveId({ id: other }, t.n)), ...(r2?.tab ? [liveId({ id: other }, r2.tab)] : [])]);
        await Promise.all(Object.values(rt.deps.engines).flatMap((e) => (e && e.tier !== 'wire' ? ids2.map((id) => e.release(id).catch(() => {})) : [])));
      } catch {}
    }
    let rec: SessionRecord | undefined;
    try {
      rec = await rt.deps.store.get<SessionRecord>(SESSION_NS, sid);
      const e = rec?.emulate;
      if (e) {
        const parts = Object.entries(e).filter(([, v]) => v !== undefined && v !== '' && v !== false).map(([k, v]) => `${k}=${k === 'throttle' ? describeThrottle(v as never) : typeof v === 'object' ? JSON.stringify(v) : v}`);
        if (parts.length) res.emulation = parts.join(' ');
      }
      await rt.deps.store.del(SESSION_NS, sid);
      rt.hinted.delete(sid);
    } catch {}
    // the test's browser pages (one per tab) are closed now, not when they go idle: a suite holds
    // only as many browser contexts as it has workers
    const ids = rt.forgetPages(sid, [...(rec?.tabs ?? []).map((t) => liveId({ id: sid }, t.n)), ...(rec?.tab ? [liveId({ id: sid }, rec.tab)] : [])]);
    await Promise.all(Object.values(rt.deps.engines).flatMap((e) => (e && e.tier !== 'wire' ? ids.map((id) => e.release(id).catch(() => {})) : [])));
    res.ms = Math.round(performance.now() - t0);
    if (tracing()) {
      const ms = performance.now() - tEnd;
      const b = newBucket();
      b.ms.release = ms;
      addToTotals('cleanup', b, ms);
      process.stderr.write(`trace ${Math.round(ms)}ms cleanup ${tc.name} :: teardown, sessions and browser pages released  ${formatBucket(b, ms)}\n`);
      process.stderr.write(`trace ${res.ms}ms test ${tc.name} (${res.steps} steps)\n`);
    }
  }
  return res;
}

/**
 * The newest message to an address in a local Mailpit (the mailbox Supabase and many dev stacks run): its subject,
 * text, first link and first 4 to 8 digit code. Waits for it to arrive. Test runner only.
 */
async function readMail(o: { to: string; subject?: string; waitMs: number; api?: string; signal?: AbortSignal }): Promise<Record<string, string> | { failure: string }> {
  if (!o.to) return { failure: "mail needs an address: mail(to='user@example.com', wait=30)" };
  if (!o.api) return { failure: 'no mailbox is configured: set AGENTSURF_MAILPIT=http://127.0.0.1:54324 (a Mailpit address), or mail(…, api=\'http://…\')' };
  const api = o.api.replace(/\/+$/, '');
  const query = `to:${o.to}` + (o.subject ? ` subject:"${o.subject.replace(/"/g, '')}"` : '');
  const until = Date.now() + o.waitMs;
  let last = 'no message arrived';
  for (;;) {
    try {
      const list = (await (await fetch(`${api}/api/v1/search?query=${encodeURIComponent(query)}&limit=1`, { signal: AbortSignal.timeout(5000) })).json()) as { messages?: { ID: string }[] };
      const id = list.messages?.[0]?.ID;
      if (id) {
        const m = (await (await fetch(`${api}/api/v1/message/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(5000) })).json()) as { Subject?: string; Text?: string; HTML?: string };
        const text = String(m.Text ?? '');
        const html = String(m.HTML ?? '');
        const links = [...new Set([...html.matchAll(/href="(https?:[^"]+)"/g)].map((x) => x[1].replace(/&amp;/g, '&')).concat([...text.matchAll(/https?:\/\/[^\s<>")\]]+/g)].map((x) => x[0])))];
        const out: Record<string, string> = { subject: String(m.Subject ?? ''), text: squash(text).slice(0, 2000), link: links[0] ?? '', links: links.slice(0, 10).join(' '), code: /(?<![\d\w])\d{4,8}(?![\d\w])/.exec(text || html.replace(/<[^>]+>/g, ' '))?.[0] ?? '' };
        return out;
      }
    } catch (e) {
      last = `the mailbox at ${api} did not answer (${(e as Error).message.split('\n')[0]})`;
    }
    if (Date.now() >= until || o.signal?.aborted) return { failure: `${last} for ${o.to} within ${Math.round(o.waitMs / 1000)} s` };
    await new Promise((done) => setTimeout(done, 500));
  }
}

let shotCounter = 0;

/** Only clean up files this capture created for the report. A saved path can also refer to an older, identical file. */
async function reportShots(
  rt: RuntimeImpl, sid: string, dir: string, name: string, signal: AbortSignal,
  attachment?: { src: string; label: string; widths?: Arg; path?: string },
) {
  const src = attachment?.src ?? 'shot(full=1, save=1)';
  const widths = attachment?.widths;
  const files: SettledFile[] = [];
  try {
    const r = await trackFiles(files, () => rt.run(sid, src, { budget: 200, signal }));
    if (!r.ok) return { r, shots: [] };
    const expected = widths === undefined || /^(now|current)$/i.test(String(widths)) ? 1 : parseWidths(widths).length;
    if (files.length !== expected) throw new Error('the screenshot was not saved');
    const shots = files.map(({ path }) => {
      let label = attachment?.label ?? '';
      if (widths !== undefined) {
        const { w, h } = pictureInfo(readFileSync(path));
        if (w && h) label += ` (${w}x${h})`;
      }
      return { label, file: saveShot(dir, path, attachment ? `${name} ${label}` : name) };
    });
    return { r, shots };
  } finally {
    if (attachment?.path === undefined) {
      for (const file of files) if (!file.had) rmSync(file.path, { force: true });
    }
  }
}

/** Copy a saved screenshot into the report folder under a name that says which test it is from. */
function saveShot(dir: string, from: string, label: string): string {
  mkdirSync(dir, { recursive: true });
  // Parameterized test names can contain URLs. Keep credentials and URL parameters out of filenames too.
  if (/[?#@&]/.test(label)) label = 'screenshot';
  const name = `${String(++shotCounter).padStart(3, '0')}-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'test'}${extname(from) || '.jpg'}`;
  copyFileSync(from, join(dir, name), constants.COPYFILE_EXCL);
  return name;
}

/** expect(same='menu', of='css selector'): the visible text of the matching elements, compared with the first test that recorded that name. */
async function sameAcross(rt: RuntimeImpl, sid: string, step: Step, signal: AbortSignal): Promise<{ failure?: string; tier?: string; text?: string }> {
  const of = step.opts.of !== undefined ? String(step.opts.of) : undefined;
  if (!of) return { failure: "expect(same='name', of='css selector') needs of=: which elements to compare" };
  // the selector travels percent-encoded: whatever quotes and backslashes it has, none of them meet the script's own
  const code = `JSON.stringify([...document.querySelectorAll(decodeURIComponent("${encodeURIComponent(of).replace(/'/g, '%27')}"))].filter(e=>e.getClientRects().length).map(e=>(e.innerText||e.textContent||"").replace(/\\s+/g," ").trim()).filter(Boolean))`;
  // peek(): js that only reads, so no settling and no page read after it
  const r = await rt.run(sid, `peek('${code}')`, { budget: 4000, signal });
  if (!r.ok) return { failure: firstError(r.text, step.src), tier: r.stats.tier };
  let items: string[] = [];
  try {
    const line = r.text.split('\n').find((l) => l.trim().startsWith('"[') || l.trim().startsWith('['))!;
    const once = JSON.parse(line);
    items = typeof once === 'string' ? JSON.parse(once) : once;
  } catch {
    return { failure: `could not read the elements matching ${of}`, tier: r.stats.tier };
  }
  if (!items.length) return { failure: `nothing visible matches ${of}`, tier: r.stats.tier };
  return { tier: r.stats.tier, text: items.join('\n') };
}

/**
 * expect(same='name', …) is settled when the run ends: for each name, what most tests saw is the reference and the
 * tests that saw something else fail, each with its difference. The order tests happened to run in does not matter.
 */
function settleSame(results: TestResult[]): void {
  const byName = new Map<string, { r: TestResult; text: string; line: number; step: string }[]>();
  for (const r of results) {
    for (const x of r?.same ?? []) {
      let list = byName.get(x.name);
      if (!list) byName.set(x.name, (list = []));
      list.push({ r, ...x });
    }
    if (r) delete r.same;
  }
  for (const [name, seen] of byName) {
    const groups = new Map<string, number>();
    for (const x of seen) groups.set(x.text, (groups.get(x.text) ?? 0) + 1);
    if (groups.size < 2) continue;
    // the most common view; on a tie, the one seen first in file order
    const [most] = [...groups].sort((a, b) => b[1] - a[1])[0];
    const odd = seen.filter((x) => x.text !== most);
    for (const x of odd) {
      const message = `'${name}' is different here: ${odd.length} of ${seen.length} tests differ from the other ${seen.length - odd.length} (- the others, + here)\n${lineDiff(most, x.text)}`;
      if (x.r.ok) {
        x.r.ok = false;
        x.r.failure = { line: x.line, step: x.step, message, excerpt: '' };
      } else if (x.r.failure) x.r.failure.message += `\nalso line ${x.line}: ${x.step} — ${message}`;
    }
  }
}

/** "✗ <src> — message" is the first line of a failed run. */
function firstError(text: string, src: string): string {
  const line = text.split('\n')[0] ?? '';
  const m = /^✗ (.*)$/.exec(line);
  if (!m) return line || 'step failed';
  const i = m[1].indexOf(' — ');
  const body = m[1].startsWith(src) && m[1].slice(src.length).startsWith(' — ') ? m[1].slice(src.length + 3) : i >= 0 ? m[1].slice(i + 3) : m[1];
  // the checks of expect() (overflow, audit, console, requests) list what they found on indented lines
  if (/^expect\(/.test(src)) {
    const more: string[] = [];
    const lines = text.split('\n');
    for (let k = 1; k < lines.length && /^ {2}\S/.test(lines[k]); k++) more.push(lines[k].trim());
    if (more.length) return body + '\n' + more.join('\n');
  }
  return body;
}

/** The main content of the page where the step failed (not the site chrome), in a small budget. */
async function pageExcerpt(rt: RuntimeImpl, sid: string, tokens: number): Promise<string> {
  try {
    let r = await rt.run(sid, "view('main')", { budget: tokens });
    if (!r.ok) return '';
    if (/\(no main region/.test(r.text)) r = await rt.run(sid, 'view()', { budget: tokens });
    return r.ok ? r.text.split('\n').filter((l) => !/^\(\d+ hidden text block/.test(l)).join('\n') : '';
  } catch {
    return '';
  }
}

// ───────────────────────────── many tests ─────────────────────────────

/**
 * Lookahead (a test's own `# setup:` started while the test before it runs on the same worker): opt-in,
 * AGENTSURF_TEST_LOOKAHEAD=1 (with any number of workers). Off by default since the Dec 5 measurement: 0.17 s on a
 * 4.7 s run with spawned setups, under the 0.2 s bar, and a per-worker reset script could pull data from under the
 * running test.
 */
export function lookaheadOn(o: Pick<RunOptions, 'workers' | 'exec' | 'order'>, env: Record<string, string | undefined> = process.env): boolean {
  if (o.exec === false) return false;
  // Longest first, several workers: a worker that claims the next test while it runs a long one keeps that test (the
  // next longest) waiting behind it, while another worker that frees up takes a shorter one: the long tests end up
  // late, which is what the order is for. Which worker would take the next test anyway cannot be known ahead, so
  // there is no lookahead then (AGENTSURF_TEST_LOOKAHEAD=1 does not override it; --order file brings it back).
  if (o.order === 'longest' && o.workers > 1) return false;
  const v = env.AGENTSURF_TEST_LOOKAHEAD;
  return v !== undefined && /^(1|true|yes|on)$/i.test(v.trim());
}

/**
 * Whether `nxt`'s own setup may start while `cur` runs: it has one, both are in the same file (so they share the
 * file's values and nothing of the file is torn down in between), neither declares its own teardown (the order of
 * a teardown and the next setup is kept), and the setup does not name ${worker} (a per-worker reset would pull the
 * data from under the running test).
 */
export function canLookAhead(cur: TestCase, nxt: TestCase, o: Pick<RunOptions, 'exec'>): boolean {
  if (o.exec === false || nxt.skip || !nxt.setup?.length) return false;
  if (nxt.file !== cur.file) return false;
  if (cur.teardown?.length || nxt.teardown?.length) return false;
  return !nxt.setup.some((c) => /\$\{worker\}|AW_WORKER/.test(c));
}

/**
 * AGENTSURF_TEST_PIN (or RunOptions.pin): static (default), dynamic, or off (also 0/false/no). Pinning is per site
 * (the origin of the test's base), not per path: the decision is made as a test starts, before it has loaded anything,
 * and a test reaches most of its pages by clicking, so the path of its first open() says little about the rest. The
 * per-page memory (rt.tierHints, keyed by origin + path) still spares a climb per page after the first.
 */
export function pinMode(o: Pick<RunOptions, 'pin'>, env: Record<string, string | undefined> = process.env): PinMode {
  if (o.pin) return o.pin;
  const v = (env.AGENTSURF_TEST_PIN ?? '').trim().toLowerCase();
  if (v === 'dynamic') return 'dynamic';
  if (/^(off|0|false|no)$/.test(v)) return 'off';
  return 'static';
}

/** AGENTSURF_TEST_PREWARM=1 (or RunOptions.prewarm=true): engines started ahead of the first test. Off by default. */
export function prewarmOn(o: Pick<RunOptions, 'prewarm'>, env: Record<string, string | undefined> = process.env): boolean {
  if (o.prewarm !== undefined) return o.prewarm;
  return /^(1|true|yes|on)$/i.test((env.AGENTSURF_TEST_PREWARM ?? '').trim());
}

function originOf(url: string | undefined): string {
  if (!url) return '';
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.origin : '';
  } catch {
    return '';
  }
}

/** The real browser the climb ends in (chrome, or what --browser chose), if this runtime has one. */
function topBrowser(rt: RuntimeImpl): string | undefined {
  const t = rt.ladder?.[rt.ladder.length - 1];
  return isBrowser(t) ? t : undefined;
}

/** A test with a stored view (snapshot) or picture (screenshot). */
const storesView = (tc: TestCase) => tc.steps.some((st) => /\b(?:snapshot|screenshot)\s*\(/.test(st.src));

/** A test that starts from what earlier tests of the run learned (no pinned engine, no console check, no stored view). */
function followsHints(tc: TestCase, engine: string | undefined): boolean {
  return !engine && !tc.console && !storesView(tc);
}

/** The engine in this runtime's one light slot (ghost unless lightpanda was chosen and is configured). */
export function lightSlotOf(rt: Pick<RuntimeImpl, 'ladder'>): 'ghost' | 'lightpanda' {
  const l = rt.ladder?.find(isLight);
  return l === 'lightpanda' ? 'lightpanda' : 'ghost';
}

const ENGINE_STEP = /\bengine\s*\(\s*['"](\w+)['"]/g;

/** the engines a test's own engine('…') steps switch to */
const namedEngines = (tc: TestCase) => tc.steps.flatMap((st) => [...st.src.matchAll(ENGINE_STEP)].map((m) => m[1].toLowerCase()));

/** a test that switches engines itself is left to do so */
const choosesEngine = (tc: TestCase) => tc.steps.some((st) => /\bengine\s*\(/.test(st.src));

/** Does this test need a real browser from its first page on (`engine` given: the engine it is pinned to)? */
function needsBrowser(tc: TestCase, engine: string | undefined): boolean {
  if (engine) return isBrowser(engine as Tier);
  const c = planConditions(tc.emulate);
  return !!tc.console || !!tc.viewport || !!c.start || c.offline || tc.steps.some((st) => NEEDS_BROWSER.test(st.src));
}

export interface RunPlan {
  /** sites where some test of the run needs a real browser */
  browserOrigins: Set<string>;
  /** tests that will start in (or switch to) the real browser */
  browser: number;
  /** tests pinned to the script engine (ghost), and tests that climb wire -> light slot -> browser and may stop in the slot */
  ghost: number;
  climb: number;
  /** tests pinned to lightpanda (`# engine: lightpanda`, --engine, engine('lightpanda')) */
  lightpanda: number;
  /** the engine in the light slot, which the climbing tests use (ghost unless lightpanda was chosen) */
  light: 'ghost' | 'lightpanda';
}

/**
 * Which engines a run will need, read from its tests before any runs: `# engine:` headers (or --engine), engine()
 * steps, steps only a real browser can run, and — unless pinning is off — the tests that will start in the browser
 * because another test on their site needs it. Nothing is started here. Depends only on the set of tests, never on
 * their order or the number of workers (the sites are collected over all tests before any test is judged).
 */
export function planRun(cases: TestCase[], o: Pick<RunOptions, 'engine' | 'base' | 'pin'>, browserAvailable = true, light: 'ghost' | 'lightpanda' = 'ghost'): RunPlan {
  const plan: RunPlan = { browserOrigins: new Set(), browser: 0, ghost: 0, climb: 0, lightpanda: 0, light };
  const live = cases.filter((c) => !c.skip);
  const share = pinMode(o) !== 'off';
  for (const tc of live) {
    const engine = o.engine ?? tc.engine;
    const named = namedEngines(tc);
    const site = originOf(o.base ?? tc.base);
    if (site && share && (needsBrowser(tc, engine) || named.some((e) => isBrowser(e as Tier)))) plan.browserOrigins.add(site);
  }
  for (const tc of live) {
    const engine = o.engine ?? tc.engine;
    const named = namedEngines(tc);
    const site = originOf(o.base ?? tc.base);
    const first = needsBrowser(tc, engine) || (browserAvailable && share && followsHints(tc, engine) && !choosesEngine(tc) && !!site && plan.browserOrigins.has(site));
    if (first) plan.browser++;
    else if (engine === 'ghost' || named.includes('ghost')) plan.ghost++;
    else if (engine === 'lightpanda' || named.includes('lightpanda')) plan.lightpanda++;
    // a stored view is never made by lightpanda: with that slot the test starts in ghost (see runTest)
    else if (light === 'lightpanda' && !engine && !choosesEngine(tc) && storesView(tc)) plan.ghost++;
    else if (!engine || engine === 'auto') plan.climb++;
    // a test that switches to the browser partway still wants it warm
    if (!first && named.some((e) => isBrowser(e as Tier))) plan.browser++;
  }
  return plan;
}

/** Page processes to start: one per worker for tests pinned to ghost; one for climbing tests (most stop at wire) when ghost fills the light slot. */
export function ghostPages(plan: RunPlan, workers: number): number {
  return Math.max(Math.min(workers, plan.ghost), plan.climb > 0 && plan.light === 'ghost' ? 1 : 0);
}

/** The same for lightpanda: one per worker for tests pinned to it; one for climbing tests when it fills the light slot. */
export function lightpandaPages(plan: RunPlan, workers: number): number {
  return Math.max(Math.min(workers, plan.lightpanda), plan.climb > 0 && plan.light === 'lightpanda' ? 1 : 0);
}

/**
 * Start what the run will need, in the background: the browser with a blank page per worker that will use it, the
 * script engine's page processes. Errors are dropped: the test that needs the engine meets them itself.
 */
export function prewarmEngines(rt: RuntimeImpl, plan: RunPlan, workers: number): Promise<void> {
  const jobs: Promise<unknown>[] = [];
  const browser = topBrowser(rt);
  const e = browser ? rt.deps.engines[browser as Tier] : undefined;
  if (e?.prewarm && plan.browser > 0) jobs.push(rt.available(browser as Tier).then((ok) => (ok ? e.prewarm!(Math.min(workers, plan.browser)) : undefined)).catch(() => {}));
  const g = rt.deps.engines.ghost;
  if (g?.prewarm && ghostPages(plan, workers) > 0) jobs.push(rt.available('ghost').then((ok) => (ok ? g.prewarm!(ghostPages(plan, workers)) : undefined)).catch(() => {}));
  const lp = rt.deps.engines.lightpanda;
  if (lp?.prewarm && lightpandaPages(plan, workers) > 0) jobs.push(rt.available('lightpanda').then((ok) => (ok ? lp.prewarm!(lightpandaPages(plan, workers)) : undefined)).catch(() => {}));
  return Promise.all(jobs).then(() => {});
}

/**
 * Runs `cases` and returns their results index-aligned with `cases`: `results[i]` is `cases[i]`'s result, a hole
 * (undefined) for a test that never ran (--bail stopped the run first). Callers map by index, then drop the holes.
 */
export async function runAll(rt: RuntimeImpl, cases: TestCase[], o: RunOptions, onResult?: (r: TestResult) => void): Promise<Array<TestResult | undefined>> {
  const results: Array<TestResult | undefined> = new Array(cases.length);
  let next = 0;
  let stop = false;
  const nWorkers = Math.max(1, Math.min(o.workers, cases.length || 1));
  // the engines' start-up runs alongside the run's own setup commands, never in front of the first test
  const plan = planRun(cases, o, !!topBrowser(rt), lightSlotOf(rt));
  // a copy: with dynamic pinning tests that climbed add to it, and the plan stays what the parsed tests said
  const run: RunState = { browserOrigins: new Set(plan.browserOrigins), pin: pinMode(o) };
  if (prewarmOn(o)) {
    const t = performance.now();
    void prewarmEngines(rt, plan, nWorkers).then(() => {
      if (tracing()) process.stderr.write(`trace ${Math.round(performance.now() - t)}ms prewarm (browser pages ${Math.min(nWorkers, plan.browser)}, ghost ${ghostPages(plan, nWorkers)}, lightpanda ${lightpandaPages(plan, nWorkers)}, browser sites ${[...plan.browserOrigins].join(' ') || '-'})\n`);
    });
  }
  // file-level hooks: setup once before the file's first test (its printed name=value lines are shared by
  // the file's tests), teardown once after its last
  const left = new Map<string, number>();
  for (const c of cases) if (!c.skip) left.set(c.file, (left.get(c.file) ?? 0) + 1);
  const setups = new Map<string, Promise<{ ok: boolean; vars: Record<string, string>; message: string }>>();
  const fileSetup = (tc: TestCase) => {
    let p = setups.get(tc.file);
    if (!p) {
      p = (async () => {
        const vars: Record<string, string> = {};
        for (const cmd of tc.fileSetup ?? []) {
          if (o.exec === false) return { ok: false, vars, message: 'setup commands are switched off (--no-exec)' };
          const now = { ...world, ...vars };
          const tHook = performance.now();
          const r = await runHook(cmd, hookEnv(tc, o.base ?? tc.base, now), { base: o.base ?? tc.base ?? '', file: tc.file, vars: now }, 300_000);
          if (tracing()) traceHook('file-setup', tc.file, cmd, performance.now() - tHook);
          if (!r.ok) return { ok: false, vars, message: `setup failed (${cmd}): ${r.why}` };
          Object.assign(vars, r.vars);
        }
        return { ok: true, vars, message: '' };
      })();
      setups.set(tc.file, p);
    }
    return p;
  };
  const fileDone = async (tc: TestCase) => {
    const n = (left.get(tc.file) ?? 1) - 1;
    left.set(tc.file, n);
    if (n > 0 || !tc.fileTeardown?.length || o.exec === false) return;
    const vars = (await setups.get(tc.file))?.vars ?? {};
    for (const cmd of tc.fileTeardown) await runHook(cmd, hookEnv(tc, o.base ?? tc.base, vars), { base: o.base ?? tc.base ?? '', file: tc.file, vars }, 300_000);
  };
  // --setup: once for the whole run, before any test; what it prints is shared by every file
  const world: Record<string, string> = {};
  const runEnv = { ...process.env, AGENTSURF_BASE: o.base ?? '', AW_WORKERS: String(Math.max(1, Math.min(o.workers, cases.length || 1))) };
  const runTeardown = async () => {
    for (const cmd of o.runTeardown ?? []) if (o.exec !== false) await runHook(cmd, { ...runEnv, ...Object.fromEntries(Object.entries(world).map(([k, v]) => ['AW_' + k.toUpperCase(), v])) }, { base: o.base ?? '', vars: { ...world } }, 600_000);
  };
  for (const cmd of o.runSetup ?? []) {
    const tHook = performance.now();
    const r = o.exec === false ? { ok: false, vars: {}, why: 'setup commands are switched off (--no-exec)' } : await runHook(cmd, runEnv, { base: o.base ?? '', vars: { ...world } }, 600_000);
    if (tracing() && o.exec !== false) traceHook('run-setup', '', cmd, performance.now() - tHook);
    if (!r.ok) {
      const message = `run setup failed (${cmd}): ${r.why}`;
      await runTeardown();
      return cases.map((c) => ({ file: c.file, name: c.name, line: c.line, ok: !!c.skip, skipped: c.skip || undefined, ms: 0, steps: 0, failure: c.skip ? undefined : { line: 1, step: '', message, excerpt: '' } }));
    }
    Object.assign(world, r.vars);
  }
  const workers = Math.max(1, Math.min(o.workers, cases.length || 1));
  const ahead = lookaheadOn(o);
  // setups started ahead that no test took (--bail stopped the run): the run's teardown waits for them
  const held = new Set<Promise<CaseHooks>>();
  const worker = async (index: number) => {
    // ${worker} is 0..N-1: each worker can keep to its own data (AW_WORKER in commands)
    const mine = { ...world, worker: String(index) };
    // the test this worker claimed while running the one before, and its setup, already under way
    // (ready undefined: the claim stands but the setup looked ahead was given up; the test runs its own in line)
    let claimed: { i: number; ready?: Promise<CaseHooks> } | undefined;
    for (;;) {
      if (stop) return;
      let i: number;
      let ready: Promise<CaseHooks> | undefined;
      if (claimed) {
        ({ i, ready } = claimed);
        claimed = undefined;
      } else {
        i = next++;
        if (i >= cases.length) return;
      }
      let r: TestResult;
      try {
        const tc = cases[i];
        if (tc.skip) r = await runCase(rt, tc, o);
        else {
          const su = await fileSetup(tc);
          try {
            if (su.ok) {
              const shared = { ...mine, ...su.vars };
              // lookahead: the next test's own setup runs while this test does. Only within the file (same shared
              // values), never past a teardown, and not for the last few tests (an idle worker would wait on it)
              const j = next;
              if (ahead && j < cases.length && cases.length - j >= workers && canLookAhead(tc, cases[j], o)) {
                next++;
                const p = prepareSetup(cases[j], o, shared);
                claimed = { i: j, ready: p };
                held.add(p);
                void p.then(() => held.delete(p));
              }
              // --retries: a failed test runs again in a fresh session; its own setup runs again (not the one looked ahead).
              // The next test's setup, looked ahead, already ran before this retry's setup: it is given up (waited for,
              // then dropped) and that test runs its own setup in line, after this one, as without lookahead.
              let attempt = 0;
              r = await withRetries(
                async () => {
                  if (attempt++ === 0) return runCase(rt, tc, o, shared, ready, run);
                  if (claimed?.ready) {
                    await claimed.ready.catch(() => {});
                    claimed = { i: claimed.i };
                  }
                  return runCase(rt, tc, o, shared, undefined, run);
                },
                o.retries ?? 0,
                () => stop,
              );
            } else r = { file: tc.file, name: tc.name, line: tc.line, ok: false, ms: 0, steps: 0, failure: { line: 1, step: '', message: su.message, excerpt: '' } };
          } finally {
            await fileDone(tc);
          }
        }
      } catch (e) {
        r = { file: cases[i].file, name: cases[i].name, line: cases[i].line, ok: false, ms: 0, steps: 0, failure: { line: cases[i].line, step: '', message: `runner error: ${(e as Error).message}`, excerpt: '' } };
      }
      results[i] = r;
      if (!r.ok && o.bail) stop = true;
      onResult?.(r);
    }
  };
  try {
    await Promise.all(Array.from({ length: workers }, (_x, i) => worker(i)));
  } finally {
    await Promise.all([...held]);
    await runTeardown();
  }
  settleSame(results.filter((r): r is TestResult => !!r));
  return results;
}

// ───────────────────────────── record ─────────────────────────────

/**
 * Run a program step by step and, when it passes, return it as portable test text: numbered refs
 * become the control's visible label, URLs under the base become relative. The recording is
 * replayed once in a fresh session; a program that does not pass again is not worth saving.
 */
export async function recordCase(rt: RuntimeImpl, name: string, program: string, o: RunOptions & { profile?: string; file?: string }): Promise<{ ok: boolean; text?: string; message?: string; result?: TestResult }> {
  const sid = `aw-rec-${process.pid}-${++sessionCounter}`;
  const base = o.base;
  const out: string[] = [];
  const steps = parseProgram(program);
  const pre = o.profile ? `profile(${JSON.stringify(o.profile)})` : '';
  const all: Step[] = [...(pre ? parseProgram(pre) : []), ...steps];
  try {
    for (const [si, step] of all.entries()) {
      const portable: Step = { ...step, args: [...step.args], opts: { ...step.opts } };
      const ix = portable.verb === 'press' ? 1 : 0;
      if (['click', 'fill', 'select', 'check', 'uncheck', 'hover', 'submit', 'upload', 'press'].includes(portable.verb) && typeof portable.args[ix] === 'number') {
        const rec = await rt.deps.store.get<SessionRecord>(SESSION_NS, sid);
        const label = rec?.refs[(portable.args[ix] as number) - 1]?.l;
        if (label) portable.args[ix] = label;
      }
      if (portable.verb === 'open' && typeof portable.args[0] === 'string') {
        const abs = withBase(portable.args[0], base);
        portable.args[0] = base && abs.startsWith(new URL(base).origin) ? abs.slice(new URL(base).origin.length) || '/' : abs;
      }
      const run = { ...portable, args: [...portable.args] };
      if (run.verb === 'open' && typeof run.args[0] === 'string') run.args[0] = withBase(run.args[0], base, o.file ?? 'recording.aw');
      const r = await rt.run(sid, stepToSource(run), { budget: o.excerptTokens });
      if (!r.ok) return { ok: false, message: `${step.src}: ${firstError(r.text, stepToSource(run))}` };
      if (pre && si === 0) continue; // the header carries it
      out.push(stepToSource(portable));
    }
  } finally {
    await rt.letGo(sid);
    await rt.deps.store.del(SESSION_NS, sid).catch(() => {});
  }
  const body = out;
  let text = `# name: ${name}\n`;
  if (base) text += `# base: ${base}\n`;
  if (o.profile) text += `# profile: ${o.profile}\n`;
  text += '\n' + body.join('\n') + '\n';
  // replay in a fresh session: a recording that does not pass again is not worth saving
  const [tc] = parseTestFile(text, o.file ?? 'recording.aw');
  if (tc) {
    const again = await runCase(rt, tc, { ...o, update: false, ci: false });
    if (!again.ok) return { ok: false, message: `the recording does not pass when replayed: line ${again.failure?.line} ${again.failure?.step} — ${again.failure?.message}`, result: again };
  }
  return { ok: true, text };
}
