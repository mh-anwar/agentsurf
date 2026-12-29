import { createServer } from 'node:http';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, extname } from 'node:path';
import { once } from 'node:events';
import { startFarm } from '../sites/farm.ts';
import { cache, directory, live, todos, extras, farmPaths } from './set.ts';

export type Page = { name: string, group: 'apps' | 'live' | 'farm', url: string };
const types: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json' };
const ember = '/examples/emberjs/todomvc/dist/';
export async function serve(only: string[]) {
  const pages: Page[] = [];
  const closes: (() => Promise<void>)[] = [];
  const wanted = (group: string, name: string) => !only.length || only.includes(group) || only.includes(name);
  async function host(name: string, group: 'apps' | 'live') {
    if (!wanted(group, name)) return;
    const tape = group === 'live' ? JSON.parse(readFileSync(join(cache, name.slice(5) + '.json'), 'utf8')) : null;
    const root = todos.includes(name) ? directory(name) : join(cache, name);
    if (!tape && !existsSync(join(root, 'index.html'))) throw Error('missing ' + name + ', run setup.ts');
    const server = createServer((req, res) => {
      try {
        const u = new URL(req.url!, 'http://127.0.0.1');
        if (tape) {
          const entry = tape.entries[u.pathname + u.search];
          if (entry) return void res.writeHead(200, { 'content-type': entry.type }).end(Buffer.from(entry.data, 'base64'));
        } else {
          if (name === 'htmx' && u.pathname === '/clicked' && req.method === 'POST')
            return void res.writeHead(200, { 'content-type': 'text/html' }).end('<p>Received click</p>');
          const prefix = name === 'emberjs' ? ember : '/';
          if (!u.pathname.startsWith(prefix)) return void res.writeHead(404).end();
          const file = realpathSync(join(root, u.pathname.slice(prefix.length) || 'index.html'));
          if (file.startsWith(root + '/') && Object.hasOwn(types, extname(file))) {
            const bytes = readFileSync(file);
            return void res.writeHead(200, { 'content-type': types[extname(file)] + '; charset=utf-8' }).end(bytes);
          }
        }
      } catch {}
      res.writeHead(404).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    closes.push(() => new Promise(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
    const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
    const path = tape ? new URL(tape.url).pathname + new URL(tape.url).search : name === 'emberjs' ? ember : '/';
    pages.push({ name, group, url: origin + path });
  }
  try {
    for (const name of [...todos, ...extras]) await host(name, 'apps');
    for (const name of Object.keys(live)) await host('live-' + name, 'live');
    const paths = farmPaths.filter(p => wanted('farm', p));
    if (paths.length) {
      const farm = await startFarm({ seed: 7 });
      closes.push(() => farm.close());
      for (const path of paths) pages.push({ name: path, group: 'farm', url: farm.url + path });
    }
    return { pages, close: () => Promise.all(closes.map(f => f())) };
  } catch (error) {
    await Promise.all(closes.map(f => f()));
    throw error;
  }
}
