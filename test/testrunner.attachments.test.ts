import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { imageSize } from '../src/checks/shots.ts';
import { testCommand } from '../src/test/cli.ts';
import type { TestResult } from '../src/test/runner.ts';

const dir = mkdtempSync(join(tmpdir(), 'aw-attachments-'));
process.env.AGENTSURF_TEST_MEMORY = '0';
process.env.AGENTSURF_DOWNLOADS = dir;
writeFileSync(join(dir, 'page.html'), '<!doctype html><h1>Receipt</h1>');
after(() => rmSync(dir, { recursive: true, force: true }));

async function run(body: string, report?: string) {
  const file = join(dir, 'shots.aw');
  writeFileSync(file, '# engine: chrome\n' + body);
  const out: string[] = [];
  const err: string[] = [];
  const code = await testCommand([file, '--json', ...(report ? ['--report', report] : [])], {
    out: s => out.push(s), err: s => err.push(s),
  });
  assert.ok(out.length, err.join('\n'));
  const tests: TestResult[] = JSON.parse(out.join('\n')).tests;
  return { code, tests };
}

test('shot(attach) includes every width in order, with or without a filename', async () => {
  const report = join(dir, 'gallery');
  const { code, tests } = await run(`
## automatic
open('file:./page.html')
shot(widths='390,1280', attach='View')
## named
open('file:./page.html')
shot(${JSON.stringify(join(dir, 'wide view.png'))}, widths='1280,390', pdf=0, attach='Preview')
`, report);
  assert.equal(code, 0, JSON.stringify(tests));
  const html = readFileSync(join(report, 'index.html'), 'utf8');
  const expected = [
    { label: 'View', widths: [390, 1280], extension: /\.jpg$/i },
    { label: 'Preview', widths: [1280, 390], extension: /\.png$/i },
  ];
  for (const [i, { label, widths, extension }] of expected.entries()) {
    const shots = tests[i].shots;
    assert.ok(shots);
    assert.equal(shots.length, 2);
    for (const [j, shot] of shots.entries()) {
      assert.match(shot.file, extension);
      const size = imageSize(readFileSync(join(report, shot.file)));
      assert.ok(size);
      assert.equal(size.w, widths[j]);
      assert.equal(shot.label, `${label} (${size.w}x${size.h})`);
      assert.ok(html.includes(`src="${shot.file}"`));
      assert.ok(html.includes(`<figcaption>${shot.label}</figcaption>`));
    }
  }
});

test('shot(attach) refuses PDFs before writing them and remains a no-op without --report', async () => {
  const body = `
## option
open('file:./page.html')
shot(pdf=1, attach='Receipt')
## filename
open('file:./page.html')
shot(${JSON.stringify(join(dir, 'receipt.PDF'))}, attach='Receipt')
`;
  const { code, tests } = await run(body, join(dir, 'pdf-report'));
  assert.equal(code, 1);
  assert.equal(tests.length, 2);
  for (const result of tests) {
    assert.match(result.failure!.message, /PDF.*attach.*png/i);
    assert.equal(result.shots, undefined);
  }
  assert.equal((await run(body)).code, 0);
  assert.deepEqual(readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f => /\.pdf$/i.test(f)), []);
});
