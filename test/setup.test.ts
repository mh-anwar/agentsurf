import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lastingNode, setup } from '../src/setup.ts';
import { STARTER, STARTER_ARGS } from '../src/tooldoc.ts';

function home(): string {
  return mkdtempSync(join(tmpdir(), 'aw-setup-'));
}
const base = (h: string) => ({ home: h, platform: 'linux' as const, env: {}, entry: '/opt/agentsurf/dist/agentsurf.mjs', node: '/usr/bin/node', useCli: false });

test('setup registers with the agents that are installed and leaves the rest alone', () => {
  const h = home();
  mkdirSync(join(h, '.cursor'));
  mkdirSync(join(h, '.codex'));
  writeFileSync(join(h, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } }, keep: 1 }));
  writeFileSync(join(h, '.codex', 'config.toml'), 'model = "gpt"\n\n[mcp_servers.other]\ncommand = "x"\n');
  const r = setup(base(h));
  assert.deepEqual(r.changes.map((c) => [c.agent, c.action]), [['cursor', 'added'], ['codex', 'added']]);
  const cur = JSON.parse(readFileSync(join(h, '.cursor', 'mcp.json'), 'utf8'));
  assert.deepEqual(cur.mcpServers.agentsurf, { command: '/usr/bin/node', args: ['/opt/agentsurf/dist/agentsurf.mjs', 'mcp'] });
  assert.equal(cur.mcpServers.other.command, 'x');
  assert.equal(cur.keep, 1);
  const toml = readFileSync(join(h, '.codex', 'config.toml'), 'utf8');
  assert.match(toml, /model = "gpt"/);
  assert.match(toml, /\[mcp_servers\.other\]\ncommand = "x"/);
  assert.match(toml, /\[mcp_servers\.agentsurf\]\ncommand = "\/usr\/bin\/node"\nargs = \["\/opt\/agentsurf\/dist\/agentsurf\.mjs", "mcp"\]\ntool_timeout_sec = 360/);
  assert.ok(existsSync(join(h, '.cursor', 'mcp.json.agentsurf-backup')));
  assert.ok(!existsSync(join(h, '.gemini')), 'agents that are not installed get no files');
  assert.match(readFileSync(join(h, '.agentsurf', 'bin', 'agentsurf'), 'utf8'), /exec "\/usr\/bin\/node" "\/opt\/agentsurf\/dist\/agentsurf\.mjs" "\$@"/);
  assert.match(r.text, /Cursor\s+added/);
  assert.ok(r.text.includes(STARTER_ARGS));
  assert.ok(r.text.includes(`"${r.launcher}" run "${STARTER}"`));
});

