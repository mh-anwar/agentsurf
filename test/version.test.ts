import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VERSION } from '../src/version.ts';

const json = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
const pkg = json('package.json');

test('the version the code reports is the one in package.json', () => {
  assert.equal(VERSION, pkg.version);
});

test('every file that states the version states the same one (npm version keeps them so)', () => {
  const lock = json('package-lock.json');
  const server = json('server.json');
  const found = { 'package-lock.json': lock.version, 'package-lock.json (root package)': lock.packages[''].version, 'server.json': server.version, 'server.json (npm package)': server.packages[0].version };
  for (const f of ['gemini-extension.json', 'plugins/agentsurf/plugin.json', 'plugins/agentsurf/.claude-plugin/plugin.json', 'plugins/agentsurf/.cursor-plugin/plugin.json']) Object.assign(found, { [f]: json(f).version });
  assert.deepEqual(found, Object.fromEntries(Object.keys(found).map((k) => [k, pkg.version])));
});

test('server.json is what the MCP registry accepts for this npm package', () => {
  const server = json('server.json');
  assert.equal(server.name, 'io.github.mh-anwar/agentsurf');
  assert.equal(pkg.mcpName, server.name, 'the registry checks that the npm package names the server');
  assert.ok(server.description.length <= 100, `description has ${server.description.length} characters, the registry takes 100`);
  assert.equal(server.packages[0].identifier, pkg.name);
  assert.deepEqual(server.packages[0].packageArguments, [{ type: 'positional', value: 'mcp' }]);
  assert.equal(server.packages[0].transport.type, 'stdio');
});
