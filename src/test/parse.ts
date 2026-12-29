// Test files. Plain text, one file may hold several tests:
//
//     # base: http://localhost:3000        file headers (also: profile, har, viewport, timeout, expect-timeout, soft, each,
//                                          engine, console, emulate, conditions, setup, teardown, after-open)
//     # profile: parent
//
//     ## sign in works                     a test; its steps follow, one per line or ';'-separated
//     open('/login'); fill('Email','a@b.co'); fill('Password','pw'); submit()
//     expect('Welcome'); expect(url='/dashboard')
//
//     ## wrong password is refused
//     # profile:                           (empty: this test starts signed out)
//     open('/login'); fill('Email','a@b.co'); fill('Password','nope'); submit()
//     expect(not='Welcome')
//
// A file without `## ` headers is one test (`# name: …` or the file name). Lines starting with
// `#` or `//` that are not headers are comments. Steps are agentsurf program statements.

import { splitStatements } from '../dsl.ts';
import { mergeConditions, parseConditions, parseConditionSpec, type ConditionOpts } from '../conditions.ts';

export interface TestStep {
  /** 1-based line in the file */
  line: number;
  src: string;
  /** set on steps that came from a header hook (`# after-open:`): the report says `after-open: <step>` */
  hook?: string;
}

export interface TestCase {
  file: string;
  name: string;
  /** the `## ` title as written, before `# each:` put a value in it (what --grep-test matches) */
  title?: string;
  base?: string;
  profile?: string;
  viewport?: string;
  timeoutMs?: number;
  skip?: boolean;
  /** engine every page of this test loads in ('chrome', 'ghost', 'lightpanda', 'wire', 'firefox', 'webkit'); absent = automatic */
  engine?: string;
  /** shell commands run before / after this test (`# setup:` / `# teardown:` under its `##`) */
  setup?: string[];
  teardown?: string[];
  /** shell commands run once before the file's first test / after its last (`# setup:` / `# teardown:` at the top) */
  fileSetup?: string[];
  fileTeardown?: string[];
  /** `# expect-timeout: 5`: how long an assertion waits for late content; `# timeout:` is then only the limit of the whole test */
  expectTimeoutMs?: number;
  /** `# soft: on`: a failing expect does not end the test; every failure is reported together */
  soft?: boolean;
  /** `# console: clean`: expect(console=0) is checked at the end of the test, over every page it visited */
  console?: ConsoleRule;
  /** `# emulate: slow3g cpu=4`: emulate()'s options for the whole test (with --throttle, --cpu, --device and the condition it runs under) */
  emulate?: ConditionOpts;
  /** `# har: trace.har[, missing=pass][, match=url]`: requests are answered from that file (relative to the test file) */
  har?: string;
  /** `# conditions: fast; slow3g cpu=4; offline`: the test runs once under each (expandConditions) */
  conditions?: string;
  steps: TestStep[];
  /** line of the test's `## ` header (or 1) */
  line: number;
}

export interface ConsoleRule {
  /** console='warn': warnings fail too */
  warn?: boolean;
  /** messages containing any of these are ignored */
  allow?: string;
}

/** `clean` · `clean, warn` · `clean, allow=favicon,hot-update` · `off` (switches a file-level rule off for one test) */
export function parseConsoleRule(value: string): ConsoleRule | undefined {
  const m = /^clean\b(.*)$/i.exec(value.trim());
  if (!m) return undefined;
  const rule: ConsoleRule = {};
  const allow = /(?:^|,)\s*allow\s*=\s*(.*)$/i.exec(m[1]);
  const rest = allow ? m[1].slice(0, allow.index) : m[1];
  if (/\bwarn/i.test(rest)) rule.warn = true;
  if (allow?.[1].trim()) rule.allow = allow[1].trim();
  return rule;
}

