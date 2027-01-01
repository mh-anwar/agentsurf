// The renderer: a Page -> the text an agent reads.
//
// Three promises it keeps:
//   1. Bounded: the result never exceeds the token budget of the call.
//   2. Stable: an actionable keeps the same number for the whole session.
//   3. No repeats: a line the agent was shown recently is not shown again; an action on the same
//      page returns only what changed, and navigation boilerplate collapses after its first showing.
//
// Notation (documented to the model in the tool description):
//   [label]12            clickable (link or button); click(12)
//   {label="value"}13    fillable; fill(13, 'text')
//   {label: *A|B|C}14    select, * marks the current option; select(14, 'B')
//   {[x] label}15        checkbox ( (x) for radio ); check(15) / uncheck(15)
//   ! text               alert, error or dialog content

import { likeness, loose, nameScore, PART } from './names.ts';
import { actText, blockText, words } from './blocks.ts';
import { clipToTokens, estimateTokens } from './tokens.ts';
import { AwError, type Act, type Block, type Page, type Region } from './types.ts';

export interface Refs {
  /** the session-stable number for an actionable (allocates on first use) */
  of(a: Act): number;
}

export interface ViewState {
  /** call sequence number of the current call */
  seq: number;
  /** block hash -> seq at which it was last shown */
  seen: Record<string, number>;
  /** the last page view shown to the agent */
  last?: { url: string; seq: number; header?: string; headerSeq?: number };
  /** index of the first main-content block not yet shown (where `read()` continues) */
  cursor?: number;
  /** the block at `cursor` was too large for one read: how far into its line read() got (block hash, characters) */
  part?: { hx: string; at: number };
}

export interface Rendered {
  text: string;
  tokens: number;
}

const RECENT = 8; // calls after which "seen" expires, so stubs never refer to content long gone from context
const DUMMY: Refs = { of: () => 88 };
const stripHash = (u: string) => u.split('#')[0];

// ───────────────────────────── lines ─────────────────────────────

export function renderAct(a: Act, refs: Refs | null): string {
  const n = refs ? String(refs.of(a)) : '';
  switch (a.k) {
    case 'link':
    case 'button':
    case 'click':
      return '[' + a.l + (a.h ? ' (' + a.h + ')' : '') + (a.on ? ' ✓' : '') + (a.dis ? ' (disabled)' : '') + ']' + n;
    case 'input':
    case 'textarea':
      return '{' + (a.type && a.type !== 'search' && a.type !== 'email' && a.type !== 'tel' && a.type !== 'url' ? a.type + ' ' : '') + a.l + (a.val ? '="' + a.val + '"' : '') + (a.dis ? ' (disabled)' : '') + '}' + n;
    case 'select': {
      const opts = a.opts ?? [];
      let cur = false;
      // a list that takes several: its value is "A, B", and each chosen option gets its star
      const several = a.val !== undefined && !opts.includes(a.val) && a.val.includes(', ') && a.val.split(', ').every((v) => opts.includes(v)) ? new Set(a.val.split(', ')) : undefined;
      const parts = opts.map((o) => {
        if (several ? several.has(o) : !cur && a.val !== undefined && o === a.val) {
          cur = true;
          return '*' + o;
        }
        return o;
      });
      if (!cur && a.val) parts.unshift('*' + a.val);
      return '{' + a.l + ': ' + parts.join('|') + (a.dis ? ' (disabled)' : '') + '}' + n;
    }
    case 'check':
      return '{[' + (a.on ? 'x' : ' ') + '] ' + a.l + (a.dis ? ' (disabled)' : '') + '}' + n;
    case 'radio':
      return '{(' + (a.on ? 'x' : ' ') + ') ' + a.l + (a.dis ? ' (disabled)' : '') + '}' + n;
    case 'file':
      return '{file ' + a.l + '}' + n;
  }
}

export interface LineOpts {
  /** render links as plain text (reading mode) */
  plainLinks?: boolean;
  /** clip paragraphs to this many words */
  maxWords?: number;
  /** clip preformatted blocks to this many lines */
  maxPreLines?: number;
}

function inlineStr(b: Block, refs: Refs | null, o?: LineOpts): string {
  let s = '';
  let numbered = false;
  for (const x of b.i) {
    if (typeof x === 'string') s += numbered && /^[\p{L}\d]/u.test(x) ? ' ' + x : x; // "[Previous]19" + "1 / 5" is not number 191
    else if (o?.plainLinks && x.k === 'link') s += x.l;
    else s += renderAct(x, refs);
    numbered = typeof x !== 'string' && !(o?.plainLinks && x.k === 'link');
  }
  return s;
}

// ───────────────────────────── page text vs agentsurf's own lines ─────────────────────────────

