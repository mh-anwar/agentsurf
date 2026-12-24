// Preview the built site: node site/build.mjs && node site/serve.mjs [port]   (then open /agentsurf/)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, join, normalize } from 'node:path';

const ROOT = fileURLToPath(new URL('_site', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.xml': 'application/xml' };
const port = Number(process.argv[2] ?? 8099);
createServer(async (req, res) => {
  const path = normalize(decodeURI(new URL(req.url, 'http://x').pathname)).replace(/^\/agentsurf(?=\/)/, '');
  const file = join(ROOT, path.endsWith('/') ? `${path}index.html` : path);
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'text/plain; charset=utf-8' }).end(body);
  } catch {
    res.writeHead(404, { 'content-type': TYPES['.html'] }).end(await readFile(join(ROOT, '404.html')).catch(() => 'not found'));
  }
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/agentsurf/`));
