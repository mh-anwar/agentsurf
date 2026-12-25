// Split tasks so that no site is visited by two shards: parallel runs must not look like a crawl to a
// site, or slow each other there.

/** The registrable domain of a start URL: Google Search and Google Maps are one site to a rate limiter. */
export function siteGroup(url: string): string {
  const parts = new URL(url).hostname.split('.');
  const second = parts.length > 2 && /^(co|com|org|net|ac|gov)$/.test(parts.at(-2)!) && parts.at(-1)!.length === 2;
  return parts.slice(second ? -3 : -2).join('.');
}

/** `n` lists of site groups, balanced by task count. The same tasks and `n` always give the same split. */
export function assignShards(tasks: { web: string }[], n: number): string[][] {
  const count = new Map<string, number>();
  for (const t of tasks) count.set(siteGroup(t.web), (count.get(siteGroup(t.web)) ?? 0) + 1);
  const shards = Array.from({ length: n }, () => ({ load: 0, sites: [] as string[] }));
  for (const [site, c] of [...count].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))) {
    const s = shards.reduce((a, b) => (b.load < a.load ? b : a));
    s.load += c;
    s.sites.push(site);
  }
  return shards.map((s) => s.sites);
}

/**
 * Do every item, `n` at a time and in order, but never two of the same `group` at once: the next item whose group is
 * free is taken. The first error stops new items; those under way are finished before it is thrown.
 */
export async function inParallel<T>(items: T[], n: number, group: (x: T) => string, work: (x: T) => Promise<void>): Promise<void> {
  const todo = [...items];
  const busy = new Map<string, Promise<void>>();
  let failed: { e: unknown } | undefined;
  while (!failed && (todo.length || busy.size)) {
    for (let i = 0; busy.size < n && i < todo.length; ) {
      const g = group(todo[i]!);
      if (busy.has(g)) {
        i++;
        continue;
      }
      const [item] = todo.splice(i, 1);
      busy.set(g, work(item!).catch((e) => void (failed ??= { e })).then(() => void busy.delete(g)));
    }
    await Promise.race(busy.values());
  }
  await Promise.all(busy.values());
  if (failed) throw failed.e;
}