/** Page text on one line: no line breaks, control or invisible formatting characters (bidi overrides, zero widths). */
export function lineText(s: string): string {
  return s
    .replace(/[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Page text for the title slot of a header: one line, and no em dash, which is the header's own separator before the address. */
export function titleText(s: string): string {
  let t = lineText(s).replace(/[—―⸺⸻]/g, '-');
  if (t.length > 90) t = t.slice(0, 89) + '…';
  return t;
}

/**
 * A page line that starts like one of agentsurf's own lines (a note in parentheses, a ⚠ warning, an ! alert, a ✗
 * failure, a … trailer, removed:/form:/note:/nav: lines, a tab or page header) is printed with a leading backslash.
 * agentsurf never starts a line with one, so page text cannot pass for agentsurf's notes.
 */
export const OWN_LINE = /^(?:[(!⚠✗…]|`{3}|(?:removed|form|header|nav|aside|footer|note|ok|not run):|tab \d|[^\n]{0,90}? — [a-z][\w+.-]*:\/\/)/;

/** A code fence longer than any run of backticks in the code, so the code cannot close it and print lines of its own. */
export function fenceFor(code: string): string {
  let n = 3;
  if (code.includes('```')) for (const m of code.matchAll(/`{3,}/g)) n = Math.max(n, m[0].length + 1);
  return '`'.repeat(n);
}

/** A long record (a shop's card with its feature list): each run of prose is cut short, so the price and buttons after it stay. */
function shortCells(b: Block): Block {
  const cut = (cell: string) => {
    const w = cell.split(' ');
    return w.length > 16 ? w.slice(0, 12).join(' ') + '…' : cell;
  };
  return { ...b, i: b.i.map((x) => (typeof x === 'string' ? x.split(' | ').map(cut).join(' | ') : x)) };
}

export function renderLine(b: Block, refs: Refs | null, o?: LineOpts): string {
  if (b.k === 'pre') {
    let t = b.i[0] as string;
    const fence = fenceFor(t);
    if (o?.maxPreLines) {
      const lines = t.split('\n');
      if (lines.length > o.maxPreLines + 2) t = lines.slice(0, o.maxPreLines).join('\n') + `\n… (+${lines.length - o.maxPreLines} lines)`;
    }
    return fence + '\n' + t + '\n' + fence;
  }
  let s = inlineStr(o?.maxWords && b.k === 'row' && words(blockText(b)) > o.maxWords + 30 ? shortCells(b) : b, refs, o);
  // text is squashed when the page is read, but a block built elsewhere must not break the line either
  if (/[\n\r\u0085\u2028\u2029]/.test(s)) s = s.replace(/[\n\r\u0085\u2028\u2029]+/g, ' ');
  if (!b.sus && !b.dim && b.r !== 'dialog' && b.k !== 'h' && b.k !== 'li' && b.k !== 'q' && OWN_LINE.test(s)) s = '\\' + s;
  if (b.sus) s = '⚠ ' + s;
  else if (b.dim) s = '⚠? ' + s;
  if (o?.maxWords && (b.k === 'p' || b.k === 'q' || b.k === 'li') && !b.g) {
    const w = words(s);
    if (w > o.maxWords + 12) {
      let cut = 0;
      let count = 0;
      let inWord = false;
      for (; cut < s.length; cut++) {
        const ws = s.charCodeAt(cut) <= 32;
        if (!ws && !inWord && ++count > o.maxWords) break;
        inWord = !ws;
      }
      // do not cut inside an actionable
      const open = Math.max(s.lastIndexOf('[', cut), s.lastIndexOf('{', cut));
      const close = Math.max(s.lastIndexOf(']', cut), s.lastIndexOf('}', cut));
      if (open > close) cut = open;
      s = s.slice(0, cut).trimEnd() + ` …(+${w - o.maxWords} words)`;
    }
  }
  switch (b.k) {
    case 'h':
      return '#'.repeat(Math.min(b.lv ?? 1, 3)) + ' ' + s;
    case 'li':
      return '  '.repeat(Math.max(0, (b.lv ?? 1) - 1)) + (b.ord !== undefined ? b.ord + '. ' : '- ') + s;
    case 'q':
      return '> ' + s;
    default:
      return b.r === 'dialog' ? '! ' + s : s;
  }
}

function header(page: Page): string {
  const title = titleText(page.title || '') || '(untitled)';
  let url = lineText(page.url);
  if (url.length > 220) url = url.slice(0, 219) + '…';
  let h = title + ' — ' + url;
  const tags: string[] = [];
  if (page.tier !== 'wire') tags.push(page.tier);
  if (page.status >= 400 || page.status === 0) tags.push('HTTP ' + page.status);
  if (page.kind !== 'html') tags.push(page.kind);
  if (tags.length) h += ' [' + tags.join(', ') + ']';
  return h;
}

const isContent = (r: Region) => r === 'main' || r === 'other' || r === 'dialog';
const REGION_ORDER: Region[] = ['header', 'nav', 'aside', 'footer'];
const REGION_CAP: Record<string, number> = { header: 70, nav: 110, aside: 90, footer: 45 };

function markSeen(st: ViewState, b: Block) {
  st.seen[b.hx] = st.seq;
}

/** Keep the seen-map bounded: drop entries that have expired anyway. */
export function pruneSeen(st: ViewState) {
  const keys = Object.keys(st.seen);
  if (keys.length < 4000) return;
  for (const k of keys) if (st.seq - st.seen[k] > RECENT) delete st.seen[k];
}

// ───────────────────────────── view ─────────────────────────────

export interface ViewOpts {
  /** Keep the destination visible alongside a write receipt. */
  keepHeader?: boolean;
  budget: number;
  /** ignore what the agent has already seen */
  full?: boolean;
  /** the page this one replaced, for "what changed" */
  prev?: Page;
  /** restrict to one region (view('nav')) */
  region?: Region;
}

export function renderView(page: Page, st: ViewState, refs: Refs, o: ViewOpts): Rendered {
  const out: string[] = [];
  let used = 0;
  const budget = Math.max(120, o.budget);
  const push = (line: string, cost?: number) => {
    out.push(line);
    used += cost ?? estimateTokens(line) + 1;
  };

  const heading = header(page);
  let headerSeq = st.seq;
  push(heading);
  const notes = [...page.notes];
  const blocks = page.blocks;
  if (blocks.some((b) => b.r === 'cookie')) notes.push('cookie banner hidden');
  if (notes.length) push('(' + notes.map(lineText).join('; ') + ')');

  if (o.region) {
    const idx: number[] = [];
    const once = new Set<string>();
    blocks.forEach((b, i) => {
      // a navigation region printed twice (a mobile and a desktop copy) is shown once
      if (b.r !== o.region || (!isContent(b.r) && once.has(b.hx))) return;
      once.add(b.hx);
      idx.push(i);
    });
    if (!idx.length) push(`(no ${o.region} region on this page)`);
    else sequential(idx, budget - used);
    return finish();
  }

  // ── same page as the last view: show only what changed ──
  const prev = o.prev;
  const samePage = !o.full && prev && st.last && stripHash(st.last.url) === stripHash(page.url) && st.seq - st.last.seq <= RECENT;
  if (samePage) {
    // Lines are matched in order, not by set membership: a line whose new text also sits elsewhere on the page
    // ("Price: $10" on two items) is still a change where it changed, and one row less among identical rows is a removal.
    const cur: number[] = [];
    blocks.forEach((b, i) => b.r !== 'cookie' && cur.push(i));
    const old = prev!.blocks.filter((b) => b.r !== 'cookie');
    const { added, gone } = alignLines(
      old.map((b) => b.hx),
      cur.map((i) => blocks[i].hx),
    );
    const visible = cur.length;
    const changed = added.map((j) => cur[j]);
    const removed: Removed[] = gone.map(([k, at]) => ({ b: old[k] as Block, at: at < cur.length ? cur[at] : blocks.length }));
    if (!changed.length && !removed.length) {
      // A repeated observation of exactly the same page needs no second header. Refresh it periodically,
      // and always include it on a changed URL (even a fragment), title, engine or error response.
      const last = st.last!;
      if (!o.keepHeader && page.status === 200 && last.url === page.url && last.header === heading && last.headerSeq !== undefined && st.seq - last.headerSeq <= RECENT) {
        out.shift();
        headerSeq = last.headerSeq;
      }
      push('(no visible change on the page)');
      for (const b of blocks) markSeen(st, b);
      return finish();
    }
    if (changed.length <= Math.max(12, visible * 0.6)) {
      push(`(same page; ${changed.length} new or changed ${changed.length === 1 ? 'line' : 'lines'}, ${removed.length} removed, ${visible - changed.length} unchanged)`);
      diffView(changed, removed);
      for (const b of blocks) markSeen(st, b);
      return finish();
    }
    // most of the page changed: treat it as a new page
  }

  // ── alerts and dialogs first ──
  const dialogIdx: number[] = [];
  const mainIdx: number[] = [];
  const byRegion: Partial<Record<Region, number[]>> = {};
  const inRegion = new Set<string>();
  blocks.forEach((b, i) => {
    if (b.r === 'dialog') dialogIdx.push(i);
    else if (b.r === 'main' || b.r === 'other') mainIdx.push(i);
    else if (b.r !== 'cookie') {
      // sites print the same sidebar twice (a mobile and a desktop copy): same lines, same numbers, shown once
      const key = b.r + '\n' + b.hx;
      if (inRegion.has(key)) return;
      inRegion.add(key);
      (byRegion[b.r] ??= []).push(i);
    }
  });
  for (const i of dialogIdx) {
    if (used > budget * 0.5) break;
    const line = renderLine(blocks[i], refs, { maxWords: 60 });
    push(line);
    markSeen(st, blocks[i]);
  }

  // ── navigation boilerplate: compact, and collapsed once seen ──
  // Reuse these costs when laying out the main text and counting what did not fit.
  const cost = mainIdx.map((i) => estimateTokens(renderLine(blocks[i], DUMMY)) + 1);
  const contentCost = cost.reduce((sum, n) => sum + n, 0);
  const roomy = contentCost + used < budget * 0.55;
  const tail: string[] = [];
  for (const r of REGION_ORDER) {
    const idx = byRegion[r];
    if (!idx || !idx.length) continue;
    const allSeen = !o.full && idx.every((i) => st.seen[blocks[i].hx] !== undefined && st.seq - st.seen[blocks[i].hx] <= RECENT);
    let line: string;
    if (allSeen) {
      line = `${r}: (as before, ${describe(idx)})`;
    } else {
      const cap = Math.min(roomy ? REGION_CAP[r] * 3 : REGION_CAP[r], Math.floor(budget * 0.2));
      line = r + ': ' + compactRegion(idx, cap, r);
    }
    for (const i of idx) markSeen(st, blocks[i]);
    if (r === 'aside' || r === 'footer') tail.push(line);
    else push(line);
  }

  // ── main content ──
  const reserve = tail.reduce((s, l) => s + estimateTokens(l) + 1, 0);
  mainContent(mainIdx, budget - used - reserve);
  for (const l of tail) if (used + estimateTokens(l) < budget + 40) push(l);
  return finish();

  // ── helpers (closures over out/used/st) ──

  function finish(): Rendered {
    st.last = { url: page.url, seq: st.seq, header: heading, headerSeq };
    pruneSeen(st);
    const text = out.join('\n');
    return { text, tokens: estimateTokens(text) };
  }

  function describe(idx: number[]): string {
    let links = 0;
    const names: string[] = [];
    for (const i of idx) {
      for (const x of blocks[i].i) {
        if (typeof x !== 'string') {
          links++;
          if (names.length < 3 && x.l.length < 24) names.push(x.l);
        }
      }
    }
    return links ? `${links} links incl. ${names.join(', ')}` : `${idx.length} lines`;
  }

  /** A whole region on one line, cut at a token cap with a count of what was left out. */
  function compactRegion(idx: number[], cap: number, name: string): string {
    let s = '';
    let cost = 0;
    let leftActs = 0;
    let leftLines = 0;
    let full = false;
    for (const i of idx) {
      const b = blocks[i];
      if (full) {
        leftLines++;
        for (const x of b.i) if (typeof x !== 'string') leftActs++;
        continue;
      }
      const est = estimateTokens(renderLine(b, DUMMY, { maxWords: 20 }));
      if (cost + est <= cap) {
        s += (s ? ' / ' : '') + renderLine(b, refs, { maxWords: 20 }).replace(/^[#\- ]+/, '');
        cost += est + 1;
        continue;
      }
      // partial line: take inline items while they fit
      let part = '';
      for (const x of b.i) {
        const piece = typeof x === 'string' ? x : renderAct(x, DUMMY);
        const c = estimateTokens(piece);
        if (!full && cost + c <= cap) {
          part += typeof x === 'string' ? x : renderAct(x, refs);
          cost += c;
        } else {
          full = true;
          if (typeof x !== 'string') leftActs++;
        }
      }
      if (part.trim()) s += (s ? ' / ' : '') + part.trim();
      full = true;
    }
    if (leftActs || leftLines) s += ` … +${leftActs || leftLines} more (view('${name}'))`;
    return s;
  }

  /** Print blocks in order until the allowance runs out. Returns the index into idx where it stopped. */
  function sequential(idx: number[], allowance: number, costs?: number[], lo?: LineOpts): number {
    let k = 0;
    let formShown = -1;
    for (; k < idx.length; k++) {
      const b = blocks[idx[k]];
      const est = costs?.[k] ?? estimateTokens(renderLine(b, DUMMY, lo)) + 1;
      if (est > allowance && k > 0) break;
      let line = renderLine(b, refs, lo);
      if (est > allowance) line = clipToTokens(line, Math.max(40, allowance)) + ' …';
      if (b.fm !== undefined && b.fm !== formShown) {
        formShown = b.fm;
        line = 'form: ' + line;
      }
      push(line, est);
      allowance -= est;
      markSeen(st, b);
    }
    return k;
  }

  function mainContent(idx: number[], allowance: number) {
    if (!idx.length) {
      if (!dialogIdx.length) push(page.shell ? '(no content: this page needs JavaScript)' : '(no main content)');
      return;
    }
    if (contentCost <= allowance) {
      sequential(idx, allowance + 50, cost);
      st.cursor = undefined;
      return;
    }
    // overview: clip long text, then share the remaining room between row groups
    const lo: LineOpts = { maxWords: 36, maxPreLines: 8 };
    const oc = idx.map((i) => estimateTokens(renderLine(blocks[i], DUMMY, lo)) + 1);
    const groupCost = new Map<number, number>();
    let loose = 0;
    idx.forEach((i, k) => {
      const g = blocks[i].g;
      if (g === undefined) loose += oc[k];
      else groupCost.set(g, (groupCost.get(g) ?? 0) + oc[k]);
    });
    const footerReserve = 60;
    const room = allowance - footerReserve;
    let cap = Infinity;
    const groupsTotal = [...groupCost.values()].reduce((a, b) => a + b, 0);
    if (loose + groupsTotal > room) {
      // water-filling: the largest groups give up rows first
      const sizes = [...groupCost.values()].sort((a, b) => a - b);
      let remaining = room - loose;
      cap = 0;
      for (let k = 0; k < sizes.length; k++) {
        const share = remaining / (sizes.length - k);
        if (sizes[k] <= share) remaining -= sizes[k];
        else {
          cap = share;
          break;
        }
      }
    }
    if (cap >= 150 || loose <= room * 0.7) {
      // every group gets at least a few rows; elide the rest per group
      const perGroup = Math.max(cap, 120);
      const spent = new Map<number, number>();
      const cut = new Set<number>();
      let elided = 0;
      let run = 0; // rows left out since the last mark
      let formShown = -1;
      let left = allowance - footerReserve;
      let k = 0;
      for (; k < idx.length; k++) {
        const b = blocks[idx[k]];
        if (b.g !== undefined) {
          const s = spent.get(b.g) ?? 0;
          // once a row is left out, so are the ones after it: a shorter one further on would look like the next
          if (cut.has(b.g) || (s + oc[k] > perGroup && s > 0)) {
            cut.add(b.g);
            elided++;
            run++;
            const next = blocks[idx[k + 1]];
            if (!next || next.g !== b.g) {
              push(`… +${run} more rows`);
              run = 0;
            }
            continue;
          }
          spent.set(b.g, s + oc[k]);
        }
        if (oc[k] > left) break;
        let line = renderLine(b, refs, lo);
        if (b.fm !== undefined && b.fm !== formShown) {
          formShown = b.fm;
          line = 'form: ' + line;
        }
        push(line, oc[k]);
        left -= oc[k];
        markSeen(st, b);
      }
      if (k >= idx.length) {
        push(`(overview: long text clipped${elided ? `, ${elided} rows elided` : ''}; read() = full text, find('words') = search this page)`);
        st.cursor = idx[0];
        return;
      }
      trailer(idx, k);
      return;
    }
    const k = sequential(idx, allowance - footerReserve, oc, lo);
    trailer(idx, k);
  }

  function trailer(idx: number[], k: number) {
    st.cursor = idx[k];
    const rest = idx.slice(k);
    const heads: string[] = [];
    for (const i of rest) {
      const b = blocks[i];
      if (b.k === 'h' && (b.lv ?? 1) <= 3 && heads.length < 10) {
        const t = blockText(b);
        heads.push(t.length > 40 ? t.slice(0, 39) + '…' : t);
      }
    }
    const restCost = rest.reduce((sum, _, j) => sum + cost[k + j], 0);
    let line = `… ${rest.length} more lines (~${approx(restCost)} tokens): read() continues, find('words') searches`;
    if (heads.length) line += '. Sections below: ' + heads.join(' · ');
    push(line);
  }

  function diffView(changed: number[], removed: Removed[]) {
    let allowance = budget - used - 30;
    const shown = new Set<number>();
    const isChanged = new Set(changed);
    // how often each line occurs on the page: a changed line that reads like another one needs the line above it
    const occurs = new Map<string, number>();
    for (const b of blocks) occurs.set(b.hx, (occurs.get(b.hx) ?? 0) + 1);
    const done = new Set<Removed>();
    let shownRemoved = 0;
    const removedLine = (r: Removed) => {
      done.add(r);
      if (shownRemoved >= 6 || allowance < 20) return;
      let t = blockText(r.b);
      if (t.length > 90) t = t.slice(0, 89) + '…';
      const line = 'removed: ' + t;
      push(line);
      allowance -= estimateTokens(line) + 1;
      shownRemoved++;
    };
    let last = -2;
    let start = -1;
    let formShown = -1;
    let k = 0;
    for (; k < changed.length; k++) {
      const i = changed[k];
      const b = blocks[i];
      if (i !== last + 1) {
        start = i;
        // context: the nearest heading above, if it is not itself part of the change
        let head = -1;
        for (let j = i - 1; j >= 0 && j >= i - 25; j--) {
          if (blocks[j].k === 'h') {
            head = j;
            if (!shown.has(j) && !isChanged.has(j)) {
              shown.add(j);
              push(renderLine(blocks[j], refs));
            }
            break;
          }
        }
        // the same words elsewhere on the page: the unchanged line just above says which one changed
        const above = i - 1;
        if ((occurs.get(b.hx) ?? 0) > 1 && above >= 0 && above !== head && !shown.has(above) && !isChanged.has(above) && blocks[above].r === b.r) {
          shown.add(above);
          push(renderLine(blocks[above], refs, { maxWords: 20 }));
        }
      }
      const est = estimateTokens(renderLine(b, DUMMY)) + 1;
      if (est > allowance && k > 0) break;
      let line = renderLine(b, refs, est > allowance ? { maxWords: 40 } : undefined);
      if (b.fm !== undefined && b.fm !== formShown) {
        formShown = b.fm;
        line = 'form: ' + line;
      }
      push(line, est);
      allowance -= est;
      last = i;
      // the end of a run of changed lines: what it replaced is printed under it
      if (changed[k + 1] !== i + 1) for (const r of removed) if (!done.has(r) && r.at >= start && r.at <= i + 1) removedLine(r);
    }
    if (k < changed.length) push(`… +${changed.length - k} more changed lines: view() shows the whole page`);
    for (const r of removed) if (!done.has(r)) removedLine(r);
    if (removed.length > shownRemoved) push(`… +${removed.length - shownRemoved} more removed lines`);
  }
}

/** A line of the previous view that is gone, and the index of the line now in its place (the next line both views share). */
interface Removed {
  b: Block;
  at: number;
}

const ALIGN_CELLS = 4_000_000;

// A few in-place updates (counts, prices, statuses) can leave thousands of rows untouched.
// If no changed line occurs on the opposite page, all the other positions must pair, even
// when their lines repeat. Cap the membership scans so a wholesale replacement stays linear.
function replacements(before: string[], now: string[]) {
  const added: number[] = [];
  for (let i = 0; i < now.length; i++) {
    if (before[i] === now[i]) continue;
    if (added.length === 8) return;
    added.push(i);
  }
  const gone: [number, number][] = [];
  for (let j = added.length - 1; j >= 0; j--) {
    const i = added[j];
    if (now.includes(before[i]) || before.includes(now[i])) return;
    gone[j] = [i, added[j + 1] === i + 1 ? gone[j + 1][1] : i + 1];
  }
  return { added, gone };
}

/**
 * Which lines of `now` are new or changed (`added`, indices into now) and which lines of `before` are gone
 * (`gone`: index into before, and the index into now of the next line the two share). Lines are paired in
 * order (a longest common subsequence), so identical lines at different places on the page stay distinct.
 */
export function alignLines(before: string[], now: string[]): { added: number[]; gone: [number, number][] } {
  const n = before.length;
  const m = now.length;
  if (n === m) {
    const changes = replacements(before, now);
    if (changes) return changes;
  }
  const match = new Int32Array(n).fill(-1); // before index -> now index
  const used = new Uint8Array(m);
  // the common head and tail cost nothing to pair
  let lo = 0;
  while (lo < n && lo < m && before[lo] === now[lo]) {
    match[lo] = lo;
    used[lo] = 1;
    lo++;
  }
  let hiA = n;
  let hiB = m;
  while (hiA > lo && hiB > lo && before[hiA - 1] === now[hiB - 1]) {
    hiA--;
    hiB--;
    match[hiA] = hiB;
    used[hiB] = 1;
  }
  // in the middle, only lines both sides hold can pair
  const inNow = new Set(now.slice(lo, hiB));
  const inBefore = new Set(before.slice(lo, hiA));
  const a: number[] = [];
  const b: number[] = [];
  for (let k = lo; k < hiA; k++) if (inNow.has(before[k])) a.push(k);
  for (let k = lo; k < hiB; k++) if (inBefore.has(now[k])) b.push(k);
  if (a.length && b.length) {
    // Edits to distinct lines often leave every surviving line in order, including duplicates.
    if (a.length === b.length && a.every((k, i) => before[k] === now[b[i]])) {
      for (let i = 0; i < a.length; i++) {
        match[a[i]] = b[i];
        used[b[i]] = 1;
      }
    } else if ((a.length + 1) * (b.length + 1) <= ALIGN_CELLS) {
      // L(x,y) is the LCS length of suffixes a[x..] and b[y..]. Only its differences matter.
      // Pack 32 columns into a word, rightmost column at bit 0. Every key occurs on both sides,
      // so the line masks together are bounded by the same cell limit as the traceback.
      const width = Math.ceil(b.length / 32);
      const offsets = new Map<string, number>();
      const masks = new Uint32Array(Math.min(a.length, b.length) * width);
      for (let j = 0; j < b.length; j++) {
        const key = now[b[b.length - 1 - j]];
        let offset = offsets.get(key);
        if (offset === undefined) {
          offset = offsets.size * width;
          offsets.set(key, offset);
        }
        masks[offset + (j >>> 5)] |= 1 << (j & 31);
      }
      const horizontal = new Uint32Array(width);
      const vertical = new Uint32Array(a.length * width);
      for (let x = a.length - 1; x >= 0; x--) {
        const offset = offsets.get(before[a[x]])!;
        let carry = 0;
        for (let j = 0; j < width; j++) {
          // H is the gain from keeping column y in the next row. V is the gain from keeping
          // row x here. Both are 0 or 1. LCS recurrence: V = !H && (equal || V to the right).
          // This is exactly the carry out of adding !H and (!H & equal), from right to left.
          const open = ~horizontal[j] >>> 0;
          const start = (open & masks[offset + j]) >>> 0;
          const sum = open + start + carry;
          const into = sum ^ open ^ start; // carry into each bit
          carry = sum > 0xffffffff ? 1 : 0;
          const out = (into >>> 1) | (carry << 31);
          vertical[x * width + j] = out;
          horizontal[j] ^= into ^ out; // H on this row = H + V - V to the right, modulo 2
        }
      }
      let x = 0;
      let y = 0;
      while (x < a.length && y < b.length) {
        const bit = b.length - 1 - y;
        if (before[a[x]] === now[b[y]]) {
          match[a[x]] = b[y];
          used[b[y]] = 1;
          x++;
          y++;
        } else if (vertical[x * width + (bit >>> 5)] & (1 << (bit & 31))) y++;
        else x++; // skip the old line on ties, just as the length matrix did
      }
    } else {
      // too large to align exactly (most of the page changed anyway): pair each line with the first unpaired
      // occurrence after the last pair
      const at = new Map<string, { q: number[]; p: number }>();
      for (const x of a) {
        const e = at.get(before[x]);
        if (e) e.q.push(x);
        else at.set(before[x], { q: [x], p: 0 });
      }
      let after = -1;
      for (const y of b) {
        const e = at.get(now[y])!;
        while (e.p < e.q.length && e.q[e.p] <= after) e.p++;
        if (e.p >= e.q.length) continue;
        after = e.q[e.p++];
        match[after] = y;
        used[y] = 1;
      }
    }
  }
  const added: number[] = [];
  for (let y = 0; y < m; y++) if (!used[y]) added.push(y);
  const gone: [number, number][] = [];
  let next = m;
  for (let x = n - 1; x >= 0; x--) {
    if (match[x] >= 0) next = match[x];
    else gone.push([x, next]);
  }
  gone.reverse();
  return { added, gone };
}

function approx(n: number): string {
  return n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(Math.round(n / 10) * 10);
}

// ───────────────────────────── read ─────────────────────────────

export interface ReadOpts {
  budget: number;
  /** block index to start from */
  from?: number;
  /** stop before this block index */
  to?: number;
  /** keep link numbers in the text */
  links?: boolean;
}

/** Linear full text of the content regions, with no clipping, from a cursor. */
export function renderRead(page: Page, st: ViewState, refs: Refs, o: ReadOpts): Rendered {
  const blocks = page.blocks;
  const out: string[] = [];
  let left = Math.max(120, o.budget) - 30;
  let i = o.from ?? st.cursor ?? 0;
  const end = o.to ?? blocks.length;
  // the last read() stopped inside this block: carry on from there
  let resume = o.from === undefined && st.cursor !== undefined && st.part && blocks[i]?.hx === st.part.hx ? st.part.at : 0;
  st.part = undefined;
  if ((i === 0 && !resume) || o.from !== undefined) out.push(header(page));
  let shown = 0;
  for (; i < end; i++) {
    const b = blocks[i];
    if (!isContent(b.r)) continue;
    const full = renderLine(b, refs, { plainLinks: !o.links });
    const at = resume;
    resume = 0;
    // a code block keeps its fence in every part; prose says it is a continuation
    const fence = b.k === 'pre' ? fenceFor(b.i[0] as string) : '';
    const lead = at ? (fence ? fence + '\n' : '… ') : '';
    const line = lead + full.slice(at);
    const est = estimateTokens(line) + 1;
    if (est > left) {
      if (shown === 0 || left > Math.max(150, o.budget * 0.25)) {
        // one enormous block, first or behind a short line: give as much of it as fits, and let the next read()
        // continue inside it
        let cut = clipToTokens(line, left - 4);
        if (b.k === 'pre') {
          // end a code part at a line end
          const nl = cut.lastIndexOf('\n');
          if (nl > cut.length * 0.5) cut = cut.slice(0, nl);
        }
        let next = at + cut.length - lead.length;
        while (full.charCodeAt(next) === 32 || full.charCodeAt(next) === 10) next++;
        out.push(cut + (fence ? '\n' + fence : '') + ' …');
        if (next > at && next < full.length) st.part = { hx: b.hx, at: next };
        else i++;
      }
      break;
    }
    out.push(line);
    left -= est;
    shown++;
    markSeen(st, b);
  }
  let rest = 0;
  for (let j = i; j < end; j++) if (isContent(blocks[j].r)) rest++;
  if (rest) {
    st.cursor = i;
    out.push(`… ${rest} more lines: read() continues`);
  } else {
    st.cursor = undefined;
    out.push(o.to !== undefined ? '(end of section)' : '(end of page)');
  }
  const text = out.join('\n');
  return { text, tokens: estimateTokens(text) };
}

/** Block range [from, to) of the section whose heading best matches `name`. */
export function sectionRange(page: Page, name: string): { from: number; to: number } | undefined {
  const q = name.toLowerCase().trim();
  let best = -1;
  let bestScore = 0;
  page.blocks.forEach((b, i) => {
    if (b.k !== 'h') return;
    const t = blockText(b).toLowerCase();
    const score = t === q ? 3 : t.startsWith(q) ? 2 : t.includes(q) ? 1 : 0;
    if (score > bestScore) [best, bestScore] = [i, score];
  });
  return best < 0 ? undefined : sectionAt(page, best);
}

/** what may stand before a name in a signature */
const KEYWORDS = /^(?:(?:async|class|exception|classmethod|staticmethod|static|abstractmethod|final|property|function) )+/;
/** a dotted name that ends like a common address: a heading that only says it may as well mean the site */
const ADDRESS = /\.(?:com|org|net|edu|gov|io|dev|app|ai|co|[a-z]{2})$/;

/**
 * The entry of a reference page that is about `name`, a dotted one (fs.readFile, subprocess.run, server.port): the
 * heading or the paragraph that starts with exactly that name, as a signature or on its own. A paragraph's entry ends at
 * the next entry or heading. Where the page leaves the module out (Popen.wait for subprocess.Popen.wait), the shorter
 * name counts when only one entry has it.
 */
export function entryRange(page: Page, name: string): { from: number; to: number } | undefined {
  const heads = page.blocks.map((b) => ((b.k === 'h' || b.k === 'p') && isContent(b.r) ? blockText(b).replace(KEYWORDS, '') : ''));
  const about = (n: string): number[] =>
    heads.flatMap((t, i) => {
      if (!t.startsWith(n)) return [];
      const rest = t.slice(n.length);
      return /^\s*[([]/.test(rest) || (/^(?:$|:| =)/.test(rest) && !ADDRESS.test(n)) ? [i] : [];
    });
  let at = about(name);
  for (let n = name; !at.length && n.split('.').length > 2; ) {
    n = n.slice(n.indexOf('.') + 1);
    at = about(n);
    if (at.length > 1) return undefined;
  }
  if (!at.length) return undefined;
  const from = at.find((i) => page.blocks[i].k === 'h') ?? at[0];
  if (page.blocks[from].k === 'h') return sectionAt(page, from);
  const next = heads.findIndex((t, i) => i > from && (page.blocks[i].k === 'h' || /^[\w$]+(?:\.[\w$]+)+(?:\(|:|$)/.test(t)));
  return { from, to: next < 0 ? page.blocks.length : next };
}

/** From the heading at `best` to the next one of its level or above. */
function sectionAt(page: Page, best: number): { from: number; to: number } {
  const lv = page.blocks[best].lv ?? 1;
  let to = page.blocks.length;
  for (let j = best + 1; j < page.blocks.length; j++) {
    const b = page.blocks[j];
    if (b.k === 'h' && (b.lv ?? 1) <= lv) {
      to = j;
      break;
    }
  }
  return { from: best, to };
}

/**
 * No heading has the name read('…') was given: the heading that is spelled a little differently, else the line that says
 * it (up to the next heading), else the one heading that is clearly closest. `as` says which.
 */
export function nearestPart(page: Page, name: string): { from: number; to: number; as: string } | undefined {
  const bs = page.blocks;
  const clip = (b: Block): string => blockText(b).slice(0, 80);
  const heads = bs.flatMap((b, i) => (b.k === 'h' && isContent(b.r) ? [{ i, s: nameScore(blockText(b), name) }] : []));
  const spelled = heads.filter((h) => h.s > PART).sort((a, b) => b.s - a.s)[0];
  if (spelled) return { ...sectionAt(page, spelled.i), as: `the section "${clip(bs[spelled.i])}"` };
  const till = (i: number): number => {
    const next = bs.findIndex((b, j) => j > i && b.k === 'h');
    return next < 0 ? bs.length : next;
  };
  const want = loose(name);
  // a line that starts with it reads like a label; a short one more so
  const lines = bs.flatMap((b, i) => {
    const at = b.k !== 'h' && isContent(b.r) ? ` ${loose(blockText(b))} `.indexOf(` ${want} `) : -1;
    return at < 0 || want.length < 3 ? [] : [{ i, v: (at ? 1000 : 0) + Math.min(999, blockText(b).length) }];
  });
  if (lines.length) {
    const i = lines.sort((a, b) => a.v - b.v)[0].i;
    return { from: i, to: till(i), as: 'from the line that has those words on' };
  }
  const seen = new Map<string, number>();
  for (const h of heads) for (const w of new Set(loose(blockText(bs[h.i])).split(' '))) seen.set(w, (seen.get(w) ?? 0) + 1);
  const close = heads.map((h) => ({ i: h.i, s: likeness(blockText(bs[h.i]), name, (w) => Math.log(2 + heads.length / (1 + (seen.get(w) ?? 0)))) })).sort((a, b) => b.s - a.s);
  if (close.length && close[0].s >= 0.6 && (close.length === 1 || close[1].s < close[0].s)) return { ...sectionAt(page, close[0].i), as: `the closest, "${clip(bs[close[0].i])}"` };
  return undefined;
}

export function renderOutline(page: Page): Rendered {
  const out: string[] = [header(page)];
  let lines = 0;
  for (const b of page.blocks) {
    if (b.k !== 'h') {
      if (isContent(b.r)) lines++;
      continue;
    }
    out.push('  '.repeat(Math.max(0, (b.lv ?? 1) - 1)) + blockText(b));
  }
  if (out.length === 1) out.push(`(no headings; ${lines} lines of content)`);
  const text = out.join('\n');
  return { text, tokens: estimateTokens(text) };
}

// ───────────────────────────── find ─────────────────────────────

const STOP = new Set('a an and are as at be by for from has have in is it its of on or that the this to was were will with what which who how many much when where'.split(' '));

export function terms(s: string): string[] {
  const out: string[] = [];
  for (const raw of s.toLowerCase().split(/[^\p{L}\p{N}\p{Sc}%.]+/u)) {
    let w = raw.replace(/^[.]+|[.]+$/g, '');
    if (!w || STOP.has(w)) continue;
    if (w.length > 4) {
      if (w.endsWith('ies')) w = w.slice(0, -3) + 'y';
      else if (w.endsWith('ing')) w = w.slice(0, -3);
      else if (w.endsWith('ed')) w = w.slice(0, -2);
      else if (w.endsWith('es')) w = w.slice(0, -2);
      else if (w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
    } else if (w.length === 4 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
    out.push(w);
  }
  return out;
}

export interface Hit {
  index: number;
  score: number;
  /** the block has every word of the query */
  all?: boolean;
}

/**
 * Does the word `w` of a page answer to the word `t` of a query? The same word; for a bare currency or percent sign any
 * amount with it ('£': "£14.19"); for a number the amount it is in ('14.19': "£14.19", "14.19€"; '359': "359.99").
 */
export function sameWord(w: string, t: string): boolean {
  if (w === t) return true;
  if (/^[\p{Sc}%]+$/u.test(t)) return w.includes(t);
  if (w.length <= t.length) return false;
  return w.replace(/^\p{Sc}+|[\p{Sc}%]+$/gu, '') === t || (w.includes('.') && w.split('.').includes(t));
}

/** BM25 over the page's blocks, plus a bonus for the query appearing verbatim. No model involved. */
export function rank(page: Page, query: string): Hit[] {
  const q = [...new Set(terms(query))];
  if (!q.length) return [];
  const docs = page.blocks.map((b) => (b.r === 'cookie' ? [] : terms(blockText(b))));
  const N = docs.length || 1;
  let total = 0;
  const df = new Map<string, number>();
  for (const d of docs) {
    total += d.length;
    for (const t of new Set(d)) if (q.includes(t)) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const avg = total / N || 1;
  const phrase = query.toLowerCase().trim();
  const hits: Hit[] = [];
  docs.forEach((d, index) => {
    if (!d.length) return;
    let score = 0;
    let matched = 0;
    for (const t of q) {
      let tf = 0;
      for (const w of d) if (sameWord(w, t) || (t.length >= 4 && w.startsWith(t))) tf++;
      if (!tf) continue;
      matched++;
      const n = df.get(t) ?? 1;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += (idf * tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * d.length) / avg));
    }
    if (!matched) return;
    score *= 0.5 + (0.5 * matched) / q.length; // prefer blocks that cover more of the query
    const b = page.blocks[index];
    if (phrase.length > 3 && blockText(b).toLowerCase().includes(phrase)) score *= 1.8;
    if (b.k === 'h') score *= 1.15;
    if (!isContent(b.r)) score *= 0.6;
    hits.push({ index, score, all: matched === q.length });
  });
  hits.sort((a, b) => b.score - a.score);
  return hits;
}

const RANKED = /^\s*\d{1,4}\.(?:\s|$)/;

/** a table row of more than one cell */
const cellular = (b: Block): boolean => b.i.some((x) => typeof x === 'string' && x.includes(' | '));

/** Columns of a table row of three or more: positive when half or more are figures, negative when none is, else 0. */
function figures(b: Block): number {
  const cells = blockText(b).split(' | ');
  if (cells.length < 3) return 0;
  const n = cells.filter((c) => /^[-+$€£]?\d[\d.,:/%-]*$/.test(c.trim())).length;
  return n * 2 >= cells.length ? cells.length : n ? 0 : -cells.length;
}

/** A long literal hit needs the passage containing it. Keep controls intact and never splice two passages together. */
function findExcerpt(b: Block, phrase: string): Block {
  if (!phrase || b.i.length !== 1 || typeof b.i[0] !== 'string' || b.g !== undefined || (b.k !== 'pre' && b.k !== 'q' && b.k !== 'p')) return b;
  const raw = b.i[0];
  if (b.k !== 'pre' && (raw.length < 165 || words(raw) <= 82)) return b;
  const lower = raw.toLowerCase();
  const at = lower.indexOf(phrase);
  // Case folding can change string offsets. In that case use the usual rendering.
  if (at < 0 || lower.length !== raw.length) return b;
  if (b.k === 'pre') {
    const lines = raw.split('\n');
    if (lines.length <= 20) return b;
    // Merge nearby windows, keeping distant hits in source order with explicit gaps.
    const excerpt: string[] = [];
    let next = 0;
    let omitted = 0;
    for (const [i, line] of lines.entries()) {
      if (!line.toLowerCase().includes(phrase)) continue;
      const from = Math.max(0, i - 5);
      if (from - next >= 6) {
        omitted += from - next;
        excerpt.push(`… (+${from - next} lines ${next ? 'between matches' : 'above'})`);
        next = from;
      }
      while (next < lines.length && next <= i + 5) excerpt.push(lines[next++]);
    }
    if (!next || omitted + lines.length - next < 6) return b;
    if (next < lines.length) excerpt.push(`… (+${lines.length - next} lines below)`);
    return { ...b, i: [excerpt.join('\n')] };
  }
  // Plain prose normally clips at word 70. Move the window only when the hit would be cut off.
  const end = at + phrase.length;
  if (words(raw.slice(0, end)) <= 70 || words(phrase) > 20) return b;
  const before = raw.slice(0, at).split(' ');
  const after = raw.slice(end).split(' ');
  const left = before.slice(-25).join(' ');
  const right = after.slice(0, 25).join(' ');
  return { ...b, i: ['… ' + left + raw.slice(at, end) + right + (after.length > 25 ? ' …' : '')] };
}

// Several searches in one program can match exactly the same rows (price, availability and a button).
// Compare what was actually shown, including context, warnings, gaps and control numbers. Keep this out
// of the saved session. A new call, page or partial result needs its own evidence.
const lastFind = new WeakMap<ViewState, { seq: number; page: Page; query: string; rows: number[]; lines: string[] }>();

export function renderFind(page: Page, st: ViewState, refs: Refs, query: string, budget: number, from = 1): Rendered & { partial?: boolean; miss?: boolean; match: 'all' | 'some' | 'none' | 'title' } {
  if (!Number.isSafeInteger(from) || from < 1) throw new AwError('bad_request', 'find from= needs a positive integer starting at 1');
  const checkRange = (total: number) => {
    if (from > 1 && from > total) {
      throw new AwError('bad_request', `find from=${from} is past the end (only ${total} ${total === 1 ? 'match' : 'matches'})`, 'Repeat the search without from= to start over');
    }
  };
  let hits = rank(page, query);
  const blocks = page.blocks;
  // Lines that hold the query word for word answer it; with any of those, lines that merely share words with it
  // (132 "timeout_ms" lines around one "dispatcher.audit.idle_timeout_ms") are left out and counted.
  let looser = 0;
  const phrase = query.toLowerCase().replace(/\s+/g, ' ').trim();
  // A title can be the only place a name appears. Label it so a title is never mistaken for body evidence.
  const title = titleText(page.title || '');
  if (phrase && title.toLowerCase() === phrase && !hits.some((h) => h.all)) {
    checkRange(1);
    const text = `1 match in the page title: ${title}`;
    return { text, tokens: estimateTokens(text), match: 'title' };
  }
  if (phrase.length > 3 && terms(query).length >= 2) {
    const exact = hits.filter((h) => blockText(blocks[h.index]).toLowerCase().includes(phrase));
    if (exact.length && exact.length < hits.length) {
      looser = hits.length - exact.length;
      hits = exact;
    }
  }
  checkRange(hits.length);
  if (!hits.length) {
    const heads = blocks.filter((b) => b.k === 'h').slice(0, 8).map((b) => blockText(b));
    let text = `no match for '${query}' on this page` + (heads.length ? '. Sections: ' + heads.join(' · ') : '');
    // a miss should not waste the call: show where the page's content starts
    const start: string[] = [];
    let room = Math.min(330, Math.max(100, budget) - estimateTokens(text) - 20);
    // from its title on: what stands above it (a score ticker, a banner) is on every page of the site
    const h1 = blocks.findIndex((b) => b.k === 'h' && (b.lv ?? 1) === 1 && isContent(b.r) && b.r !== 'dialog');
    for (const b of h1 > 0 ? blocks.slice(h1) : blocks) {
      if (!isContent(b.r) || b.r === 'dialog') continue;
      const line = renderLine(b, refs, { maxWords: 40, maxPreLines: 6 });
      const est = estimateTokens(line) + 1;
      if (est > room) break;
      room -= est;
      start.push(line);
    }
    if (start.length) text += '\nThe page starts:\n' + start.join('\n');
    return { text, tokens: estimateTokens(text), miss: true, match: 'none' };
  }
  const top = hits[0].score;
  // Most of the matches are rows of one list (search results that all carry the word): the score would pick rows from all
  // over it, so they are taken in the order of the page, after the few better matches outside it.
  const inList = new Map<number, number>();
  for (const h of hits) if (h.all && blocks[h.index].g !== undefined) inList.set(blocks[h.index].g!, (inList.get(blocks[h.index].g!) ?? 0) + 1);
  const [list, rows] = [...inList].sort((a, b) => b[1] - a[1])[0] ?? [];
  const inOrder = rows !== undefined && rows >= 8 && rows * 2 >= hits.length;
  if (inOrder) {
    const row = (h: Hit) => !!h.all && blocks[h.index].g === list;
    const outside = hits.filter((h) => !row(h));
    const better = outside.filter((h) => h.score >= hits[0].score * 0.5).slice(0, 6);
    hits = [...better, ...hits.filter(row).sort((a, b) => a.index - b.index), ...outside.filter((h) => !better.includes(h))];
  }
  // take the best hits that fit, with the heading above each and the header row of its table
  let left = Math.max(100, budget) - (from > 1 ? 28 : 20);
  const excerpts = new Map<number, Block>();
  const chosen = new Set<number>();
  const context = new Set<number>();
  const beside = new Set<number>();
  const hitAt = new Set(hits.map((h) => h.index));
  // Nearby matches walk back over the same table. Parse its cells at most once per search.
  const counts: number[] = [];
  const columnsAt = (i: number) => counts[i] ??= figures(blocks[i]);
  let previousRow: { index: number; columns: number; group: boolean } | undefined;
  const nWords = new Set(terms(query)).size;
  // Count only selected hits, after ranking and grouping. Context lines never advance the offset.
  const start = from - 1;
  let taken = 0;
  for (let i = start; i < hits.length; i++) {
    const h = hits[i];
    if (!start && h.score < top * 0.22 && taken >= 3 && !(inOrder && h.all && blocks[h.index].g === list)) break;
    const b = blocks[h.index];
    const excerpt = findExcerpt(b, phrase);
    if (excerpt !== b) excerpts.set(h.index, excerpt);
    let est = estimateTokens(renderLine(excerpt, DUMMY, { maxWords: 70 })) + 1;
    const ctx: number[] = [];
    const near: number[] = [];
    for (let j = h.index - 1; j >= 0 && j >= h.index - 40; j--) {
      if (blocks[j].k === 'h') {
        if (!chosen.has(j) && !context.has(j)) ctx.push(j);
        break;
      }
    }
    // the detail row of a ranked item ("92 points by x | 32 comments") is read with its numbered title row
    if (b.g !== undefined && h.index > 0 && blocks[h.index - 1].g === b.g && !RANKED.test(blockText(b)) && RANKED.test(blockText(blocks[h.index - 1])) && !chosen.has(h.index - 1) && !context.has(h.index - 1)) ctx.push(h.index - 1);
    if (b.g !== undefined && !b.hd) {
      const columns = b.k === 'row' ? columnsAt(h.index) : 0;
      let group = b.k !== 'row' || !cellular(b);
      // With the same header rules, the prior match already included any context above it.
      // Still inspect that row and everything between, including any new group label.
      const stop = previousRow && previousRow.index < h.index && previousRow.columns === columns && previousRow.group === group ? previousRow.index : 0;
      previousRow = { index: h.index, columns, group };
      for (let j = h.index - 1; j >= stop && blocks[j].g === b.g; j--) {
        // the name of the group of rows it is in ("Men, 20 years and over" across the table): the same row name comes back in each
        if (!cellular(blocks[j])) {
          if (!group && terms(blockText(blocks[j])).length <= 12) {
            if (!chosen.has(j) && !context.has(j)) ctx.push(j);
            group = true;
          }
          continue;
        }
        // a header row, or in a table that marks none: the last row of words above a row of figures ("bench | MIN | PTS")
        if (blocks[j].hd || (columns && columnsAt(j) === -columns)) {
          if (!chosen.has(j) && !context.has(j)) ctx.push(j);
          break;
        }
      }
    }
    // a line that is only the words asked for ("Final" on a scoreboard, a "Duration" label) says nothing alone: what it
    // is about is beside it, the two lines above (below a heading: three under it) and the one below
    if (terms(blockText(b)).length <= nWords && isContent(b.r)) {
      const head = b.k === 'h';
      const take = (from: number, by: 1 | -1, n: number) => {
        for (let j = from + by; n > 0 && blocks[j] && blocks[j].r === b.r && blocks[j].k !== 'h' && !hitAt.has(j); j += by, n--) if (!chosen.has(j) && !context.has(j)) near.push(j);
      };
      if (!head) take(h.index, -1, 2);
      take(h.index, 1, head ? 3 : 1);
    }
    for (const j of ctx) est += estimateTokens(renderLine(blocks[j], DUMMY)) + 1;
    const extra = near.reduce((n, j) => n + estimateTokens(renderLine(blocks[j], DUMMY, { maxWords: 40 })) + 1, 0);
    if (est + extra <= left && extra <= 160) {
      est += extra;
      for (const j of near) beside.add(j);
    }
    if (est > left) {
      if (taken === 0) {
        chosen.add(h.index);
        taken++;
      }
      break;
    }
    left -= est;
    chosen.add(h.index);
    for (const j of ctx) context.add(j);
    taken++;
    if (taken >= 40) break;
  }
  const order = [...new Set([...chosen, ...context, ...beside])].sort((a, b) => a - b);
  // A short query that no line holds whole (a product name, say) is a miss, however close the closest lines look:
  // "1 match" over a different product has sent agents after the wrong thing.
  const partial = !looser && nWords >= 2 && nWords <= 4 && !hits.some((h) => h.all);
  const end = start + taken;
  const more = end < hits.length;
  const range = start ? `${taken === 1 ? from : from + '-' + end} of ` : '';
  const howMany = start ? ` ${range}${hits.length}` : more ? ` ${taken} of ${hits.length}` : '';
  const shown = !start && more ? `, ${inOrder ? 'first' : 'best'} ${taken} shown` : '';
  const omitted = looser ? ` (word for word; ${looser} looser ${looser === 1 ? 'match' : 'matches'} left out)` : '';
  const summary = partial
    ? `no line on this page has all of '${query}'; closest${howMany}`
    : `${range}${hits.length} ${hits.length === 1 ? 'match' : 'matches'} for '${query}'${shown}${omitted}`;
  const match = hits.slice(start, end).some((h) => h.all) ? 'all' : 'some';
  const warning = start && !partial && match === 'some' ? ' (only partial matches in this batch)' : '';
  const out = [summary + warning + (more ? ` (next: from=${end + 1})` : '') + ':'];
  // Two rows of a list side by side read as neighbours, and the last one as the end: what is left out of it is counted.
  const shownRows = new Map<number, number>();
  const size = new Map<number, number>();
  for (const b of blocks) if (b.g !== undefined && !b.hd) size.set(b.g, (size.get(b.g) ?? 0) + 1);
  // (a list of a few links is not taken for a list of results)
  for (const i of order) if (blocks[i].g !== undefined && !blocks[i].hd && size.get(blocks[i].g!)! >= 6) shownRows.set(blocks[i].g!, (shownRows.get(blocks[i].g!) ?? 0) + 1);
  const leftOut = (from: number, to: number): number => {
    let n = 0;
    for (let j = from; j < to; j++) if (blocks[j].g !== undefined && !blocks[j].hd && (shownRows.get(blocks[j].g!) ?? 0) >= 2) n++;
    return n;
  };
  const rowsMark = (n: number) => `… +${n} ${n === 1 ? 'row' : 'rows'}`;
  // Setup guides often repeat an entire configuration under different client headings. Keep the
  // headings and each occurrence in place. Only equal, complete fenced blocks can share a label.
  const examples = new Map<string, { at: number; label?: number }>();
  let labels = 0;
  let lastI = -2;
  for (const i of order) {
    const b = blocks[i];
    const gap = i === lastI + 1 ? 0 : leftOut(Math.max(0, lastI + 1), i);
    if (gap) out.push(rowsMark(gap));
    else if (lastI >= 0 && i !== lastI + 1 && !(context.has(lastI) && !chosen.has(lastI))) out.push('…');
    let line = renderLine(excerpts.get(i) ?? b, refs, { maxWords: 70 });
    if (b.k === 'pre' && line.length >= 100 && !excerpts.has(i)) {
      const first = examples.get(line);
      if (!first) examples.set(line, { at: out.length });
      else {
        if (!first.label) {
          first.label = ++labels;
          out[first.at] = `(code ${first.label})\n${line}`;
        }
        line = `(same as code ${first.label})`;
      }
    }
    out.push(line);
    if (!excerpts.has(i)) markSeen(st, b);
    lastI = i;
  }
  const below = leftOut(lastI + 1, blocks.length);
  if (below) out.push(rowsMark(below));
  if (!partial && taken > 1 && query.length <= 80) {
    const previous = lastFind.get(st);
    const rows = order.filter((i) => chosen.has(i));
    if (
      previous && previous.seq === st.seq && previous.page === page &&
      previous.rows.length === rows.length && rows.every((i, j) => previous.rows[j] === i) &&
      previous.lines.length === out.length && out.every((s, j) => !j || previous.lines[j] === s)
    ) {
      const note = `(same lines as '${lineText(previous.query)}' above)`;
      if (estimateTokens(out.slice(1).join('\n')) > estimateTokens(note)) out.splice(1, out.length, note);
    } else {
      lastFind.set(st, { seq: st.seq, page, query, rows, lines: out });
    }
  }
  const text = out.join('\n');
  return { text, tokens: estimateTokens(text), partial, match };
}

/** Links whose label or URL matches, with their URLs: the only place URLs are spelled out. */
export function renderLinks(page: Page, refs: Refs, query: string | undefined, budget: number): Rendered {
  const q = query ? terms(query) : [];
  const seen = new Set<string>();
  const out: string[] = [];
  let left = Math.max(100, budget) - 20;
  let more = 0;
  for (const b of page.blocks) {
    for (const x of b.i) {
      if (typeof x === 'string' || x.k !== 'link' || !x.href || seen.has(x.f)) continue;
      if (q.length) {
        const hay = (x.l + ' ' + x.href).toLowerCase();
        if (!q.every((t) => hay.includes(t))) continue;
      }
      seen.add(x.f);
      const line = `[${x.l}]${refs.of(x)} ${x.href}`;
      const est = estimateTokens(line) + 1;
      if (est > left) {
        more++;
        continue;
      }
      left -= est;
      out.push(line);
    }
  }
  if (!out.length && !more) out.push(query ? `no links match '${query}'` : 'no links on this page');
  if (more) out.push(`… +${more} more links`);
  const text = out.join('\n');
  return { text, tokens: estimateTokens(text) };
}

export { actText };