test('setup is idempotent, updates a changed path, and removes only its own entry', () => {
  const h = home();
  mkdirSync(join(h, '.cursor'));
  mkdirSync(join(h, '.codex'));
  mkdirSync(join(h, '.gemini'));
  writeFileSync(join(h, '.codex', 'config.toml'), '[mcp_servers.agentsurf]\ncommand = "old"\ntool_timeout_sec = 450 # custom\nargs = ["mcp"]\n\n[mcp_servers.agentsurf.env]\nA = "1"\n\n[other]\nx = 1\n');
  setup(base(h));
  const again = setup(base(h));
  assert.ok(again.changes.every((c) => c.action === 'unchanged'), JSON.stringify(again.changes));
  const toml = readFileSync(join(h, '.codex', 'config.toml'), 'utf8');
  assert.match(toml, /tool_timeout_sec = 450 # custom/);
  assert.ok(!toml.includes('"old"') && !toml.includes('A = "1"'));
  assert.match(toml, /\[other\]\nx = 1/);
  const moved = setup({ ...base(h), entry: '/new/agentsurf.mjs' });
  assert.ok(moved.changes.every((c) => c.action === 'updated'));
  const gone = setup({ ...base(h), remove: true });
  assert.ok(gone.changes.every((c) => c.action === 'removed'));
  assert.deepEqual(JSON.parse(readFileSync(join(h, '.gemini', 'settings.json'), 'utf8')).mcpServers, {});
  assert.ok(!readFileSync(join(h, '.codex', 'config.toml'), 'utf8').includes('agentsurf'));
});

test('setup never rewrites a config it cannot parse; --agent picks agents; dry run writes nothing', () => {
  const h = home();
  mkdirSync(join(h, '.cursor'));
  const jsonc = '{\n  // my servers\n  "mcpServers": {}\n}\n';
  writeFileSync(join(h, '.cursor', 'mcp.json'), jsonc);
  const r = setup(base(h));
  assert.equal(r.changes[0].action, 'skipped');
  assert.equal(readFileSync(join(h, '.cursor', 'mcp.json'), 'utf8'), jsonc);
  const dry = setup({ ...base(h), agents: ['vscode', 'opencode', 'nope'], dryRun: true });
  assert.deepEqual(dry.changes.map((c) => [c.agent, c.action]), [['vscode', 'added'], ['opencode', 'added']]);
  assert.ok(!existsSync(join(h, '.config')));
  assert.match(dry.text, /Unknown agent name\(s\): nope/);
  const wet = setup({ ...base(h), agents: ['vscode', 'opencode'] });
  assert.equal(wet.changes.length, 2);
  assert.deepEqual(JSON.parse(readFileSync(join(h, '.config', 'Code', 'User', 'mcp.json'), 'utf8')).servers.agentsurf.type, 'stdio');
  assert.deepEqual(JSON.parse(readFileSync(join(h, '.config', 'opencode', 'opencode.json'), 'utf8')).mcp.agentsurf.command, ['/usr/bin/node', '/opt/agentsurf/dist/agentsurf.mjs', 'mcp']);
});

test('setup started from the npx cache copies itself somewhere permanent', () => {
  const h = home();
  const cache = join(h, '.npm', '_npx', 'abc', 'node_modules');
  mkdirSync(join(cache, 'agentsurf', 'dist'), { recursive: true });
  mkdirSync(join(cache, 'jsdom'), { recursive: true });
  writeFileSync(join(cache, 'agentsurf', 'package.json'), '{"name":"agentsurf"}');
  writeFileSync(join(cache, 'agentsurf', 'dist', 'agentsurf.mjs'), '// bundle');
  writeFileSync(join(cache, 'jsdom', 'index.js'), '');
  mkdirSync(join(h, '.gemini'));
  const dry = setup({ ...base(h), entry: join(cache, 'agentsurf', 'dist', 'agentsurf.mjs'), dryRun: true });
  assert.ok(!existsSync(join(h, '.agentsurf')) && !existsSync(join(h, '.gemini', 'settings.json')));
  assert.match(dry.text, /^Dry run: nothing was changed\.\nagentsurf would be installed: .*\n  would be copied to /);
  assert.doesNotMatch(dry.text, /is installed|^  copied/m, 'a dry run does not claim it did something');
  const r = setup({ ...base(h), entry: join(cache, 'agentsurf', 'dist', 'agentsurf.mjs') });
  assert.match(r.text, /^agentsurf is installed: .*\n  copied to /);
  const app = join(h, '.agentsurf', 'app', 'node_modules');
  assert.equal(r.entry, join(app, 'agentsurf', 'dist', 'agentsurf.mjs'));
  assert.ok(existsSync(r.entry) && existsSync(join(app, 'jsdom', 'index.js')));
  assert.equal(JSON.parse(readFileSync(join(h, '.gemini', 'settings.json'), 'utf8')).mcpServers.agentsurf.args[0], r.entry);
});

test('plain setup prints one optional Lightpanda line and installs nothing', () => {
  const h = home();
  mkdirSync(join(h, '.cursor'));
  let ran = 0;
  const r = setup({ ...base(h), lightpandaInstall: () => (ran++, { ok: true, line: 'x' }) });
  assert.equal(ran, 0);
  assert.equal(r.text.split('\n').filter((l) => /lightpanda/i.test(l)).length, 1);
  assert.ok(r.text.includes('Optional: agentsurf lightpanda install (77 MB, AGPL-3.0, separate program, telemetry off)'));
  assert.ok(!existsSync(join(h, '.agentsurf', 'engines')));
  assert.ok(!setup({ ...base(h), remove: true }).text.includes('Lightpanda'), 'uninstall mentions nothing');
});

test('setup --with-lightpanda installs it; a failure or an unsupported platform is a line, not an error', () => {
  const h = home();
  mkdirSync(join(h, '.cursor'));
  const calls: { command: string[]; home?: string }[] = [];
  const ok = setup({ ...base(h), arch: 'x64', withLightpanda: true, lightpandaInstall: (command, env) => (calls.push({ command, home: env.AGENTSURF_HOME }), { ok: true, line: 'installed lightpanda 1.0.7 at /x (sha256 ok)' }) });
  assert.deepEqual(calls, [{ command: ['/usr/bin/node', '/opt/agentsurf/dist/agentsurf.mjs', 'lightpanda', 'install'], home: join(h, '.agentsurf') }]);
  assert.match(ok.text, /Lightpanda: installed lightpanda 1\.0\.7/);
  assert.ok(!ok.text.includes('Optional: agentsurf lightpanda install'));
  assert.equal(ok.changes[0].action, 'added', 'the agent config change is the same with the flag');

  const bad = setup({ ...base(h), arch: 'x64', withLightpanda: true, lightpandaInstall: () => ({ ok: false, line: 'download failed' }) });
  assert.match(bad.text, /Lightpanda: not installed \(download failed\)/);
  assert.ok(bad.changes.every((c) => c.action === 'unchanged'));
  const threw = setup({ ...base(h), arch: 'x64', withLightpanda: true, lightpandaInstall: () => { throw new Error('boom'); } });
  assert.match(threw.text, /not installed \(boom\)/);

  let ran = 0;
  const odd = setup({ ...base(h), arch: 'ia32', withLightpanda: true, lightpandaInstall: () => (ran++, { ok: true, line: '' }) });
  assert.equal(ran, 0);
  assert.equal(odd.text.split('\n').filter((l) => /lightpanda/i.test(l)).length, 1);
  assert.match(odd.text, /no release binary for this platform/);
});

test('setup --with-lightpanda --dry-run downloads nothing and touches no agent config', () => {
  const h = home();
  mkdirSync(join(h, '.cursor'));
  let ran = 0;
  const r = setup({ ...base(h), arch: 'x64', dryRun: true, withLightpanda: true, lightpandaInstall: () => (ran++, { ok: true, line: '' }) });
  assert.equal(ran, 0);
  assert.match(r.text, /Lightpanda: would be installed/);
  assert.ok(!existsSync(join(h, '.cursor', 'mcp.json')));
});

test("setup never gives Codex a second table for the same server, and leaves the user's own lines as they are", () => {
  for (const head of ['[mcp_servers."agentsurf"]', "[mcp_servers.'agentsurf']", '[ mcp_servers . agentsurf ]', '[mcp_servers.agentsurf] # mine']) {
    const h = home();
    mkdirSync(join(h, '.codex'));
    const f = join(h, '.codex', 'config.toml');
    writeFileSync(f, `note = """a\n\n\n\nb"""\n\n${head}\ncommand = "old"\n\n[mcp_servers."agentsurf".env]\nA = "1"\n\n[mcp_servers.agentsurf2]\ncommand = "other"\n`);
    setup(base(h));
    const toml = readFileSync(f, 'utf8');
    assert.equal(toml.match(/mcp_servers\s*\.\s*["']?agentsurf["']?\s*\]/g)?.length, 1, toml);
    assert.match(toml, /tool_timeout_sec = 360/);
    assert.ok(!toml.includes('"old"') && !toml.includes('A = "1"'), toml);
    assert.ok(toml.startsWith('note = """a\n\n\n\nb"""\n'), toml);
    assert.match(toml, /\[mcp_servers\.agentsurf2\]\ncommand = "other"\n$/);
    setup({ ...base(h), remove: true });
    assert.equal(readFileSync(f, 'utf8'), 'note = """a\n\n\n\nb"""\n\n[mcp_servers.agentsurf2]\ncommand = "other"\n');
  }
});

test('setup reads a file that Windows saved with a byte order mark', () => {
  const h = home();
  mkdirSync(join(h, '.cursor'));
  writeFileSync(join(h, '.cursor', 'mcp.json'), '\ufeff{"mcpServers":{"other":{"command":"x"}}}');
  assert.equal(setup(base(h)).changes[0].action, 'added');
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(h, '.cursor', 'mcp.json'), 'utf8')).mcpServers), ['other', 'agentsurf']);
});

