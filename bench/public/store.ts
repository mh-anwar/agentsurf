// Result rows on disk. Append-only, one runner per directory.
//
//   results.jsonl   finished runs. A (tool, task, repeat) is written once; nothing rewrites the file.
//   failures.jsonl  attempts that were the harness's or the API's fault. Those cells stay unfinished.
//   rejudge.jsonl   later verdicts, laid over the rows when read (--rejudge).
//   runner.lock     held while a runner works in the directory.

import { closeSync, existsSync, fstatSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { Verdict } from './judge.ts';
import type { Row } from './summary.ts';

export const cellKey = (r: { tool: string; task: string; repeat: number }) => `${r.tool}/${r.task}/${r.repeat}`;

/** A row that records no run at all: it must never count as finished. */
export const isEmptyRow = (r: Row) => !r.answer?.trim() && !r.rawAnswer?.trim() && !r.toolCalls && !r.totalInputTokens;

/** Every whole line of a JSONL file. A line cut off by a crash is counted, not fatal. */
export function readJsonl<T>(path: string): { rows: T[]; torn: number } {
  const rows: T[] = [];
  let torn = 0;
  if (!existsSync(path)) return { rows, torn };
  for (const l of readFileSync(path, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try {
      rows.push(JSON.parse(l) as T);
    } catch {
      torn++;
    }
  }
  return { rows, torn };
}

/** Append lines with a single write, on lines of their own even after a cut-off one, and flush them. */
export function appendLines(path: string, ...values: unknown[]): void {
  const fd = openSync(path, 'a+');
  try {
    const size = fstatSync(fd).size;
    const last = Buffer.alloc(1);
    const cut = size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 10;
    const buf = Buffer.from((cut ? '\n' : '') + values.map((v) => `${JSON.stringify(v)}\n`).join(''));
    for (let at = 0; at < buf.length; ) at += writeSync(fd, buf, at);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

// ── lock ──

interface Holder {
  pid: number;
  host: string;
  started?: string;
}

/** The process's start time (Linux), which tells a reused pid from the holder. */
function startOf(pid: number): string | undefined {
  try {
    const s = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return s.slice(s.lastIndexOf(')') + 2).split(' ')[19];
  } catch {
    return undefined;
  }
}

function alive(h: Holder): boolean {
  if (h.host !== hostname()) return true; // cannot check: assume it runs
  try {
    process.kill(h.pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false;
  }
  return !h.started || startOf(h.pid) === h.started;
}

/** Take the directory, or throw if another runner has it. Returns the release. */
export function lockDir(dir: string): () => void {
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, 'runner.lock');
  const mine = JSON.stringify({ pid: process.pid, host: hostname(), started: startOf(process.pid) } satisfies Holder);
  const tmp = `${lock}.${process.pid}.${Math.random().toString(36).slice(2)}`;
  const refuse = (why: string) => new Error(`${why}; a second runner on the same output directory is refused (${lock})`);
  writeFileSync(tmp, mine);
  try {
    try {
      linkSync(tmp, lock); // appears with its content, or not at all
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const held = readFileSync(lock, 'utf8');
      const h = JSON.parse(held) as Holder;
      if (alive(h)) throw refuse(`another runner (pid ${h.pid}) is using ${dir}`);
      // left by a dead runner: only one process may replace it
      const guard = `${lock}.takeover`;
      try {
        linkSync(tmp, guard);
      } catch {
        throw refuse(`another runner is taking over ${dir} (delete ${guard} if none is running)`);
      }
      try {
        if (readFileSync(lock, 'utf8') !== held) throw refuse(`another runner just took ${dir}`);
        writeFileSync(lock, mine);
      } finally {
        unlinkSync(guard);
      }
    }
  } finally {
    unlinkSync(tmp);
  }
  return () => {
    try {
      if (readFileSync(lock, 'utf8') === mine) unlinkSync(lock);
    } catch {}
  };
}

// ── rows ──

interface Rejudge {
  key: string;
  judge: Verdict;
  lastPage?: string;
  at: string;
}

/** The shard directories of an output directory. */
export function shardDirs(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((d) => /^shard-\d+-of-\d+$/.test(d)).sort().map((d) => join(dir, d));
}

export interface Results {
  rows: Map<string, Row>;
  failures: { tool: string; task: string; repeat: number; reason: string; at: string }[];
  torn: number;
}

/**
 * An output directory and its shards as one set of rows. The first row written for a cell is the cell's
 * row; two different rows for one cell in two places is an error, never a silent choice.
 */
export function readResults(dir: string): Results {
  const rows = new Map<string, Row>();
  const failures: Results['failures'] = [];
  let torn = 0;
  const dirs = [dir, ...shardDirs(dir)];
  for (const d of dirs) {
    const mine = new Set<string>();
    const file = readJsonl<Row>(join(d, 'results.jsonl'));
    torn += file.torn;
    for (const r of file.rows) {
      const key = cellKey(r);
      if (mine.has(key)) continue;
      mine.add(key);
      const seen = rows.get(key);
      if (!seen) rows.set(key, r);
      else if (seen.at !== r.at || seen.answer !== r.answer) throw new Error(`two different results for ${key} under ${dir}: ${join(d, 'results.jsonl')} disagrees`);
    }
    failures.push(...readJsonl<Results['failures'][number]>(join(d, 'failures.jsonl')).rows);
  }
  // shard verdicts first, the top directory's last: it holds the latest
  for (const d of [...dirs.slice(1), dir]) {
    for (const j of readJsonl<Rejudge>(join(d, 'rejudge.jsonl')).rows) {
      const r = rows.get(j.key);
      if (!r) continue;
      rows.set(j.key, { ...r, judge: j.judge, judges: [...(r.judges ?? []), ...(r.judge ? [r.judge] : [])], lastPage: j.lastPage ?? r.lastPage });
    }
  }
  return { rows, failures, torn };
}

/** The writer for one directory. Holds the lock until close(). */
export class ResultsStore {
  readonly path: string;
  private readonly dir: string;
  private readonly release: () => void;
  private keys = new Set<string>();
  private size = -1;

  constructor(dir: string) {
    this.dir = dir;
    this.release = lockDir(dir);
    this.path = join(dir, 'results.jsonl');
    this.refresh();
  }

  private refresh(): void {
    const size = existsSync(this.path) ? statSync(this.path).size : 0;
    if (size === this.size) return;
    this.keys = new Set(readJsonl<Row>(this.path).rows.map(cellKey));
    this.size = size;
  }

  get count(): number {
    this.refresh();
    return this.keys.size;
  }

  has(key: string): boolean {
    this.refresh();
    return this.keys.has(key);
  }

  /** Rows that belong together (a task's pair) are written together, all or, if any is refused, none. */
  append(...rows: Row[]): void {
    const keys = rows.map(cellKey);
    for (const [i, row] of rows.entries()) {
      const key = keys[i]!;
      if (this.has(key) || keys.indexOf(key) !== i) throw new Error(`${key} already has a result in ${this.path}; finished rows are never overwritten`);
      if (isEmptyRow(row)) throw new Error(`${key}: an empty row records no run and is not a result`);
    }
    appendLines(this.path, ...rows);
    for (const key of keys) this.keys.add(key);
    this.size = statSync(this.path).size;
  }

  failure(row: { tool: string; task: string; repeat: number; reason: string; at: string }): void {
    appendLines(join(this.dir, 'failures.jsonl'), row);
  }

  rejudge(key: string, judge: Verdict, lastPage?: string): void {
    appendLines(join(this.dir, 'rejudge.jsonl'), { key, judge, lastPage, at: new Date().toISOString() } satisfies Rejudge);
  }

  close(): void {
    this.release();
  }
}

/**
 * Why a run says nothing about the tool (the API or the harness failed), or undefined when it is an outcome.
 * A timeout, running out of turns and a request the tool's own output made too large are outcomes.
 */
export function infraReason(r: { error?: string; answer: string; toolCalls: number; totalInputTokens: number; missingTool?: string }): string | undefined {
  if (!r.totalInputTokens && !r.toolCalls) return `the model never ran${r.error ? `: ${r.error.slice(0, 200)}` : ''}`;
  // before timeouts: a run that timed out because its browser never started is not the tool's
  if (r.missingTool) return r.missingTool;
  if (!r.error || r.error.startsWith('timeout')) return undefined;
  const status = r.error.match(/^\w+ (401|403|408|429|5\d\d)\b/)?.[1];
  if (status) return `API error ${status}`;
  if (/^(no result message|claude exited)/.test(r.error)) return r.error.slice(0, 200);
  const said = r.answer.slice(0, 300).match(/usage limit|hit your [\w -]*limit|rate.?limit|overloaded_error|not logged in|invalid api key|authentication_error/i);
  return said ? `claude said "${said[0]}"` : undefined;
}
