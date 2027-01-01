// Real Chromium against widgets that are not plain HTML controls: custom dropdowns (select()), div-based
// controls (jsaction / aria-label + tabindex), hints for same-named buttons, key-by-key typing, points on a
// canvas, settling before a click, and wait with alternatives.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';

const PAGE = `<title>Widgets</title><body style="margin:0;font:14px sans-serif">
<h1>Widgets</h1>
<!-- 1. Radix-like: the list is portaled to the end of body, linked by aria-controls -->
<button id=fruit role=combobox aria-expanded=false aria-controls=fruitlist aria-haspopup=listbox>Pick fruit</button>
<!-- 2. React-Select-like: a searchable input, the list shows after typing and listens to key events -->
<div id=ctl><input id=city role=combobox aria-autocomplete=list aria-expanded=false aria-label="City" placeholder="City"></div>
<label>Filter<input role=combobox oninput="this.replaceWith(this.cloneNode(true));document.getElementById('other').focus()"></label>
<label>Other<input id=other oninput="document.getElementById('out').textContent='unexpected input'"></label>
<div id=keylog>keys:0 trusted:0</div>
<!-- 3. a div that opens nothing -->
<div id=plain onclick="this.dataset.x=1" style="cursor:pointer">Not a dropdown</div>
<!-- 4. Google-style controls -->
<table><tr aria-label="1 stars, 112 reviews" jsaction="review.filter" tabindex=0 id=r1><td>1</td><td><div class=bar></div></td></tr>
<tr aria-label="5 stars, 40 reviews" jsaction="review.filter" tabindex=0 id=r5><td>5</td><td><div class=bar></div></td></tr></table>
<div aria-label="Zoom in" tabindex=0 id=zoom>+</div>
<div id=out>nothing</div>
<!-- 5. same-named icon buttons -->
<ul><li>USB hub $12 <button aria-label="Remove" onclick="out.textContent='removed hub'"><svg width=10 height=10></svg></button></li>
<li>Desk lamp $30 <button aria-label="Remove" onclick="out.textContent='removed lamp'"><svg width=10 height=10></svg></button></li></ul>
<!-- 6. canvas -->
<canvas id=cv width=300 height=120 style="position:fixed;left:100px;top:300px;border:1px solid #888"></canvas><div id=cvlog>canvas:none</div>
<!-- 7. wait for either of two outcomes -->
<button id=go>Go</button><div id=result></div>
<!-- 8. a button that slides while the page scrolls it into view -->
<div style="height:1500px"></div>
<button id=slider style="position:relative;transition:transform .06s linear;left:0" onmousedown="document.getElementById('slog').textContent='down at '+(event.isTrusted?'trusted':'script')">Slide me</button><div id=slog>no press</div>
<div style="height:600px"></div>
<script>
const fruits=['Apple','Banana','Cherry'];
const ft=document.getElementById('fruit');
ft.onclick=()=>{
  if(ft.getAttribute('aria-expanded')==='true'){return;}
  ft.setAttribute('aria-expanded','true');
  setTimeout(()=>{
    const l=document.createElement('div');l.id='fruitlist';l.setAttribute('role','listbox');l.style.cssText='position:fixed;top:40px;left:200px;background:#eee;padding:4px';
    for(const f of fruits){const o=document.createElement('div');o.setAttribute('role','option');o.textContent=f;o.style.padding='6px';
      o.onclick=()=>{ft.textContent=f;ft.setAttribute('aria-expanded','false');l.remove();};l.appendChild(o);}
    document.body.appendChild(l);
  },80);
};
const city=document.getElementById('city');let nk=0,tk=0;
city.addEventListener('keydown',e=>{nk++;if(e.isTrusted)tk++;document.getElementById('keylog').textContent='keys:'+nk+' trusted:'+tk;});
city.addEventListener('input',()=>{
  document.getElementById('citylist')?.remove();
  const v=city.value.toLowerCase();if(!v)return;
  const l=document.createElement('div');l.id='citylist';l.setAttribute('role','listbox');
  for(const c of ['Paris','Parma','London'].filter(c=>c.toLowerCase().includes(v))){const o=document.createElement('div');o.setAttribute('role','option');o.textContent=c;o.style.padding='4px';
    o.onclick=()=>{city.value=c;l.remove();};l.appendChild(o);}
  document.getElementById('ctl').appendChild(l);city.setAttribute('aria-expanded','true');
});
for(const id of ['r1','r5','zoom'])document.getElementById(id).addEventListener('click',()=>{out.textContent='clicked '+id;});
const cv=document.getElementById('cv');
cv.addEventListener('mousedown',e=>{cvlog.textContent='canvas:'+Math.round(e.offsetX)+','+Math.round(e.offsetY);});
cv.addEventListener('wheel',e=>{e.preventDefault();cvlog.textContent='wheel:'+e.deltaY;},{passive:false});
document.getElementById('go').onclick=()=>setTimeout(()=>{document.getElementById('result').textContent='Saved ok';},150);
window.addEventListener('scroll',()=>{document.getElementById('slider').style.transform='translateX(600px)';},{once:true});
</script></body>`;

