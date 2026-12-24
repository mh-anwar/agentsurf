// Builds dist-mcpb/agentsurf.mcpb: one file that Claude Desktop installs with a double click. It holds the packed package and
// its dependencies (plain JavaScript, so one bundle fits every system) and a manifest. Before packing, the server is started
// from the bundle's folder as the manifest says.
//   node scripts/mcpb.mjs [package.tgz]
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { tryServer } from './mcp-client.mjs';

const CLI = '@anthropic-ai/mcpb@2.1.2';
const run = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32' });
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const stage = mkdtempSync(join(tmpdir(), 'agentsurf-mcpb-'));
let tgz = process.argv[2] && resolve(process.argv[2]);
if (!tgz) {
  run('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', stage]);
  tgz = join(stage, `agentsurf-${pkg.version}.tgz`);
}
const root = join(stage, 'bundle');
mkdirSync(root);
writeFileSync(join(root, 'package.json'), '{"private":true}');
run('npm', ['install', '--prefix', root, '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', '--silent', tgz]);
rmSync(join(root, 'node_modules', '.bin'), { recursive: true, force: true });
rmSync(join(root, 'node_modules', '.package-lock.json'), { force: true });
writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'agentsurf-bundle', version: pkg.version, private: true }));
copyFileSync('assets/icon.png', join(root, 'icon.png'));

const entry = 'node_modules/agentsurf/dist/agentsurf.mjs';
const { description } = JSON.parse(readFileSync('server.json', 'utf8'));
writeFileSync(
  join(root, 'manifest.json'),
  JSON.stringify(
    {
      manifest_version: '0.3',
      name: 'agentsurf',
      display_name: 'agentsurf',
      version: pkg.version,
      description,
      author: { name: 'agentsurf', url: 'https://github.com/mh-anwar/agentsurf' },
      repository: { type: 'git', url: 'https://github.com/mh-anwar/agentsurf.git' },
      homepage: 'https://github.com/mh-anwar/agentsurf',
      support: pkg.bugs.url,
      icon: 'icon.png',
      license: pkg.license,
      keywords: pkg.keywords,
      server: { type: 'node', entry_point: entry, mcp_config: { command: 'node', args: ['${__dirname}/' + entry, 'mcp'], env: {} } },
      tools: [{ name: 'web', description: 'Browse and act on the web: a short program of steps per call' }],
      compatibility: { platforms: ['darwin', 'win32', 'linux'], runtimes: { node: pkg.engines.node } },
    },
    null,
    2,
  ),
);
const env = { ...process.env, HOME: stage, USERPROFILE: stage, AGENTSURF_HOME: join(stage, 'state') };
const { mcp_config: start } = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')).server;
const r = await tryServer(process.execPath, start.args.map((a) => a.replace('${__dirname}', root)), { env, program: 'help()' });
if (r.server.version !== pkg.version || !/More steps/.test(r.text)) throw new Error(`the bundle does not work: ${r.text}`);
mkdirSync('dist-mcpb', { recursive: true });
const out = resolve('dist-mcpb', 'agentsurf.mcpb');
run('npx', ['-y', CLI, 'validate', join(root, 'manifest.json')]);
run('npx', ['-y', CLI, 'pack', root, out]);
console.log(`${out} ${(statSync(out).size / 1024 / 1024).toFixed(1)} MB (${readdirSync(join(root, 'node_modules')).length} packages)`);
rmSync(stage, { recursive: true, force: true });
