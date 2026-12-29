// Capture review is a single portable HTML file. Only the adjacent MP4 is optional.
import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import type { Input, Settings } from './timeline.ts';

interface Options extends Settings {
  path: string;
  video: string;
  inputs: Input[];
}

const styles = `
:root{color-scheme:dark;--line:#313840;--panel:#191f26;--ink:#f4f6f8;--soft:#abb8c4;--lime:#b8f57c;--gold:#ffc87e}
*{box-sizing:border-box}
body{margin:0;background:#0f1318;color:var(--ink);font:15px/1.5 system-ui,sans-serif}
main{width:min(1160px,92%);margin:32px auto 56px}
h1,h2,p,ol{margin:0}
h1{font-size:clamp(26px,4vw,38px);letter-spacing:-.045em;line-height:1.2;margin:8px 0}
h2{font-size:18px;letter-spacing:-.025em}
p,small{color:var(--soft)}
small{font-size:13px}
a{color:inherit;text-decoration:none}
button{font:inherit;cursor:pointer;background:transparent;border:1px solid var(--line);color:inherit;border-radius:8px;min-width:40px;height:40px;font-size:21px}
button:disabled{opacity:.4;cursor:default}
button:enabled:hover,.tile:hover,.event:hover{background:#29323b}
:focus-visible{outline:3px solid #8dc8ff;outline-offset:2px}
header,.row,.controls,.caption,.event{display:flex;align-items:center;gap:12px}
header,.row,.caption{justify-content:space-between}
header{flex-wrap:wrap;margin-bottom:22px}
.brand{display:flex;gap:9px;align-items:center;color:var(--lime);font-size:13px;font-weight:750;letter-spacing:.08em;text-transform:uppercase}
.brand:before{content:"";height:13px;width:22px;background:linear-gradient(90deg,currentColor 22%,transparent 22% 38%,currentColor 38% 60%,transparent 60% 76%,currentColor 76%);transform:skewX(-22deg)}
#video{border-radius:9px;padding:10px 16px;background:var(--lime);color:#15210c;font-weight:700;font-size:14px}
#video:hover{background:#d5ffa8}
.review{display:grid;grid-template-columns:minmax(0,1fr) minmax(270px,30%);gap:18px}
#player,aside,.tile{border-radius:14px;border:1px solid var(--line);background:var(--panel);min-width:0}
img{display:block;width:100%;height:auto;max-height:300px;min-height:80px;object-fit:contain;background:#080b0e}
#preview{border-radius:13px 13px 0 0;max-height:56vh}
.controls{padding:6px 16px 14px}
#scrub{min-width:0;flex:1;margin:0;height:40px;accent-color:var(--lime);cursor:pointer}
.caption,.row{padding:14px 18px}
time,output,.counter,.caption{font:13px/1.4 ui-monospace,monospace;font-variant-numeric:tabular-nums}
output{color:var(--lime)}
aside{display:flex;flex-direction:column}
aside p{font-size:13px;padding:0 18px 14px}
.counter{padding:3px 8px;border-radius:6px;color:var(--gold);background:#362e26}
ol{list-style:none;padding:4px 10px 10px;overflow-y:auto;flex:1;height:0;min-height:100px}
li{border-top:1px solid var(--line)}
.event{border-radius:7px;padding:12px 8px;font-size:14px}
.event:before,.dot{content:"";display:inline-block;background:var(--gold);width:7px;height:7px;border-radius:100%;flex-shrink:0}
time{color:var(--soft)}
.event.active{background:#273429}
.event.active time{color:var(--lime)}
.sheet{padding:30px 0 14px}
.grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}
.tile{padding:5px;scroll-margin:18px}
.tile[aria-current=true]{border-color:var(--lime);box-shadow:0 0 0 1px var(--lime)}
.tile[aria-current=true] time{color:var(--lime)}
.tile img{border-radius:9px}
.tile .caption{padding:10px 6px 6px;gap:4px}
.tile .number{color:var(--soft)}
.dot{margin-right:6px;vertical-align:2px}
footer{border-top:1px solid var(--line);padding-top:18px;margin-top:26px}
@media(max-width:920px){.grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(max-width:760px){
 main{margin-top:22px}.review{grid-template-columns:1fr}.grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
 ol{height:auto;min-height:0;max-height:190px;flex:auto}.controls{gap:8px;padding:0 12px 10px}.sheet{padding-top:22px}
}
@media(max-width:440px){.tile .caption,.tile time{font-size:11px}.tile .caption{padding:8px 2px 4px}.caption{padding:12px}.sheet{align-items:baseline}}
@media(max-width:340px){.grid{grid-template-columns:1fr}.caption{flex-wrap:wrap}}
`;

