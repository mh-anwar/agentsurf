// shot('name.png'): the file is where the answer says, full size, with the right colours; folders outside the allowed
// ones are refused; over the shell every shot() prints a path, and in a tool call the picture still comes back too.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng } from '../src/checks/gif.ts';
import { fileOf, shotFile } from '../src/checks/shot.ts';
import { parseProgram } from '../src/dsl.ts';
import { createAgentsurf } from '../src/index.ts';
import { pictureInfo } from '../src/pictures/files.ts';
import { toCallResult } from '../src/server/mcp.ts';

const HTML = `<!doctype html><html lang="en"><title>Two halves</title><style>body{margin:0}div{height:400px}#a{background:#c00000}#b{background:#0000c0}button{position:absolute;left:20px;top:20px;width:100px;height:40px;border:0;background:#00c000}</style><div id="a"><button aria-label="Go"></button></div><div id="b"></div></html>`;

let server: Server;
let base = '';
let root = '';
let work = '';
let downloads = '';
let rt: Awaited<ReturnType<typeof createAgentsurf>>;
const was = process.cwd();
const env = () => ({ AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_DOWNLOADS: downloads, AGENTSURF_NO_SANDBOX: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0' });

before(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'aw-shotfile-')));
  work = join(root, 'work');
  downloads = join(root, 'downloads');
  mkdirSync(work);
  process.chdir(work);
  server = createServer((_q, s) => void s.writeHead(200, { 'content-type': 'text/html' }).end(HTML));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  rt = await createAgentsurf({ store: 'memory:', ghost: false, env: env() });
});

after(async () => {
  await rt?.close();
  server?.close();
  process.chdir(was);
  rmSync(root, { recursive: true, force: true });
});

const run = (program: string, files?: 'also' | 'only', sid = 's') => rt.run(sid, `open('${base}'); ${program}`, { interactive: true, files });
const at = (path: string, x: number, y: number) => {
  const im = decodePng(readFileSync(path));
  return [im.px[(y * im.w + x) * 4], im.px[(y * im.w + x) * 4 + 1], im.px[(y * im.w + x) * 4 + 2]];
};

describe('the name of a screenshot', () => {
  const of = (p: string) => fileOf(parseProgram(p)[0]);
  it('is found however it is written, apart from a target', () => {
    assert.deepEqual(of("shot('a.png')"), { path: 'a.png', target: undefined });
    assert.deepEqual(of("shot(12, 'x/b.jpg')"), { path: 'x/b.jpg', target: 12 });
    assert.deepEqual(of("page.screenshot({ path: 'c.webp', fullPage: true })"), { path: 'c.webp', target: undefined });
    assert.deepEqual(of("shot(to='pics')"), { path: 'pics/', target: undefined });
    assert.deepEqual(of("shot(path='home')"), { path: 'home.png', target: undefined });
    assert.deepEqual(of("shot('Sign in')"), { path: undefined, target: 'Sign in' });
    assert.deepEqual(of('shot(save=1)'), { path: undefined, target: undefined });
    assert.throws(() => of("shot(path='a.gif')"), /cannot be saved as a\.gif/);
    assert.equal(shotFile('x/Home.JPEG', false).type, 'jpeg');
  });
});

