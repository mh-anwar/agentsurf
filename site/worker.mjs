// The website's server: static files, and the count of installs (docs/TELEMETRY.md). A message adds one to a daily
// total in D1. Nothing about the sender is stored or logged.
const VIA = ['mcp', 'cli'];
const OS = ['linux', 'darwin', 'win32', 'freebsd', 'openbsd', 'android', 'sunos', 'aix'];
const whole = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;

/** the row a message counts for, or null when it is not one of ours */
export function rowOf(m) {
  if (!m || typeof m !== 'object') return null;
  if (m.kind !== 'install' && m.kind !== 'active') return null;
  if (typeof m.version !== 'string' || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(m.version)) return null;
  if (!VIA.includes(m.via) || !whole(m.node, 99) || !whole(m.age, 13) || typeof m.week !== 'boolean' || typeof m.month !== 'boolean') return null;
  return [m.kind, m.version, OS.includes(m.os) ? m.os : 'other', m.node, m.via, +m.week, +m.month, m.age];
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/v1/ping') return env.ASSETS.fetch(request);
    const answer = (status) => new Response(null, { status, headers: { 'cache-control': 'no-store' } });
    if (request.method !== 'POST') return answer(405);
    if (Number(request.headers.get('content-length') ?? 0) > 1000) return answer(413);
    const { success } = await env.FLOOD.limit({ key: request.headers.get('cf-connecting-ip') ?? '' });
    if (!success) return answer(429);
    let row = null;
    try {
      const text = await request.text();
      if (text.length <= 1000) row = rowOf(JSON.parse(text));
    } catch {}
    if (!row) return answer(400);
    await env.COUNTS.prepare(
      'INSERT INTO pings (day, kind, version, os, node, via, week, month, age, n) VALUES (date(), ?, ?, ?, ?, ?, ?, ?, ?, 1) ON CONFLICT DO UPDATE SET n = n + 1',
    ).bind(...row).run();
    return answer(204);
  },
};
