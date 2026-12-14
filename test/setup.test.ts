import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup } from '../src/setup.ts';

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
  assert.match(toml, /\[mcp_servers\.agentsurf\]\ncommand = "\/usr\/bin\/node"\nargs = \["\/opt\/agentsurf\/dist\/agentsurf\.mjs", "mcp"\]/);
  assert.ok(existsSync(join(h, '.cursor', 'mcp.json.agentsurf-backup')));
  assert.ok(!existsSync(join(h, '.gemini')), 'agents that are not installed get no files');
  assert.match(readFileSync(join(h, '.agentsurf', 'bin', 'agentsurf'), 'utf8'), /exec "\/usr\/bin\/node" "\/opt\/agentsurf\/dist\/agentsurf\.mjs" "\$@"/);
  assert.match(r.text, /Cursor\s+added/);
});

test('setup is idempotent, updates a changed path, and removes only its own entry', () => {
  const h = home();
  mkdirSync(join(h, '.cursor'));
  mkdirSync(join(h, '.codex'));
  mkdirSync(join(h, '.gemini'));
  writeFileSync(join(h, '.codex', 'config.toml'), '[mcp_servers.agentsurf]\ncommand = "old"\nargs = ["mcp"]\n\n[mcp_servers.agentsurf.env]\nA = "1"\n\n[other]\nx = 1\n');
  setup(base(h));
  const again = setup(base(h));
  assert.ok(again.changes.every((c) => c.action === 'unchanged'), JSON.stringify(again.changes));
  const toml = readFileSync(join(h, '.codex', 'config.toml'), 'utf8');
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
  const r = setup({ ...base(h), entry: join(cache, 'agentsurf', 'dist', 'agentsurf.mjs') });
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

test('the old name: setup replaces an agentweb entry with agentsurf, uninstall removes either; AGENTWEB_* and ~/.agentweb are adopted', async () => {
  const h = home();
  mkdirSync(join(h, '.cursor'));
  mkdirSync(join(h, '.codex'));
  writeFileSync(join(h, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { agentweb: { command: 'old' }, other: { command: 'x' } } }));
  writeFileSync(join(h, '.codex', 'config.toml'), '[mcp_servers.agentweb]\ncommand = "old"\n\n[mcp_servers.agentweb.env]\nA = "1"\n\n[other]\nx = 1\n');
  const r = setup(base(h));
  assert.deepEqual(r.changes.map((c) => c.action), ['added', 'added']);
  const cur = JSON.parse(readFileSync(join(h, '.cursor', 'mcp.json'), 'utf8')).mcpServers;
  assert.deepEqual(Object.keys(cur).sort(), ['agentsurf', 'other']);
  const toml = readFileSync(join(h, '.codex', 'config.toml'), 'utf8');
  assert.ok(!toml.includes('agentweb') && toml.includes('[mcp_servers.agentsurf]') && /\[other\]\nx = 1/.test(toml), toml);

  const h2 = home();
  mkdirSync(join(h2, '.cursor'));
  writeFileSync(join(h2, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { agentweb: { command: 'old' } } }));
  assert.deepEqual(setup({ ...base(h2), remove: true }).changes.map((c) => c.action), ['removed']);
  assert.deepEqual(JSON.parse(readFileSync(join(h2, '.cursor', 'mcp.json'), 'utf8')).mcpServers, {});

  const { adoptLegacyName } = await import('../src/legacy.ts');
  const h3 = home();
  mkdirSync(join(h3, '.agentweb'));
  writeFileSync(join(h3, '.agentweb', 'state.db'), 'x');
  const env: NodeJS.ProcessEnv = { AGENTWEB_LIGHT: 'lightpanda', AGENTWEB_STORE: 'old', AGENTSURF_STORE: 'new' };
  adoptLegacyName(env, h3);
  assert.equal(env.AGENTSURF_LIGHT, 'lightpanda');
  assert.equal(env.AGENTSURF_STORE, 'new', 'a value under the new name wins');
  assert.equal(readFileSync(join(h3, '.agentsurf', 'state.db'), 'utf8'), 'x');
  assert.ok(!existsSync(join(h3, '.agentweb')));
});
