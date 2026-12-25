// Opt-in usage log for dogfooding: what agents did with agentsurf and how it went, never what they saw or typed.
//
// AGENTSURF_USAGE_LOG=<file> turns it on (one JSON line per run). Each line has the site's host, the step verbs
// (open, find, click, ...; never their arguments), whether it worked, the engine tier, size and time. A failure
// keeps only the error's wording with quoted text and numbers masked. No page text, no URLs past the host, no
// form values: agents use it on logged-in pages. To tell runs apart it also has the agentsurf version, whether the run
// came over the shell or MCP, a random id that groups the runs of one session (it is not the session's name and is
// used nowhere else), and `test` for runs of a benchmark or a test, which `agentsurf usage` leaves out: they set
// AGENTSURF_USAGE_TEST=1, and what `node --test` starts is taken for one without it.
//
// `agentsurf report "<site> | <task> | <why>"` appends to reports.jsonl next to it: what an agent writes when it
// gives up on agentsurf and uses another browser. `agentsurf usage` sums both up.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { BUILD as VERSION } from './version.ts';
import { parseProgram } from './dsl.ts';
import type { RunEvent } from './types.ts';

export type Surface = 'shell' | 'mcp';

export interface UsageLine {
  at: string;
  /** agentsurf's version and commit */
  v?: string;
  /** random id of the session; absent in lines written before it was kept */
  sid?: string;
  via?: Surface;
  /** a benchmark or a test, not an agent at work */
  test?: true;
  host: string;
  verbs: string[];
  ok: boolean;
  tier?: string;
  tokens: number;
  ms: number;
  fetches: number;
  steps: number;
  error?: string;
}

export function usagePath(): string | undefined {
  const p = process.env.AGENTSURF_USAGE_LOG;
  return p && p.trim() ? p.trim() : undefined;
}

export function reportsPath(usage: string): string {
  return join(dirname(usage), 'reports.jsonl');
}

function hostOf(url?: string): string {
  if (!url) return '';
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** A status line that shows a request (src/writes describe()) without the fields it carries: they are what the agent typed. */
export const withoutFields = (text: string): string => text.replace(/\b([A-Z]{3,7} [^\s:]+(?::\d+)?[^\s:]*(?: \([^)\n]*\))?): .*(?=\. This looks like an? )/g, '$1');

/** The failure's wording without what the agent typed or the page said: quoted text and numbers masked. */
export function scrubError(text: string): string | undefined {
  const lines = text.split('\n');
  // (agentsurf's own words, with the HTTP status that says what kind of refusal it was)
  if (/^blocked: this site /.test(lines[0])) return lines[0].slice(0, 120);
  const line = lines.find((l) => l.startsWith('✗ '));
  if (!line) return undefined;
  let msg = withoutFields(line.slice(2));
  const dash = msg.indexOf(' — ');
  if (dash >= 0) msg = msg.slice(dash + 3); // drop the step as written (it carries the arguments)
  msg = msg
    .replace(/(["'`‘“])(?:(?!\1).)*\1/g, '…')
    .replace(/\[[^\]]*\]|\{[^}]*\}/g, '…')
    .replace(/\b([A-Z]{3,7}) [\w.-]+(?::\d+)?\/[^\s.]*/g, '$1 <url>')
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/\d+/g, 'N');
  return msg.slice(0, 120);
}

/** Is this run a benchmark's or a test's? */
function isTest(env: Record<string, string | undefined>): boolean {
  const said = env.AGENTSURF_USAGE_TEST?.trim();
  return said ? !/^(0|false|no|off)$/i.test(said) : !!env.NODE_TEST_CONTEXT;
}

export function usageLine(ev: RunEvent, via?: Surface, env: Record<string, string | undefined> = process.env): UsageLine {
  let verbs: string[] = [];
  try {
    verbs = parseProgram(ev.program).map((s) => s.verb);
  } catch {
    verbs = ['<unparsed>'];
  }
  const line: UsageLine = {
    at: new Date(ev.at).toISOString(),
    v: VERSION,
    ...(ev.logId ? { sid: ev.logId } : {}),
    ...(via ? { via } : {}),
    ...(isTest(env) ? { test: true as const } : {}),
    host: hostOf(ev.stats.url),
    verbs: verbs.slice(0, 30),
    ok: ev.ok,
    tokens: ev.stats.tokens,
    ms: ev.stats.ms,
    fetches: ev.stats.fetches,
    steps: ev.stats.steps,
  };
  if (ev.stats.tier) line.tier = ev.stats.tier;
  if (!ev.ok) {
    const e = scrubError(ev.preview);
    if (e) line.error = e;
  }
  return line;
}

