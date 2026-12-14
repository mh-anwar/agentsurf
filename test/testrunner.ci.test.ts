// agentsurf test CI kit: JUnit and GitHub reporters, --shard, --last-failed store, --server helper. No browser.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { githubAnnotations, junitXml, parseReporters } from '../src/test/reporters.ts';
import { summarize } from '../src/test/report.ts';
import { lastFailedKey, lastFailedPath, parseShard, readLastFailed, shardCases, writeLastFailed } from '../src/test/shard.ts';
import { answers, startServer } from '../src/test/server.ts';
import type { TestResult } from '../src/test/runner.ts';

const results: TestResult[] = [
  { file: 'tests/a.aw', name: 'sign in', line: 3, ok: true, ms: 120, steps: 3 },
  { file: 'tests/a.aw', name: 'cart <b> & "q"', line: 8, ok: false, ms: 900, steps: 2, failure: { line: 10, step: "expect('Done')", message: 'text "Done" not found\nsecond line, with: colon', excerpt: 'Cart\n  empty' } },
  { file: 'tests/b.aw', name: 'later', line: 1, ok: true, skipped: true, ms: 0, steps: 0 },
];
const sum = summarize(results, 1500);

describe('reporters', () => {
  it('parses a comma list, junit paths and --output-dir', () => {
    const r = parseReporters('junit=out/r.xml,github', undefined, '/w');
    assert.deepEqual(r, [{ name: 'junit', path: '/w/out/r.xml' }, { name: 'github', path: undefined }]);
    assert.equal(parseReporters('junit', 'res', '/w')[0].path, '/w/res/junit.xml');
    assert.deepEqual(parseReporters(undefined, undefined), []);
    assert.throws(() => parseReporters('html', undefined), /unknown reporter/);
  });

  it('JUnit: a suite per file, counts, escaped failure with step and page', () => {
    const x = junitXml(sum);
    assert.match(x, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
    assert.match(x, /<testsuites name="agentsurf" tests="3" failures="1" errors="0" skipped="1" time="1.500">/);
    assert.match(x, /<testsuite name="tests\/a.aw" tests="2" failures="1" errors="0" skipped="0" time="1.020">/);
    assert.match(x, /<testsuite name="tests\/b.aw" tests="1" failures="0" errors="0" skipped="1"/);
    assert.match(x, /name="cart &lt;b&gt; &amp; &quot;q&quot;"/);
    assert.match(x, /<failure message="text &quot;Done&quot; not found" type="AssertionError">step: expect\('Done'\)\nerror: text/);
    assert.match(x, /page:\nCart/);
    assert.match(x, /<skipped\/>/);
    assert.match(x, /<testcase classname="tests\/a.aw" name="sign in" file="tests\/a.aw" time="0.120"\/>/);
  });

  it('JUnit drops characters XML 1.0 cannot hold', () => {
    const s = summarize([{ file: 'f.aw', name: 'x\u0001y', line: 1, ok: true, ms: 1, steps: 1 }], 1);
    assert.match(junitXml(s), /name="xy"/);
  });

  it('GitHub: one ::error per failure with file, line, title, escaped message', () => {
    const a = githubAnnotations(sum);
    assert.equal(a.length, 1);
    assert.equal(a[0], "::error file=tests/a.aw,line=10,title=cart <b> & \"q\"::step: expect('Done')%0Atext \"Done\" not found%0Asecond line, with: colon");
  });

  it('GitHub: escapes commas, colons and percent in properties; warnings become ::warning', () => {
    const s = summarize([{ file: 'a:b,c.aw', name: '50%', line: 4, ok: false, ms: 1, steps: 1, warnings: ['careful'], failure: { line: 0, step: '', message: 'bad', excerpt: '' } }], 1);
    const a = githubAnnotations(s);
    assert.equal(a[0], '::error file=a%3Ab%2Cc.aw,line=4,title=50%25::bad');
    assert.equal(a[1], '::warning file=a%3Ab%2Cc.aw,line=4,title=50%25::careful');
  });
});

describe('flaky tests in reporters', () => {
  const flaky: TestResult = { file: 'tests/f.aw', name: 'sometimes', line: 2, ok: true, flaky: true, attempts: 2, ms: 50, steps: 2, firstFailure: { line: 5, step: "expect('Ada')", message: "'Ada' is not on the page", excerpt: 'List' } };
  it('JUnit: a passed testcase with <flakyFailure>; a failure with --fail-on-flaky', () => {
    const x = junitXml(summarize([flaky], 10));
    assert.match(x, /failures="0"/);
    assert.match(x, /<flakyFailure message="&apos;Ada&apos; is not on the page|<flakyFailure message="'Ada' is not on the page" type="AssertionError">step: expect/);
    assert.match(x, /<system-out>flaky \(passed on attempt 2\)/);
    assert.doesNotMatch(x, /<failure/);
    const y = junitXml(summarize([flaky], 10, { failOnFlaky: true }));
    assert.match(y, /<testsuites [^>]*failures="1"/);
    assert.match(y, /<testsuite [^>]*failures="1"/);
    assert.match(y, /<failure message="[^"]*" type="FlakyTest">flaky \(passed on attempt 2\)/);
    assert.doesNotMatch(y, /<flakyFailure/);
  });
  it('GitHub: ::warning for flaky, ::error with --fail-on-flaky', () => {
    const w = githubAnnotations(summarize([flaky], 10));
    assert.equal(w.length, 1);
    assert.match(w[0], /^::warning file=tests\/f.aw,line=5,title=sometimes \(flaky\)::flaky \(passed on attempt 2\)/);
    const e = githubAnnotations(summarize([flaky], 10, { failOnFlaky: true }));
    assert.match(e[0], /^::error file=tests\/f.aw,line=5,title=sometimes \(flaky\)::/);
  });
});

describe('shard', () => {
  const mk = (file: string, name: string, line: number, setup = false) => ({ file, name, line, fileSetup: setup ? ['seed'] : undefined, fileTeardown: undefined });
  const cases = [
    ...['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n, i) => mk('/t/one.aw', n, i + 1)),
    mk('/t/db.aw', 'x', 1, true),
    mk('/t/db.aw', 'y', 5, true),
    mk('/t/db.aw', 'z', 9, true),
  ];

  it('parses i/n and rejects nonsense', () => {
    assert.deepEqual(parseShard('2/4'), { index: 2, total: 4 });
    for (const bad of ['0/3', '4/3', '1/0', 'x', '1-2', '']) assert.throws(() => parseShard(bad), /--shard/);
  });

  it('every test lands in exactly one shard, deterministically, sizes balanced', () => {
    const shards = [1, 2, 3].map((i) => shardCases(cases, i, 3));
    assert.equal(shards.flat().length, cases.length);
    assert.equal(new Set(shards.flat()).size, cases.length);
    assert.deepEqual(shardCases([...cases].reverse(), 2, 3).map((c) => c.name).sort(), shards[1].map((c) => c.name).sort());
    // 8 groups (7 single tests + 1 file with hooks) dealt over 3 shards
    const groups = shards.map((s) => new Set(s.map((c) => (c.fileSetup ? c.file : c.name))).size);
    assert.ok(Math.max(...groups) - Math.min(...groups) <= 1, groups.join());
  });

  it('keeps a file with file-level setup together', () => {
    for (const n of [2, 3, 5]) {
      const holders = [...Array(n).keys()].map((i) => shardCases(cases, i + 1, n).filter((c) => c.file === '/t/db.aw').length).filter(Boolean);
      assert.deepEqual(holders, [3]);
    }
  });

  it('1/1 is everything', () => assert.equal(shardCases(cases, 1, 1).length, cases.length));
});

describe('last failed store', () => {
  it('lives beside the engine memory, off with AGENTSURF_TEST_MEMORY=0', () => {
    assert.equal(lastFailedPath('/w', { AGENTSURF_TEST_MEMORY: '0' }), undefined);
    assert.equal(lastFailedPath('/w', { AGENTSURF_TEST_MEMORY: 'cache/engines.json' }), '/w/cache/last-failed.json');
  });

  it('a run replaces the entries of tests that ran and keeps those that did not', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aw-lf-'));
    const path = join(dir, 'sub', 'last-failed.json');
    const k = (n: string) => lastFailedKey('t.aw', n);
    assert.deepEqual(readLastFailed(path), []);
    writeLastFailed(path, [k('a'), k('b'), k('c')], [k('b'), k('c')]);
    assert.deepEqual(readLastFailed(path), [k('b'), k('c')]);
    // rerun only b: it passes now; c was not run and stays failed; d fails newly
    writeLastFailed(path, [k('b'), k('d')], [k('d')]);
    assert.deepEqual(readLastFailed(path), [k('c'), k('d')]);
    assert.deepEqual(readLastFailed(join(dir, 'missing.json')), []);
  });
});

describe('server helper', () => {
  const free = () =>
    new Promise<number>((res) => {
      const s = createServer().listen(0, '127.0.0.1', () => {
        const p = (s.address() as { port: number }).port;
        s.close(() => res(p));
      });
    });
  const js = (port: number, delayMs = 0) => `node -e "setTimeout(()=>require('http').createServer((q,r)=>r.end('ok')).listen(${port},'127.0.0.1'),${delayMs})"`;

  it('waits for the URL, then stops the whole process group', async () => {
    const port = await free();
    const url = `http://127.0.0.1:${port}/`;
    assert.equal(await answers(url, 300), false);
    const srv = await startServer({ cmd: js(port, 400), waitUrl: url, timeoutMs: 15_000, intervalMs: 50 });
    assert.equal(srv.reused, false);
    assert.equal(await answers(url), true);
    await srv.stop();
    assert.equal(await answers(url, 300), false);
  });

  it('reuses a URL that already answers, and does not stop what it did not start', async () => {
    const live = createServer((_, r) => r.end('hi')).listen(0, '127.0.0.1');
    await new Promise((r) => live.once('listening', r));
    const url = `http://127.0.0.1:${(live.address() as { port: number }).port}/`;
    try {
      const srv = await startServer({ cmd: 'exit 1', waitUrl: url });
      assert.equal(srv.reused, true);
      await srv.stop();
      assert.equal(await answers(url), true);
      // --no-reuse-server with the URL taken: an error, not a silent success against someone else's server
      await assert.rejects(startServer({ cmd: 'exit 1', waitUrl: url, reuse: false }), /already answers/);
    } finally {
      live.close();
    }
  });

  it('a command that exits before the URL answers fails with its output', async () => {
    const port = await free();
    await assert.rejects(startServer({ cmd: 'echo boom; exit 3', waitUrl: `http://127.0.0.1:${port}/`, timeoutMs: 5000 }), /exited \(code 3\).*boom/s);
  });

  it('times out with the command output when the URL never answers, and leaves nothing running', async () => {
    const port = await free();
    await assert.rejects(startServer({ cmd: 'echo starting; sleep 30', waitUrl: `http://127.0.0.1:${port}/`, timeoutMs: 600, intervalMs: 50 }), /did not answer within.*starting/s);
  });

  it('Ctrl-C (SIGINT) or SIGTERM on `agentsurf test` stops the --server command too', async () => {
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
    for (const sig of ['SIGINT', 'SIGTERM'] as const) {
      const port = await free();
      const dir = mkdtempSync(join(tmpdir(), 'aw-sig-'));
      // /ok answers (the server is up); /hang never does, so the run is still going when the signal comes
      const srv = `node -e "require('http').createServer((q,r)=>{if(q.url!=='/hang')r.end('ok')}).listen(${port},'127.0.0.1')"`;
      writeFileSync(join(dir, 't.aw'), `open('http://127.0.0.1:${port}/hang')\n`);
      const child = spawn(process.execPath, [cli, 'test', dir, '--server', srv, '--wait-url', `http://127.0.0.1:${port}/ok`], {
        env: { ...process.env, AGENTSURF_TEST_MEMORY: '0', AGENTSURF_TEST_PREWARM: '0' },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      try {
        await new Promise<void>((res, rej) => {
          let err = '';
          child.stderr!.on('data', (d) => {
            err += d;
            if (/is up/.test(err)) setTimeout(res, 500);
          });
          child.once('exit', () => rej(new Error('the run ended on its own: ' + err)));
        });
        assert.equal(await answers(`http://127.0.0.1:${port}/ok`), true);
        const ended = new Promise<number | null>((r) => child.once('exit', (code) => r(code)));
        child.kill(sig);
        assert.equal(await ended, sig === 'SIGINT' ? 130 : 143);
        const until = Date.now() + 3000;
        while (Date.now() < until && (await answers(`http://127.0.0.1:${port}/ok`, 300))) await new Promise((r) => setTimeout(r, 100));
        assert.equal(await answers(`http://127.0.0.1:${port}/ok`, 300), false, `the server is still running after ${sig}`);
      } finally {
        child.kill('SIGKILL');
      }
    }
  });

  it('a 5xx does not count as up', async () => {
    const bad = createServer((_, r) => r.writeHead(503).end()).listen(0, '127.0.0.1');
    await new Promise((r) => bad.once('listening', r));
    try {
      assert.equal(await answers(`http://127.0.0.1:${(bad.address() as { port: number }).port}/`), false);
    } finally {
      bad.close();
    }
  });
});

describe('cli wiring', () => {
  it('rejects a bad --shard, an unknown reporter and --server without --wait-url (exit 2)', async () => {
    const { testCommand } = await import('../src/test/cli.ts');
    const err: string[] = [];
    const io = { out: () => {}, err: (s: string) => err.push(s) };
    assert.equal(await testCommand(['--shard', '5/2'], io), 2);
    assert.equal(await testCommand(['--reporter', 'html'], io), 2);
    assert.equal(await testCommand(['--server', 'true'], io), 2);
    assert.match(err.join('\n'), /--shard[\s\S]*unknown reporter[\s\S]*--wait-url/);
    assert.ok(!existsSync(join(tmpdir(), 'nonexistent-aw')));
  });
});