test('every problem says the one thing to do next', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
  const h = home();
  const ro = join(h, '.cursor', 'mcp.json');
  mkdirSync(join(h, '.cursor'));
  writeFileSync(ro, '{}');
  chmodSync(ro, 0o444);
  mkdirSync(join(h, '.config', 'Code', 'User'), { recursive: true });
  writeFileSync(join(h, '.config', 'Code', 'User', 'mcp.json'), '{ // mine\n "servers": {} }');
  const r = setup({ ...base(h), findChrome: () => undefined });
  assert.ok(r.text.includes(`chmod u+w "${ro}"`), r.text);
  assert.match(r.text, /add this inside "servers" in the file:\n\s+"agentsurf": \{"type":"stdio","command":"\/usr\/bin\/node"/);
  assert.match(r.text, /Chrome was not found.*https:\/\/www\.google\.com\/chrome/);
  assert.ok(!setup({ ...base(h), findChrome: () => '/usr/bin/chrome' }).text.includes('Chrome was not found'));

  assert.match(setup(base(home())).text, /No coding agent was found.*--agent \(claude-code, /);

  const locked = home();
  chmodSync(locked, 0o555);
  assert.throws(() => setup(base(locked)), new RegExp(`cannot install to ${locked}/\\.agentsurf: no permission to write it\\. Run: chmod u\\+w "${locked}"`));
  chmodSync(locked, 0o755);
});

test('setup finds Claude Code where CLAUDE_CONFIG_DIR puts it, and Windows agents in APPDATA', () => {
  const h = home();
  const dir = join(h, 'claude-config');
  mkdirSync(dir);
  assert.equal(setup({ ...base(h), env: { CLAUDE_CONFIG_DIR: dir } }).changes[0].file, join(dir, '.claude.json'));
  const w = home();
  mkdirSync(join(w, 'Roaming', 'Claude'), { recursive: true });
  const r = setup({ ...base(w), platform: 'win32', env: { APPDATA: join(w, 'Roaming') }, entry: 'C:\\Users\\A B\\agentsurf.mjs', node: 'C:\\Program Files\\nodejs\\node.exe' });
  assert.deepEqual(r.changes.map((c) => [c.agent, c.action]), [['claude-desktop', 'added']]);
  assert.equal(readFileSync(r.launcher, 'utf8'), '@echo off\r\n"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\A B\\agentsurf.mjs" %*\r\n');
});

test("a package manager's versioned node is registered under the name that survives an upgrade", { skip: process.platform === 'win32' }, () => {
  const h = realpathSync(home());
  const real = join(h, 'Cellar', 'node', '24.1.0', 'bin', 'node');
  mkdirSync(join(real, '..'), { recursive: true });
  mkdirSync(join(h, 'bin'));
  writeFileSync(real, '');
  symlinkSync(real, join(h, 'bin', 'node'));
  assert.equal(lastingNode(real, { PATH: `${join(real, '..')}:${join(h, 'bin')}` }), join(h, 'bin', 'node'));
  assert.equal(lastingNode(real, { PATH: '/nowhere' }), real, 'nothing better: keep what runs');
  assert.equal(lastingNode('/usr/bin/node', { PATH: join(h, 'bin') }), '/usr/bin/node');
});
