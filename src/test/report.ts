// The report is the product: a passing run is one line, a failing test is four short facts.

import { createHash } from 'node:crypto';
import { BUILD } from '../version.ts';
import type { TestResult } from './runner.ts';
import { flakyNote } from './retry.ts';

export interface Summary {
  ok: boolean;
  /** Set if an explicitly requested HTML report could not be written. */
  reportError?: string;
  /** the agentsurf build that ran the tests (0.1.0+commit) */
  agentsurf?: string;
  /** tests by the engine their last page was on */
  engines?: Record<string, number>;
  /** CPU and memory of the whole process tree (runner, browser, renderers), sampled; Linux only */
  resources?: { cpuMs: number; peakRssMb: number; processes: number; samples: number };
  /** Actual executions when repeating tests, including retries and excluding skips. */
  executions?: number;
  passed: number;
  failed: number;
  skipped: number;
  /** failed and then passed (--retries, --repeat); not in `passed`. With --fail-on-flaky they make the run fail */
  flaky?: number;
  /** --fail-on-flaky was given: reporters list flaky tests as failures */
  failOnFlaky?: boolean;
  ms: number;
  tests: TestResult[];
}

export function summarize(tests: TestResult[], ms: number, o: { failOnFlaky?: boolean } = {}): Summary {
  const failed = tests.filter((t) => !t.ok).length;
  const skipped = tests.filter((t) => t.skipped).length;
  const flaky = tests.filter((t) => t.ok && t.flaky).length;
  const engines: Record<string, number> = {};
  for (const t of tests) if (t.engine && !t.skipped) engines[t.engine] = (engines[t.engine] ?? 0) + 1;
  return { ok: failed === 0 && !(o.failOnFlaky && flaky), agentsurf: BUILD, engines, passed: tests.length - failed - skipped - flaky, failed, skipped, ...(flaky ? { flaky } : {}), ...(o.failOnFlaky ? { failOnFlaky: true } : {}), ms, tests };
}

const executionCount = (n: number) => n + (n === 1 ? ' execution' : ' executions');
const secs = (ms: number) => (ms < 950 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`);

/** keep an excerpt short whatever the budget produced */
function clip(text: string, maxLines = 8, maxChars = 160): string {
  const lines = text.split('\n').filter((l) => l.trim());
  const shown = lines.slice(0, maxLines).map((l) => (l.length > maxChars ? l.slice(0, maxChars - 1) + '…' : l));
  if (lines.length > maxLines) shown.push(`… ${lines.length - maxLines} more lines`);
  return shown.map((l) => '    ' + l).join('\n');
}

const how = (t: TestResult) => (t.engine ? ` [${(t.engines ?? [t.engine]).join('→')}${t.emulation ? '; ' + t.emulation : ''}]` : '');

/** One test, one line: what --verbose prints, as the test ends. */
export function testLine(t: TestResult): string {
  if (!t.ok) return `✗ ${t.name}  ${t.file}${t.failure?.line ? ':' + t.failure.line : ''} (${secs(t.ms)})${how(t)}`;
  if (t.flaky) return `~ ${t.name}  ${t.file} (${secs(t.ms)})${how(t)} ${flakyNote(t).replace(/:.*$/s, '')}`;
  return `${t.skipped ? '-' : '✓'} ${t.name}  ${t.file} (${secs(t.ms)})${how(t)}${t.wrote?.length ? ` [snapshot written: ${t.wrote.join(', ')}]` : ''}`;
}

export function formatReport(s: Summary, o: { verbose?: boolean; streamed?: boolean } = {}): string {
  const out: string[] = [];
  if (o.verbose && !o.streamed) for (const t of s.tests) if (t.ok) out.push(testLine(t));
  // said once however many tests met it
  for (const w of new Set(s.tests.flatMap((t) => t.warnings ?? []))) out.push(`! ${w}`);
  for (const t of s.tests) {
    // a flaky test: one line, what failed the first time
    if (t.ok && t.flaky) out.push(`~ ${t.name}  ${t.file}${t.firstFailure?.line ? ':' + t.firstFailure.line : ''} ${flakyNote(t)}`);
    if (t.ok) continue;
    const f = t.failure!;
    out.push(`✗ ${t.name}  ${t.file}${f.line ? ':' + f.line : ''}${how(t)}`);
    if (f.step) out.push(`  step:  ${f.step}`);
    // a check that lists several things (overflow, audit, console) keeps one per line under the message
    out.push(`  error: ${f.message.split('\n').join('\n         ')}`);
    // what went wrong in the page since the action before (failed requests, console errors)
    for (const e of f.evidence ?? []) out.push(`  ${e}`);
    if (f.excerpt.trim()) out.push('  page:', clip(f.excerpt));
    // add it to the command that ran; pointless when the run held just this one test
    if (s.tests.length > 1 && t.name.length <= 80) out.push(`  rerun: --grep-test "${t.name.replace(/(["\\$`])/g, '\\$1')}"`);
  }
  if (o.verbose && s.agentsurf) out.push(`agentsurf ${s.agentsurf}`);
  if (o.verbose && s.resources) out.push(`resources: ${(s.resources.cpuMs / 1000).toFixed(1)} s CPU, ${s.resources.peakRssMb} MiB peak memory, up to ${s.resources.processes} processes (whole process tree, sampled)`);
  const wrote = s.tests.flatMap((t) => t.wrote ?? []);
  const parts = [`${s.passed} passed`];
  if (s.failed) parts.unshift(`${s.failed} failed`);
  if (s.flaky) parts.push(`${s.flaky} flaky${!s.ok && !s.failed ? ' (--fail-on-flaky)' : ''}`);
  if (s.skipped) parts.push(`${s.skipped} skipped`);
  if (s.executions !== undefined) parts.push(executionCount(s.executions));
  // which engine checked each test: a pass without a real browser is a weaker check than one in Chrome
  const tally = new Map<string, number>();
  for (const t of s.tests) if (t.engine && !t.skipped) tally.set(t.engine, (tally.get(t.engine) ?? 0) + 1);
  const engines = [...tally].sort((a, b) => b[1] - a[1]).map(([e, n]) => `${e} ${n}`).join(', ');
  out.push(`${s.ok ? '✓' : '✗'} ${parts.join(', ')} (${secs(s.ms)}${engines ? '; ' + engines : ''})${wrote.length ? `; ${wrote.length} snapshot${wrote.length > 1 ? 's' : ''} written` : ''}`);
  return out.join('\n');
}

