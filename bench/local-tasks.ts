// node bench/local-tasks.ts — one run() counts as one call. Bytes measure text returned to the agent.
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentsurf } from '../src/index.ts';

const fields = Array.from({ length: 20 }, (_, i) => 'Item ' + (i + 10));
const csv = 'fruit,count\npear,3\n';
const site = createServer((req, res) => {
  const { pathname, searchParams } = new URL(req.url!, 'http://localhost');
  if (pathname === '/fruit.csv') return void res.writeHead(200, { 'Content-Type': 'text/csv' }).end(csv);
  res.setHeader('Content-Type', 'text/html');
  switch (pathname) {
    case '/search': return void res.end(searchParams.get('q') === 'pear' ? 'Three pears' :
      '<form><label>Fruit<input name=q></label><button>Search</button></form>');
    case '/form': return void res.end(fields.every((_, i) => searchParams.get('f' + i) === String(i)) ? 'All items recorded' :
      '<form>' + fields.map((label, i) => `<label>${label}<input name=f${i}></label>`).join('') + '<button>Save</button></form>');
    case '/table': {
      const n = Number(searchParams.get('page') || 1);
      return void res.end(`<table><tr><th>Lot</th><th>Count</th></tr><tr><td>Lot ${n}</td><td>${n * 17}</td></tr></table>
        <a href="?page=${n + 1}">Next</a>`);
    }
    case '/dialog': return void res.end(`<button onclick="document.querySelector('dialog').showModal()">Preview file transfer</button>
      <dialog>Selected documents<button onclick="this.parentNode.close();document.body.textContent='Preview closed'">Close</button></dialog>`);
    case '/slow': return void setTimeout(() => res.end('<p>Stock ready</p>'), 350);
    case '/download': return void res.end('<a href="/fruit.csv">Inventory</a>');
    default: res.writeHead(404).end();
  }
});
const tasks = {
  search: "fill('Fruit','pear'); click('Search'); expect('Three pears')",
  form: fields.map((label, i) => `fill('${label}','${i}'); `).join('') + "click('Save'); expect('All items recorded')",
  table: "expect('Lot 1'); click('Next'); expect('Lot 2'); click('Next'); expect('Lot 3'); expect('51')",
  dialog: "click('Preview file transfer'); expect('Selected documents'); click('Close'); expect('Preview closed')",
  slow: "expect('Stock ready')",
  download: "download('Inventory', to='out')",
};
const cwd = process.cwd();
const dir = mkdtempSync(join(tmpdir(), 'surf-local-'));
process.chdir(dir);
const rt = await createAgentsurf({ store: 'memory:', atlas: false, requireSandbox: true,
  env: { AGENTSURF_HOME: dir, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_TEST: '1' } });
try {
  await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve));
  const addr = site.address();
  if (!addr || typeof addr === 'string') throw Error('No local port');
  for (const [name, steps] of Object.entries(tasks)) {
    const engine = name === 'dialog' ? "engine('chrome'); " : '';
    const start = performance.now();
    const result = await rt.run(name, `${engine}open('http://127.0.0.1:${addr.port}/${name}'); ${steps}`);
    const ok = result.ok && (name !== 'download' || readFileSync('out/fruit.csv', 'utf8') === csv);
    console.log(JSON.stringify({ name, calls: 1, bytes: Buffer.byteLength(result.text), ms: Math.round(performance.now() - start), ok }));
    if (!ok) {
      console.error(result.text);
      process.exitCode = 1;
    }
  }
} finally {
  site.close();
  await rt.close();
  process.chdir(cwd);
  rmSync(dir, { recursive: true, force: true });
}
