// Tables with a frozen first column are often two tables side by side: the names in one, the numbers in the other,
// lined up only by eye (box scores, standings, spreadsheets-like grids). Read one after the other, a row's numbers
// have lost their name. joinFrozenTables() puts the second table's cells back on the rows of the first.

import { text, type LNode } from './tree.ts';

const CONTROLS = new Set(['a', 'button', 'input', 'select', 'textarea', 'img', 'svg']);

/** something a reader would see: text or a control */
function shows(n: LNode): boolean {
  if (n.t === '#text') return !!n.x?.trim();
  if (n.h || n.sr) return false;
  return CONTROLS.has(n.t) || !!n.c?.some(shows);
}

/** The table that is all `n` shows (through any number of wrappers), if so. */
function soleTable(n: LNode): LNode | undefined {
  for (let x: LNode | undefined = n; x; ) {
    if (x.t === 'table') return x;
    if (x.t === '#text' || x.h || x.t === 'tr' || x.t === 'li') return undefined;
    const seen: LNode[] = (x.c ?? []).filter(shows);
    if (seen.length !== 1) return undefined;
    x = seen[0];
  }
  return undefined;
}

/** The rows of a plain table; undefined when it holds another table. */
function rowsOf(table: LNode): LNode[] | undefined {
  const rows: LNode[] = [];
  const visit = (n: LNode): boolean => {
    for (const c of n.c ?? []) {
      if (c.h) continue;
      if (c.t === 'tr') {
        if (holdsTable(c)) return false;
        rows.push(c);
      } else if (c.t === 'thead' || c.t === 'tbody' || c.t === 'tfoot') {
        if (!visit(c)) return false;
      }
    }
    return true;
  };
  return visit(table) ? rows : undefined;
}

const holdsTable = (n: LNode): boolean => !!n.c?.some((c) => c.t === 'table' || holdsTable(c));
const cells = (tr: LNode): LNode[] => (tr.c ?? []).filter((c) => (c.t === 'td' || c.t === 'th') && !c.h);

/** Joins such pairs in place (a second call finds nothing left to do). */
export function joinFrozenTables(n: LNode): void {
  const kids = n.c;
  if (!kids || n.h) return;
  if (kids.length > 1 && n.t !== 'tr') {
    const seen = kids.filter(shows);
    for (let i = 0; i + 1 < seen.length; i++) {
      const left = soleTable(seen[i]);
      const right = left && soleTable(seen[i + 1]);
      if (!left || !right) continue;
      const a = rowsOf(left);
      const b = rowsOf(right);
      if (!a || !b || a.length < 2 || a.length !== b.length) continue;
      // names on the left (one or two columns, with text on most rows), several columns on the right
      if (Math.max(...a.map((r) => cells(r).length)) > 2 || Math.max(...b.map((r) => cells(r).length)) < 2) continue;
      if (a.filter((r) => text(r).trim()).length < a.length * 0.6) continue;
      a.forEach((r, k) => (r.c ??= []).push(...cells(b[k])));
      kids.splice(kids.indexOf(seen[i + 1]), 1);
      seen.splice(i + 1, 1);
    }
  }
  for (const c of kids) if (c.c) joinFrozenTables(c);
}
