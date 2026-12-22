// Static check of test files: what a typo in a `.aw` file would cost a browser start and a ten-second wait to find
// is reported here in milliseconds, all problems at once, as `file:line: message`.
//
//   unknown verbs · unknown option keys (expect() has one authoritative list: src/checks/keys.ts) ·
//   `${name}` that nothing can set · unknown, malformed or misplaced `#` headers
//
// It runs before any engine starts (`agentsurf test` does it first; `agentsurf test --check` does only this). It
// reports only what would certainly fail, or be silently ignored, at run time: a name a `# setup:` command may
// print is never called unknown, and a `#` line that is not near a header name is a comment.

import { AwError } from '../types.ts';
import { canonical, distance, parseProgram, splitStatements, VERBS } from '../dsl.ts';
import { EMULATE_KEYS, parseConditions, parseConditionSpec, withConditions } from '../conditions.ts';
import { EXPECT_KEYS } from '../checks/keys.ts';
import { COMMENT, HEADER, parseConsoleRule } from './parse.ts';

export interface LintIssue {
  /** 1-based line in the file */
  line: number;
  message: string;
}

export interface LintOptions {
  /** `--setup CMD` was given: it may print any `${name}` */
  externalSetup?: boolean;
}

/**
 * Verbs the runtime adds with rt.register() (so they are not in VERBS until a runtime exists) and the ones the test
 * runner handles itself (exec, request, as, mail, screenshot, snapshot). test/lint.test.ts checks that every
 * rt.register('name') in src/ is here.
 */
export const EXTRA_VERBS: ReadonlySet<string> = new Set([
  'overflow', 'audit', 'perf', 'record', 'imgdiff', 'records', 'collect', 'map', 'program', 'programs', 'schedule', 'viewport',
  'images', 'download', 'claim',
  'exec', 'request', 'as', 'mail', 'screenshot', 'snapshot',
]);

/** option keys of the verbs the test runner reads itself (src/test/runner.ts), and of route(), which would ignore a typo; other verbs' options are not checked */
const KEYS: Record<string, ReadonlySet<string>> = {
  expect: EXPECT_KEYS,
  exec: new Set(['as', 'retry', 'timeout', 'expect', 'not']),
  request: new Set(['url', 'method', 'body', 'redirects', 'status', 'has', 'not']),
  as: new Set(['name', 'profile']),
  route: new Set(['status', 'body', 'json', 'abort', 'type', 'ctype', 'contenttype', 'content_type', 'method', 'delay', 'times', 'rate', 'seed', 'nth', 'har', 'update', 'missing', 'match', 'scope', 'off']),
  mail: new Set(['to', 'subject', 'wait', 'api', 'as']),
};

