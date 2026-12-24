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
