// Build the frozen WebVoyager samples.
//
//   node bench/public/sample.ts [--k 10] [--seed 1] [--force]            sample-v1.json
//   node bench/public/sample.ts --v2 [--k 10] [--seed 2] [--sealed 60]   sample-v2.json: none of v1's tasks
//
// The runner only ever reads those files; this script refuses to overwrite one without --force so a
// sample is never regenerated silently. It prints ids and counts, never task text: sealed tasks are not to be read.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Rng } from '../sites/rng.ts';
import { SAMPLE_V3_ALL_PATH, SAMPLE_V3_PATH, WEBBENCH_PATH, webBenchTasks, type SampleV3 } from './webbench.ts';

export const HERE = import.meta.dirname;
export const SAMPLE_PATH = join(HERE, 'sample-v1.json');
export const SAMPLE_V2_PATH = join(HERE, 'sample-v2.json');
const CUTOFF = '2026-12'; // tasks naming a date/year before this are stale

export interface PublicTask {
  id: string;
  site: string;
  split: 'dev' | 'sealed';
  ques: string;
  web: string;
  ref: string;
  /** "golden": the answer must match. "possible": an example; live data may differ. */
  refType: 'golden' | 'possible' | 'none';
}
export interface Sample {
  version: 1 | 2;
  source: string;
  k: number;
  seed: number;
  cutoff: string;
  createdFor: string;
  /** `used`: already in an earlier sample (v2 only) */
  counts: Record<string, { total: number; stale: number; used?: number; picked: number; dev: number; sealed: number }>;
  dropped: { id: string; reason: string }[];
  tasks: PublicTask[];
}

const MONTHS = 'January|February|March|April|June|July|August|September|October|November|December';
const MON_ABBR = 'Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec';

/** Why a task text is (conservatively) stale, or undefined. Months and years are matched case-sensitively. */
export function staleReason(ques: string): string | undefined {
  let m = ques.match(/\b(19|20)\d\d\b/);
  if (m) return `names year ${m[0]} (before ${CUTOFF})`;
  m = ques.match(new RegExp(`\\b(${MONTHS})\\b`)) ?? ques.match(/\bMay\s+\d/) ?? ques.match(/\b\d{1,2}(st|nd|rd|th)?\s+May\b/);
  if (m) return `names a month/date "${m[0]}"`;
  m = ques.match(new RegExp(`\\b(${MON_ABBR})\\.?\\s+\\d`));
  if (m) return `names a date "${m[0]}"`;
  m = ques.match(/\b\d{1,2}\/\d{1,2}\b/);
  if (m) return `numeric date "${m[0]}"`;
  m = ques.match(/Valentine|Christmas|New Year|year before last|last year|next year|weekend of/i);
  if (m) return `time-bound phrase "${m[0]}"`;
  return undefined;
}

type DataRow = { web_name: string; id: string; ques: string; web: string };
type Refs = Record<string, { answers: { id: number; type: string; ans: string }[] }>;