describe('shot() to a file', { concurrency: false }, () => {
  it('saves the named picture full size and says where; the call still returns the picture', async () => {
    const r = await run("shot('home.png')");
    assert.ok(r.ok, r.text);
    const path = join(work, 'home.png');
    assert.ok(r.text.split('\n').includes(`saved ${path} (1280x800)`), r.text);
    assert.deepEqual([at(path, 600, 100), at(path, 600, 700), at(path, 60, 40)], [[192, 0, 0], [0, 0, 192], [0, 192, 0]]);
    const sent = toCallResult(r).content.filter((c) => c.type === 'image');
    assert.equal(sent.length, 1);
    assert.deepEqual(pictureInfo(Buffer.from((sent[0] as { data: string }).data, 'base64')), { type: 'image/jpeg', w: 1024, h: 640 });
  });

  it('several in one program: a folder of its own, one element, other types, two widths', async () => {
    const r = await run("shot('out/a.png'); shot('Go', 'out/go.png'); shot('out/b.webp'); shot('out/c.jpg', full=1); shot('out/d.pdf'); shot('out/w.png', widths='390,800')");
    assert.ok(r.ok, r.text);
    assert.deepEqual(readdirSync(join(work, 'out')).sort(), ['a.png', 'b.webp', 'c.jpg', 'd.pdf', 'go.png', 'w-390.png', 'w-800.png']);
    assert.match(r.text, /saved \S+out\/go\.png \(100x40\)/);
    assert.match(r.text, /saved \S+out\/b\.webp \(1280x800\)/);
    assert.match(r.text, /saved \S+out\/w-390\.png \(390x800\)\nsaved \S+out\/w-800\.png \(800x800\)/);
    assert.equal(pictureInfo(readFileSync(join(work, 'out/b.webp'))).type, 'image/webp');
    assert.equal(readFileSync(join(work, 'out/d.pdf')).subarray(0, 4).toString(), '%PDF');
    assert.deepEqual(at(join(work, 'out/go.png'), 50, 20), [0, 192, 0]);
  });

  it('never replaces another file', async () => {
    writeFileSync(join(work, 'logo.png'), 'mine');
    const r = await run("shot('logo.png')");
    assert.match(r.text, /saved .*logo \(1\)\.png \(1280x800\)/);
    assert.match(r.text, /note: logo\.png was already there/);
    assert.equal(readFileSync(join(work, 'logo.png'), 'utf8'), 'mine');
  });

  it('refuses a folder outside the allowed ones and names those', async () => {
    symlinkSync(root, join(work, 'link'));
    for (const p of [join(root, 'x.png'), '../x.png', 'link/x.png', '.hidden/x.png', '~/x.png']) {
      const r = await run(`shot('${p}')`);
      assert.equal(r.ok, false, p);
      assert.match(r.text, /outside the folders files can be saved in/, p);
      assert.ok(r.text.includes(work) && r.text.includes(downloads), r.text);
    }
    assert.ok(!existsSync(join(root, 'x.png')));
    assert.ok(readdirSync(work).every((f) => !f.endsWith('.part')));
  });

  it('for a shell every shot() is a file, two in one second too', async () => {
    const r = await run("shot(); click('Go'); shot(full=1); shot('Go')", 'only', 'sh');
    assert.ok(r.ok, r.text);
    const paths = [...r.text.matchAll(/^saved (.+) \((\d+x\d+)\)$/gm)].map((m) => m[1]);
    assert.equal(new Set(paths).size >= 2, true, r.text);
    for (const p of paths) assert.ok(existsSync(p) && p.startsWith(join(downloads, 'sh')), p);
    assert.equal(r.images, undefined);
    assert.doesNotMatch(r.text, /attached/);
  });

  it('`agentsurf run` prints the path without any flag', async () => {
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
    const out = await new Promise<string>((done, bad) => execFile(process.execPath, [cli, 'run', `open('${base}'); shot('cli.png'); shot()`], { cwd: work, env: { ...process.env, ...env(), AGENTSURF_HOME: root, AGENTSURF_STORE: 'memory:' } }, (e, so, se) => (e ? bad(new Error(so + se)) : done(so + se))));
    assert.ok(out.includes(`saved ${join(work, 'cli.png')} (1280x800)`), out);
    const auto = /saved (\S+shot-\d+\.jpg) \(1280x800\)/.exec(out);
    assert.ok(auto && existsSync(auto[1]) && basename(auto[1]).startsWith('shot-'), out);
    assert.doesNotMatch(out, /omitted/);
  });
});