export const HEADER = /^#\s*(name|base|profile|har|viewport|timeout|expect-timeout|soft|each|after-open|skip|engine|console|emulate|conditions|setup|teardown)\s*:\s*(.*?)\s*$/i;
const OPENS = /^\s*(?:await\s+)?(?:open|reload)\s*\(/;
export const COMMENT = /^(#|\/\/)/;

interface Meta {
  name?: string;
  base?: string;
  profile?: string;
  har?: string;
  viewport?: string;
  timeoutMs?: number;
  expectTimeoutMs?: number;
  soft?: boolean;
  /** `# each: path in /a, /b`: the test is run once per value, `${path}` standing for it */
  each?: { name: string; values: string[] }[];
  /** `# after-open: expect(axe=0)`: steps run right after every open() / reload() of the test */
  afterOpen?: string[];
  skip?: boolean;
  engine?: string;
  console?: ConsoleRule | null;
  emulate?: string;
  conditions?: string;
  setup?: string[];
  teardown?: string[];
}

function applyHeader(m: Meta, key: string, value: string) {
  switch (key.toLowerCase()) {
    case 'name': m.name = value; break;
    case 'base': m.base = value; break;
    case 'profile': m.profile = value; break;
    case 'har':
      if (!/^[^,]*(?:,\s*(?:missing\s*=\s*(?:pass|refuse)|match\s*=\s*(?:url|path))\s*)*$/i.test(value)) throw new Error(`"# har: ${value}": after the file come missing=pass and match=url or match=path`);
      m.har = value;
      break;
    case 'viewport': m.viewport = value; break;
    case 'timeout': m.timeoutMs = (/ms$/i.test(value) ? parseFloat(value) : parseFloat(value) * 1000) || undefined; break;
    case 'expect-timeout': m.expectTimeoutMs = (/ms$/i.test(value) ? parseFloat(value) : parseFloat(value) * 1000) || undefined; break;
    case 'soft': m.soft = !/^(0|false|no|off)$/i.test(value); break;
    case 'each': {
      // `path in /a, /b, /c`; values with a comma inside go one per line, each on its own `# each:` line with the same name
      const e = /^([A-Za-z_]\w*)\s+in\s+(.*)$/.exec(value);
      if (!e) throw new Error(`"# each: ${value}" is not "name in value, value, …"`);
      const values = e[2].split(',').map((v) => v.trim()).filter(Boolean);
      if (!values.length) throw new Error(`"# each: ${value}" has no values: write "${e[1]} in a, b"`);
      // several names are a cross product: `# each: width in 390, 1440` and `# each: path in /a, /b` make four tests
      const dim = m.each?.find((d) => d.name === e[1]);
      if (dim) dim.values.push(...values);
      else (m.each ??= []).push({ name: e[1], values });
      break;
    }
    case 'after-open': {
      // steps (one line or ';'-separated) run after every open() and reload(); several lines add up; an empty one switches the file's off for this test
      if (!value) m.afterOpen = [];
      else (m.afterOpen ??= []).push(value);
      break;
    }
    case 'skip': m.skip = !/^(0|false|no)$/i.test(value); break;
    case 'engine': m.engine = value.toLowerCase() || undefined; break;
    case 'console': m.console = parseConsoleRule(value) ?? null; break;
    case 'emulate': m.emulate = value; break;
    case 'conditions': m.conditions = value; break;
    case 'setup': if (value) (m.setup ??= []).push(value); break;
    case 'teardown': if (value) (m.teardown ??= []).push(value); break;
  }
}

export function baseName(file: string): string {
  return file.replace(/^.*[\\/]/, '').replace(/\.(aw|awtest)$/i, '');
}

export function parseTestFile(text: string, file: string): TestCase[] {
  const lines = text.split(/\r?\n/);
  const fileMeta: Meta = {};
  const cases: TestCase[] = [];
  let cur: { meta: Meta; name?: string; steps: TestStep[]; line: number; sawStep: boolean } | undefined;
  let sections = false;

  const open = (name: string | undefined, line: number) => {
    cur = { meta: {}, name, steps: [], line, sawStep: false };
  };
  const close = () => {
    if (!cur) return;
    if (cur.steps.length || cur.name) {
      // a test's own `# each:` merges by name with the file's: the same name replaces that name's values, a new name crosses with the file's
      const m = { ...fileMeta, ...cur.meta };
      if (fileMeta.each?.length && cur.meta.each?.length) m.each = [...fileMeta.each.filter((d) => !cur!.meta.each!.some((o) => o.name === d.name)), ...cur.meta.each];
      let body = cur.steps;
      if (m.afterOpen?.length) {
        // the hook's steps follow every open()/reload(), on that step's line: a failure names the open() that led to it
        const hook = m.afterOpen.flatMap((l) => splitStatements(l)).filter((x) => !COMMENT.test(x));
        body = cur.steps.flatMap((st) => (OPENS.test(st.src) ? [st, ...hook.map((src) => ({ line: st.line, src, hook: 'after-open' }))] : [st]));
      }
      // a file without sections is one test: its headers are the file's, and its hooks run once either way
      const own = sections ? cur.meta : {};
      const one: TestCase = { file, title: cur.name ?? m.name ?? baseName(file), name: cur.name ?? m.name ?? baseName(file), base: m.base, profile: m.profile, har: m.har, viewport: m.viewport, timeoutMs: m.timeoutMs, expectTimeoutMs: m.expectTimeoutMs, soft: m.soft, skip: m.skip, engine: m.engine, console: m.console ?? undefined, setup: own.setup, teardown: own.teardown, fileSetup: fileMeta.setup, fileTeardown: fileMeta.teardown, steps: body, line: cur.line };
      const emulate = (text: string | undefined) => (text ? parseConditionSpec(text) : undefined);
      if (!m.each?.length) cases.push({ ...one, emulate: emulate(m.emulate), conditions: m.conditions || undefined });
      else {
        // one test per combination: `${name}` in its steps, its headers and its name stands for the value
        let combos: [string, string][][] = [[]];
        for (const d of m.each) combos = combos.flatMap((c) => d.values.map((v) => [...c, [d.name, v] as [string, string]]));
        for (const combo of combos) {
          const put = (text: string | undefined) => (text === undefined ? undefined : combo.reduce((t, [n, v]) => t.split('${' + n + '}').join(v), text));
          const unnamed = combo.filter(([n]) => !one.name.includes('${' + n + '}')).map(([, v]) => v);
          cases.push({ ...one, name: put(one.name)! + (unnamed.length ? ` [${unnamed.join(', ')}]` : ''), base: put(one.base), profile: put(one.profile), har: put(one.har), viewport: put(one.viewport), engine: put(one.engine), emulate: emulate(put(m.emulate)), conditions: put(m.conditions) || undefined, setup: one.setup?.map((c) => put(c)!), teardown: one.teardown?.map((c) => put(c)!), steps: one.steps.map((st) => ({ ...st, src: put(st.src)! })) });
        }
      }
    }
    cur = undefined;
  };

  open(undefined, 1);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const t = raw.trim();
    if (!t) continue;
    const sec = /^##\s+(.+?)\s*$/.exec(t);
    if (sec) {
      close();
      sections = true;
      open(sec[1], i + 1);
      continue;
    }
    const h = HEADER.exec(t);
    if (h && !cur!.sawStep) {
      // headers before the first `## ` belong to the file; inside a section they belong to the test
      applyHeader(sections ? cur!.meta : fileMeta, h[1], h[2]);
      if (!sections && h[1].toLowerCase() === 'name') cur!.name = undefined; // used as default name, applied at close()
      continue;
    }
    if (COMMENT.test(t)) continue;
    cur!.sawStep = true;
    for (const st of splitStatements(raw)) {
      if (COMMENT.test(st)) continue;
      cur!.steps.push({ line: i + 1, src: st });
    }
  }
  close();
  // Validate after expanding # each. The viewport verb is an alias of emulate.
  for (const tc of cases) {
    if (tc.viewport === undefined) continue;
    const size = /^(\d+)\s*[x×,]\s*(\d+)$/i.exec(tc.viewport);
    if (!size || size.slice(1).some(n => Number(n) < 100 || Number(n) > 4000)) {
      throw new Error(`Invalid # viewport: ${tc.viewport}. Use 360x740 with each dimension between 100 and 4000 pixels.`);
    }
    tc.viewport = Number(size[1]) + 'x' + Number(size[2]);
  }
  return cases;
}

/**
 * The run's conditions on its tests: `flags` (--throttle, --cpu, --device) go over a test's own `# emulate:`, and a
 * test with `# conditions:` (or every test, with --matrix, which replaces them) becomes one test per condition, its
 * name saying which: `cart works [slow3g cpu=4]`. So --grep, --shard and --last-failed tell them apart.
 */
export function expandConditions(cases: TestCase[], o: { flags?: ConditionOpts; matrix?: string } = {}): TestCase[] {
  return cases.flatMap((tc) => {
    const base = tc.emulate || o.flags ? mergeConditions(tc.emulate, o.flags) : undefined;
    const spec = o.matrix ?? tc.conditions;
    if (!spec) return [{ ...tc, emulate: base }];
    return parseConditions(spec).map((c) => ({ ...tc, name: `${tc.name} [${c.name}]`, emulate: mergeConditions(base, c.opts), conditions: undefined }));
  });
}