let server: Server;
let base = '';
let rt: Awaited<ReturnType<typeof createAgentsurf>>;

before(async () => {
  server = createServer((_q, s) => {
    s.writeHead(200, { 'content-type': 'text/html' });
    s.end(PAGE);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  rt = await createAgentsurf({ requireSandbox: true, store: 'memory:', ghost: false, env: { AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0' } });
});

after(async () => {
  await rt.close?.();
  server.close();
});

let n = 0;
const go = (p: string) => rt.run('w' + n++, `open('${base}'); engine('chrome'); ${p}`).then((r) => r.text);

describe('select on custom dropdowns', () => {
  it('opens a portaled combobox, clicks the option by name and says what it chose', async () => {
    const t = await go(`select('Pick fruit', 'banana')`);
    assert.match(t, /chose option "Banana"/);
  });
  it('reports an option that is not there, listing the options', async () => {
    const t = await go(`select('Pick fruit', 'Mango')`);
    assert.match(t, /no option "Mango"/);
    assert.match(t, /Apple \| Banana \| Cherry/);
  });
  it('types into a searchable combobox that lists nothing until it has text', async () => {
    const t = await go(`select('City', 'Paris')`);
    assert.match(t, /chose option "Paris"/);
  });
  it('says so when the element opens no list', async () => {
    const t = await go(`select('Not a dropdown', 'x')`);
    assert.match(t, /not a select, and clicking it opened no list/);
  });
});

describe('controls that look like plain divs', () => {
  it('numbers jsaction rows and aria-label + tabindex divs, named by their aria-label', async () => {
    const t = await go(`view()`);
    assert.match(t, /\[1 stars, 112 reviews\]\d+/);
    assert.match(t, /\[Zoom in\]\d+/);
  });
  it('clicks them', async () => {
    assert.match(await go(`click('1 stars, 112 reviews')`), /clicked r1/);
    assert.match(await go(`click('Zoom in')`), /clicked zoom/);
  });
});

describe('same-named controls', () => {
  it('tells apart icon buttons that share a name by the row they sit in', async () => {
    const t = await go(`view()`);
    assert.match(t, /\[Remove \(USB hub \$12\)\]\d+/);
    assert.match(t, /\[Remove \(Desk lamp \$30\)\]\d+/);
  });
});

describe('typing key by key', () => {
  it('finishes a fill when the widget replaces the field after each input', async () => {
    const r = await go("fill('Filter','orchids')");
    assert.match(r, /Filter="orchids"/);
    assert.doesNotMatch(r, /✗|unexpected input/);
  });
  it('fill(keys=1) sends real key events', async () => {
    const t = await go(`fill('City', 'par', keys=1)`);
    assert.match(t, /keys:3 trusted:3/);
  });
  it('an autocomplete box (role=combobox) is typed into the same way without asking', async () => {
    const t = await go(`fill('City', 'lon')`);
    assert.match(t, /keys:3 trusted:3/);
  });
});

describe('points and the wheel', () => {
  it('click(x=, y=) presses a point of the page', async () => {
    const t = await go(`click(x=150, y=350)`);
    assert.match(t, /canvas:49,49/);
  });
  it('scroll(dy=) turns the wheel at a point', async () => {
    const t = await go(`scroll(dy=120, x=150, y=350)`);
    assert.match(t, /wheel:120/);
  });
});

describe('settling before the click', () => {
  it('waits for a sliding button to stop, then presses it for real', async () => {
    const t = await go(`click('Slide me')`);
    assert.match(t, /down at trusted/);
  });
});

describe('wait with alternatives', () => {
  it("wait('Error', or='Saved') returns when either shows and says which", async () => {
    const t = await go(`click('Go'); wait('Error', or='Saved')`);
    assert.match(t, /"Saved" appeared/);
  });
});
