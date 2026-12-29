// agentsurf test: a test's own `# setup:` started while the test before it runs (lookahead), and in-process hooks
// (`# setup: import file.mjs#export`). No browser: the tests only run commands, against a stub runtime.

import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseTestFile, type TestCase } from '../src/test/parse.ts';
import { canLookAhead, IMPORT_HOOK, lookaheadOn, runAll, type RunOptions, type TestResult } from '../src/test/runner.ts';
import type { RuntimeImpl } from '../src/runtime.ts';

let dir = '';
let log = '';
let logger = '';
const saved = process.env.AGENTSURF_TEST_LOOKAHEAD;

// exec()-only tests never reach the runtime: it is there for runCase's clean-up, and fails loudly if a step does
const rt = {
  hinted: new Set<string>(),
  forgetPages: (_id: string, ids: string[]) => ids,
  deps: { store: { get: async () => undefined, del: async () => {} }, engines: {} },
  verbHandler: () => undefined,
  run: async () => {
    throw new Error('a step reached the runtime');
  },
} as unknown as RuntimeImpl;

const opts = (o: Partial<RunOptions> = {}): RunOptions => ({ workers: 1, timeoutMs: 60_000, excerptTokens: 200, ...o });

/** `node log.mjs <event> <ms>`: writes "<time> <event>:start <test>", waits ms, writes ":stop", prints who=<test> */
const L = (event: string, ms = 0) => `node ${logger} ${event} ${ms}`;

interface Ev {
  t: number;
  ev: string;
  name: string;
}
const events = (): Ev[] =>
  existsSync(log)
    ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => {
        const [t, ev, ...name] = l.split(' ');
        return { t: Number(t), ev, name: name.join(' ') };
      })
    : [];
const at = (ev: string, name: string) => {
  const e = events().find((x) => x.ev === ev && x.name === name);
  assert.ok(e, `no ${ev} for ${name} in\n${existsSync(log) ? readFileSync(log, 'utf8') : '(no log)'}`);
  return e.t;
};

async function run(text: string, o: Partial<RunOptions> = {}, file = join(dir, 'look.aw')): Promise<TestResult[]> {
  rmSync(log, { force: true });
  // tests --bail never started are holes: left out, as the report does
  return (await runAll(rt, parseTestFile(text, file), opts(o))).filter((r): r is TestResult => !!r);
}

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'aw-look-'));
  log = join(dir, 'events.log');
  logger = join(dir, 'log.mjs');
  process.env.LOOK_LOG = log;
  writeFileSync(
    logger,
    `import { appendFileSync } from 'node:fs';
const [ev, ms] = process.argv.slice(2);
const name = process.env.AGENTSURF_TEST_NAME;
const put = (what) => appendFileSync(process.env.LOOK_LOG, Date.now() + ' ' + ev + ':' + what + ' ' + name + '\\n');
put('start');
await new Promise((r) => setTimeout(r, Number(ms) || 0));
put('stop');
console.log('who=' + name);
`,
  );
  writeFileSync(
    join(dir, 'world.mjs'),
    `globalThis.__awLoads = (globalThis.__awLoads ?? 0) + 1;
export async function makeWorld(base, ctx) { return { who: ctx.name, base_seen: base, loads: globalThis.__awLoads, nested: { no: 1 }, worker_seen: ctx.worker }; }
export default (base, ctx) => 'plain=' + base + '\\nwho=' + ctx.name;
export function broken() { throw new TypeError('no world today'); }
`,
  );
});

beforeEach(() => {
  delete process.env.AGENTSURF_TEST_LOOKAHEAD;
});

after(() => {
  if (saved === undefined) delete process.env.AGENTSURF_TEST_LOOKAHEAD;
  else process.env.AGENTSURF_TEST_LOOKAHEAD = saved;
  rmSync(dir, { recursive: true, force: true });
});

const three = () => `## a
# setup: ${L('setup')}
exec('${L('step', 800)}')
exec('echo \${who}', expect='a')
## b
# setup: ${L('setup')}
exec('${L('step', 800)}')
exec('echo \${who}', expect='b')
## c
# setup: ${L('setup')}
exec('${L('step', 800)}')
exec('echo \${who}', expect='c')
`;

