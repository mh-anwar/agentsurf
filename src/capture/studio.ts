import { exampleHtml, exampleTimeline } from './example.ts';

type StudioEvent = { at: number; down: 'ArrowRight' } | { at: number; up: 'ArrowRight' } | { at: number; press: 'Space' };
type Listen = (name: string, handler: (event: KeyboardEvent) => void) => void;
type Scene = (listen: Listen, schedule: (paint: FrameRequestCallback) => void) => void;

// Serialized into the offline page. Only the bundled starter receives these
// scoped hooks. Recreate its closure on a backwards seek to reset the physics.
function studio(scene: Scene, starter: StudioEvent[]) {
  const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const button = (id: string) => byId<HTMLButtonElement>(id);
  const fps = 24, duration = 6, frames = duration * fps;
  const sample = (event: StudioEvent) => Math.ceil(event.at * fps - 1e-9);
  const range = byId<HTMLInputElement>('seek');
  const play = button('play'), record = button('record'), boost = button('boost'), sonar = button('sonar');
  let take = starter, previous = starter;
  let position = 0, started = 0, rendered = -1, next = 0;
  let mode: 'playing' | 'paused' | 'recording' = 'paused';
  let paint: FrameRequestCallback;
  const handlers = new Map<string, (event: KeyboardEvent) => void>();
  const report = (text: string) => { byId('status').textContent = text; };
  const held = new Set<string>();

  function preview(frame: number) {
    if (rendered < 0 || frame < rendered) {
      handlers.clear();
      scene((name, fn) => handlers.set(name, fn), fn => { paint = fn; });
      rendered = -1;
      next = 0;
    }
    const send = (type: string, code: string) => handlers.get(type)?.(new KeyboardEvent(type, { code }));
    // The starter solves motion from elapsed time. Only frame zero, input
    // changes and the requested frame need drawing, even after a long seek.
    while (rendered < frame) {
      const target = rendered < 0 ? 0 : next < take.length ? Math.min(frame, sample(take[next])) : frame;
      while (next < take.length && sample(take[next]) <= target) {
        const e = take[next++];
        if ('down' in e) send('keydown', e.down);
        else if ('up' in e) send('keyup', e.up);
        else { send('keydown', e.press); send('keyup', e.press); }
      }
      paint(target * 1000 / fps);
      rendered = target;
    }
  }

  function timeline() {
    const thrust = byId('thrust'), pings = byId('pings');
    thrust.replaceChildren();
    pings.replaceChildren();
    let bar: HTMLElement | undefined;
    const percent = (at: number) => (100 * at / duration) + '%';
    for (const e of take) {
      if ('up' in e) {
        if (bar) bar.style.right = percent(duration - e.at);
        bar = undefined;
      } else {
        const mark = document.createElement('i');
        mark.style.left = percent(e.at);
        if ('press' in e) pings.append(mark);
        else {
          mark.style.right = 'calc(100% - var(--head))';
          thrust.append(mark);
          bar = mark;
        }
      }
    }
    byId('count').textContent = take.length + (take.length === 1 ? ' event' : ' events');
  }

  function show() {
    const frame = Math.min(frames - 1, Math.floor(position * fps + 1e-9));
    preview(frame);
    range.value = String(position * fps);
    range.setAttribute('aria-valuetext', position.toFixed(2) + ' seconds of 6');
    byId('tracks').style.setProperty('--head', position / duration * 100 + '%');
    byId('time').textContent = '0:0' + position.toFixed(2);
    let active = false, pulse = false;
    for (let i = 0; i < next; i++) {
      const event = take[i];
      if ('press' in event) pulse = frame - sample(event) < 0.65 * fps;
      else active = 'down' in event;
    }
    boost.classList.toggle('active', active || held.size > 0);
    sonar.classList.toggle('active', pulse);
  }

  function controls() {
    const live = mode === 'recording';
    document.body.classList.toggle('live', live);
    for (const control of [button('save'), button('reset'), button('restart'), play, range]) control.disabled = live;
    button('cancel').hidden = !live;
    byId('recordLabel').textContent = live ? 'Stop recording' : 'Record take';
    byId('playLabel').textContent = mode === 'playing' ? 'Pause' : position >= duration ? 'Replay' : 'Play';
    play.classList.toggle('playing', mode === 'playing');
    byId('take').textContent = live ? 'Recording' : take === starter ? 'Starter take' : 'Your take';
    byId('hint').textContent = live
      ? 'Hold Boost to speed up. Tap Sonar to light up the jellyfish.'
      : 'Record six seconds with the keys or buttons below. You can also start with either control.';
  }

  const elapsed = () => Math.min(duration, Math.max(0, (performance.now() - started) / 1000));
  function add(event: StudioEvent) {
    take.push(event);
    if (sample(event) <= rendered) rendered = -1;
    timeline();
  }
  function timestamp() {
    // Round down to milliseconds just before the desired sample. Rounding up
    // could move a key change to the next frame or beyond the final frame.
    const frame = Math.min(frames - 1, Math.ceil(elapsed() * fps - 1e-9));
    return Math.floor(frame * 1000 / fps) / 1000;
  }
  function stop(cancel = false) {
    if (cancel) take = previous;
    else if (held.size) add({ at: timestamp(), up: 'ArrowRight' });
    held.clear();
    mode = 'paused';
    position = 0;
    rendered = -1;
    timeline();
    show();
    controls();
    report(cancel ? 'Previous take restored.' : 'Take ready. Press Play to review it.');
  }

  let pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      if (mode === 'paused') return;
      position = elapsed();
      if (position >= duration && mode === 'recording') return stop();
      show();
      if (position < duration) schedule();
      else { mode = 'paused'; controls(); }
    });
  }

  function begin() {
    previous = take;
    take = [];
    mode = 'recording';
    rendered = -1;
    position = 0;
    timeline();
    controls();
    report(matchMedia('(pointer: coarse)').matches ? 'Recording for six seconds.' : 'Recording. Press Esc to cancel.');
    started = performance.now();
    schedule();
  }
  function down(source: string) {
    const first = mode !== 'recording';
    if (first) begin();
    if (!held.size) add({ at: first ? 0 : timestamp(), down: 'ArrowRight' });
    held.add(source);
  }
  function up(source: string) {
    if (held.delete(source) && !held.size) add({ at: timestamp(), up: 'ArrowRight' });
  }
  function ping() {
    const first = mode !== 'recording';
    if (first) begin();
    add({ at: first ? 0 : timestamp(), press: 'Space' });
  }

  record.onclick = () => mode === 'recording' ? stop() : begin();
  button('cancel').onclick = () => stop(true);
  document.addEventListener('keydown', e => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.code === 'Escape' && mode === 'recording') { stop(true); return; }
    if (e.code !== 'Space' && e.code !== 'ArrowRight') return;
    if (mode !== 'recording' && (e.target === range || (e.code === 'Space' && e.target instanceof HTMLButtonElement))) return;
    e.preventDefault();
    if (!e.repeat) e.code === 'ArrowRight' ? down('key') : ping();
  });
  document.addEventListener('keyup', e => { if (e.code === 'ArrowRight') up('key'); });
  window.addEventListener('blur', () => {
    for (const source of held) up(source);
  });
  boost.onpointerdown = e => {
    if (e.button !== 0) return;
    boost.setPointerCapture(e.pointerId);
    down('pointer' + e.pointerId);
  };
  boost.onlostpointercapture = boost.onpointercancel = boost.onpointerup = e => up('pointer' + e.pointerId);
  boost.onclick = e => {
    if (e.detail === 0) held.has('toggle') ? up('toggle') : down('toggle');
  };
  // Secondary touches do not always generate click events. A second finger
  // can ping while the first finger holds Boost. Keep keyboard clicks too.
  sonar.onpointerdown = e => { if (e.button === 0) ping(); };
  sonar.onclick = e => { if (e.detail === 0) ping(); };

  function seek(time: number) {
    mode = 'paused';
    position = time;
    controls();
    show();
  }
  play.onclick = () => {
    if (mode === 'playing') return seek(elapsed());
    if (position >= duration) seek(0);
    started = performance.now() - position * 1000;
    mode = 'playing';
    controls();
    schedule();
  };
  button('restart').onclick = () => seek(0);
  range.oninput = () => seek(Number(range.value) / fps);
  button('reset').onclick = () => {
    take = starter;
    rendered = -1;
    timeline();
    seek(0);
    report('Starter take restored.');
  };
  window.addEventListener('resize', () => { rendered = -1; show(); });

  button('save').onclick = () => {
    const blob = new Blob([JSON.stringify(take, null, 2) + '\n'], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'take.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 3000);
    report('Save take.json beside index.html to render.');
  };
  button('copy').onclick = async () => {
    const code = byId('command');
    try {
      await navigator.clipboard.writeText(code.textContent!);
      report('Render command copied.');
    } catch {
      const selection = window.getSelection()!;
      selection.selectAllChildren(code);
      report(document.execCommand('copy') ? 'Render command copied.' : 'Command selected. Copy it with your keyboard.');
    }
  };
  timeline();
  controls();
  show();
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) play.click();
}

