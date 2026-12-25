// Puts the version of package.json into every other file that states it. `npm version` runs this, so a release
// is `npm version patch` and a push of the tag; test/version.test.ts fails when a file was missed.
import { readFileSync, writeFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
export const FILES = [
  'server.json',
  'gemini-extension.json',
  'plugins/agentsurf/plugin.json',
  'plugins/agentsurf/.claude-plugin/plugin.json',
  'plugins/agentsurf/.cursor-plugin/plugin.json',
];
for (const f of FILES) writeFileSync(f, readFileSync(f, 'utf8').replace(/("version": )"[^"]*"/g, `$1"${version}"`));
writeFileSync('src/version.ts', readFileSync('src/version.ts', 'utf8').replace(/VERSION = '[^']*'/, `VERSION = '${version}'`));
console.log(`version ${version} in src/version.ts, ${FILES.join(', ')}`);
