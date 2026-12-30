import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { probeEncoder } from '../src/capture/encoder.ts';
import { assertCaptureEnabled } from '../src/capture/page.ts';
import { findBrowser } from '../src/engines/chrome/launch.ts';
import { pictureInfo } from '../src/pictures/files.ts';

const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');
let chrome = !!findBrowser();
try { assertCaptureEnabled(); } catch { chrome = false; }
const mp4 = chrome && (await probeEncoder()).available &&
  spawnSync('ffprobe', ['-version'], { stdio: 'ignore', timeout: 5000 }).status === 0;

function project(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'agentsurf capture '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = (name: string) => join(cwd, name);
  const env: NodeJS.ProcessEnv = { ...process.env, DO_NOT_TRACK: '1', AGENTSURF_HOME: file('.home') };
  for (const key of Object.keys(env)) if (/^AGENTSURF_(?:MODE|READ_ONLY|POLICY|ALLOW|DENY|SECRETS)/.test(key)) delete env[key];
  const run = (args: string[], code = 0) => {
    const result = spawnSync(process.execPath, [cli, 'capture', ...args, '--json'], { cwd, encoding: 'utf8', env, timeout: 45_000 });
    const message = result.error?.message ?? (result.stderr + result.stdout);
    assert.equal(result.status, code, message);
    assert.equal(result.stderr, '');
    const data = JSON.parse(result.stdout);
    if (!args.includes('--schema')) assert.equal(data.ok, code === 0, message);
    return data;
  };
  return { cwd, file, env, run };
}

test('the editable capture demo is portable, validates offline and never overwrites a timeline', t => {
  const { run, file, env } = project(t);
  env.AGENTSURF_NO_BROWSER = '1';
  env.AGENTSURF_FFMPEG = file('absent');
  const dir = 'sample & test';
  env.npm_command = 'exec';
  const target = run(['--example', dir]);
  assert.match(readFileSync(file(dir + '/studio.html'), 'utf8'), /npx --offline -y agentsurf capture index\.html --timeline take\.json --out take\.mp4/);
  assert.equal(target.directory, file(dir));
  assert.deepEqual(readdirSync(file(dir)).sort(), ['index.html', 'studio.html', 'timeline.json']);
  const args = [dir + '/index.html', '--timeline', dir + '/timeline.json', '--out', 'out/clip.mp4'];
  const plan = run([...args, '--dry-run', '--report', 'out/contact.html']);
  assert.equal(plan.events, 6);
  assert.equal(plan.frames, 144);
  const selected = run(['file:./' + dir + '/index.html?scene=2#demo', '--frame', '26', '--out', 'frame.jpg', '--dry-run']);
  assert.equal(selected.frame, 26);
  assert.equal(selected.at, 26 / 24);
  assert.match(run(['file:./' + dir + '/index.html', '--frame', '144', '--out', 'frame.jpg', '--dry-run'], 2).error, /--frame/);
  assert.equal(plan.report, file('out/contact.html'));
  assert.equal(existsSync(file('out')), false);
  assert.match(run(args, 1).error, /disabled/);
  assert.equal(existsSync(file('out')), false);
  writeFileSync(file(dir + '/timeline.json'), '[]');
  assert.match(run(['--example', dir], 1).error, /already exists/);
  assert.equal(readFileSync(file(dir + '/timeline.json'), 'utf8'), '[]');
  assert.equal(run(['--schema']).type, 'array');
});

test('preflight rejects malformed, remote and policy-blocked sources without touching output', t => {
  const { file, env, run } = project(t);
  writeFileSync(file('demo.html'), '<title>test</title>');
  const options = ['--dry-run', '--out', 'clip.mp4'];
  const args = ['demo.html', ...options];
  assert.match(run(['https://studio.invalid/', ...options], 1).error, /loopback/);
  assert.match(run([...args, '--report', 'clip.mp4/contact.html'], 1).error, /separate files/);
  assert.match(run([...args, '--out', 'other.mp4'], 2).error, /Repeated/);
  assert.match(run([...args, '--speed', '1'], 2).error, /Unknown option/);
  assert.match(run([...args, '--still', '1'], 2).error, /jpg/);
  writeFileSync(file('input.json'), '[{"at":0,"press":"example private text"');
  const error: string = run([...args, '--timeline', 'input.json'], 2).error;
  assert.match(error, /Invalid JSON/);
  assert.doesNotMatch(error, /private text/);
  writeFileSync(file('policy.json'), JSON.stringify({ deny: ['127.0.0.1'] }));
  env.AGENTSURF_POLICY = file('policy.json');
  assert.match(run(args, 1).error, /denied|deny/i);
  delete env.AGENTSURF_POLICY;
  for (const [key, value] of [['AGENTSURF_MODE', 'hosted'], ['AGENTSURF_ALLOW_PRIVATE', '0'], ['AGENTSURF_READ_ONLY', '1']]) {
    env[key] = value;
    assert.match(run(args, 1).error, /local mode/);
    delete env[key];
  }
  assert.equal(existsSync(file('clip.mp4')), false);
});

