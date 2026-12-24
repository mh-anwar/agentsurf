// Prepare a taught store for one run: move it to another port of the farm, or make its trails outdated.
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export function spoil(db: string, o: { from: string; to: string; stale: boolean }): void {
  if (!existsSync(db)) return;
  const d = new DatabaseSync(db);
  if (o.from !== o.to) d.prepare('UPDATE OR REPLACE aw_kv SET k = replace(k, ?, ?)').run(o.from, o.to);
  void o.stale;
  d.close();
}
