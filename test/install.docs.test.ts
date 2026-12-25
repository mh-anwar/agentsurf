// The install links in docs/INSTALL.md are encoded twice and unreadable: decode them and compare with the plain config.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const doc = read('docs/INSTALL.md');
const want = { command: 'npx', args: ['-y', 'agentsurf', 'mcp'] };

test('the install links and files all start the same command', () => {
  const cursor = new URL(/cursor:\/\/anysphere\S+/.exec(doc)![0]);
  assert.equal(cursor.searchParams.get('name'), 'agentsurf');
  assert.deepEqual(JSON.parse(Buffer.from(cursor.searchParams.get('config')!, 'base64').toString()), want);

  const code = new URL(/https:\/\/vscode\.dev\/redirect[^)\s]+/.exec(doc)![0]).searchParams.get('url')!;
  assert.ok(code.startsWith('vscode:mcp/install?'));
  assert.deepEqual(JSON.parse(decodeURIComponent(code.slice(code.indexOf('?') + 1))), { name: 'agentsurf', type: 'stdio', ...want });

  assert.deepEqual(JSON.parse(read('gemini-extension.json')).mcpServers.agentsurf, want);
  // Codex drops the server without a word when the schema line is missing
  assert.deepEqual(JSON.parse(read('plugins/agentsurf/mcp.json')), {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
    mcpServers: { agentsurf: { type: 'stdio', ...want } },
  });
});