const script = `
const byId = id => document.getElementById(id);
const tiles = Array.from(document.querySelectorAll('.tile'));
const events = document.querySelectorAll('.event');
const scrub = byId('scrub'), video = byId('video'), preview = byId('preview');
const localVideo = video?.getAttribute('href');
function show(index) {
  const tile = tiles[index];
  const img = tile.querySelector('img');
  preview.src = img.src;
  preview.alt = img.alt;
  byId('position').textContent = img.alt;
  scrub.value = index;
  scrub.setAttribute('aria-valuetext', img.alt);
  byId('prev').disabled = index === 0;
  byId('next').disabled = index === tiles.length - 1;
  tiles.forEach(t => t.setAttribute('aria-current', String(t === tile)));
  events.forEach(e => e.classList.toggle('active', e.getAttribute('href') === '#' + tile.id));
  if (video) video.setAttribute('href', localVideo + '#t=' + tile.dataset.seconds);
}
function jump(event) {
  event.preventDefault();
  show(Number(event.currentTarget.getAttribute('href').slice(2)));
  byId('player').scrollIntoView?.({block:'nearest'});
}
tiles.forEach(t => t.addEventListener('click', jump));
events.forEach(e => e.addEventListener('click', jump));
scrub.oninput = () => show(scrub.valueAsNumber);
byId('prev').onclick = () => show(scrub.valueAsNumber - 1);
byId('next').onclick = () => show(scrub.valueAsNumber + 1);
byId('player').hidden = false;
show(0);
`;

const hash = (value: string) => createHash('sha256').update(value).digest('base64');

function timestamp(seconds: number) {
  const ms = Math.round(seconds * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(ms / 60000))}:${pad(Math.floor(ms / 1000) % 60)}.${String(ms % 1000).padStart(3, '0')}`;
}

// Keep literal keystrokes, coordinates and page details out of the report. Collapse dense
// timelines into counts per sample, so 10,000 events don't create 10,000 DOM nodes.
function markers(inputs: Input[], fps: number, indices: number[]) {
  const groups = indices.map(() => [] as Input[]);
  let index = 0;
  for (const input of inputs) {
    while (index < indices.length - 1 && input.at * fps > indices[index] + 1e-9) index++;
    groups[index].push(input);
  }
  const labels = { down: 'Key down', up: 'Key up', press: 'Key press', click: 'Click' };
  return groups.map((group, i) => {
    const row = (at: number, label: string) =>
      `<li><a class="event" href="#s${i}"><time>${timestamp(at)}</time>${label}</a></li>`;
    if (inputs.length <= 100) return group.map(input => row(input.at, labels[input.action])).join('');
    if (!group.length) return '';
    return row(group[0].at, `${group.length} input${group.length === 1 ? '' : 's'}`);
  });
}

function videoLink(path: string, video: string) {
  const name = basename(video);
  if (dirname(video) !== dirname(path) || !/^[^/\\:\x00-\x1f\x7f]+\.mp4$/i.test(name)) return '';
  const url = './' + encodeURIComponent(name).replaceAll("'", '%27');
  return `<a id="video" href="${url}" target="_blank" rel="noopener noreferrer" title="Open the MP4 at the selected sample">Open MP4 ↗</a>`;
}

function* contents(options: Options, indices: number[], samples: Map<number, Buffer>) {
  const { path, video, width, height, frames, fps, seed, inputs } = options;
  const events = markers(inputs, fps, indices);
  const policy = `default-src 'none'; base-uri 'none'; form-action 'none'; img-src data:; style-src 'sha256-${hash(styles)}'; script-src 'sha256-${hash(script)}'`;
  yield `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Capture review · agentsurf</title><style>${styles}</style></head>
