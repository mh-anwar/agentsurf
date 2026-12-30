// Exercise the public test command on local, synthetic fixtures. Never publish an abandoned attempt.
import assert from 'node:assert/strict';
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { pictureInfo } from '../src/pictures/files.ts';
import { stageReport } from '../src/test/artifacts.ts';
import { testCommand } from '../src/test/cli.ts';
import { summarize, type Summary } from '../src/test/report.ts';

const visit = `# engine: chrome
## Reserve seats
open('file:./evening.html')
shot(attach='Before reservation')
click('Reserve two places')
expect('Two places confirmed')
`;
const simple = "# engine: wire\n## Check the title\nopen('file:./evening.html'); expect(title='Nightfall')\n";

function workspace(t: TestContext) {
  // The runner must recognize download receipts even when the path contains spaces.
  const dir = mkdtempSync(join(tmpdir(), 'report artifacts '));
  const cwd = process.cwd();
  const overrides = {
    AGENTSURF_HOME: join(dir, 'home'),
    AGENTSURF_DOWNLOADS: join(dir, 'home', 'downloads'),
    AGENTSURF_TEST_MEMORY: '0',
  };
  const old = Object.keys(overrides).map(key => [key, process.env[key]] as const);
  process.chdir(dir);
  Object.assign(process.env, overrides);
  t.after(() => {
    process.chdir(cwd);
    for (const [key, value] of old) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync('evening.html', `<!doctype html><title>Nightfall</title><h1>Stargazing</h1>
    <button onclick="this.textContent='Two places confirmed'">Reserve two places</button>`);
}

async function run(program: string, ...args: string[]) {
  writeFileSync('visit.aw', program);
  const out: string[] = [], err: string[] = [];
  const code = await testCommand(['visit.aw', ...args], { out: line => out.push(line), err: line => err.push(line) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

test('a portable report opens after moving, previews the selected image and saves its exact bytes', async t => {
  workspace(t);
  const result = await run(visit, '--report-file', 'out/visit.html');
  assert.equal(result.code, 0, result.err + result.out);
  assert.ok(result.out.includes(join('out', 'visit.html')));
  assert.deepEqual(readdirSync('out'), ['visit.html']);
  renameSync('out/visit.html', 'moved.html');
  const doc = JSDOM.fragment(readFileSync('moved.html', 'utf8'));
  const images = [...doc.querySelectorAll<HTMLImageElement>('figure img')];
  assert.deepEqual(images.map(image => image.alt), ['Before reservation', 'Final screen']);
  const bytes = images.map(image => {
    const src = image.getAttribute('src')!;
    assert.match(src, /^data:image\/(jpeg|png|webp);base64,/);
    const data = Buffer.from(src.split(',')[1], 'base64');
    assert.ok(pictureInfo(data).w);
    return data;
  });
  assert.ok(!bytes[0].equals(bytes[1]), 'the attachment and the final page should differ');
  assert.equal(doc.querySelectorAll('script[src],link[href],iframe').length, 0);

  // A real browser exercises the dialog, local file permissions and download behavior together.
  const viewed = await run(`# engine: chrome
## Review the report
open('file:./moved.html')
click('Reserve seats')
click('Open Before reservation')
expect('Save original')
click('Save original')
expect(download='/before-reservation[.](jpg|jpeg|png|webp)$/')
`);
  assert.equal(viewed.code, 0, viewed.err + viewed.out);
  const downloads = join('home', 'downloads');
  const matches = readdirSync(downloads, { recursive: true, encoding: 'utf8' }).filter(file => /before-reservation\.(jpe?g|png|webp)$/.test(file));
  assert.equal(matches.length, 1);
  assert.ok(bytes[0].equals(readFileSync(join(downloads, matches[0]))));
});

test('a folder report links only the final attempt and preserves unrelated files', async t => {
  workspace(t);
  mkdirSync('review');
  writeFileSync('review/old.jpg', 'prior screenshot');
  writeFileSync('review/notes.txt', 'keep this');
  writeFileSync('retry.cjs', `const fs = require('node:fs');
if (!fs.existsSync('retried')) { fs.writeFileSync('retried', 'yes'); process.exitCode = 1; }`);
  const result = await run(visit + "exec('node retry.cjs')\n", '--report', 'review', '--retries', '1', '--json');
  assert.equal(result.code, 0, result.err + result.out);
  const summary: Summary = JSON.parse(result.out);
  assert.equal(summary.flaky, 1);
  const [row] = summary.tests;
  assert.equal(row.attempts, 2);
  const linked = [row.shots![0].file, row.shot!];
  const doc = JSDOM.fragment(readFileSync('review/index.html', 'utf8'));
  assert.deepEqual([...doc.querySelectorAll('figure img')].map(img => img.getAttribute('src')), linked);
  assert.deepEqual([...doc.querySelectorAll('figure a')].map(a => a.getAttribute('href')), linked);
  assert.deepEqual(readdirSync('review').sort(), [...linked, 'index.html', 'old.jpg', 'notes.txt'].sort());
  assert.equal(readFileSync('review/old.jpg', 'utf8'), 'prior screenshot');
  assert.equal(readFileSync('review/notes.txt', 'utf8'), 'keep this');
  assert.match(result.err, /other images|--report-file/i);
});

test('publishing HTML and images replaces existing links without writing to their targets', { skip: process.platform === 'win32' }, async t => {
  workspace(t);
  mkdirSync('review');
  writeFileSync('untouched', 'original');
  symlinkSync('untouched', 'portable.html');
  linkSync('untouched', 'review/index.html');
  symlinkSync('../untouched', 'review/after.jpg');
  const result = await run(simple, '--report-file', 'portable.html');
  assert.equal(result.code, 0, result.out + result.err);
  assert.equal(lstatSync('portable.html').isFile(), true);
  assert.match(readFileSync('portable.html', 'utf8'), /Check the title/);
  const folder = stageReport('review', false);
  t.after(folder.cleanup);
  writeFileSync(join(folder.staging, 'after.jpg'), 'new screenshot');
  folder.publish(summarize([{ file: 'visit.aw', line: 2, name: 'Visit', ms: 1, ok: true, steps: 1, shot: 'after.jpg' }], 1));
  assert.equal(readFileSync('untouched', 'utf8'), 'original');
  assert.equal(readFileSync('review/after.jpg', 'utf8'), 'new screenshot');
  assert.equal(lstatSync('review/after.jpg').isSymbolicLink(), false);
  assert.match(readFileSync('review/index.html', 'utf8'), /after\.jpg/);
});

test('a report directory symlink leaves the destination untouched', { skip: process.platform === 'win32' }, async t => {
  workspace(t);
  mkdirSync('original');
  symlinkSync('original', 'review', 'dir');
  const result = await run(simple, '--report', 'review', '--json');
  assert.equal(result.code, 1);
  assert.match(JSON.parse(result.out).reportError, /link/i);
  assert.deepEqual(readdirSync('original'), []);
});

test('a failed report write fails the command without claiming an output, including in JSON', async t => {
  workspace(t);
  mkdirSync('busy.html');
  writeFileSync('busy.html/keep', 'original');
  const result = await run(simple, '--report-file', 'busy.html', '--json');
  assert.equal(result.code, 1);
  const summary: Summary = JSON.parse(result.out);
  assert.equal(summary.ok, false);
  assert.equal(summary.passed, 1);
  assert.equal(summary.failed, 0);
  assert.match(summary.reportError!, /could not write the report/i);
  assert.ok(result.err.includes(summary.reportError!));
  assert.equal(readFileSync('busy.html/keep', 'utf8'), 'original');

  writeFileSync('blocked', 'not a directory');
  const folder = await run(simple, '--report', 'blocked');
  assert.equal(folder.code, 1);
  assert.match(folder.err, /could not write the report/i);
  assert.doesNotMatch(folder.out, /^report:/m);
  assert.equal(readFileSync('blocked', 'utf8'), 'not a directory');
  assert.ok(!readdirSync('.').some(file => file.startsWith('.agentsurf-report-')));
});

test('portable image size limits fail before replacing an existing report', t => {
  workspace(t);
  writeFileSync('portable.html', 'previous');
  const portable = stageReport('portable.html', true);
  t.after(portable.cleanup);
  const image = join(portable.staging, 'large.jpg');
  writeFileSync(image, '');
  truncateSync(image, 64 * 1024 * 1024 + 1);
  const result = summarize([{ file: 'visit.aw', line: 1, name: 'Visit', ms: 1, ok: true, steps: 1, shot: 'large.jpg' }], 1);
  assert.throws(() => portable.publish(result), /64 MiB.*--report/);
  assert.equal(readFileSync('portable.html', 'utf8'), 'previous');
});

test('incompatible or incomplete report options are usage errors', async t => {
  workspace(t);
  for (const flags of [['--report-file', 'bad.txt'], ['--report-file'], ['--report'], ['--report', 'out', '--report-file', 'out.html']]) {
    const result = await run(simple, ...flags);
    assert.equal(result.code, 2);
    assert.match(result.err, /--report.*--report-file/);
  }
});

test('a successful empty shard or last-failed selection cannot leave a stale report', async t => {
  workspace(t);
  writeFileSync('latest.html', 'stale result');
  const empty = await run(simple, '--shard', '2/2', '--report-file', 'latest.html', '--json',
    '--server', 'should-not-be-started', '--wait-url', 'http://127.0.0.1:1');
  assert.equal(empty.code, 0, empty.err);
  assert.equal(JSON.parse(empty.out).executions, 0);
  assert.match(readFileSync('latest.html', 'utf8'), /No tests to display/);
  const previous = await run(simple, '--last-failed', '--report', 'empty');
  assert.equal(previous.code, 0, previous.err);
  assert.match(previous.out, /no failed tests from the previous run/);
  assert.match(readFileSync('empty/index.html', 'utf8'), /No tests to display/);
  mkdirSync('directory.html');
  const unavailable = await run(simple, '--last-failed', '--report-file', 'directory.html');
  assert.equal(unavailable.code, 1);
  assert.match(unavailable.err, /could not write the report/);
  assert.doesNotMatch(unavailable.out, /report:/);
});
