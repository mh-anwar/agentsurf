// Does the packed package work for someone who has nothing? Packs it, then with an empty home folder and an empty npm cache:
//   1. starts `npx -y agentsurf mcp` the way an MCP client does and opens a page with it
//   2. runs `agentsurf setup` next to a few agents' config files, and starts the server exactly as setup wrote it down
//   3. takes it out again
// Works on Linux, macOS and Windows.   node scripts/smoke-package.mjs [package.tgz | folder with one]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { tryServer } from './mcp-client.mjs';

const win = process.platform === 'win32';
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agentsurf-smoke-')));
const home = join(dir, 'home with space'); // Windows user names have them
mkdirSync(home);
// npm, npx and claude are .cmd files on Windows, which only a shell can start
const quote = (a) => (win && /[\s"]/.test(a) ? `"${a}"` : a);
const sh = (cmd, args, env = process.env) => execFileSync(cmd, win ? args.map(quote) : args, { env, shell: win, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
let tgz = process.argv[2] && resolve(process.argv[2]);
if (tgz && statSync(tgz).isDirectory()) tgz = join(tgz, readdirSync(tgz).find((f) => f.endsWith('.tgz')));
if (!tgz) {
  sh('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', dir]);
  tgz = join(dir, `agentsurf-${version}.tgz`);
}
console.log(`package: ${(statSync(tgz).size / 1024).toFixed(0)} KB`);

const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'), npm_config_cache: join(dir, 'npm'), AGENTSURF_ALLOW_PRIVATE: '1', DO_NOT_TRACK: '1' };
for (const k of ['AGENTSURF_HOME', 'AGENTSURF_STORE', 'AGENTSURF_USAGE_LOG', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'NODE_OPTIONS']) delete env[k];

let dataRequests = 0;
const site = createServer((req, res) => {
  if (req.url === '/count') {
    dataRequests++;
    return res.setHeader('content-type', 'application/json').end('{"count":13}');
  }
  if (req.url === '/stock') return res.setHeader('content-type', 'text/html').end(
    `<!doctype html><main><p id="quantity">Loading</p></main><script>
      (async () => {
        const data = await (await fetch('/count')).json();
        document.getElementById('quantity').textContent = data.count + ' in stock';
      })();
    </script>`);
  res.setHeader('content-type', 'text/html').end('<title>Smoke</title><main><h1>It works from a clean machine</h1></main>');
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
// a page of its own for every check: the session is kept, and a page that is already open comes back as 'no change'
let n = 0;
const program = () => `open('http://127.0.0.1:${site.address().port}/page${++n}')`;
const check = (what, r) => {
  assert.equal(r.server.version, version);
  assert.deepEqual(r.tools, ['web']);
  assert.match(r.text, /It works from a clean machine/);
  console.log(`${what}: first answer after ${r.helloMs} ms, first page after ${r.totalMs} ms`);
};

try {
  const npx = ['-y', '--package', tgz, 'agentsurf'];
  for (const when of ['nothing cached', 'cached']) check(`npx agentsurf mcp, ${when}`, await tryServer('npx', [...npx, 'mcp'].map(quote), { env, program: program(), shell: win }));

  // Resolve from the installed package, never the checkout's development dependencies.
  const consumer = join(dir, 'consumer');
  mkdirSync(consumer);
  writeFileSync(join(consumer, 'package.json'), '{"private":true}');
  sh('npm', ['install', '--prefix', consumer, '--no-fund', '--no-audit', '--ignore-scripts', tgz], env);
  const load = createRequire(join(consumer, 'consumer.mjs'));
  const entry = load.resolve('agentsurf');
  for (const name of ['playwright-core', 'playwright']) {
    assert.throws(() => createRequire(entry).resolve(name), { code: 'MODULE_NOT_FOUND' });
  }
  const { createSurf, steps } = await import(pathToFileURL(entry).href);
  const pool = await createSurf({ allowPrivate: true });
  try {
    const session = pool.newSession();
    assert.match(await session.surf(program()), /It works from a clean machine/);
    const result = await session.run(steps().expectText('It works from a clean machine'));
    assert.equal(result.ok, true, result.text);
    assert.equal(result.text, 'ok');
    assert.equal(result.stats.tier, 'wire');
    const checked = await session.run(steps().expectText('It works from a clean machine'), { evidence: true });
    assert.ok(checked.evidence?.some(e => e.kind === 'expect' && e.passed && e.step === 1));
    assert.equal('evidence' in result, false);
    const child = await session.fork();
    assert.equal((await child.run('view()')).ok, false);
  } finally {
    await pool.close();
  }
  console.log('Native API passed without Playwright');

  // Also exercise a dedicated minimal install. Use a different folder to avoid
  // Node's module cache and the optional readers from the normal install above.
  const lean = join(dir, 'minimal');
  mkdirSync(lean);
  writeFileSync(join(lean, 'package.json'), '{"private":true}');
  sh('npm', ['install', '--prefix', lean, '--omit=optional', '--no-fund', '--no-audit', '--ignore-scripts', tgz], env);
  const leanEntry = createRequire(join(lean, 'consumer.mjs')).resolve('agentsurf');
  for (const name of ['jsdom', 'unpdf', 'playwright-core', 'playwright']) {
    assert.throws(() => createRequire(leanEntry).resolve(name), { code: 'MODULE_NOT_FOUND' });
  }
  const sdk = await import(pathToFileURL(leanEntry).href);
  const auto = await sdk.createSurf({ allowPrivate: true });
  try {
    const read = await auto.newSession().run(sdk.steps()
      .open(`http://127.0.0.1:${site.address().port}/stock`).expectText('13 in stock'));
    assert.ok(read.ok, read.text);
    assert.equal(read.stats.tier, 'wire');
    assert.equal(dataRequests, 1);
    console.log('Minimal package read scripted text over HTTP');
  } finally {
    await auto.close();
  }
  // The script engine and its DOM are part of the package: no browser, no jsdom.
  const scripted = await sdk.createSurf({ engine: 'ghost', allowPrivate: true });
  try {
    const read = await scripted.newSession().run(sdk.steps()
      .open(`http://127.0.0.1:${site.address().port}/stock`).expectText('13 in stock'));
    assert.ok(read.ok, read.text);
    assert.equal(read.stats.tier, 'ghost');
    console.log('Minimal package ran a page script on its own engine');
  } finally {
    await scripted.close();
  }
  for (const engine of process.env.AGENTSURF_CHROME ? ['wire', 'chrome'] : ['wire']) {
    const minimal = await sdk.createSurf({ engine, allowPrivate: true });
    try {
      const result = await minimal.newSession().run(sdk.steps()
        .open(`http://127.0.0.1:${site.address().port}/minimal`)
        .expectText('It works from a clean machine'));
      assert.equal(result.ok, true, result.text);
      assert.equal(result.stats.tier, engine);
      console.log(`Minimal package passed on ${engine}`);
    } finally {
      await minimal.close();
    }
  }

  const demo = JSON.parse(sh('npx', [...npx, 'demo', '--json'], env));
  assert.equal(demo.ok, true);
  assert.match(demo.text, /Saturday 10 am to 4 pm/);
  console.log(`local demo: ${demo.stats.steps} steps, ${demo.stats.fetches} fetches, ${demo.stats.ms} ms`);

  // Exercise the published starter without any dev dependencies, browsers or project setup.
  const cli = join(lean, 'node_modules', 'agentsurf', 'dist', 'agentsurf.mjs');
  const local = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd: lean, env, encoding: 'utf8' });
  const doctor = JSON.parse(local('doctor', '--check', 'wire,ghost', '--no-browser', '--json'));
  assert.equal(doctor.ok, true);
  assert.equal(doctor.network, 'skipped');
  assert.deepEqual(doctor.engines.filter(row => row.check?.ok).map(row => row.engine), ['wire', 'ghost']);
  local('init', 'Library example');
  assert.match(local('test', 'Library example', '--no-browser', '--no-exec'), /2 passed/);
  assert.match(local('run', '--open-file', join('Library example', 'library.html'), "expect('Sunday closed')"), /ok/);
  local('init', '--workshop', 'Field guide');
  assert.match(readFileSync(join(lean, 'Field guide', 'field-guide.aw'), 'utf8'), /Moon jelly/);
  local('capture', '--example', 'Reef demo');
  assert.match(readFileSync(join(lean, 'Reef demo', 'studio.html'), 'utf8'), /Record take/);
  const plan = JSON.parse(local('capture', 'Reef demo/index.html', '--timeline', 'Reef demo/timeline.json',
    '--out', 'reef.mp4', '--dry-run', '--json'));
  assert.equal(plan.frames, 144);
  assert.equal(plan.events, 6);
  assert.equal(existsSync(join(lean, 'reef.mp4')), false);
  assert.equal(JSON.parse(local('capture', '--schema')).type, 'array');
  console.log('Minimal package passed diagnostics, starter tests, a temporary file session and offline capture planning');

  mkdirSync(join(home, '.cursor'));
  mkdirSync(join(home, '.codex'));
  const cursor = join(home, '.cursor', 'mcp.json');
  writeFileSync(cursor, '\ufeff{"mcpServers":{"other":{"command":"x"}}}'); // as Notepad saves it
  const t = Date.now();
  const out = sh('npx', [...npx, 'setup', '--agent', 'cursor,codex'], env);
  console.log(`agentsurf setup: ${Date.now() - t} ms`);
  assert.match(out, /Cursor\s+added/, out);
  assert.match(out, /Codex\s+added/, out);
  const servers = JSON.parse(readFileSync(cursor, 'utf8')).mcpServers;
  assert.deepEqual(servers.other, { command: 'x' });
  check('the entry that setup wrote', await tryServer(servers.agentsurf.command, servers.agentsurf.args, { env, program: program() }));
  const toml = readFileSync(join(home, '.codex', 'config.toml'), 'utf8');
  assert.equal(JSON.parse(/^command = (.*)$/m.exec(toml)[1]), servers.agentsurf.command);
  assert.deepEqual(JSON.parse(/^args = (.*)$/m.exec(toml)[1]), servers.agentsurf.args);
  const launcher = join(home, '.agentsurf', 'bin', win ? 'agentsurf.cmd' : 'agentsurf');
  assert.match(sh(win ? quote(launcher) : launcher, ['--version'], env), new RegExp(`^${version.replaceAll('.', '\\.')}`));

  sh(win ? quote(launcher) : launcher, ['uninstall', '--agent', 'cursor,codex'], env);
  assert.deepEqual(JSON.parse(readFileSync(cursor, 'utf8')).mcpServers, { other: { command: 'x' } });
  assert.ok(existsSync(join(home, '.agentsurf', 'app')), 'uninstall leaves the program; it says how to delete it');
  console.log(`package smoke test passed on ${process.platform} ${process.arch}, node ${process.version}`);
} finally {
  site.close();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {} // Windows may still hold a file; the folder is temporary
}
