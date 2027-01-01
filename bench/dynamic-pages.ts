// node bench/dynamic-pages.ts. Each task starts with a fresh session and an inspection.
// Programs use visible labels and task inputs only. No selectors, injected JS or retries.
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentsurf } from '../src/index.ts';

const tasks: Record<string, [string, string]> = {
  date: [`<label>Arrival<input type=date id=day></label>
    <button onclick="document.body.textContent=day.value">Check dates</button>`,
    "fill('Arrival','2027-05-21'); click('Check dates'); expect('2027-05-21')"],
  autocomplete: [`<label>City<input role=combobox oninput="clearTimeout(window.pending);window.pending=setTimeout(()=>choices.innerHTML='<button>Oslo</button>',1800)"></label>
    <div id=choices onclick="this.textContent='Destination selected'"></div>`,
    "fill('City','Osl'); click('Oslo'); expect('Destination selected')"],
  wizard: [`<main></main><script>
    const root=document.querySelector('main');
    function start(){root.innerHTML='<label>Team<input id=team></label><button onclick="next()">Continue</button>'}
    function next(){const name=team.value;root.textContent='Review '+name;const b=document.createElement('button');b.textContent='Back';b.onclick=start;root.append(b)}
    start()</script>`,
    "fill('Team','Orchard'); click('Continue'); click('Back'); expect('Orchard')"],
  feed: [`<main></main><script>
    let n=0;function more(){for(let i=0;i<25;i++)document.querySelector('main').insertAdjacentHTML('beforeend','<p style="height:55px">Article '+(++n)+'</p>')}
    more();addEventListener('scroll',()=>{if(scrollY+innerHeight>=document.body.scrollHeight-20)setTimeout(more,500)})
    </script>`, "scroll(until='Article 68'); expect('Article 68')"],
  table: [`<table><thead><tr><th>Parcel</th><th>Status</th></tr></thead><tbody id=rows></tbody></table>
    <button onclick="this.disabled=true;setTimeout(()=>{more();this.disabled=false},1400)">Load more</button>
    <script>let n=0;function more(){for(let i=0;i<15;i++)rows.insertAdjacentHTML('beforeend','<tr><td>Parcel '+(++n)+'</td><td>Ready</td></tr>')}more()</script>`,
    "click('Load more'); wait('Parcel 27'); find('Parcel 27')"],
  colour: [`<label>Postal code<input id=postal></label>
    <button onclick="if(postal.value.length!==5)postal.style.border='4px solid red';else document.body.textContent='Address saved'">Save</button>`,
    "fill('Postal code','1234'); click('Save'); expect('Address saved')"],
  frame: [`<iframe title="Catalogue" src="/inside"></iframe>`,
    "click('Inspect item'); wait('In stock', timeout=3); expect('In stock')"],
  upload: [`<label>Attachment<input type=file onchange="statusLine.textContent='Uploading';setTimeout(()=>statusLine.textContent='Upload complete: '+this.files[0].name,1600)"></label><p id=statusLine></p>`,
    "upload('Attachment','note.txt'); wait('Upload complete'); expect('note.txt')"],
  rerender: [`<label>Product<input role=combobox oninput="this.replaceWith(this.cloneNode(true))"></label>
    <button onclick="document.querySelector('p').textContent='Selected '+document.querySelector('input').value">Choose</button><p></p>`,
    "fill('Product','Aubergine'); click('Choose'); expect('Selected Aubergine')"],
  expired: [`<button onclick="document.body.innerHTML='<h1>Session expired</h1><a href=/start>Sign in again</a>'">Review order</button>`,
    "click('Review order'); expect('Order summary')"],
};
const pages: Record<string, string> = {
  inside: '<iframe title="Details" src="/details"></iframe>',
  details: `<button onclick="setTimeout(()=>document.body.textContent='In stock',900)">Inspect item</button>`,
};
for (const [name, [html]] of Object.entries(tasks)) pages[name] = html;
const server = createServer((req, res) => {
  const path = req.url!.slice(1);
  if (!Object.hasOwn(pages, path)) return void res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><body>' + pages[path]);
});
const cwd = process.cwd();
const dir = mkdtempSync(join(tmpdir(), 'dynamic-pages-'));
process.chdir(dir);
writeFileSync('note.txt', 'sample');
const rt = await createAgentsurf({ store: 'memory:', atlas: false, requireSandbox: true,
  env: { AGENTSURF_HOME: dir, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_TEST: '1' } });
try {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('No local port');
  for (const [name, [, steps]] of Object.entries(tasks)) {
    if (process.argv.length > 2 && !process.argv.slice(2).includes(name)) continue;
    let calls = 0, bytes = 0, tokens = 0, ok = false;
    for (const program of [`engine('chrome'); open('http://127.0.0.1:${addr.port}/${name}')`, steps]) {
      const r = await rt.run(name, program, { interactive: true });
      calls++;
      bytes += Buffer.byteLength(r.text);
      tokens += r.stats.tokens;
      if (process.env.VERBOSE) console.error(name, r.text);
      ok = r.ok;
      if (!ok) break;
    }
    console.log(JSON.stringify({ name, calls, bytes, tokens, ok }));
  }
} finally {
  server.close();
  await rt.close();
  process.chdir(cwd);
  rmSync(dir, { recursive: true, force: true });
}
