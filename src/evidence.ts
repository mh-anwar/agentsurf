// claim('Austin Reaves 36', max='Points'): is that what this session was shown? For an agent to ask before it answers.
//
// Every line a run prints is kept with its page, redacted as printed, in a bounded list in the session record (it goes
// when the session does). A claim is looked up there, never judged: the answer is the line that holds it, or "not seen".
// What the agent said itself is no evidence: values it typed into fields are left out, and a line that only its own
// js() printed is marked so. For the highest, lowest, newest, oldest and "how many", the rows of the list the claim is
// from are read: all of them on the page still open, the ones shown on pages left since.

import { blockText } from './blocks.ts';
import type { Step } from './dsl.ts';
import { terms } from './render.ts';
import type { RunCtx, RuntimeImpl } from './runtime.ts';
import { AwError, type Page } from './types.ts';

/** the record: pages by address, lines as [page, text] or [page, text, 1] when js() printed it */
export interface Shown {
  pages: string[];
  lines: [number, string, 1?][];
}

/** steps whose output is not about the page */
export const NO_EVIDENCE = new Set(['claim', 'help', 'console', 'network', 'tabs', 'cookies', 'bug', 'routes', 'program', 'programs', 'schedule']);

const MAX_LINES = 400;
const MAX_CHARS = 40_000;
const LINE = 400;