describe('agentsurf test: lookahead', () => {
  it('is opt-in: off unless AGENTSURF_TEST_LOOKAHEAD=1, with any number of workers', () => {
    assert.equal(lookaheadOn({ workers: 1 }, {}), false);
    assert.equal(lookaheadOn({ workers: 3 }, {}), false);
    assert.equal(lookaheadOn({ workers: 3 }, { AGENTSURF_TEST_LOOKAHEAD: '1' }), true);
    assert.equal(lookaheadOn({ workers: 3 }, { AGENTSURF_TEST_LOOKAHEAD: '0' }), false);
    assert.equal(lookaheadOn({ workers: 1 }, { AGENTSURF_TEST_LOOKAHEAD: '1' }), true);
    assert.equal(lookaheadOn({ workers: 3, exec: false }, { AGENTSURF_TEST_LOOKAHEAD: '1' }), false);
  });

  it('is off when the tests run longest first on two or more workers (a claim would hold the next longest back)', () => {
    assert.equal(lookaheadOn({ workers: 3, order: 'longest' }, {}), false);
    assert.equal(lookaheadOn({ workers: 3, order: 'longest' }, { AGENTSURF_TEST_LOOKAHEAD: '1' }), false);
    assert.equal(lookaheadOn({ workers: 3, order: 'file' }, { AGENTSURF_TEST_LOOKAHEAD: '1' }), true);
    // one worker: the next test is that worker's anyway
    assert.equal(lookaheadOn({ workers: 1, order: 'longest' }, { AGENTSURF_TEST_LOOKAHEAD: '1' }), true);
  });

  it('runAll with order longest and two workers starts no setup ahead', async () => {
    process.env.AGENTSURF_TEST_LOOKAHEAD = '1';
    const names = [1, 2, 3, 4, 5, 6].map((n) => `t${n}`);
    const text = names.map((n) => `## ${n}\n# setup: ${L('setup')}\nexec('${L('step', 300)}')\n`).join('');
    const rs = await run(text, { workers: 2, order: 'longest' });
    assert.ok(rs.every((r) => r.ok));
    // the k-th test (from 0) starts only when a worker frees up: at least k-1 tests have ended by then
    const stops = events().filter((e) => e.ev === 'step:stop').map((e) => e.t);
    names.forEach((n, k) => {
      if (k < 2) return;
      const t = at('setup:start', n);
      assert.ok(stops.filter((x) => x <= t).length >= k - 1, `${n}'s setup started ahead`);
    });
  });

  it('only looks ahead within a file, past no teardown, to a test with a setup that does not name ${worker}', () => {
    const [a, b, c, d, e] = parseTestFile('## a\nexec("true")\n## b\n# setup: x\nexec("true")\n## c\n# setup: y\n# teardown: z\nexec("true")\n## d\n# setup: seed ${worker}\nexec("true")\n## e\n# skip: yes\n# setup: q\nexec("true")\n', 'one.aw');
    const [other] = parseTestFile('## f\n# setup: x\nexec("true")\n', 'two.aw');
    assert.equal(canLookAhead(a, b, {}), true);
    assert.equal(canLookAhead(b, a, {}), false, 'no setup of its own');
    assert.equal(canLookAhead(b, c, {}), false, 'the next test has a teardown');
    assert.equal(canLookAhead(c, b, {}), false, 'this test has a teardown');
    assert.equal(canLookAhead(a, d, {}), false, '${worker}');
    assert.equal(canLookAhead(a, e, {}), false, 'skipped');
    assert.equal(canLookAhead(a, other, {}), false, 'another file');
    assert.equal(canLookAhead(a, b, { exec: false }), false);
    // a file-level setup is the file's, run once: never looked ahead
    const [s1, s2] = parseTestFile('# setup: seed\n## s1\nexec("true")\n## s2\nexec("true")\n', 'three.aw');
    assert.equal(canLookAhead(s1, s2, {}), false);
    assert.deepEqual(s2.fileSetup, ['seed']);
  });

  it("starts the next test's setup while the test before it runs, and each test keeps its own values", async () => {
    process.env.AGENTSURF_TEST_LOOKAHEAD = '1';
    const rs = await run(three());
    assert.deepEqual(rs.map((r) => [r.name, r.ok, r.failure?.message]), [['a', true, undefined], ['b', true, undefined], ['c', true, undefined]]);
    assert.ok(at('setup:start', 'b') < at('step:stop', 'a'), "b's setup ran during a");
    assert.ok(at('setup:start', 'c') < at('step:stop', 'b'), "c's setup ran during b");
    // the steps themselves stay in order on the one worker
    assert.ok(at('step:start', 'b') > at('step:stop', 'a'));
  });

  it('runs setups in line with one worker by default, and when switched off', async () => {
    for (const env of [undefined, '0']) {
      if (env === undefined) delete process.env.AGENTSURF_TEST_LOOKAHEAD;
      else process.env.AGENTSURF_TEST_LOOKAHEAD = env;
      const rs = await run(three());
      assert.ok(rs.every((r) => r.ok));
      assert.ok(at('setup:start', 'b') > at('step:stop', 'a'), `env=${env}`);
      assert.ok(at('setup:start', 'c') > at('step:stop', 'b'), `env=${env}`);
    }
    process.env.AGENTSURF_TEST_LOOKAHEAD = '0';
    const rs = await run(three(), { workers: 2 });
    assert.ok(rs.every((r) => r.ok));
  });

  it('looks ahead with two workers, each test still getting its own values and its worker number', async () => {
    const text = [1, 2, 3, 4, 5, 6].map((n) => `## t${n}\n# setup: ${L('setup')}\nexec('${L('step', 300)}')\nexec('echo \${who} \${worker}', expect='/^t${n} [01]$/')\n`).join('');
    const rs = await run(text, { workers: 2 });
    assert.deepEqual(rs.map((r) => [r.name, r.ok, r.failure?.message]), [1, 2, 3, 4, 5, 6].map((n) => [`t${n}`, true, undefined]));
    assert.equal(events().filter((e) => e.ev === 'setup:stop').length, 6, 'one setup per test');
  });

  it('reports a looked-ahead setup that fails exactly as one run in line', async () => {
    const text = `## a\n# setup: ${L('setup')}\nexec('${L('step', 300)}')\n## b\n# setup: node -e "console.error('Error: no seed'); process.exit(3)"\nexec('echo never')\n## c\n# setup: ${L('setup')}\nexec('echo \${who}', expect='c')\n`;
    const strip = (rs: TestResult[]) => rs.map(({ ms: _ms, ...r }) => r);
    process.env.AGENTSURF_TEST_LOOKAHEAD = '1';
    const on = await run(text);
    process.env.AGENTSURF_TEST_LOOKAHEAD = '0';
    const off = await run(text);
    assert.deepEqual(strip(on), strip(off));
    assert.equal(on[1].ok, false);
    assert.equal(on[1].steps, 0);
    assert.deepEqual(on[1].failure, { line: 4, step: `# setup: node -e "console.error('Error: no seed'); process.exit(3)"`, message: 'setup failed: Error: no seed — exit code 3', excerpt: '' });
    assert.equal(on[2].ok, true);
  });

  it('--bail: a test claimed ahead is not run or reported, and the run waits for its setup to end', async () => {
    process.env.AGENTSURF_TEST_LOOKAHEAD = '1';
    const text = `## a\n# setup: ${L('setup')}\nexec('node -e "process.exit(1)"')\n## b\n# setup: ${L('setup', 600)}\nexec('${L('step')}')\n## c\nexec('${L('step')}')\n`;
    const rs = await run(text, { bail: true });
    assert.deepEqual(rs.map((r) => [r.name, r.ok]), [['a', false]]);
    // b's setup was started ahead and had finished by the time the run returned; its steps never ran
    assert.ok(at('setup:stop', 'b'));
    assert.equal(events().filter((e) => e.ev.startsWith('step')).length, 0);
  });

  it("keeps a test's teardown before the next test's setup", async () => {
    process.env.AGENTSURF_TEST_LOOKAHEAD = '1';
    const text = `## a\n# setup: ${L('setup')}\n# teardown: ${L('teardown', 300)}\nexec('${L('step', 300)}')\n## b\n# setup: ${L('setup')}\nexec('${L('step')}')\n`;
    const rs = await run(text);
    assert.ok(rs.every((r) => r.ok));
    assert.ok(at('setup:start', 'b') > at('teardown:stop', 'a'));
  });

  it('does not look past the end of a file', async () => {
    process.env.AGENTSURF_TEST_LOOKAHEAD = '1';
    rmSync(log, { force: true });
    const cases: TestCase[] = [...parseTestFile(`## a\n# setup: ${L('setup')}\nexec('${L('step', 300)}')\n`, join(dir, 'one.aw')), ...parseTestFile(`## b\n# setup: ${L('setup')}\nexec('${L('step')}')\n`, join(dir, 'two.aw'))];
    const rs = (await runAll(rt, cases, opts())) as TestResult[];
    assert.ok(rs.every((r) => r.ok));
    assert.ok(at('setup:start', 'b') > at('step:stop', 'a'));
  });

  it("--retries: a retried test's setup runs again before the next test's, whose looked-ahead setup is given up", async () => {
    process.env.AGENTSURF_TEST_LOOKAHEAD = '1';
    // flip.mjs FILE: fails the first time (FILE absent), passes after
    const flip = join(dir, 'flip.mjs');
    const mark = join(dir, 'flip.mark');
    rmSync(mark, { force: true });
    writeFileSync(flip, `import { existsSync, writeFileSync } from 'node:fs';\nif (!existsSync(process.argv[2])) { writeFileSync(process.argv[2], '1'); process.exit(1); }\n`);
    const text = `## a\n# setup: ${L('setup')}\nexec('${L('step', 300)}')\nexec('node ${flip} ${mark}')\n## b\n# setup: ${L('setup')}\nexec('${L('step')}')\nexec('echo \${who}', expect='b')\n`;
    const rs = await run(text, { retries: 1 });
    assert.deepEqual(rs.map((r) => [r.name, r.ok, r.flaky]), [['a', true, true], ['b', true, undefined]]);
    const ev = events();
    const last = (e: string, name: string) => Math.max(...ev.filter((x) => x.ev === e && x.name === name).map((x) => x.t));
    assert.equal(ev.filter((x) => x.ev === 'setup:start' && x.name === 'a').length, 2, "a's setup ran again for the retry");
    assert.equal(ev.filter((x) => x.ev === 'setup:start' && x.name === 'b').length, 2, "b's setup: once ahead (given up), once in line");
    assert.ok(last('setup:start', 'b') >= last('setup:stop', 'a'), "b's own setup ran after a's retry's setup");
    assert.ok(last('setup:start', 'b') >= last('step:stop', 'a'), "and after a's retry ended (in line)");
  });
});

