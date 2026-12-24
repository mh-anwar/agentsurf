// How collect() prints its rows. The short form names the columns once and gives each page's address once:
//
//   {"columns":["name","price"],"currency":{"price":"£"},"pages":[
//   {"url":"https://shop.example/p1","rows":[
//   ["Oak desk",90],
//   ["Pine chair",null]],"errors":["row 2, price: ambiguous"]}],
//   "coverage":{"complete":false,…}}
//
// What must not get lost with the evidence: which value is missing and why (errors, rows counted from 1 within their
// page), and what money is in. One currency in a column is said once; several get a column of their own beside it.
// evidence=1 prints the long form: every row with its source quotes, page address and block hash.

import type { Step } from '../dsl.ts';
import { estimateTokens } from '../tokens.ts';
import type { CollectedRow, Selector } from './collect.ts';

export interface Collected {
  schema: Record<string, Selector>;
  rows: CollectedRow[];
  coverage: object & { sources?: { url: string; records: number }[] };
  changes?: unknown;
}

/** collect(evidence=1): the long form. A field may be called evidence too: evidence='text' */
export const wantsEvidence = (step: Step): boolean => !['', '0', 'false', 'no', 'off', 'undefined'].includes(String(step.opts.evidence)) && !isSelector(step.opts.evidence);
const isSelector = (v: unknown) => /^(?:text|link|url|money|number)$/.test(String(v));
/** evidence= given as the switch, not as a field */
export const isEvidenceOption = (key: string, value: unknown): boolean => key === 'evidence' && !isSelector(value);

const errorsOf = (row: CollectedRow, n: number) => Object.entries(row.errors ?? {}).map(([k, why]) => `row ${n}, ${k}: ${why}`);

/** What a row adds to the output, in tokens. */
export function rowCost(row: CollectedRow, full: boolean): number {
  if (full) return estimateTokens(JSON.stringify(row)) + 2;
  return estimateTokens(JSON.stringify([...Object.values(row.values), ...errorsOf(row, 100)])) + 2;
}

/** The result as JSON text. `redact` goes over every string of it. */
export function printCollected(r: Collected, full: boolean, redact: (s: string) => string): string {
  const json = (x: unknown) => JSON.stringify(x, (_k, v) => (typeof v === 'string' ? redact(v) : v));
  if (full) return json(r);
  const names = Object.keys(r.schema);
  const currency: Record<string, string> = {};
  const columns: { name: string; of: (row: CollectedRow) => string | number | null }[] = [];
  for (const name of names) {
    columns.push({ name, of: (row) => row.values[name] ?? null });
    if (r.schema[name] !== 'money') continue;
    const priced = r.rows.filter((row) => typeof row.values[name] === 'number');
    const seen = new Set(priced.map((row) => row.currencies?.[name] ?? ''));
    if (seen.size === 1 && !seen.has('')) currency[name] = [...seen][0]!;
    else if (seen.size > 1) columns.push({ name: `${name} currency`, of: (row) => row.currencies?.[name] ?? null });
  }
  const pages = new Map<string, CollectedRow[]>();
  for (const s of r.coverage.sources ?? []) pages.set(redact(s.url), []);
  for (const row of r.rows) {
    const at = redact(row.source.url);
    const have = pages.get(at);
    if (have) have.push(row);
    else pages.set(at, [row]);
  }
  // a page without items is shown empty; one whose rows did not fit, or that led elsewhere, is in the coverage
  for (const s of r.coverage.sources ?? []) if (s.records && !pages.get(redact(s.url))?.length) pages.delete(redact(s.url));
  const body = [...pages].map(([url, rows]) => {
    const errors = rows.flatMap((row, i) => errorsOf(row, i + 1));
    return `{"url":${json(url)},"rows":[${rows.length ? '\n' : ''}${rows.map((row) => json(columns.map((c) => c.of(row)))).join(',\n')}]${errors.length ? `,"errors":${json(errors)}` : ''}}`;
  });
  const { sources: _sources, ...coverage } = r.coverage;
  return [
    `{"columns":${json(columns.map((c) => c.name))}${Object.keys(currency).length ? `,"currency":${json(currency)}` : ''},"pages":[\n${body.join(',\n')}],`,
    `"coverage":${json(coverage)}${r.changes === undefined ? '' : `,"changes":${json(r.changes)}`}}`,
  ].join('\n');
}

/** Whoever runs collect() as a part of something else (the crawl over a saved map) takes the result itself, not its text. */
const takers = new WeakMap<Step, (r: Collected) => void>();
export function takeResult(step: Step, take: (r: Collected) => void): Step {
  takers.set(step, take);
  return step;
}
export function handOver(step: Step, r: Collected): boolean {
  const take = takers.get(step);
  take?.(r);
  return !!take;
}
