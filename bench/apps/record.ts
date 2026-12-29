import { existsSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { cache, live } from './set.ts';

// A recording reverse proxy with a static request planner. Never follow a
// document's links, redirects or requests to a different origin.
async function record(name: string, url: URL) {
  const file = join(cache, name + '.json');
  if (existsSync(file)) return;
  const entries = new Map<string, { type: string, data: string }>();
  async function proxy(request: Request): Promise<Response> {
    const u = new URL(request.url);
    if (u.origin !== url.origin || request.method !== 'GET') throw Error('outside recording scope');
    const key = u.pathname + u.search;
    const hit = entries.get(key);
    if (hit) return new Response(Buffer.from(hit.data, 'base64'), { headers: { 'content-type': hit.type } });
    const r = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: { 'user-agent': 'agentsurf-bench/1.0 (+https://github.com/mh-anwar/agentsurf)' } });
    if (!r.ok) throw Error(String(r.status));
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of r.body!) {
      size += chunk.length;
      if (size > 5000000) throw Error('over 5 MB');
      chunks.push(chunk);
    }
    const data = Buffer.concat(chunks);
    const type = r.headers.get('content-type') ?? 'text/plain';
    entries.set(key, { type, data: data.toString('base64') });
    return new Response(data, { headers: { 'content-type': type } });
  }
  const html = await (await proxy(new Request(url))).text();
  if (!/<html|<!doctype/i.test(html) || /<title>Just a moment|cf-chl-/i.test(html)) throw Error('not a public HTML page');
  const assets = new Set<string>();
  function walk(n: DefaultTreeAdapterMap['node']) {
    if ('attrs' in n) {
      const a = Object.fromEntries(n.attrs.map(x => [x.name, x.value]));
      const src = n.tagName === 'script' ? a.src : n.tagName === 'link' && /^(stylesheet|modulepreload)$/.test(a.rel) ? a.href : null;
      if (src && URL.canParse(src, url)) {
        const u = new URL(src, url);
        if (u.origin === url.origin && !u.username && !u.password && u.pathname !== url.pathname) assets.add(u.pathname + u.search);
      }
    }
    if ('childNodes' in n) n.childNodes.forEach(walk);
  }
  walk(parse(html));
  const missing: string[] = [];
  for (const path of [...assets].slice(0, 24)) {
    const u = new URL(path, url);
    if (u.origin === url.origin) await proxy(new Request(u)).catch(() => missing.push(path));
  }
  writeFileSync(file + '.tmp', JSON.stringify({ url, at: new Date(), missing, entries: Object.fromEntries(entries) }));
  renameSync(file + '.tmp', file);
  console.log(name, entries.size, 'responses');
}
mkdirSync(cache, { recursive: true });
const queue = Object.entries(live);
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let item; (item = queue.shift());) {
    const [name, path] = item;
    await record(name, new URL('https://' + path)).catch(e => { console.error(name, e.message, e.cause?.message); process.exitCode = 1; });
  }
}));