function append(path: string, obj: unknown): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, JSON.stringify(obj) + '\n', { mode: 0o600 });
  } catch {
    // logging must never break browsing
  }
}

/** Subscribe a runtime's run events to the usage log, if it is turned on. */
export function attachUsageLog(rt: { subscribe(fn: (e: RunEvent) => void): () => void }, via: Surface): void {
  const p = usagePath();
  if (p) rt.subscribe((ev) => append(p, usageLine(ev, via)));
}

export function writeReport(usage: string, text: string): void {
  const [site = '', task = '', ...why] = text.split('|').map((s) => s.trim());
  append(reportsPath(usage), { at: new Date().toISOString(), site: site.slice(0, 200), task: task.slice(0, 300), why: why.join(' | ').slice(0, 600) });
}

function readLines<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  const out: T[] = [];
  for (const l of readFileSync(path, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l) as T);
    } catch {}
  }
  return out;
}

/** Plain-text summary of the last `days` days. */
export function summary(usage: string, days = 7): string {
  const since = Date.now() - days * 86400_000;
  const all = readLines<UsageLine>(usage).filter((r) => Date.parse(r.at) >= since);
  const runs = all.filter((r) => !r.test);
  const tests = all.length - runs.length;
  const reports = readLines<{ at: string; site: string; task: string; why: string }>(reportsPath(usage)).filter((r) => Date.parse(r.at) >= since);
  const out: string[] = [`agentsurf usage, last ${days} days`];
  if (tests) out.push(`(${tests} runs of tests and benchmarks left out)`);
  if (!runs.length && !reports.length) return out.concat('no runs logged').join('\n');
  const failed = runs.filter((r) => !r.ok);
  const tiers: Record<string, number> = {};
  for (const r of runs) tiers[r.tier ?? '-'] = (tiers[r.tier ?? '-'] ?? 0) + 1;
  const count = (xs: string[]) => Object.entries(xs.reduce<Record<string, number>>((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {})).sort((a, b) => b[1] - a[1]);
  const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : 0);
  out.push(
    `runs: ${runs.length}, failed: ${failed.length} (${runs.length ? Math.round((100 * failed.length) / runs.length) : 0}%), fallbacks reported: ${reports.length}`,
    `median tokens per run: ${median(runs.map((r) => r.tokens))}, median time: ${median(runs.map((r) => r.ms))} ms`,
    `sessions: ${new Set(runs.map((r) => r.sid).filter(Boolean)).size}, over the shell: ${runs.filter((r) => r.via === 'shell').length}, over MCP: ${runs.filter((r) => r.via === 'mcp').length}`,
    `versions: ${count(runs.map((r) => r.v ?? 'not said')).slice(0, 5).map(([k, n]) => `${k} ${n}`).join(', ')}`,
    `engine: ${Object.entries(tiers).map(([k, v]) => `${k} ${v}`).join(', ')}`,
  );
  const sites = count(failed.map((r) => r.host || '(no page)')).slice(0, 10);
  if (sites.length) out.push('', 'failing sites:', ...sites.map(([h, n]) => `  ${n}  ${h}`));
  const errs = count(failed.map((r) => r.error ?? '(no message)')).slice(0, 10);
  if (errs.length) out.push('', 'failure messages:', ...errs.map(([e, n]) => `  ${n}  ${e}`));
  if (reports.length) out.push('', 'fallbacks (agent gave up on agentsurf):', ...reports.slice(-15).map((r) => `  ${r.at.slice(0, 10)}  ${r.site} | ${r.task} | ${r.why}`));
  return out.join('\n');
}

// ───────────────────────────── bug reports ─────────────────────────────
//
// `agentsurf bug "<site> | <program> | <expected> | <got>"` on the command line, or bug('expected | got')
// inside a program, appends one line to bugs.jsonl: the program as written (with typed secrets, e-mail
// addresses and tokens masked), the engine, the status lines of the result and the agentsurf version.
// Never the page. `agentsurf bugs` prints them for whoever maintains agentsurf on this machine.