/** agentsurf's own lines: they quote the question ("no match for 'Tatum'"), which proves nothing */
const OURS = /^(?:note: |ok: |✗ |not run: |not seen|no match for |no line on this page |removed: |The page starts:|Search: |…|\((?:same page|no |overview|\d+ hidden|end of)|\d+ (?:match|matches|records?)\b.*:?$)/;

/** A printed line as the page's words: no numbers of ours, no markers, nothing that was typed into a field. */
export function plainLine(s: string): string {
  return s
    .replace(/^(?:! |⚠ |#+ |- |form: |(?:header|nav|aside|footer): )+/, '')
    .replace(/ — (?:https?:\/\/|search:)\S.*$/, '')
    .replace(/\{(?:\w+ )?([^{}="]*)="[^"]*"([^{}]*)\}\d+/g, '$1$2')
    .replace(/\{([^{}:|]*): [^{}]*?\*([^{}|]*)[^{}]*\}\d+/g, '$1: $2')
    .replace(/[[{]([^[\]{}]*)[\]}]\d+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Keep what was printed about the open page. `js`: the agent's own script printed it. */
export function remember(rec: { page?: Page; shown?: Shown }, text: string, js = false): void {
  const url = rec.page?.url;
  if (!url) return;
  const st = (rec.shown ??= { pages: [], lines: [] });
  let p = st.pages.indexOf(url);
  if (p < 0) p = st.pages.push(url) - 1;
  const have = new Set(st.lines.filter((l) => l[0] === p).map((l) => l[1]));
  for (const raw of text.split('\n')) {
    if (OURS.test(raw)) continue;
    let rows = [raw];
    if (raw.startsWith('{"schema"')) {
      try {
        rows = (JSON.parse(raw).rows as { values: Record<string, unknown> }[]).map((r) => Object.entries(r.values).map(([k, v]) => `${k}: ${v}`).join(' | '));
      } catch {
        continue;
      }
    }
    for (const r of rows) {
      const t = plainLine(r).slice(0, LINE);
      if (t.length < 2 || have.has(t)) continue;
      have.add(t);
      st.lines.push(js ? [p, t, 1] : [p, t]);
    }
  }
  let chars = st.lines.reduce((n, l) => n + l[1].length, 0);
  let cut = 0;
  while (st.lines.length - cut > MAX_LINES || chars > MAX_CHARS) chars -= st.lines[cut++]![1].length;
  if (cut) st.lines.splice(0, cut);
}

const norm = (s: string) => s.replace(/(\d)[,\u00a0\u202f](?=\d{3}\b)/g, '$1').replace(/[$€£](?=\d)/g, '');
const words = (s: string) => terms(norm(s));
/** the words a claim stands or falls with: its names and figures; all of them when it has neither */
function essential(claim: string): string[] {
  const own = norm(claim).split(/\s+/).filter((w) => /\d|^\W*\p{Lu}/u.test(w)).flatMap((w) => terms(w));
  return [...new Set(own.length ? own : words(claim))];
}

// ───────────────────────────── rows and their figures ─────────────────────────────

interface Row {
  text: string;
  cells: string[];
  head?: string[];
}

const pathOf = (u: string) => u.replace(/[?#].*$/, '');
const isWords = (cells: string[]) => cells.length > 1 && !cells.some((c) => /\d/.test(c));

function rowsOf(items: { text: string; hd?: boolean }[]): Row[] {
  const out: Row[] = [];
  let head: string[] | undefined;
  for (const { text, hd } of items) {
    const cells = text.split(' | ').map((c) => c.trim());
    if (hd || (isWords(cells) && cells.length > 2)) head = cells;
    else out.push({ text, cells, head: head?.length === cells.length ? head : undefined });
  }
  return out;
}

const DATE = /\b(\d{4}-\d{2}-\d{2}|\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2},? \d{4})\b/i;
const NUM = /-?\d+(?:\.\d+)?(?:\s?(?:million|billion|thousand)\b|[KMB]\b)?/;
const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, billion: 1e9 };

interface Figure {
  n: number;
  shown: string;
  unit: string;
}

function figure(text: string, date: boolean): Figure | undefined {
  if (date) {
    const d = text.match(DATE)?.[1];
    return d ? { n: Date.parse(d), shown: d, unit: 'date' } : undefined;
  }
  const s = norm(text);
  const m = s.match(NUM);
  if (!m) return undefined;
  const scale = SCALE[m[0].match(/[a-z]+$/i)?.[0].toLowerCase() ?? ''] ?? 1;
  return { n: parseFloat(m[0]) * scale, shown: text.length <= 24 ? text : m[0], unit: s.slice(m.index! + m[0].length).match(/^\s?([a-zµ°%]{1,3})\b/i)?.[1]?.toLowerCase() ?? '' };
}

/** What a row says under `col`: the cell below that heading, else the figure beside the word, else a price or date. */
function valueOf(r: Row, col: string, date: boolean): Figure | undefined {
  const w = words(col);
  const at = r.head?.findIndex((h) => w.length > 0 && w.every((x) => words(h).includes(x))) ?? -1;
  if (at >= 0) return figure(r.cells[at]!, date);
  if (date) return figure(r.text, true);
  if (/^(?:price|cost)$/i.test(col)) {
    const m = r.text.match(/(?:[$€£]|\b[A-Z]{3} ?)\d[\d,.]*/);
    return m ? figure(m[0], false) : undefined;
  }
  const word = col.replace(/s$/i, '').replace(/[^\p{L}\p{N} ]/gu, '');
  const m = word && (norm(r.text).match(new RegExp(`(${NUM.source})\\s*${word}`, 'iu')) ?? norm(r.text).match(new RegExp(`${word}s?\\W{0,3}(${NUM.source})`, 'iu')));
  return m ? figure(m[1]!, false) : undefined;
}

/** "36 A. Reaves | Points | 30 J. Brown": the cells beside the word are the things compared. */
function leaders(rows: Row[], col: string): Row[] {
  const w = words(col).join(' ');
  const r = rows.find((x) => x.cells.length >= 3 && x.cells.some((c) => words(c).join(' ') === w));
  return r ? r.cells.filter((c) => words(c).join(' ') !== w && /\d/.test(c)).map((c) => ({ text: c, cells: [c, c.match(NUM)![0]], head: ['', col] })) : [];
}

const short = (s: string, n = 140) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** The rows of the list a line is from: the open page whole, and what was shown of the same list on its other pages. */
function listOf(rc: RunCtx, page: number): Row[] {
  const st = rc.rec.shown!;
  const path = pathOf(st.pages[page]!);
  const open = rc.rec.page && pathOf(rc.rec.page.url) === path ? rc.rec.page : undefined;
  const rows = open ? rowsOf(open.blocks.filter((b) => b.g !== undefined && b.r !== 'nav').map((b) => ({ text: rc.guard.redact(blockText(b).trim()), hd: b.hd }))) : [];
  // records(pages=4) prints the rows of four pages while the last one is open: its own lines count too
  st.pages.forEach((u, i) => {
    if (pathOf(u) === path) rows.push(...rowsOf(st.lines.filter((l) => l[0] === i && !l[2]).map((l) => ({ text: l[1] }))).filter((r) => !open || r.cells.length > 1));
  });
  // a row printed without its table's heading (records()) has the columns of the table it is from
  const heads = rows.flatMap((r) => (r.head ? [r.head] : []));
  for (const r of rows) r.head ??= r.cells.length > 2 ? heads.find((h) => h.length === r.cells.length) : undefined;
  const seen = new Set<string>();
  return rows.filter((r) => {
    const key = words(r.text).join(' ');
    return !seen.has(key) && !!seen.add(key);
  });
}

// ───────────────────────────── the verb ─────────────────────────────

const ENDS = { max: 1, highest: 1, most: 1, min: -1, lowest: -1, least: -1, cheapest: -1, newest: 1, latest: 1, oldest: -1, earliest: -1 } as const;

export function checkClaim(rc: RunCtx, claim: string, opts: Step['opts']): string {
  const st = rc.rec.shown;
  if (!st?.lines.length) return `not seen: '${claim}'. Nothing has been read in this session yet`;
  const need = essential(claim);
  const all = [...new Set(words(claim))];
  const lines = st.lines.map(([p, t, js]) => ({ p, t, js, w: new Set(words(t)) }));
  const score = (l: (typeof lines)[number]) => all.filter((x) => l.w.has(x)).length;
  const hits = lines.filter((l) => need.every((x) => l.w.has(x))).sort((a, b) => (a.js ?? 0) - (b.js ?? 0) || score(b) - score(a));
  const hit = hits[0];
  const out: string[] = [];
  if (hit) {
    const without = all.filter((x) => !hit.w.has(x));
    out.push(`seen: "${short(hit.t)}" on ${short(st.pages[hit.p]!, 100)}${hit.js ? ' (printed by your js() only)' : ''}${without.length ? `; that line does not say ${without.map((x) => `'${x}'`).join(', ')}` : ''}`);
  } else {
    const best = [...lines].sort((a, b) => need.filter((x) => b.w.has(x)).length - need.filter((x) => a.w.has(x)).length)[0]!;
    const never = need.filter((x) => !lines.some((l) => l.w.has(x)));
    out.push(`not seen: no line shown in this session has '${claim}' (${lines.length} lines of ${st.pages.length} page${st.pages.length === 1 ? '' : 's'})${never.length ? `; never shown: ${never.map((x) => `'${x}'`).join(', ')}` : ''}${need.some((x) => best.w.has(x)) ? `. Closest: "${short(best.t)}"` : ''}`);
  }
  const end = (Object.keys(ENDS) as (keyof typeof ENDS)[]).find((k) => opts[k] !== undefined);
  if (!end && opts.count === undefined) return out[0]!;
  const list = listOf(rc, hit?.p ?? st.lines.at(-1)![0]);
  const only = opts.with === undefined ? [] : words(String(opts.with));
  const among = list.filter((r) => only.every((x) => words(r.text).includes(x)));
  const scope = `${among.length} row${among.length === 1 ? '' : 's'}${only.length ? ` with '${opts.with}'` : ''} read`;
  if (opts.count !== undefined) {
    const n = among.filter((r) => all.every((x) => words(r.text).includes(x))).length;
    out.push(`count: ${n} of the ${scope} have '${claim}'${Number(opts.count) === n ? '' : `, not ${opts.count}`}`);
  }
  if (end) {
    const date = /^(?:newest|latest|oldest|earliest)$/.test(end) || DATE.test(among.map((r) => valueOf(r, String(opts[end]), true)?.shown ?? '').join(' '));
    const col = String(opts[end]);
    const own = leaders(among, col);
    const vals = (own.length > 1 ? own : among).map((r) => ({ r, v: valueOf(r, col, date) })).filter((x): x is { r: Row; v: Figure } => !!x.v && Number.isFinite(x.v.n));
    const units = new Set(vals.map((x) => x.v.unit));
    if (vals.length < 2) out.push(`${end}: no '${col}' to compare in the ${scope}`);
    else if (units.size > 1) out.push(`${end}: the '${col}' values are in different units (${[...units].map((u) => u || 'none').slice(0, 4).join(', ')}); compare them yourself`);
    else {
      const sign = ENDS[end];
      vals.sort((a, b) => sign * (b.v.n - a.v.n));
      const top = vals.filter((x) => x.v.n === vals[0]!.v.n);
      const names = need.filter((x) => !/^[\d.]+$/.test(x));
      const who = (ws: string[]) => (ws.length ? vals.filter((x) => ws.every((w) => words(x.r.text).includes(w))) : []);
      const exact = who(all.filter((x) => !/^[\d.]+$/.test(x)));
      const named = exact.length ? exact : who(names);
      const mine = named.length === 1 ? vals.indexOf(named[0]!) : -1;
      const ok = mine >= 0 && vals[mine]!.v.n === vals[0]!.v.n;
      out.push(`${end} ${col}: ${ok ? (own.length > 1 || vals.length === among.length ? 'yes, ' : '') : mine >= 0 ? `no, yours is number ${mine + 1}; it is ` : ''}"${short(top[0]!.r.text)}"${top.length > 1 ? ` (and ${top.length - 1} more with the same)` : ''}, of ${own.length > 1 ? `${vals.length} side by side` : vals.length === among.length ? `the ${scope}` : `only ${vals.length} of the ${scope}: the others show no '${col}'`}`);
    }
  }
  return out.join('\n');
}

export function register(rt: RuntimeImpl): void {
  rt.register('claim', async (rc, step) => {
    const claims = step.args.map(String).filter((s) => s.trim());
    if (!claims.length) throw new AwError('bad_request', "claim needs what you are about to answer: claim('Austin Reaves 36', max='Points')", "also min=, newest=, oldest=, count=12, with='words every row must have'");
    rc.emit(claims.map((c) => checkClaim(rc, c, step.opts)).join('\n'));
  });
}