const css = `
:root{color-scheme:dark;font-family:Inter,ui-sans-serif,system-ui,sans-serif;color:#eaf6fa;background:#08141e;--mint:#72efcf;--line:#263945;--muted:#9cb0bf;--gold:#ffca60;--panel:#10212e;--coral:#ff8a7c}
*{box-sizing:border-box}
body{margin:0;background:radial-gradient(ellipse at 22% 0,#0c2534,transparent 65%);min-height:100vh}
main{width:min(1216px,94%);margin:auto;padding:24px 0 28px}
header,.brand,.actions,.transport,.heading,.controls,.tracks-heading,.row{display:flex;align-items:center}
header,.heading,.tracks-heading,.row{justify-content:space-between}
header{margin-bottom:24px}
.brand{font-weight:730;letter-spacing:-.04em;font-size:21px;gap:9px}
.brand svg{width:31px;height:29px;color:var(--mint);stroke-width:2.6}
.brand span{margin-left:6px;padding-left:14px;border-left:1px solid #41525b;font-weight:500;font-size:15px;color:#b2c6d0;letter-spacing:0}
button,input{font:inherit}
button{display:inline-flex;justify-content:center;align-items:center;gap:8px;color:#d9eaf0;background:transparent;border:0;cursor:pointer;font-weight:650;font-size:14px;padding:11px 15px;border-radius:10px;min-height:42px;transition:background .12s;color-scheme:dark}
button:hover:enabled{background:#203643}
button:focus-visible,input:focus-visible{outline:3px solid #84ddff;outline-offset:4px}
button:disabled{cursor:default;opacity:.52}
button[hidden]{display:none}
button svg{width:18px;height:18px}
.actions{gap:12px}
.primary{color:#03251e;background:var(--mint)}
.primary:hover:enabled{background:#a1ffe7}
.layout{display:grid;grid-template-columns:minmax(0,1fr) 322px;gap:22px;align-items:start}
.screen,.card{background:var(--panel);border:1px solid var(--line);border-radius:18px}
.screen{overflow:hidden}
canvas{display:block;width:100%;aspect-ratio:16/9;background:#052c43}
.transport{padding:13px 18px;gap:6px}
.transport button{padding:9px 12px;min-height:38px}
#play{min-width:96px}
#play svg{width:15px;height:15px;fill:currentColor;stroke:none}
#play:not(.playing) .pause-icon,#play.playing .play-icon{display:none}
.time{font:500 14px ui-monospace,monospace;color:var(--muted);white-space:nowrap}
.time b{color:#effbff;font-weight:600}
#take{margin-left:auto;color:var(--mint);font-size:13px;font-weight:620;display:flex;align-items:center;gap:7px}
#take:before,.dot{content:"";display:inline-block;width:7px;height:7px;background:currentColor;border-radius:50%}
.live #take{color:var(--coral)}
.card{padding:22px}
h1,h2,p{margin:0}
h1{font-size:28px;letter-spacing:-1px;line-height:1.15}
h2{font-size:17px;letter-spacing:-.35px}
p{font-size:14px;line-height:1.52;color:#aec1ce}
aside{display:grid;gap:18px}
.eyebrow{font-size:11px;letter-spacing:.13em;text-transform:uppercase;font-weight:750;color:var(--mint);margin-bottom:9px}
#hint{margin:12px 0 18px;min-height:64px}
#record{flex:1;color:#301514;background:var(--coral);min-height:46px;font-weight:740}
#record:hover{background:#ffaaa0}
#record .dot{width:12px;height:12px}
.live #record .dot{border-radius:2px}
#cancel{padding-inline:12px;margin-left:5px}
.controls{gap:10px;margin-top:14px}
.controls button{display:grid;grid-template-columns:auto 1fr;grid-template-rows:26px 20px;column-gap:8px;row-gap:0;text-align:left;flex:1;justify-items:start;padding:12px;background:#172e3d;border:1px solid #314957;border-bottom-width:3px;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
.controls svg{width:22px;height:22px;color:var(--gold)}
.controls span{grid-column:1/-1;font-size:12px;color:#bad0da;font-weight:500}
.controls #sonar svg{color:var(--mint)}
.controls button.active{background:#433823;border-color:var(--gold);color:#ffe6ae}
.controls #sonar.active{background:#153f3e;border-color:var(--mint);color:#b2ffec}
#status{font-size:13px;min-height:38px;line-height:1.4;margin-top:15px;color:#9db7c6}
#status:empty{display:none}
.render p{margin:12px 0;color:#a9becc}
code{font:13px/1.6 ui-monospace,monospace}
p code{color:#e0f5f6}
#command{display:block;white-space:pre-wrap;text-wrap:balance;word-break:keep-all;overflow-wrap:anywhere;user-select:all;padding:13px 14px;border-radius:10px;background:#071621;color:#c1f8ec;border:1px solid var(--line)}
#copy{color:#9cdbc9;padding:4px 3px;min-height:32px;font-size:13px}
#copy svg{width:16px}
.editor{margin-top:18px;padding:17px 20px 20px}
.tracks-heading{margin-bottom:15px}
.tracks-heading span{font:12px ui-monospace,monospace;color:var(--muted)}
#tracks{display:grid;grid-template-columns:83px minmax(0,1fr);align-items:center;row-gap:7px;padding-right:8px;position:relative;--head:0%}
#tracks>strong{font-size:13px;font-weight:550;display:flex;align-items:center;gap:6px}
#tracks>strong:before{content:"";width:7px;height:7px;border-radius:2px;background:var(--gold)}
#tracks>strong:last-of-type:before{border-radius:50%;background:var(--mint)}
.ticks{grid-column:2;height:20px;display:flex;justify-content:space-between;color:#94adbd;font:11px ui-monospace,monospace}
.ticks span:first-child{transform:translateX(-40%)}
.ticks span:last-child{transform:translateX(40%)}
.lane{height:28px;background:#091924 repeating-linear-gradient(90deg,#314450 0 1px,transparent 1px calc(100% / 6));border-radius:5px;position:relative}
.lane i{position:absolute;top:5px;bottom:5px;background:var(--gold);border-radius:4px;min-width:3px}
#pings i{width:12px;height:12px;top:8px;background:var(--mint);border-radius:3px;transform:translateX(-50%) rotate(45deg);box-shadow:0 0 0 3px #4bffe421}
.scrubber{position:absolute;top:16px;bottom:-4px;left:83px;right:8px}
.scrubber:before{content:"";position:absolute;left:var(--head);top:0;bottom:0;border-left:2px solid white;filter:drop-shadow(0 1px 2px #0008)}
.scrubber:after{content:"";position:absolute;top:0;left:var(--head);transform:translateX(-42%);width:12px;height:11px;background:white;clip-path:polygon(0 0,100% 0,100% 55%,50% 100%,0 55%)}
.scrubber:focus-within{outline:2px solid #85e8ff;outline-offset:5px;border-radius:3px}
#seek{position:absolute;inset:-10px -8px 0;width:calc(100% + 16px);height:calc(100% + 14px);opacity:0;cursor:ew-resize;touch-action:pan-y;z-index:1;margin:0}
#seek:disabled{cursor:default}
@media(max-width:1050px){.layout{grid-template-columns:minmax(0,1fr) 290px;gap:15px}.card{padding:16px}.controls button{padding:9px}.transport{padding:10px}.screen,.card{border-radius:14px}.editor,aside{margin-top:0}.editor{margin-top:15px}}
@media(min-width:831px) and (max-height:850px){
  main{width:min(94%,1216px,max(920px,calc(177.778vh - 140px)));padding:10px 0 6px}
  header{margin-bottom:12px}.transport{padding:8px 14px}.editor{padding:12px 18px 16px;margin-top:12px}
  .tracks-heading{margin-bottom:7px}#tracks{row-gap:4px}.lane{height:24px}#pings i{top:6px}
  .scrubber{top:13px}#status{min-height:0}
}
@media(max-width:830px){
  main{width:min(720px,94%);padding-top:15px}header{margin-bottom:15px}.layout{display:flex;flex-direction:column;align-items:stretch}.left{display:contents}.screen{order:0}aside{display:contents}.recorder{order:1}.editor{order:2;margin-top:0}.render{order:3}
  .recorder{display:grid;grid-template-columns:1fr auto;column-gap:12px;align-items:center}.recorder .row{grid-column:2;grid-row:1}.recorder h1{font-size:23px}.eyebrow{display:none}
  #hint,.controls,#status{grid-column:1/-1}#hint{min-height:0;margin:8px 0 0}.controls{margin-top:10px}.controls button{grid-template-columns:auto auto 1fr;grid-template-rows:28px;padding:9px 12px}.controls span{grid-column:auto;justify-self:end}.controls svg{width:19px}
  #status{min-height:0;margin-top:10px}.brand span{display:none}
}
@media(max-width:540px){
  main{width:94%;padding-top:10px}.layout{gap:11px}.actions{gap:2px}.brand{font-size:18px;gap:6px}.brand svg{width:25px}header{margin-bottom:10px}.actions button{font-size:13px;padding:9px;min-height:38px}.actions svg{width:16px}.transport{gap:3px;padding:8px}
  #play{min-width:0;padding:8px 10px}#restart{padding:8px}.time{font-size:12px}#take{font-size:11px;gap:4px}.recorder{padding:13px;column-gap:7px}.recorder h1{font-size:20px}
  #record{min-height:40px;padding:10px;font-size:13px}#cancel{padding:6px;font-size:12px}#hint{font-size:13px}.controls button{grid-template-columns:auto 1fr;grid-template-rows:24px 20px;padding:6px 12px}.controls span{grid-column:1/-1;justify-self:start}.editor{padding:14px}.tracks-heading{margin-bottom:11px}#tracks{grid-template-columns:62px minmax(0,1fr)}.scrubber{left:62px}
}
@media(max-width:385px){.time .length,#take:before,.brand svg,.actions #reset svg{display:none}.recorder h1{font-size:17px}#record{gap:5px;padding:7px}#record .dot{width:9px;height:9px}#cancel{padding:2px}}
@media(prefers-reduced-motion:reduce){button{transition:none}}
`;