// Reports contain excerpts and code as well as whole URLs. Keep the route and parameter
// names for diagnosis, but never depend on a list of sensitive key names. Do this before
// HTML escaping so separators in the original text are still unambiguous.
function maskQueryAndFragment(word: string): string {
  const start = word.search(/[?#]|&[\w.%+\[\]~-]+=/);
  if (start < 0 || start === word.length - 1) return word;
  const fragment = word.indexOf('#', start);
  const query = word.slice(start, fragment < 0 ? undefined : fragment);
  const masked = query.replace(/([?&])([^&]*)/g, (_, separator, field: string) => {
    const key = field.match(/^(?:amp;)?[\w.%+\[\]~-]+=/)?.[0] ?? '';
    return separator + key + '***';
  });
  return word.slice(0, start) + masked + (fragment < 0 ? '' : '#***');
}

function reportParts(tail: RegExp): RegExp {
  return new RegExp([
    // Quoted arguments can have spaces and escaped quotes. An apostrophe inside
    // a name like O'Brien is not the end of a single-quoted URL in prose.
    /(?<!\\)(["'\x60])((?:\w+:\/\/|\.{0,2}\/|[^\s<>"'\x60?#]*[?#](?=\S))(?:\\.|[^\\\r\n])*?)\1(?=$|[\s),;\]}>]|[.:!?](?=\s|$))/.source,
    // checkExpect prints the expected value unquoted through the end of the line.
    /the address is (\S+), expected ([^\r\n]*)/.source,
    // Keep ordinary references like "Order #42" separate from the next URL.
    /(?<=\s)(#\d+[.,:]?)(?=\s|$)/.source,
    /[^\s<>"'\x60?#]*(?:[?#](?=\S)|&[\w.%+\[\]~-]+=)/.source + tail.source,
    /[^\s<>"'\x60]+/.source,
  ].join('|'), 'g');
}

// In prose keep surrounding diagnostics like "→ 503", but include apostrophes
// in the URL. In names and captions a bare value could extend to the end of the line.
const proseParts = reportParts(/[^\s<>"\x60]*/);
const labelParts = reportParts(/[^\r\n]*/);

function reportText(text: string, parts: RegExp): string {
  // A local file is served from a short-lived, random path. Show the useful
  // relative path without baking that process's private URL into shared HTML.
  text = text.replace(/http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{24}\//gi, 'file:./');
  // Mask credentials before splitting on whitespace or quotes. Both can occur
  // in raw userinfo, including in URLs embedded in code or punctuation.
  if (text.includes('@')) text = text.replace(/(\\?\/\\?\/)(?:[^/\\?#\r\n]|\\["'\x60])*@/g, '$1***@');
  if (!/[?#&]/.test(text)) return text;
  return text.replace(parts, (match, quote = '', address, actual, expected, reference, index: number) => {
    if (actual !== undefined) return `the address is ${maskQueryAndFragment(actual)}, expected ${maskQueryAndFragment(expected)}`;
    if (reference) return reference;
    const word = address ?? match;
    if (/^#{1,6}$/.test(word)) return match;
    if (/^#[\w-]+$/.test(word) && /(?:\bcss\s*=|\bquerySelector(?:All)?\()\s*$/i.test(text.slice(Math.max(0, index - 40), index))) return match;
    return quote + maskQueryAndFragment(word) + quote;
  });
}
const esc = (x: string, parts = proseParts) => reportText(x, parts).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const labels = { all: 'All tests', failed: 'Failed', flaky: 'Flaky', passed: 'Passed', skipped: 'Skipped' };
const order = Object.keys(labels) as (keyof typeof labels)[];
const status = (t: TestResult): keyof typeof labels => t.skipped ? 'skipped' : !t.ok ? 'failed' : t.flaky ? 'flaky' : 'passed';
const count = (n: number, noun: string) => n + ' ' + noun + (n === 1 ? '' : 's');
const duration = (ms: number) => ms < 60_000 ? secs(ms) : `${Math.floor(ms / 60_000)}m ${Math.floor(ms / 1000) % 60}s`;

// saveShot writes siblings of index.html. HTML escaping alone would still allow a URL as an href.
function attachment(file: string, label: string, embedded?: Map<string, string>): string {
  if (!/^[a-z0-9_-]+\.(?:png|jpe?g|webp|pdf)$/i.test(file)) return '';
  const caption = esc(label || 'Screenshot', labelParts);
  const data = embedded?.get(file);
  if (data && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(data)) {
    return `<figure><a href="#preview" data-download="${file}" aria-label="Open ${caption}"><img loading="lazy" src="${data}" alt="${caption}"></a><figcaption>${caption}</figcaption></figure>`;
  }
  const content = /\.pdf$/i.test(file) ? 'Open PDF' : `<img loading="lazy" src="${file}" alt="${caption}">`;
  return `<figure><a href="${file}" aria-label="Open ${caption}">${content}</a><figcaption>${caption}</figcaption></figure>`;
}

function resultRow(t: TestResult, index: number, open: boolean, embedded?: Map<string, string>): string {
  const state = status(t);
  const flaky = state === 'flaky';
  const f = flaky ? t.firstFailure : t.failure;
  const engine = (t.engines ?? (t.engine ? [t.engine] : [])).join(' → ');
  const shots = (t.shots ?? []).map(x => attachment(x.file, x.label, embedded)).join('') +
    (t.shot ? attachment(t.shot, 'Final screen', embedded) : '');
  const facts = [];
  if (flaky) facts.push(flakyNote(t).replace(/:.*$/s, ''));
  if (!t.skipped && !flaky && t.runs && t.runs > 1) facts.push(count(t.runs, 'run'));
  if (!t.skipped && (!flaky || t.runs) && t.attempts && t.attempts > 1) facts.push(count(t.attempts, 'attempt'));
  if (t.emulation) facts.push(t.emulation);
  const block = (heading: string, text?: string) => text?.trim() ? `<h3>${heading}</h3><pre>${esc(text)}</pre>` : '';
  const diagnosis = [
    facts.length ? `<p>${esc(facts.join(' · '))}</p>` : '',
    f ? `<div class="error"><h3>${flaky ? 'First failure' : 'Failure'}</h3><pre>${esc(f.message)}</pre></div>` : '',
    block('Failing step', f?.step),
    block('Evidence', f?.evidence?.join('\n')),
    block('Page excerpt', f?.excerpt),
    block('Warnings', t.warnings?.join('\n')),
    block('Snapshots written', t.wrote?.join('\n')),
    t.skipped ? '<p>This test was skipped.</p>' : shots ? '' : '<p>No screenshot recorded.</p>',
  ].join('');
  return `<details class="test ${state}" data-status="${state}" data-index="${index}" data-ms="${t.ms}"${open ? ' open' : ''}>
<summary>
  <span class="badge">${labels[state]}</span>
  <h2>${esc(t.name, labelParts)}</h2> <span class="path">${esc(t.file)}:${f?.line || t.line}</span>
  <span class="engine">${esc(engine)}</span>
  <span class="steps">${t.skipped ? '' : count(t.steps, 'step')}</span>
  <span class="time">${duration(t.ms)}</span>
</summary>
<div class="body">
  ${diagnosis ? `<div class="diagnosis">${diagnosis}</div>` : ''}
  ${shots ? `<div class="screens"><h3>${flaky ? 'Passing run · ' : ''}Screenshots</h3><div class="gallery">${shots}</div></div>` : ''}
</div></details>`;
}

/** --report stays readable as a local file with scripting disabled. Only static code goes in the script. */
export function htmlReport(s: Summary, embedded?: Map<string, string>): string {
  const tests = s.tests.map((t, index) => ({ t, index, state: status(t) }));
  tests.sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
  const rows = tests.map(({ t, index, state }, i) => resultRow(t, index, i === 0 && (state === 'failed' || state === 'flaky'), embedded));
  const counts = { all: tests.length, failed: s.failed, flaky: s.flaky ?? 0, passed: s.passed, skipped: s.skipped };
  const filters = order.map(k =>
    `<button class="${k}" data-filter="${k}" aria-pressed="${k === 'all'}"><span>${labels[k]}</span> <strong>${counts[k]}</strong></button>`);
  const engines = Object.entries(s.engines ?? {}).map(([name, n]) => esc(name) + ' ' + n);
  const r = s.resources;
  const run = [duration(s.ms), s.executions === undefined ? '' : executionCount(s.executions), ...engines].filter(Boolean);
  const hash = createHash('sha256').update(reportScript).digest('base64');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; img-src 'self' file: data:; style-src 'unsafe-inline'; script-src 'sha256-${hash}'">
<title>agentsurf test report</title><style>${reportStyle}</style></head>
<body><header><div class="wrap">
  <svg aria-hidden="true" width="34" height="34" viewBox="0 0 34 34"><rect width="34" height="34" rx="9" fill="#234b9a"/>
  <path d="M6 17c6 0 7-8 14-8 4 0 7 2 8 6-5-3-8 0-10 3-3 5-7 6-12 4M7 26c10 4 12-7 21-5" stroke="white" stroke-width="2.3" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
  <b>agentsurf</b> <span class="divider">/</span> Test report
  <span class="version">${esc(s.agentsurf ?? '')}</span>
</div></header>
<main class="wrap">
  <h1>${s.ok ? '✓' : '✗'} ${s.failed ? s.failed + ' failed, ' : ''}${s.passed} passed${s.flaky ? ', ' + s.flaky + ' flaky' : ''}${s.skipped ? ', ' + s.skipped + ' skipped' : ''} (${duration(s.ms)})</h1>
  <div class="run">
    <strong class="${s.ok ? 'passed' : 'failed'}">${s.ok ? 'Run passed' : 'Run failed'}</strong>
    <span>${run.join(' &nbsp;·&nbsp; ')}</span>
    ${r ? `<details class="resources"><summary>Resources</summary><p>Sampled process tree · ${secs(r.cpuMs)} CPU · ${r.peakRssMb} MiB peak memory · up to ${r.processes} processes · ${count(r.samples, 'sample')}</p></details>` : ''}
  </div>
  ${s.failOnFlaky && s.flaky ? '<p>Flaky tests fail this run because <code>--fail-on-flaky</code> is enabled.</p>' : ''}
  <div id="controls" hidden>
    <div id="filters" role="group" aria-label="Filter by result">${filters.join('')}</div>
    <div class="tools">
      <div class="search"><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
      <input type="search" aria-label="Search tests" aria-keyshortcuts="/" placeholder="Search tests, files, errors…" autocomplete="off"><kbd aria-hidden="true">/</kbd></div>
      <select aria-label="Sort tests"><option value="rank">Failures first</option><option value="index">File order</option><option value="ms">Slowest first</option></select>
      <span id="matches" role="status"></span><button id="reset" hidden>Clear filters</button>
    </div>
  </div>
  <div id="results">${rows.join('\n')}</div>
  <p id="empty"${tests.length ? ' hidden' : ''}>${tests.length ? 'No matching tests. Try another search or clear the filters.' : 'No tests to display.'}</p>
</main>
<dialog aria-labelledby="caption"><div><strong id="caption"></strong><a>Open original</a><button autofocus>Close</button></div><img alt=""></dialog>
<script>${reportScript}</script></body></html>
`;
}

const reportScript = String.raw`
const results = document.querySelector('#results');
const input = document.querySelector('input');
const sort = document.querySelector('select');
const reset = document.querySelector('#reset');
const buttons = [...document.querySelectorAll('[data-filter]')];
// Cache the initial order and index the text of closed disclosures only when searched.
const rows = [...results.children].map((row, rank) => ({ row, rank, ...row.dataset }));
let statusFilter = 'all';

function filter() {
  const terms = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  let count = 0, first;
  for (const test of rows) {
    const row = test.row;
    let match = statusFilter === 'all' || test.status === statusFilter;
    if (match && terms.length) {
      test.text ??= row.textContent.toLowerCase();
      match = terms.every(term => test.text.includes(term));
    }
    if (match) {
      first ??= row;
      count++;
    }
    row.toggleAttribute('hidden', !match);
  }
  if (first && ((count === 1 && terms.length) || statusFilter === 'failed' || statusFilter === 'flaky')) first.open = true;
  for (const button of buttons) button.setAttribute('aria-pressed', button.dataset.filter === statusFilter);
  reset.hidden = statusFilter === 'all' && !terms.length;
  document.querySelector('#matches').textContent = count + ' of ' + rows.length + (rows.length === 1 ? ' test' : ' tests');
  document.querySelector('#empty').hidden = count !== 0;
  if (window.scrollY) window.scrollTo(0, 0);
}

for (const button of buttons) button.onclick = () => {
  statusFilter = button.dataset.filter;
  filter();
};
input.oninput = filter;
reset.onclick = () => {
  input.value = '';
  statusFilter = 'all';
  filter();
  input.focus();
};
sort.onchange = () => {
  const rank = test => sort.value === 'ms' ? -test.ms : test[sort.value];
  rows.sort((a, b) => rank(a) - rank(b) || a.index - b.index);
  for (const { row } of rows) results.append(row);
  filter();
};
if (rows.length) {
  document.querySelector('#controls').hidden = false;
  document.querySelector('h1').classList.add('sr-only');
  filter();
}

const viewer = document.querySelector('dialog');
document.addEventListener('keydown', event => {
  if (event.altKey || event.ctrlKey || event.metaKey || viewer.open || !rows.length) return;
  if (event.key === 'Escape' && event.target === input) {
    input.value = '';
    filter();
  }
  if (event.key === '/' && event.target !== input) {
    event.preventDefault();
    input.focus();
    input.select();
  }
});
for (const link of results.querySelectorAll('a[data-download]')) {
  link.download = link.dataset.download;
  link.href = link.querySelector('img').src;
}
if (viewer.showModal) {
  results.onclick = event => {
    const link = event.target.closest('a');
    const img = link?.querySelector('img');
    if (!img || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const original = viewer.querySelector('a');
    viewer.querySelector('img').src = img.src;
    original.href = img.src;
    original.textContent = link.download ? 'Save original' : 'Open original';
    if (link.download) original.download = link.download;
    else original.removeAttribute('download');
    viewer.querySelector('img').alt = img.alt;
    document.querySelector('#caption').textContent = img.alt;
    viewer.showModal();
  };
  viewer.querySelector('button').onclick = () => viewer.close();
}
`;

const reportStyle = `
:root {
  color-scheme:light dark;
  --paper:#fff; --bg:#f5f7fb; --ink:#182339; --muted:#54647c; --line:#dce2ed;
  --blue:#224eaa; --selected:#edf3ff; --red:#b1283a; --rose:#fff0f1;
  --gold:#915000; --sand:#fff4d9; --green:#117351; --mint:#e4f7f0;
}
@media(prefers-color-scheme:dark) {
  :root {
    --paper:#181f30; --bg:#101624; --ink:#eef2fc; --muted:#aebcd4; --line:#354056;
    --blue:#a4c3ff; --selected:#21365b; --red:#ff9ca6; --rose:#40232f;
    --gold:#ffd182; --sand:#412f19; --green:#79e6b9; --mint:#17382f;
  }
}
*{ box-sizing:border-box; min-width:0 }
[hidden]{ display:none!important }
body{ margin:0; background:var(--bg); color:var(--ink); font:14px/1.5 system-ui,sans-serif; font-variant-numeric:tabular-nums; overflow-wrap:anywhere }
.wrap{ width:min(1152px,94%); margin:auto }
header{ border-bottom:1px solid var(--line); background:var(--paper) }
header .wrap{ display:flex; align-items:center; gap:12px; height:66px; font-size:17px; font-weight:600 }
header b{ font-size:20px; letter-spacing:-.7px }
.divider{ color:var(--line); font-size:24px; font-weight:400 }
.version,.path,pre{ font:13px/1.55 ui-monospace,Consolas,monospace }
.version{ margin-left:auto; color:var(--muted) }
h1{ font-size:18px; padding-top:14px }
.sr-only{ margin:0; padding:0; position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%) }
main{ padding-bottom:40px }
p,h2,h3,figure,pre{ margin:0 }
button,input,select{ font:inherit; color:inherit }
button,select,summary{ cursor:pointer }
button,input{ padding:0; background:none; border:0 }
:focus-visible,.search:focus-within{ outline:3px solid var(--blue); outline-offset:2px }
input:focus{ outline:none }
.failed{ --tone:var(--red); --tint:var(--rose) }
.flaky{ --tone:var(--gold); --tint:var(--sand) }
.passed{ --tone:var(--green); --tint:var(--mint) }
.skipped{ --tone:var(--muted); --tint:var(--bg) }
.all{ --tone:var(--blue); --tint:var(--selected) }
.run{ display:flex; flex-wrap:wrap; align-items:center; gap:8px 22px; margin:24px 0 4px; color:var(--muted) }
.run strong{ color:var(--ink); font-size:24px; letter-spacing:-.6px }
.run strong:before,.badge:before,#filters button:not(.all) span:before{ display:inline-block; content:""; width:8px; height:8px; border-radius:100%; margin-right:7px; background:var(--tone) }
.run strong:before{ width:12px; height:12px; margin:0 12px 2px 5px; box-shadow:0 0 0 5px var(--tint) }
.resources{ margin-left:auto }
.resources[open]{ flex-basis:100% }
.resources summary,a,#reset{ color:var(--blue) }
#controls{ position:sticky; top:0; z-index:1; background:var(--bg); padding:14px 0 }
#filters,.tools,.search,.gallery,dialog div{ display:flex; align-items:center; gap:12px }
#filters button,.search,select,.test,dialog{ background:var(--paper); border:1px solid var(--line); border-radius:10px }
#filters{ align-items:stretch }
#filters button{ flex:1; display:flex; align-items:center; justify-content:space-between; gap:4px; padding:12px 18px; font-weight:600 }
#filters strong{ font-size:23px; color:var(--tone) }
#filters button[aria-pressed=true]{ border-color:var(--tone); box-shadow:inset 0 0 0 1px var(--tone); background:var(--tint); color:var(--tone) }
#filters button:hover{ border-color:var(--tone) }
.tools{ margin-top:16px; color:var(--muted); font-size:13px }
.search,select{ height:42px; padding:0 12px; color:var(--ink); border-radius:8px }
.search{ flex:1; max-width:460px }
.search svg{ width:18px; fill:none; stroke:var(--muted); stroke-width:2 }
input{ flex:1; align-self:stretch; font-size:14px }
input::placeholder{ color:var(--muted); opacity:1 }
kbd{ padding:0 6px; border:1px solid var(--line); border-radius:4px; color:var(--muted) }
#matches{ margin-left:auto }
#reset{ min-height:34px }
#reset:hover{ text-decoration:underline }
.test{ margin-bottom:8px }
#results :focus{ scroll-margin-top:170px }
.test>summary{ display:grid; grid-template-columns:16px 92px 1fr 14% 80px 70px; grid-template-areas:"arrow badge title engine steps time" "arrow badge path engine steps time"; align-items:center; gap:2px 16px; padding:14px 20px; border-radius:inherit; color:var(--muted); font-size:13px }
.test>summary::-webkit-details-marker{ display:none }
.test>summary:before{ content:""; grid-area:arrow; width:7px; height:7px; border:solid currentColor; border-width:2px 2px 0 0; transform:rotate(45deg) }
.test[open]>summary:before{ transform:rotate(135deg) }
.test>summary:hover{ background:var(--selected) }
.badge{ grid-area:badge; justify-self:start; padding:4px 10px; border-radius:6px; color:var(--tone); background:var(--tint); font-weight:650 }
h2{ grid-area:title; font-size:15px; color:var(--ink) }
.path{ grid-area:path; font-size:12px }
.engine{ grid-area:engine }
.steps{ grid-area:steps }
.time{ grid-area:time; justify-self:end; color:var(--ink); font-weight:600 }
.body{ display:flex; flex-wrap:wrap; gap:20px; border-top:1px solid var(--line); padding:20px }
.diagnosis{ flex:1.5 1 360px }
.flaky .diagnosis p:first-child:first-letter{ text-transform:uppercase }
.diagnosis p{ color:var(--muted); font-size:13px }
.diagnosis>*+*:not(pre){ margin-top:10px }
h3{ color:var(--muted); font-size:12px; font-weight:650; text-transform:uppercase; letter-spacing:.8px }
pre{ white-space:pre-wrap; margin-top:5px; padding:8px 12px; background:var(--bg); border-radius:6px }
.error{ background:var(--tint); padding:12px; border-radius:6px; border-left:3px solid var(--tone) }
.error h3{ color:var(--tone) }
.error pre{ background:none; padding:0 }
.screens{ flex:1 1 300px }
.gallery{ flex-wrap:wrap; align-items:start; margin-top:6px }
figure{ flex:1 1 160px; text-align:center; color:var(--muted); font-size:13px }
figure a{ position:relative; display:block; border-radius:7px; border:1px solid var(--line); overflow:hidden }
figure a:hover{ border-color:var(--blue) }
figure a:has(img):after{ content:"⤢"; position:absolute; right:6px; bottom:6px; background:#101624cf; color:white; border-radius:5px; width:24px; line-height:24px; font-size:17px }
figure img{ display:block; width:100%; height:auto; max-height:250px; object-fit:cover; object-position:top; cursor:zoom-in }
figcaption{ margin-top:5px }
dialog{ color:var(--ink); max-width:96vw; max-height:95vh; padding:14px }
dialog::backdrop{ background:#050b1cca }
dialog div{ margin-bottom:12px; flex-wrap:wrap; position:sticky; top:0; background:var(--paper) }
dialog a{ margin-left:auto }
dialog button{ background:var(--selected); color:var(--blue); padding:6px 14px; border-radius:6px }
dialog img{ display:block; max-width:100%; margin:auto }
#empty{ text-align:center; padding:32px; color:var(--muted) }
@media(max-width:850px) {
  #filters{ gap:6px }
  #filters button{ flex-direction:column-reverse; padding:6px; font-size:12px; gap:0 }
  #filters button span:before,kbd{ display:none!important }
  .test>summary{ grid-template-columns:14px 1fr auto auto; grid-template-areas:"arrow title title time" ". path path path" ". badge engine steps"; gap:5px 10px; padding:12px }
  .badge{ padding:2px 6px }
  .tools{ flex-wrap:wrap; gap:8px }
  .search{ max-width:none }
  .body{ padding:14px }
  #results :focus{ scroll-margin-top:196px }
}
@media(max-width:600px) {
  header .wrap{ height:54px; font-size:14px; gap:8px }
  header b{ font-size:16px }
  .version{ font-size:11px }
  .run{ margin-top:15px; font-size:12px }
  .run strong{ font-size:20px }
  .run span{ order:1; width:100% }
  #controls{ padding:10px 0 }
  #filters{ gap:4px }
  #filters button{ padding:6px 1px; font-size:11px }
  #filters strong{ font-size:clamp(14px,4.6vw,19px) }
  .tools{ margin-top:10px }
  .search{ flex-basis:100% }
  input{ font-size:16px }
  select{ height:34px; padding:0 4px }
  .tools,.test>summary{ font-size:12px }
  #results :focus{ scroll-margin-top:205px }
}
@media(max-height:570px),(max-width:360px){ #controls{ position:static } }
`;
