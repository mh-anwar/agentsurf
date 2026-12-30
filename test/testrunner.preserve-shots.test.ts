import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { pictureInfo } from '../src/pictures/files.ts';
import { testCommand } from '../src/test/cli.ts';
import type { TestResult } from '../src/test/runner.ts';

function workspace(t: TestContext) {
  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), 'aw preserve shots '));
  const env = { AGENTSURF_HOME: join(dir, 'home'), AGENTSURF_DOWNLOADS: join(dir, 'downloads'), AGENTSURF_TEST_MEMORY: '0' };
  const previous = Object.keys(env).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  process.chdir(dir);
  t.after(() => {
    process.chdir(cwd);
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync('page.html', '<!doctype html><h1>Gallery</h1>');
}

async function run(body: string, ...args: string[]) {
  writeFileSync('gallery.aw', "# engine: chrome\n## Gallery\nopen('file:./page.html')\n" + body);
  const out: string[] = [], err: string[] = [];
  const code = await testCommand(['gallery.aw', '--json', ...args], { out: s => out.push(s), err: s => err.push(s) });
  assert.ok(out.length, err.join('\n'));
  const result: TestResult = JSON.parse(out.join('\n')).tests[0];
  return { code, result };
}

test('a portable report keeps a named screenshot from an earlier run and newly named attachments', async t => {
  workspace(t);
  const first = await run("shot('reference.png')");
  assert.equal(first.code, 0, JSON.stringify(first.result));
  const original = readFileSync('reference.png');
  const { code, result } = await run(`
shot('reference.png', attach='Reference')
shot(save='another.png', attach='Another')
shot(attach='Automatic')
`, '--report-file', 'gallery.html');
  assert.equal(code, 0, JSON.stringify(result));
  assert.deepEqual(readFileSync('reference.png'), original);
  assert.deepEqual(readFileSync('another.png'), original);
  assert.ok(readFileSync('gallery.html', 'utf8').includes(original.toString('base64')));
  assert.equal(result.shots?.length, 3);
  assert.ok(result.shot);
  assertNoDownloads();
});

function assertNoDownloads() {
  if (existsSync('downloads')) {
    assert.deepEqual(readdirSync('downloads', { recursive: true, withFileTypes: true }).filter(f => f.isFile()), []);
  }
}

test('width attachments keep reused and collision-renamed files when the test later fails', async t => {
  workspace(t);
  writeFileSync('screen-390.png', 'keep this too');
  const { code, result } = await run(`
shot('screen.png', widths='390,800', attach='First')
shot(path='screen.png', widths='390,800', attach='Again')
shot(widths='390,800', attach='Automatic')
expect('Missing heading', timeout=0.2)
`, '--report', 'report');
  assert.equal(code, 1);
  assert.match(result.failure!.message, /Missing heading/);
  assert.equal(readFileSync('screen-390.png', 'utf8'), 'keep this too');
  assert.equal(result.shots?.length, 6);
  for (const [i, file] of ['screen-390 (1).png', 'screen-800.png'].entries()) {
    const image = readFileSync(file);
    assert.equal(pictureInfo(image).w, [390, 800][i]);
    for (const j of [i, i + 2]) assert.deepEqual(readFileSync(join('report', result.shots![j].file)), image);
  }
  assertNoDownloads();
});

test('a failed report export leaves the requested output in place', async t => {
  workspace(t);
  mkdirSync('busy.html');
  const { code, result } = await run("shot('output.png', attach='View')", '--report-file', 'busy.html');
  assert.equal(code, 1);
  assert.equal(result.ok, true);
  assert.equal(pictureInfo(readFileSync('output.png')).type, 'image/png');
  assertNoDownloads();
});

test('automatic attachments and the final screen keep matching downloads from earlier steps', async t => {
  workspace(t);
  // Automatic names have one-second resolution. Hold only the filename timestamp steady.
  t.mock.method(Date.prototype, 'toISOString', () => '2030-01-02T03:04:05.000Z');
  const { code, result } = await run(`
shot(full=1, save=1)
shot(full=1, attach='Same page')
shot(widths='390', save=1)
shot(widths='390,800', attach='Grid')
`, '--report', 'report');
  assert.equal(code, 0, JSON.stringify(result));
  const files = readdirSync('downloads', { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.jpg')).sort();
  assert.equal(files.length, 2, files.join(', '));
  const full = readFileSync(join('downloads', files[0]));
  assert.deepEqual(full, readFileSync(join('report', result.shots![0].file)));
  assert.deepEqual(full, readFileSync(join('report', result.shot!)));
  assert.deepEqual(readFileSync(join('downloads', files[1])), readFileSync(join('report', result.shots![1].file)));
});