test('a still runs every preceding frame, same-origin scripts and sub-frame input in order without FFmpeg', { skip: !chrome }, t => {
  const { file, run, env } = project(t);
  env.AGENTSURF_FFMPEG = file('absent');
  writeFileSync(file('timeline.json'), JSON.stringify([
    { at: 0.125, down: 'ArrowRight' }, { at: 0.25, up: 'ArrowRight' },
    { at: 0.25, press: 'Space' }, { at: 0.45, click: [25, 25] },
  ]));
  writeFileSync(file('inline.html'), '<!doctype html><body><script src="draw.js"></script>');
  writeFileSync(file('draw.js'), `
    const log = [];
    onkeydown = e => log.push(e.code + ':' + performance.now());
    onkeyup = e => log.push('up:' + e.code);
    onclick = e => log.push('click:' + e.clientX);
    function draw(t) {
      log.push(t);
      if (t === 500 && log.join('/') !== '0/ArrowRight:125/up:ArrowRight/Space:250/up:Space/250/click:25/500')
        throw Error('Unexpected event order');
      document.body.style.backgroundColor = 'rgb('+Math.floor(Math.random() * 255)+',0,0)';
      requestAnimationFrame(draw);
    }
    requestAnimationFrame(draw);
  `);
  const args = ['inline.html', '--timeline', 'timeline.json', '--size', '320x180', '--fps', '4', '--still', '0.51'];
  const frame = run([...args, '--out', 'first.jpg']);
  assert.equal(frame.at, 0.5);
  const jpeg = readFileSync(file('first.jpg'));
  assert.equal(frame.bytes, jpeg.length);
  assert.equal(pictureInfo(jpeg).w, 320);
  assert.match(run([...args, '--out', 'first.jpg'], 1).error, /already exists/);
  run([...args, '--out', 'second.jpeg']);
  assert.deepEqual(readFileSync(file('second.jpeg')), jpeg);
  run([...args, '--show-inputs', '--out', 'keys.jpg']);
  assert.notDeepEqual(readFileSync(file('keys.jpg')), jpeg);
});

test('a capture past 30 seconds has all its frames and a portable review', { skip: !mp4 }, t => {
  const { run, file, cwd } = project(t);
  writeFileSync(file('demo.html'), '<!doctype html><body style="background:navy"><script>onkeydown=()=>document.body.style.background="olive"</script>');
  writeFileSync(file('input.json'), '[{"at":30,"press":"Space"}]');
  const args = ['demo.html', '--duration', '32', '--fps', '1', '--size', '96x54',
    '--timeline', 'input.json', '--out', 'clip.mp4', '--report', 'clip.html'];
  const video = run(args);
  assert.equal(video.frames, 32);
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', video.path],
    { timeout: 10000, encoding: 'utf8' }));
  assert.equal(probe.streams.length, 1);
  assert.equal(probe.streams[0].nb_frames, '32');
  assert.equal(Number(probe.streams[0].duration), 32);
  const report = readFileSync(file('clip.html'), 'utf8');
  assert.ok(report.includes('data:image/jpeg;base64,') && report.includes('clip.mp4'));
  assert.ok(!report.includes(cwd) && !report.includes('Space'));
  assert.match(run(args, 1).error, /already exists/);
  assert.deepEqual(readdirSync(cwd).filter(f => f.startsWith('.agentsurf-')), []);
});

test('PageDown and a timed click hit the same section in a still and the video', { skip: !mp4 }, t => {
  const { run, file } = project(t);
  writeFileSync(file('scroll.html'), `<!doctype html><style>body{margin:0}section{height:100vh}</style>
    <section>Page one</section><section>Page two</section>
    <script>onclick = e => {
      if (e.target.textContent !== 'Page two') throw Error('Unexpected target');
      e.target.style.background = 'green';
    }</script>`);
  writeFileSync(file('scroll.json'), '[{"at":0,"press":"PageDown"},{"at":1,"click":[120,75]}]');
  const common = ['scroll.html', '--timeline', 'scroll.json', '--size', '380x150', '--fps', '10', '--duration', '1.2'];
  const saved = run([...common, '--out', 'demo.mp4', '--report', 'demo.html']);
  const still = run([...common, '--out', 'sample.jpg', '--frame', '11']);
  const encoded = readFileSync(saved.report, 'utf8').match(/alt="Frame 11 at [^"]+" src="data:image\/jpeg;base64,([^"]+)"/);
  assert.ok(encoded);
  assert.deepEqual(readFileSync(still.path), Buffer.from(encoded[1], 'base64'));
});

test('recording drives native animation completion even when no other frame is pending', { skip: !mp4 }, t => {
  const { file, run } = project(t);
  writeFileSync(file('slide.html'), `<!doctype html><div id="slide">One</div><script>
    const anim = slide.animate([{opacity: 0}, {opacity: 1}], {duration: 250, fill: 'forwards'});
    anim.finished.then(() => slide.textContent = 'Two');
    function draw(t) {
      if (t === 500 && slide.textContent !== 'Two') throw Error('Slide transition did not finish');
      requestAnimationFrame(draw);
    }
    requestAnimationFrame(draw);
  </script>`);
  const result = run(['slide.html', '--out', 'slides.mp4', '--duration', '1', '--size', '320x180', '--fps', '10']);
  assert.equal(result.frames, 10);
});