function data(): { rows: DataRow[]; refs: Refs } {
  return {
    rows: readFileSync(join(HERE, 'data/WebVoyager_data.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as DataRow),
    refs: JSON.parse(readFileSync(join(HERE, 'data/reference_answer.json'), 'utf8')) as Refs,
  };
}

const SOURCE = 'MinorJerry/WebVoyager data/ @ 5a7896738c10bfb8b9edccce6bb0e0411f8ae569 (Apache-2.0)';

function toTask(r: DataRow, split: 'dev' | 'sealed', refs: Refs): PublicTask {
  const idx = Number(r.id.split('--').pop());
  const ref = refs[r.web_name]?.answers.find((a) => a.id === idx);
  if (!ref) throw new Error(`no reference answer for ${r.id}`);
  return { id: r.id, site: r.web_name, split, ques: r.ques, web: r.web, ref: ref.ans, refType: ref.type === 'golden' ? 'golden' : 'possible' };
}

export function build(k: number, seed: number): Sample {
  const { rows, refs } = data();
  const sites = [...new Set(rows.map((r) => r.web_name))].sort();
  const dropped: Sample['dropped'] = [];
  const tasks: PublicTask[] = [];
  const counts: Sample['counts'] = {};
  for (const site of sites) {
    const mine = rows.filter((r) => r.web_name === site);
    const keep: typeof mine = [];
    for (const r of mine) {
      const why = staleReason(r.ques);
      if (why) dropped.push({ id: r.id, reason: why });
      else keep.push(r);
    }
    const picks = new Rng(`wv-sample:${seed}:${site}`).shuffle(keep.sort((a, b) => a.id.localeCompare(b.id))).slice(0, k);
    const nSealed = picks.length < 2 ? 0 : Math.max(1, Math.round(picks.length * 0.3));
    picks.forEach((r, i) => tasks.push(toTask(r, i < picks.length - nSealed ? 'dev' : 'sealed', refs)));
    counts[site] = { total: mine.length, stale: mine.length - keep.length, picked: picks.length, dev: picks.length - nSealed, sealed: nSealed };
  }
  return { version: 1, source: SOURCE, k, seed, cutoff: CUTOFF, createdFor: new Date().toISOString().slice(0, 10), counts, dropped, tasks };
}

const sameText = (q: string) => q.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * A second sample that shares no task with `earlier`, by id or by question text. Up to `k` per site under
 * the same stale rules; `sealed` of them are dealt out one site at a time, every site keeping a dev task.
 */
export function buildV2(k: number, seed: number, sealed: number, earlier: Sample): Sample {
  const { rows, refs } = data();
  const usedIds = new Set(earlier.tasks.map((t) => t.id));
  const usedText = new Set(earlier.tasks.map((t) => sameText(t.ques)));
  const sites = [...new Set(rows.map((r) => r.web_name))].sort();
  const dropped: Sample['dropped'] = [];
  const counts: Sample['counts'] = {};
  const picks = new Map<string, DataRow[]>();
  for (const site of sites) {
    const mine = rows.filter((r) => r.web_name === site);
    const keep: DataRow[] = [];
    let stale = 0, used = 0;
    for (const r of [...mine].sort((a, b) => a.id.localeCompare(b.id))) {
      const why = staleReason(r.ques);
      if (why) {
        stale++;
        dropped.push({ id: r.id, reason: why });
      } else if (usedIds.has(r.id)) used++;
      else if (usedText.has(sameText(r.ques))) {
        used++;
        dropped.push({ id: r.id, reason: 'same question as a task already drawn' });
      } else {
        usedText.add(sameText(r.ques));
        keep.push(r);
      }
    }
    picks.set(site, new Rng(`wv-sample-v2:${seed}:${site}`).shuffle(keep).slice(0, k));
    counts[site] = { total: mine.length, stale, used, picked: picks.get(site)!.length, dev: picks.get(site)!.length, sealed: 0 };
  }
  const order = new Rng(`wv-sample-v2:${seed}:sealed`).shuffle(sites);
  for (let left = sealed, gave = true; left > 0 && gave; ) {
    gave = false;
    for (const site of order) {
      const c = counts[site]!;
      if (!left || c.dev < 2) continue;
      c.dev--;
      c.sealed++;
      left--;
      gave = true;
    }
  }
  const tasks = sites.flatMap((site) => picks.get(site)!.map((r, i) => toTask(r, i < counts[site]!.dev ? 'dev' : 'sealed', refs)));
  return { version: 2, source: SOURCE, k, seed, cutoff: CUTOFF, createdFor: new Date().toISOString().slice(0, 10), counts, dropped, tasks };
}

/** '3-all': every eligible sealed task of v3, the frozen 80 among them. */
export type SampleVersion = 1 | 2 | 3 | '3-all';

/** The tasks of a sample. v3's files hold ids only; the text comes from the WebBench file beside them. */
export function sampleTasks(version: SampleVersion): PublicTask[] {
  if (version === 1 || version === 2) return loadSample(version).tasks;
  const text = new Map(webBenchTasks().map((t) => [t.id, t]));
  return (JSON.parse(readFileSync(version === 3 ? SAMPLE_V3_PATH : SAMPLE_V3_ALL_PATH, 'utf8')) as Pick<SampleV3, 'tasks'>).tasks.map((t) => {
    const ques = text.get(t.id)?.ques;
    if (!ques) throw new Error(`${t.id} is not in the WebBench file`);
    return { ...t, ques, ref: '', refType: 'none' };
  });
}

/** What pins a sample: the bytes of its file, and for v3 of the task file too. */
export function sampleHash(version: SampleVersion): string {
  const h = createHash('sha256');
  for (const p of { 1: [SAMPLE_PATH], 2: [SAMPLE_V2_PATH], 3: [SAMPLE_V3_PATH, WEBBENCH_PATH], '3-all': [SAMPLE_V3_ALL_PATH, WEBBENCH_PATH] }[version]) h.update(readFileSync(p));
  return h.digest('hex');
}

export function loadSample(version: 1 | 2 = 1): Sample {
  return JSON.parse(readFileSync(version === 2 ? SAMPLE_V2_PATH : SAMPLE_PATH, 'utf8')) as Sample;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values } = parseArgs({
    options: { v2: { type: 'boolean', default: false }, k: { type: 'string', default: '10' }, seed: { type: 'string' }, sealed: { type: 'string', default: '60' }, force: { type: 'boolean', default: false } },
  });
  const path = values.v2 ? SAMPLE_V2_PATH : SAMPLE_PATH;
  if (existsSync(path) && !values.force) {
    console.error(`${path} exists; the sample is frozen. Use --force only to start a new version (and rename the file).`);
    process.exit(1);
  }
  const s = values.v2 ? buildV2(Number(values.k), Number(values.seed ?? 2), Number(values.sealed), loadSample(1)) : build(Number(values.k), Number(values.seed ?? 1));
  writeFileSync(path, JSON.stringify(s, null, 2) + '\n');
  console.log(`${s.tasks.length} tasks (${s.tasks.filter((t) => t.split === 'dev').length} dev, ${s.tasks.filter((t) => t.split === 'sealed').length} sealed); dropped ${s.dropped.length}`);
  for (const [site, c] of Object.entries(s.counts)) console.log(site.padEnd(22), JSON.stringify(c));
  for (const split of ['dev', 'sealed']) console.log(`${split}: ${s.tasks.filter((t) => t.split === split).map((t) => t.id).join(' ')}`);
}