function icon(path: string): string {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
}

/** Build an offline preview of the trusted starter, independent of local files. */
export function studioHtml(throughNpx = false): string {
  const script = exampleHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  if (!script) throw new Error('Missing Lantern Reef starter script');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lantern Reef · agentsurf Capture Studio</title>
<style>${css}</style>
</head>
<body>
<main>
  <header>
    <div class="brand">${icon('M2 10C7 1 17 18 22 8 M2 17C7 8 17 25 22 15')}agentsurf<span>Capture Studio</span></div>
    <div class="actions">
      <button id="reset" title="Restore the starter take">${icon('M3 11a9 9 0 1 1 2 7 M3 4v7h7')}Reset</button>
      <button id="save" class="primary">${icon('M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4')}Save JSON</button>
    </div>
  </header>
  <div class="layout">
    <div class="left">
      <section class="screen" aria-label="Preview">
        <canvas width="1280" height="720" role="img" aria-label="A yellow submarine travels through Lantern Reef."></canvas>
        <div class="transport">
          <button id="play" class="primary">
            <span class="play-icon">${icon('M5 3v18l16-9z')}</span><span class="pause-icon">${icon('M5 3h5v18H5zM14 3h5v18h-5z')}</span>
            <span id="playLabel">Play</span>
          </button>
          <button id="restart" title="Back to start" aria-label="Back to start">${icon('M5 5v14M19 5 8 12l11 7z')}</button>
          <span class="time"><b id="time">0:00.00</b><span class="length"> / 0:06.00</span></span>
          <span id="take">Starter take</span>
        </div>
      </section>
      <section class="card editor" aria-label="Input timeline">
        <div class="tracks-heading"><h2>Timeline</h2><span><span id="count"></span> · 24 fps</span></div>
        <div id="tracks">
          <div class="ticks" aria-hidden="true">${Array.from({ length: 7 }, (_, i) => `<span>${i}s</span>`).join('')}</div>
          <strong>Boost</strong><div class="lane" id="thrust"></div>
          <strong>Sonar</strong><div class="lane" id="pings"></div>
          <div class="scrubber"><input id="seek" type="range" min="0" max="144" step="1" value="0" aria-label="Scrub timeline"></div>
        </div>
      </section>
    </div>
    <aside>
      <section class="card recorder">
        <div><div class="eyebrow">Recording studio</div><h1>Lantern Reef</h1></div>
        <p id="hint"></p>
        <div class="row"><button id="record"><span class="dot"></span><span id="recordLabel">Record take</span></button>
          <button id="cancel" hidden>Cancel</button></div>
        <div class="controls">
          <button id="boost">${icon('M3 12h17M13 5l7 7-7 7')}Boost<span>Hold →</span></button>
          <button id="sonar">${icon('M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4M7 7a7 7 0 0 0 0 10M17 7a7 7 0 0 1 0 10M4 4a11 11 0 0 0 0 16M20 4a11 11 0 0 1 0 16')}Sonar<span>Tap Space</span></button>
        </div>
        <p id="status" role="status"></p>
      </section>
      <section class="card render">
        <div class="heading"><h2>Render video</h2><button id="copy" aria-label="Copy render command">${icon('M9 9h12v12H9z M15 5V3H3v12h2')}Copy</button></div>
        <p>Save <code>take.json</code> beside <code>index.html</code>. Run this command in that folder.</p>
        <code id="command">${throughNpx ? 'npx --offline -y ' : ''}agentsurf capture index.html --timeline take.json --out take.mp4</code>
      </section>
    </aside>
  </div>
</main>
<script>
(${studio.toString()})(function(addEventListener, requestAnimationFrame) {
${script}
}, ${exampleTimeline});
</script>
</body>
</html>
`;
}
