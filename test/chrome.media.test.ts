// All requests stay on loopback. The samples are zero-valued signed PCM, with no audio output needed.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { CdpSession } from '../src/engines/chrome/cdp.ts';
import { sameLocalMediaOrigin } from '../src/engines/chrome/intercept.ts';
import { findBrowser } from '../src/engines/chrome/launch.ts';
import { createAgentsurf } from '../src/index.ts';
import { localPage } from '../src/localfiles.ts';
import { serve, type Handler } from './ghost.helpers.ts';

const chrome = { skip: !findBrowser() || /^(1|yes|on|true)$/i.test(process.env.AGENTSURF_NO_BROWSER ?? '') ||
  /^(0|off)$/i.test(process.env.AGENTSURF_CHROME_ENGINE ?? '') };

test('local media needs a verified HTTP loopback origin with the same host and port', () => {
  for (const host of ['localhost', '127.0.0.1', '127.0.0.2', '[::1]']) {
    const origin = `http://${host}:9000`;
    assert.ok(sameLocalMediaOrigin(origin + '/app', origin, origin + '/sound.wav'));
    assert.ok(!sameLocalMediaOrigin(origin, origin, `http://${host}:9001/sound.wav`));
    assert.ok(!sameLocalMediaOrigin(origin, undefined, origin));
    assert.ok(!sameLocalMediaOrigin(origin, 'null', origin));
    assert.ok(!sameLocalMediaOrigin('about:blank', origin, origin));
    assert.ok(!sameLocalMediaOrigin(origin, origin, 'blob:' + origin + '/id'));
  }
  for (const origin of ['http://localhost.example', 'http://example.test', 'http://192.168.1.1', 'http://0.0.0.0', 'https://localhost', 'file:///app', 'bad']) {
    assert.ok(!sameLocalMediaOrigin(origin, origin, origin), origin);
  }
});