describe('agentsurf test: in-process setup (import file#export)', () => {
  it('tells the import form from a command that starts with "import"', () => {
    assert.deepEqual(IMPORT_HOOK.exec('import app/world.mjs#makeWorld')?.slice(1, 3), ['app/world.mjs', 'makeWorld']);
    assert.deepEqual(IMPORT_HOOK.exec('import ./w.ts')?.slice(1, 3), ['./w.ts', undefined]);
    assert.equal(IMPORT_HOOK.exec('import -window root shot.png'), null);
    assert.equal(IMPORT_HOOK.exec('import app/world.mjs --flag'), null);
  });

  it('calls the export with the base and the test, once-loaded module, scalar values only', async () => {
    const w = join(dir, 'world.mjs');
    const text = `## a\n# setup: import ${w}#makeWorld\nexec('echo \${who} \${base_seen} \${worker_seen}', expect='a http://127.0.0.1:9/ 0')\n## b\n# setup: import ${w}#makeWorld\nexec('echo \${who} \${loads}', expect='b 1')\nexec('echo \${nested}')\n## c\n# setup: import ${w}\nexec('echo \${who} \${plain}', expect='c http://127.0.0.1:9')\n`;
    const rs = await run(text, { base: 'http://127.0.0.1:9/' });
    assert.equal(rs[0].ok, true, rs[0].failure?.message ?? "");
    // nested objects are not values (as with a printed JSON object)
    assert.equal(rs[1].ok, false);
    assert.match(rs[1].failure!.message, /\$\{nested\} is not set/);
    assert.equal(rs[1].steps, 1, 'the module was loaded once: ${loads} is 1');
    assert.equal(rs[2].ok, true, rs[2].failure?.message ?? "");
  });

  it('a throwing or missing export fails the test like a failing command; --no-exec refuses it', async () => {
    const w = join(dir, 'world.mjs');
    const rs = await run(`## a\n# setup: import ${w}#broken\nexec('echo x')\n## b\n# setup: import ${w}#nope\nexec('echo x')\n## c\n# setup: import ${join(dir, 'missing.mjs')}\nexec('echo x')\n`);
    assert.equal(rs[0].failure?.message, 'setup failed: TypeError: no world today');
    assert.equal(rs[0].failure?.step, `# setup: import ${w}#broken`);
    assert.match(rs[1].failure!.message, /^setup failed: .*world\.mjs has no function 'nope' \(it exports .*makeWorld.*: use import .*#/);
    assert.match(rs[2].failure!.message, /^setup failed: .*Cannot find module/);
    const no = await run(`## a\n# setup: import ${w}#makeWorld\nexec('echo x')\n`, { exec: false });
    assert.equal(no[0].failure?.message, 'setup commands are switched off (--no-exec)');
  });

  it('works as a file-level setup and as --setup', async () => {
    const w = join(dir, 'world.mjs');
    const rs = await run(`# setup: import ${w}#makeWorld\n## a\nexec('echo \${who}', expect='a')\n`);
    // a file-level hook has no test name: ${who} is empty, and the test sees it
    assert.equal(rs[0].ok, false);
    assert.match(rs[0].failure!.message, /\$\{who\} is not set/);
    const rs2 = await run(`## a\nexec('echo \${plain}', expect='http://127.0.0.1:9')\n`, { base: 'http://127.0.0.1:9', runSetup: [`import ${w}`] });
    assert.equal(rs2[0].ok, true, rs2[0].failure?.message ?? "");
  });
});