<body><main>
<header><div><div class="brand">agentsurf</div>
<h1>Capture review</h1>
<p>${width} × ${height} · ${fps} fps · ${frames} frame${frames === 1 ? '' : 's'} · Seed ${seed}</p></div>
${videoLink(path, video)}</header>
<div class="review">
<section id="player" aria-label="Sample viewer" hidden>
<img id="preview" width="${width}" height="${height}" alt="">
<div class="caption"><output id="position" for="scrub"></output><span>${timestamp(frames / fps)} total</span></div>
<div class="controls"><button id="prev" aria-label="Previous sample">←</button>
<input id="scrub" type="range" aria-label="Sample position" min="0" max="${indices.length - 1}" value="0" ${frames === 1 ? 'disabled' : ''}>
<button id="next" aria-label="Next sample">→</button></div></section>
<aside aria-label="Input timeline"><div class="row"><h2>Input timeline</h2><span class="counter">${inputs.length}</span></div>
<p>${!inputs.length ? 'No inputs were scheduled.' : (inputs.length > 100 ? 'Grouped by sample. ' : '') + 'Select a marker to see the first sample at or after the input.'}</p>
<ol>${events.join('')}</ol></aside></div>
<div class="row sheet"><h2>Contact sheet</h2><small>${indices.length} sample${frames === 1 ? '' : 's'}</small></div>
<section class="grid" aria-label="Sampled frames">`;
  for (const [i, frame] of indices.entries()) {
    const time = timestamp(frame / fps);
    yield `<a class="tile" id="s${i}" href="#s${i}" data-seconds="${frame / fps}">
<img width="${width}" height="${height}" alt="Frame ${frame} at ${time}" src="data:image/jpeg;base64,${samples.get(frame)!.toString('base64')}">
<span class="caption"><time>${time}</time><span class="number">${events[i] ? '<span class="dot" title="Timeline input"></span>' : ''}#${frame}</span></span></a>`;
  }
  yield `</section>
<footer><small>Frame numbers start at zero. Use --frame N --out preview.jpg to export an exact sample. The images are embedded in this file. Review them before sharing.</small></footer>
</main><script>${script}</script></body></html>`;
}

export function createContact(options: Options) {
  const path = resolve(options.path);
  const config = { ...options, path, video: resolve(options.video) };
  if (!/\.html$/i.test(path)) throw new Error('Choose a report filename ending in .html');
  const exists = () => new Error(`Report already exists: ${path}. Choose another filename.`);
  if (lstatSync(path, { throwIfNoEntry: false })) throw exists();
  const { frames, fps, width, height, seed } = options;
  if (![frames, fps, width, height, seed].every(Number.isSafeInteger) || frames < 1 || fps < 1) {
    throw new Error('Invalid capture settings for the report');
  }
  const count = Math.min(12, frames);
  const indices = Array.from({ length: count }, (_, i) => Math.round(i * (frames - 1) / Math.max(1, count - 1)));
  const samples = new Map<number, Buffer>();
  return {
    sample(index: number, jpeg: Buffer) {
      if (indices.includes(index)) samples.set(index, jpeg);
    },
    async save() {
      if (samples.size !== count) throw new Error('Cannot save a report with missing samples');
      const parent = dirname(path);
      await mkdir(parent, { recursive: true });
      const dir = await mkdtemp(join(parent, '.agentsurf-report-'));
      const tmp = join(dir, 'report.html');
      try {
        // Encode one image at a time and publish only the complete file, even if another writer races us.
        await writeFile(tmp, contents(config, indices, samples), { flag: 'wx', mode: 0o600 });
        await link(tmp, path);
        return path;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw exists();
        throw error;
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 3 });
      }
    },
  };
}
