import { fork } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { DEFAULT_LIMITS } from '../../src/engines/ghost/protocol.ts';

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    dom: { type: 'string', default: 'own' },
    jobs: { type: 'string', default: '6' },
    timeout: { type: 'string', default: '15000' },
    out: { type: 'string' },
    diff: { type: 'boolean' },
    list: { type: 'boolean' },
  },
});
type Result = { file: string; tests: [string, number, string?][]; status: string };
if (args.diff) {
  const [left, right] = positionals.map((path) => {
    const rows: Result[] = JSON.parse(readFileSync(path, 'utf8'));
    return new Map(rows.flatMap((r) => r.tests.map(([name, status]) => [r.file + ' ' + name, status] as const)));
  });
  for (const [key, status] of left) {
    if (right.has(key) && (status === 0) !== (right.get(key) === 0)) console.log(status === 0 ? '<' : '>', key);
  }
  process.exit();
}
const dom = args.dom;
const timeout = Number(args.timeout);
if (!['own', 'jsdom'].includes(dom) || !(timeout > 0) || !(Number(args.jobs) >= 1)) throw Error('Invalid options');
const root = realpathSync(homedir() + '/.cache/agentsurf-bench/wpt');
const groups = [
  ...['nodes', 'events', 'collections', 'traversal', 'ranges', 'lists', 'abort'].map((d) => 'dom/' + d),
  'html/dom',
  'html/semantics/forms',
  'html/semantics/scripting-1',
  'html/semantics/interactive-elements',
  'html/syntax/parsing',
  'html/webappapis/dynamic-markup-insertion',
  'html/browsers/history',
  'custom-elements',
  'shadow-dom',
  'css/selectors',
  'css/css-cascade',
  'domparsing',
  'url',
  'encoding',
  'streams',
  'xhr/formdata',
  'FileAPI',
  'webstorage',
];
function read(file: string) {
  const path = realpathSync(resolve(root, file));
  if (!path.startsWith(root + '/') || path.includes('/.git/')) throw Error('outside fixtures');
  return readFileSync(path);
}
function eligible(file: string) {
  if (positionals.length && !positionals.some((p) => file.includes(p))) return false;
  if (!/\.(html?|(?:any|window)\.js)$/.test(file) || /\/(resources|support|crashtests)\/|\.sub\.|idlharness|[-.]manual\./.test(file))
    return false;
  if (file.startsWith('encoding/') && !/encoding\/(?:utf-?8|api-surrogates|api-basics|encodeInto|textdecoder-|textencoder-)/i.test(file))
    return false;
  if (file.startsWith('css/css-cascade/') && !/parsing|syntax|cssom|invalid-name/.test(file)) return false;
  const src = read(file).toString();
  if (file.endsWith('.html') || file.endsWith('.htm')) {
    if (!src.includes('/resources/testharness.js') || src.includes('resources/test.js" data-run-type=')) return false;
  } else if (/META:\s*global=/.test(src) && !/META:\s*global=.*\bwindow\b/.test(src)) return false;
  // Some WPT helpers create frames for the caller.
  if (/\b(?:testInIFrame|newIFrame|newRenderedHTMLDocument|RemoteContextHelper)\s*\(/.test(src)) return false;
  return !/testdriver|test_driver|\.py\b|\.sub\.js|\b(?:SharedWorker|Worker|WebSocket|EventSource|XMLHttpRequest)\s*\(|window\.open\s*\(|<iframe\b|createElement\(['"]iframe|\b(?:offset|client|scroll)(?:Width|Height|Left|Top)|get(?:BoundingClientRect|ClientRects)\(/i.test(
    src,
  );
}
const files = groups
  .flatMap((g) =>
    readdirSync(root + '/' + g, { recursive: true, encoding: 'utf8' })
      .map((f) => g + '/' + f)
      .filter(eligible),
  )
  .sort();
if (args.list) {
  console.log(files.join('\n'));
  process.exit();
}
const callback = `
;setup({output:false});
add_completion_callback((tests, status) => sessionStorage.setItem('__wpt', JSON.stringify({
  status: String(status.status) + (status.message ? ' ' + String(status.message).slice(0,240) : ''), tests: tests.map(t => t.status === 0 ? [t.name,0] : [t.name,t.status,String(t.message).slice(0,240)])
})));
`;
const server = createServer((req, res) => {
  try {
    const file = decodeURIComponent(new URL(req.url!, 'http://127.0.0.1').pathname.slice(1));
    const data = read(file);
    res.setHeader(
      'Content-Type',
      file.endsWith('.js')
        ? 'text/javascript'
        : file.endsWith('.css')
          ? 'text/css'
          : file.endsWith('.json')
            ? 'application/json'
            : 'text/html',
    );
    if (file === 'resources/testharness.js') return res.end(data.toString() + callback);
    if (file === 'resources/testharnessreport.js') return res.end();
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
async function run(file: string): Promise<Result> {
  const path = origin + '/' + file;
  let html = Buffer.from(await (await fetch(path)).arrayBuffer());
  // Some files select the configuration entirely from location.search.
  const variant = /<meta\s+name=["']?variant["']?\s+content=["']([?#][^"']*)/i.exec(html.toString())?.[1];
  const url = path + (variant || '');
  if (file.endsWith('.js')) {
    const scripts = [...html.toString().matchAll(/^\/\/\s*META:\s*script=(\S+)/gm)].map((m) => m[1]);
    html = Buffer.from(
      '<!doctype html><meta charset=utf-8><body>' +
        ['/resources/testharness.js', ...scripts, '/' + file]
          .map((s) => '<script src="' + s.replaceAll('"', '&quot;') + '"></script>')
          .join(''),
    );
  }
  return new Promise((done) => {
    const child = fork(new URL('../../src/engines/ghost/child.ts', import.meta.url), [], {
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: { NODE_ENV: 'production', AGENTSURF_GHOST_DOM: dom },
      execArgv: [
        '--permission',
        '--experimental-vm-modules',
        '--max-old-space-size=256',
        ...['src', 'node_modules', 'package.json'].map((p) => '--allow-fs-read=' + resolve(p)),
      ],
    });
    let settled = false;
    const timer = setTimeout(() => finish('timeout'), timeout);
    function finish(status: string, tests: Result['tests'] = []) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      done({ file, status, tests });
    }
    child.once('exit', (code) => finish('exit ' + code));
    child.on('error', (e) => finish(String(e)));
    child.on('message', async (m: any) => {
      if (!m || settled) return;
      if (m.t === 'ready')
        child.send({
          t: 'load',
          id: 1,
          url,
          html,
          contentType: 'text/html;charset=utf-8',
          status: 200,
          referrer: '',
          userAgent: 'Mozilla/5.0',
          cookie: '',
          local: {},
          session: {},
          idBase: 1,
          styles: true,
          limits: DEFAULT_LIMITS,
          budgetMs: timeout,
        });
      if (m.t === 'net') {
        const reply = { t: 'netr', rid: m.rid };
        try {
          if (typeof m.url !== 'string' || new URL(m.url).origin !== origin || m.method !== 'GET') throw Error();
          const r = await fetch(m.url, { redirect: 'error' });
          const body = Buffer.from(await r.arrayBuffer());
          if (child.connected) child.send({ ...reply, url: r.url, status: r.status, headers: [...r.headers], body });
        } catch {
          if (child.connected) child.send({ ...reply, error: 'unavailable fixture' });
        }
      }
      if (m.t === 'res') {
        try {
          const result = JSON.parse(m.session.__wpt);
          if (
            typeof result.status !== 'string' ||
            !Array.isArray(result.tests) ||
            !result.tests.every((t: unknown) => Array.isArray(t) && typeof t[0] === 'string' && Number.isInteger(t[1]))
          )
            throw Error();
          finish(result.status, result.tests);
        } catch {
          finish(String(m.escalate || m.events?.[0] || m.error || 'no callback'));
        }
      }
    });
  });
}
console.error(dom, files.length, 'files');
const rows: Result[] = [];
let next = 0;
await Promise.all(
  Array.from({ length: Number(args.jobs) }, async () => {
    while (next < files.length) {
      rows.push(await run(files[next++]));
      if (rows.length % 100 === 0) console.error(rows.length);
    }
  }),
);
server.close();
writeFileSync(args.out ?? dom + '.json', JSON.stringify(rows.sort((a, b) => a.file.localeCompare(b.file))));
console.log('directory  passed/tests  harness OK/files');
for (const group of [...groups, 'total']) {
  const part = rows.filter((r) => group === 'total' || r.file.startsWith(group + '/'));
  if (!part.length) continue;
  const tests = part.flatMap((r) => r.tests);
  console.log(
    group,
    tests.filter((t) => !t[1]).length + '/' + tests.length,
    part.filter((r) => r.status === '0').length + '/' + part.length,
  );
}
