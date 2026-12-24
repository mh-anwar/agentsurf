// read('fs.readFile'): an entry of the open page before it is an address.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';
import { entryRange } from '../src/render.ts';
import type { RuntimeImpl } from '../src/runtime.ts';
import type { Page } from '../src/types.ts';

const PYTHON = `<!doctype html><title>subprocess</title><main><h1>subprocess</h1><p>Use subprocess.run() for most things.</p><h2>Using it</h2><dl>
<dt id="subprocess.run">subprocess.run(args, *, check=False)</dt><dd><p>Run the command described by args.</p><p>If check is true, a failure raises.</p></dd>
<dt id="subprocess.PIPE">subprocess.PIPE</dt><dd><p>Special value for a pipe.</p></dd></dl><h2>Popen Objects</h2><dl>
<dt id="subprocess.Popen.wait">Popen.wait(timeout=None)</dt><dd><p>Wait for the child.</p></dd><dt id="subprocess.Popen.poll">Popen.poll()</dt><dd><p>Check the child.</p></dd></dl></main>`;
const NODE = `<!doctype html><title>fs</title><nav><ul><li><a href="#a">fs.readFile(path, callback)</a></li></ul></nav><main><h1>File system</h1><p>Intro.</p><h2>Callback API</h2>
<h3>fs.readFile(path[, options], callback)</h3><p>Reads the entire contents of a file.</p><h4>Performance</h4><p>It is chunked.</p><h3>fs.readFileSync(path)</h3><p>Returns the contents.</p><h3>server.port</h3><p>Default: 5173</p></main>`;

let srv: Server;
let rt: RuntimeImpl;
let base = '';
let n = 0;
before(async () => {
  const pages: Record<string, string> = { '/python': PYTHON, '/node': NODE };
  srv = createServer((q, r) => void r.writeHead(pages[q.url!] ? 200 : 404, { 'content-type': 'text/html' }).end(pages[q.url!] ?? 'no')).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  rt = await createAgentsurf({ store: 'memory:', atlas: false, chrome: false, ghost: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0' } });
});
after(async () => {
  await rt?.close();
  srv?.close();
});
const run = (path: string, steps: string) => rt.run(`s${++n}`, `open('${base}${path}'); ${steps}`, { interactive: true, budget: 3000 });

test('read(dotted name): the entry with that signature, up to the next one', async () => {
  const py = await run('/python', "read('subprocess.run')");
  assert.ok(py.ok, py.text);
  assert.match(py.text, /subprocess\.run\(args[\s\S]*a failure raises/);
  assert.doesNotMatch(py.text, /Use subprocess\.run\(\)|Special value|Popen Objects/);
  assert.match(py.text, /as an address it is read\('https:\/\/subprocess\.run'\)/);
  // the module is left out in the page's own signature
  const wait = (await run('/python', "read('subprocess.Popen.wait')")).text;
  assert.match(wait, /Wait for the child/);
  assert.doesNotMatch(wait, /Check the child/);
  const node = (await run('/node', "read('fs.readFile')")).text;
  assert.match(node, /entire contents[\s\S]*chunked/);
  assert.doesNotMatch(node, /Returns the contents|Intro/);
  assert.match((await run('/node', "read('server.port')")).text, /Default: 5173/);
});

test('read(address) and read(section) are what they were', async () => {
  assert.match((await run('/node', `read('${base}/python')`)).text, /Use subprocess\.run\(\)/);
  assert.match((await run('/node', "read('Callback API')")).text, /entire contents[\s\S]*Returns the contents/);
  // a heading that only names a site does not keep read('example.com') from opening it; a mention in a text never does
  const block = (k: string, text: string) => ({ k, lv: 2, r: 'main', i: [text], hx: text });
  const page = { blocks: [block('h', 'example.com'), block('p', 'See fs.open for more.'), block('p', 'subprocess.run is a domain')] } as unknown as Page;
  for (const name of ['example.com', 'fs.open', 'subprocess.run']) assert.equal(entryRange(page, name), undefined, name);
});