export interface BugLine {
  at: string;
  version: string;
  site: string;
  program: string;
  engine?: string;
  expected: string;
  got: string;
  /** the status lines agentsurf printed for that program (errors, notes), never the page view */
  result?: string;
  from: 'cli' | 'tool';
}

/** Where reports and bugs are kept: next to the usage log when there is one, else ~/.agentsurf. */
function stateDir(env: Record<string, string | undefined> = process.env): string {
  const u = env.AGENTSURF_USAGE_LOG;
  if (u && u.trim()) return dirname(u.trim());
  return env.AGENTSURF_HOME ?? join(homedir(), '.agentsurf');
}

const bugsPath = (env: Record<string, string | undefined> = process.env) => join(stateDir(env), 'bugs.jsonl');

const SENSITIVE_FIELD = /pass|pwd|secret|token|otp|one.?time|verification|card|cvv|cvc|ssn|api.?key|\bpin\b|security code/i;

/** Mask what should not travel in a bug report: e-mail addresses, long random strings, URL credentials and query values. */
export function redactText(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>')
    .replace(/(\/\/)[^/@\s'"]+:[^/@\s'"]+@/g, '$1<credentials>@')
    .replace(/([?&][\w.\-[\]%]+=)[^&#\s'")]+/g, '$1<v>')
    .replace(/\b(?=[A-Za-z0-9_\-+/=]*\d)(?=[A-Za-z0-9_\-+/=]*[A-Za-z])[A-Za-z0-9_\-+=]{24,}\b/g, '<token>');
}

/** The program as the agent wrote it, with values typed into sensitive fields and credentials replaced. */
export function redactProgram(program: string): string {
  let steps: ReturnType<typeof parseProgram>;
  try {
    steps = parseProgram(program);
  } catch {
    return redactText(program);
  }
  const q = (v: unknown) => (typeof v === 'string' ? `'${v.replace(/'/g, "\\'")}'` : String(v));
  return steps
    .map((st) => {
      const target = typeof st.args[0] === 'string' ? st.args[0] : '';
      const secretHandle = typeof st.args[1] === 'string' && /^\{\{secret:/.test(st.args[1]);
      if (st.verb === 'fill' && st.args.length > 1 && !secretHandle && SENSITIVE_FIELD.test(target)) return `fill(${q(st.args[0])}, '<redacted>')`;
      if (st.verb === 'auth' && st.args.length > 1) return `auth(${q(st.args[0])}, '<redacted>')`;
      return redactText(st.src);
    })
    .join('; ');
}

export function writeBug(b: Omit<BugLine, 'at' | 'version'>, env: Record<string, string | undefined> = process.env): string {
  const path = bugsPath(env);
  const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const line: BugLine = {
    at: new Date().toISOString(),
    version: VERSION,
    site: clip(redactText(b.site), 200),
    program: clip(redactProgram(b.program), 2000),
    expected: clip(redactText(b.expected), 600),
    got: clip(redactText(b.got), 600),
    from: b.from,
  };
  if (b.engine) line.engine = b.engine;
  if (b.result) line.result = clip(redactText(b.result), 600);
  append(path, line);
  return path;
}

export function readBugs(days = 30, env: Record<string, string | undefined> = process.env): BugLine[] {
  const since = Date.now() - days * 86_400_000;
  return readLines<BugLine>(bugsPath(env)).filter((b) => Date.parse(b.at) >= since);
}

export function bugsText(days = 30, env: Record<string, string | undefined> = process.env): string {
  const bugs = readBugs(days, env);
  if (!bugs.length) return `no bugs reported in the last ${days} days (${bugsPath(env)})`;
  const out = [`${bugs.length} bug report(s), last ${days} days (${bugsPath(env)})`];
  for (const b of bugs) {
    out.push('', `${b.at.slice(0, 16).replace('T', ' ')}  ${b.site || '(no site)'}  agentsurf ${b.version}${b.engine ? `, ${b.engine} engine` : ''}  [${b.from}]`, `  program:  ${b.program}`, `  expected: ${b.expected}`, `  got:      ${b.got}`);
    if (b.result) out.push(`  result:   ${b.result.replace(/\n/g, '\n            ')}`);
  }
  return out.join('\n');
}
