// CI reporters for `agentsurf test`: JUnit XML (any CI's test tab) and GitHub Actions annotations.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Summary } from './report.ts';
import type { TestResult } from './runner.ts';
import { flakyNote } from './retry.ts';

export interface ReporterSpec {
  name: 'text' | 'junit' | 'github';
  /** junit: where the XML goes */
  path?: string;
}

/** `--reporter junit=out.xml,github` (commas separate reporters). Throws on an unknown name. */
export function parseReporters(spec: string | undefined, outputDir: string | undefined, cwd = process.cwd()): ReporterSpec[] {
  if (!spec) return [];
  const out: ReporterSpec[] = [];
  for (const raw of spec.split(',').map((x) => x.trim()).filter(Boolean)) {
    const eq = raw.indexOf('=');
    const name = (eq > 0 ? raw.slice(0, eq) : raw).toLowerCase();
    const path = eq > 0 ? raw.slice(eq + 1) : undefined;
    if (name !== 'text' && name !== 'junit' && name !== 'github') throw new Error(`unknown reporter "${raw}" (text, junit, github)`);
    out.push({ name, path: name === 'junit' ? resolve(outputDir ? resolve(cwd, outputDir) : cwd, path ?? 'junit.xml') : undefined });
  }
  return out;
}

// XML 1.0 forbids most control characters, even escaped
const xml = (x: string) =>
  x
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const sec = (ms: number) => (ms / 1000).toFixed(3);

function failureText(t: TestResult, f = t.failure!): string {
  return [f.step ? `step: ${f.step}` : '', `error: ${f.message}`, f.excerpt.trim() ? `page:\n${f.excerpt.trim()}` : ''].filter(Boolean).join('\n');
}

/** One <testsuite> per test file; a failure carries the step, the message and the page excerpt. */
export function junitXml(s: Summary): string {
  const byFile = new Map<string, TestResult[]>();
  for (const t of s.tests) byFile.set(t.file, [...(byFile.get(t.file) ?? []), t]);
  const suites = [...byFile].map(([file, ts]) => {
    const cases = ts.map((t) => {
      const head = `<testcase classname="${xml(file)}" name="${xml(t.name)}" file="${xml(file)}"${t.failure?.line ? ` line="${t.failure.line}"` : ''} time="${sec(t.ms)}"`;
      if (t.skipped) return `    ${head}><skipped/></testcase>`;
      if (!t.ok) return `    ${head}>\n      <failure message="${xml(t.failure!.message.split('\n')[0].slice(0, 300))}" type="AssertionError">${xml(failureText(t))}</failure>\n    </testcase>`;
      if (t.flaky && t.firstFailure) {
        const ff = t.firstFailure;
        const msg = xml(ff.message.split('\n')[0].slice(0, 300));
        // --fail-on-flaky: a failure; otherwise the Surefire convention, a passed testcase with a <flakyFailure>
        if (s.failOnFlaky) return `${head}>\n      <failure message="${msg}" type="FlakyTest">${xml(flakyNote(t) + '\n' + failureText(t, ff))}</failure>\n    </testcase>`;
        const warn = (t.warnings ?? []).join('\n');
        return `${head}>\n      <flakyFailure message="${msg}" type="AssertionError">${xml(failureText(t, ff))}</flakyFailure>\n      <system-out>${xml([flakyNote(t), warn].filter(Boolean).join('\n'))}</system-out>\n    </testcase>`;
      }
      const warn = (t.warnings ?? []).join('\n');
      return warn ? `    ${head}>\n      <system-out>${xml(warn)}</system-out>\n    </testcase>` : `    ${head}/>`;
    });
    const fail = ts.filter((t) => (!t.ok && !t.skipped) || (s.failOnFlaky && t.ok && t.flaky)).length;
    const skip = ts.filter((t) => t.skipped).length;
    return `  <testsuite name="${xml(file)}" tests="${ts.length}" failures="${fail}" errors="0" skipped="${skip}" time="${sec(ts.reduce((a, t) => a + t.ms, 0))}">\n${cases.join('\n')}\n  </testsuite>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="agentsurf" tests="${s.tests.length}" failures="${s.failed + (s.failOnFlaky ? (s.flaky ?? 0) : 0)}" errors="0" skipped="${s.skipped}" time="${sec(s.ms)}">\n${suites.join('\n')}\n</testsuites>\n`;
}

export function writeJunit(s: Summary, path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, junitXml(s));
}

// workflow-command escaping: data and property values differ (GitHub's toolkit does the same)
const data = (x: string) => x.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const prop = (x: string) => data(x).replace(/:/g, '%3A').replace(/,/g, '%2C');

/** `::error file=…,line=…,title=…::message` per failed test (and `::warning` for a test's warnings). */
export function githubAnnotations(s: Summary): string[] {
  const out: string[] = [];
  for (const t of s.tests) {
    if (t.skipped) continue;
    if (!t.ok) {
      const f = t.failure!;
      const line = f.line || t.line || 1;
      const msg = [f.step ? `step: ${f.step}` : '', f.message].filter(Boolean).join('\n');
      out.push(`::error file=${prop(t.file)},line=${line},title=${prop(t.name)}::${data(msg)}`);
    }
    if (t.ok && t.flaky) {
      const f = t.firstFailure;
      const msg = [flakyNote(t), f?.step ? `step: ${f.step}` : ''].filter(Boolean).join('\n');
      out.push(`::${s.failOnFlaky ? 'error' : 'warning'} file=${prop(t.file)},line=${f?.line || t.line || 1},title=${prop(t.name + ' (flaky)')}::${data(msg)}`);
    }
    for (const w of t.warnings ?? []) out.push(`::warning file=${prop(t.file)},line=${t.line || 1},title=${prop(t.name)}::${data(w)}`);
  }
  return out;
}