function silence() {
  const bytes = 8000 * 2 * 4; // four seconds, mono, 16-bit
  const wav = Buffer.alloc(44 + bytes);
  wav.write('RIFF');
  wav.writeUInt32LE(36 + bytes, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(bytes, 40);
  return wav;
}

const wav: Handler = (_, res) => {
  res.writeHead(200, { 'content-type': 'audio/wav' });
  res.end(silence());
};
const playerPage = (element: string) => `<link rel="icon" href="data:,"><h1>Player</h1>${element}
<script>
async function check() {
  const audio = document.querySelector('audio,video');
  try { await audio.play() } catch (e) { return 'failed ' + e.name }
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const start = audio.currentTime;
  for (let i = 0; i < 40 && audio.currentTime <= start; i++) await wait(50);
  if (audio.paused || audio.currentTime <= start) return 'did not advance';
  audio.pause();
  const stopped = audio.currentTime;
  await wait(120);
  return audio.paused && audio.currentTime === stopped ? 'advanced then paused' : 'did not pause';
}
</script>`;
const audioPage = (src = 'quiet.wav') => playerPage(`<audio preload="auto" src="${src}"></audio>`);

async function player(t: TestContext, env: Record<string, string | undefined> = {}) {
  const rt = await createAgentsurf({
    store: 'memory:', ghost: false, requireSandbox: true,
    env: { AGENTSURF_USAGE_LOG: '', AGENTSURF_SETTLE: 'test', ...env },
  });
  t.after(() => rt.close());
  return async (url: string, code = 'check()') => {
    const r = await rt.run('player', `engine('chrome'); open('${url}'); js('${code}')`);
    assert.ok(r.ok, r.text);
    return r.text;
  };
}

test('Chrome blocks local media by default and in hosted mode even with private pages allowed', chrome, async t => {
  const site = await serve({ '/': audioPage(), '/quiet.wav': wav });
  t.after(site.close);
  for (const env of [{}, { AGENTSURF_MODE: 'hosted', AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_LOCAL_MEDIA: '1' }]) {
    const run = await player(t, env);
    assert.match(await run(site.url + '/'), /failed NotSupportedError/);
  }
  assert.deepEqual(site.hits, ['GET /', 'GET /']);
});

test('opted-in Chrome plays and pauses loopback and file audio, refusing other origins even after redirects', chrome, async t => {
  const other = await serve({ '/quiet.wav': wav });
  t.after(other.close);
  const site = await serve({
    '/': audioPage(), '/quiet.wav': wav,
    '/other': audioPage(other.url + '/quiet.wav'),
    '/redirect': audioPage('/hop'),
    '/hop': (_, res) => { res.writeHead(302, { location: other.url + '/quiet.wav' }).end(); },
    '/video': playerPage('<video src="quiet.wav"><track kind="captions" default src="/text.vtt"></video>'),
    '/text.vtt': (_, res) => { res.writeHead(200, { 'content-type': 'text/vtt' }).end('WEBVTT\n\n00:00.000 --> 00:03.000\nQuiet\n'); },
  });
  t.after(site.close);
  const dir = mkdtempSync(join(tmpdir(), 'aw-media-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'app.html'), audioPage());
  writeFileSync(join(dir, 'quiet.wav'), silence());
  writeFileSync(join(dir, 'empty.mp3'), '');
  const file = pathToFileURL(join(dir, 'app.html')).href;
  const run = await player(t, { AGENTSURF_LOCAL_MEDIA: '1', AGENTSURF_FILES: dir });
  assert.match(await run(site.url + '/'), /advanced then paused/);
  assert.ok(site.hits.includes('GET /quiet.wav'));
  const checkTrack = 'return (await check()) + " " + document.querySelector("track").track.cues[0].text';
  assert.match(await run(site.url + '/video', checkTrack), /advanced then paused Quiet/);
  for (const path of ['/other', '/redirect']) assert.match(await run(site.url + path), /failed NotSupportedError/);
  assert.ok(site.hits.includes('GET /hop'));
  assert.deepEqual(other.hits, []);
  assert.match(await run(file), /advanced then paused/);
  const base = await localPage(file, [dir]);
  for (const [name, type] of [['quiet.wav', 'audio/wav'], ['empty.mp3', 'audio/mpeg']]) {
    const res = await fetch(new URL(name, base), { method: 'HEAD' });
    assert.equal(res.headers.get('content-type'), type);
  }
});

test('Chrome waits for the matching main document and refuses media without one', chrome, async t => {
  const site = await serve({ '/': audioPage(), '/quiet.wav': wav });
  t.after(site.close);
  const { on } = CdpSession.prototype;
  let source = 'early';
  let commit: (() => void) | undefined;
  let paused = false;
  t.mock.method(CdpSession.prototype, 'on', function(this: CdpSession, name: string, handler: (p: any) => void) {
    if (name === 'Page.frameNavigated') return on.call(this, name, p => {
      if (p.frame.url === site.url + '/?early' && !paused) commit = () => handler(p);
      else handler(p);
    });
    if (name !== 'Fetch.requestPaused' && name !== 'Network.requestWillBeSent') return on.call(this, name, handler);
    return on.call(this, name, p => {
      if (p.request.url.endsWith('/quiet.wav')) {
        if (source === 'missing') delete p.networkId;
        if (source === 'frame') p.frameId = 'subframe';
        if (source === 'stale') p.loaderId = 'previous-document';
      }
      handler(p);
      if (name === 'Fetch.requestPaused' && p.resourceType === 'Media') {
        paused = true;
        commit?.();
        commit = undefined;
      }
    });
  });
  const run = await player(t, { AGENTSURF_LOCAL_MEDIA: '1' });
  assert.match(await run(site.url + '/?early'), /advanced then paused/);
  assert.ok(paused);
  site.hits.length = 0;
  for (source of ['missing', 'frame', 'stale']) assert.match(await run(site.url + '/?' + source), /failed NotSupportedError/);
  assert.ok(!site.hits.includes('GET /quiet.wav'));
});