const SNAPSHOT = /^(?:await\s+)?snap(?:shot)?\s*\(\s*(?:(['"`])(.*?)\1)?\s*\)\s*;?$/i;
const SCREENSHOT = /^\s*(?:await\s+)?screenshot\s*\(\s*(?:['"`]|\)|[a-z_]+\s*=)/i;
const VAR = /\$\{([A-Za-z_][\w.]*)(?:([+-])(\d+))?\}/g;
const BUILTIN = new Set(['base', 'worker', 'today']);
/** dotted names that steps set: mail(...) gives mail.subject, a step that downloads gives download.name, request() gives response.status */
const DOTTED = new Set(['mail', 'download', 'response']);
const ENGINES = new Set(['auto', 'chrome', 'ghost', 'lightpanda', 'wire', 'firefox', 'webkit']);

/** the header names parse.ts reads (taken from its own pattern, so a new one is known here the day it is added) */
export const HEADER_KEYS: string[] = /\(([a-z-]+(?:\|[a-z-]+)+)\)/i.exec(HEADER.source)![1].split('|');

function nearest(word: string, from: Iterable<string>, strict = false): string | undefined {
  const w = word.toLowerCase();
  // a header-like comment (`# Note: …`) must not be called a typo of `# name:`: one edit, or two in a long word
  const max = w.length <= 3 || (strict && w.length < 6) ? 1 : 2;
  let best: string | undefined;
  let bestD = max + 1;
  for (const k of from) {
    const d = distance(w, k.toLowerCase());
    if (d < bestD) [best, bestD] = [k, d];
  }
  return best;
}

const mean = (word: string, from: Iterable<string>, strict = false) => {
  const n = nearest(word, from, strict);
  return n ? ` (did you mean ${n}?)` : '';
};

const OWN_HEAD = /^(?:await\s+)?[A-Za-z_$][\w$]*\s*\(/;

export function lintTestText(text: string, opts: LintOptions = {}): LintIssue[] {
  const issues: LintIssue[] = [];
  const add = (line: number, message: string) => issues.push({ line, message });
  const lines = text.split(/\r?\n/);
  const headerAt = (i: number) => HEADER.exec(lines[i].trim());

  // a `# setup:` anywhere (or --setup) may print any name: nothing is then called unknown
  const setupExists = !!opts.externalSetup || lines.some((_, i) => {
    const h = headerAt(i);
    return !!h && h[1].toLowerCase() === 'setup' && !!h[2];
  });

  // `# each:` names of the file apply to every test without `# each:` lines of its own
  const fileEach = new Set<string>();
  const sectionEach: Set<string>[] = [new Set()]; // by section number; 0 is the part before the first `## `
  for (let i = 0, ix = 0; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i].trim())) {
      sectionEach[++ix] = new Set();
      continue;
    }
    const h = headerAt(i);
    const e = h && h[1].toLowerCase() === 'each' ? /^([A-Za-z_]\w*)\s+in\s/.exec(h[2]) : null;
    if (e) (ix ? sectionEach[ix] : fileEach).add(e[1]);
  }

  let names = new Set<string>(fileEach);
  const prefixes = new Set<string>();
  let sectionIx = 0;
  let sawStep = false;

  const known = (name: string): boolean => {
    if (setupExists || BUILTIN.has(name) || names.has(name)) return true;
    const dot = name.indexOf('.');
    return dot > 0 && (DOTTED.has(name.slice(0, dot)) || prefixes.has(name.slice(0, dot)));
  };
  const checkVars = (src: string, line: number, extra?: Set<string>) => {
    for (const m of src.matchAll(VAR)) {
      const [, name, sign, num] = m;
      if (sign && name !== 'today') add(line, `\${${name}${sign}${num}}: only \${today+N} takes a number of days`);
      else if (!known(name) && !extra?.has(name)) add(line, `\${${name}} is set by nothing (no "# each:", as=, built-in or "# setup:" provides it)${mean(name, [...BUILTIN, ...names])}`);
    }
  };

  const checkHeader = (key: string, value: string, line: number) => {
    const k = key.toLowerCase();
    if (k === 'timeout' || k === 'expect-timeout') {
      if (!/^\d+(\.\d+)?(ms|s)?$/i.test(value) && !value.includes('${')) add(line, `# ${k}: '${value}' is not a number of seconds (30, 2.5, 500ms)`);
    } else if (k === 'engine') {
      if (value && !ENGINES.has(value.toLowerCase()) && !value.includes('${')) add(line, `# engine: '${value}' is not one of ${[...ENGINES].join(', ')}${mean(value, ENGINES)}`);
    } else if (k === 'console') {
      if (value.toLowerCase() !== 'off' && !parseConsoleRule(value) && !value.includes('${')) add(line, `# console: '${value}' is not "clean", "clean, warn", "clean, allow=text" or "off"`);
    } else if ((k === 'emulate' || k === 'conditions') && value && !value.includes('${')) {
      try {
        if (k === 'emulate') parseConditionSpec(value);
        else parseConditions(value);
      } catch (e) {
        const err = e as AwError;
        const key = /^unknown option '([^']*)'/.exec(err.message)?.[1];
        add(line, `# ${k}: ${err.message}${(key && mean(key, EMULATE_KEYS)) || (err.hint ? ` (${err.hint})` : '')}`);
      }
    } else if (k === 'each') {
      const e = /^([A-Za-z_]\w*)\s+in\s+(.*)$/.exec(value);
      if (!e || !e[2].split(',').some((v) => v.trim())) add(line, `# each: '${value}' is not "name in value, value, …"`);
      return;
    } else if ((k === 'setup' || k === 'teardown') && !value) add(line, `# ${k}: has no command`);
    checkVars(value, line);
  };

  // a `#` line the parser reads as a comment although it looks like a header
  const looseHeader = (t: string, line: number) => {
    const m = /^#\s*([A-Za-z][\w-]*)\s*:/.exec(t);
    if (m) {
      if (!HEADER_KEYS.includes(m[1].toLowerCase()) && nearest(m[1], HEADER_KEYS, true)) add(line, `unknown header '# ${m[1]}:'${mean(m[1], HEADER_KEYS, true)}`);
      return;
    }
    const nc = /^#\s*([a-z][\w-]*)\s+(https?:\/\/\S+|\d+(?:\.\d+)?(?:ms|s)?$|\w+\s+in\s+\S+)/.exec(t);
    if (nc && HEADER_KEYS.includes(nc[1])) add(line, `'# ${nc[1]} …' is read as a comment: a header needs a colon, '# ${nc[1]}: ${nc[2]}'`);
  };

  const lintStep = (stmt: string, line: number) => {
    checkVars(stmt, line);
    const src = stmt.replace(VAR, 'X0').trim();
    if (!src || COMMENT.test(src) || SNAPSHOT.test(src) || SCREENSHOT.test(src)) return;
    const head = OWN_HEAD.exec(src);
    const own = head ? canonical(head[0].replace(/^(?:await\s+)?/, '').replace(/\s*\($/, '')) : '';
    // verbs that are not in VERBS before a runtime exists parse as find(...), as the runner does for exec, request, as and mail
    const swap = !!head && EXTRA_VERBS.has(own) && !VERBS.has(own);
    let step;
    try {
      step = parseProgram(swap ? src.replace(OWN_HEAD, 'find(') : src)[0];
    } catch (e) {
      if (!(e instanceof AwError)) return;
      const bad = /unknown verb '([^']*)'/.exec(e.message);
      if (bad) add(line, `unknown verb '${bad[1]}'${mean(canonical(bad[1]) || bad[1], [...VERBS, ...EXTRA_VERBS].filter((v) => v !== 'expect_loc'))}`);
      else add(line, e.message.split('\n')[0]);
      return;
    }
    if (!step) return;
    const verb = swap ? own : step.verb;
    // as='name' on a step is a name later steps may use; mail(as='x') also gives ${x.subject}, ${x.link}, ${x.code}, ${x.text}
    let as = step.opts.as;
    // js('code', as='v'): the runner reads as= from the step written with find( for js(
    if (as === undefined && head && own === 'js') {
      try { as = parseProgram(src.replace(OWN_HEAD, 'find('))[0]?.opts.as; } catch {}
    }
    if (typeof as === 'string' && as) {
      names.add(as);
      if (verb === 'mail') prefixes.add(as);
    }
    if (verb === 'emulate' && !/\bX0\b/.test(src)) {
      // the link and CPU of an emulate() step: a unit left out is found here, not in the browser
      try {
        withConditions({}, step.opts);
      } catch (e) {
        add(line, `emulate(): ${(e as AwError).message}${(e as AwError).hint ? ` (${(e as AwError).hint})` : ''}`);
      }
    }
    const keys = KEYS[verb];
    if (!keys) return;
    for (const k of Object.keys(step.opts)) {
      if (k.startsWith('_') || keys.has(k)) continue;
      add(line, `${verb}(): unknown option '${k}'${mean(k, keys) || ` (it takes ${[...keys].join(', ')})`}`);
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const t = raw.trim();
    const line = i + 1;
    if (!t) continue;
    const sec = /^##\s+(.+?)\s*$/.exec(t);
    if (sec) {
      sectionIx++;
      // a test's own `# each:` lines replace the file's
      names = new Set(sectionEach[sectionIx].size ? sectionEach[sectionIx] : fileEach);
      prefixes.clear();
      sawStep = false;
      // the title may use the names of the `# each:` lines under it
      checkVars(sec[1], line);
      continue;
    }
    const h = headerAt(i);
    if (h && !sawStep) {
      checkHeader(h[1], h[2], line);
      if (h[1].toLowerCase() === 'after-open' && h[2]) for (const s of splitStatements(h[2])) lintStep(s, line);
      continue;
    }
    if (COMMENT.test(t)) {
      if (h) add(line, `# ${h[1]}: comes after a step and is ignored: headers go above the steps`);
      else if (t.startsWith('#')) looseHeader(t, line);
      continue;
    }
    sawStep = true;
    for (const st of splitStatements(raw)) if (!COMMENT.test(st)) lintStep(st, line);
  }
  return issues;
}

/** `file:line: message`, in file order */
export function lintFiles(files: { file: string; text: string }[], opts: LintOptions = {}): string[] {
  return files.flatMap((f) => lintTestText(f.text, opts).map((i) => `${f.file}:${i.line}: ${i.message}`));
}
