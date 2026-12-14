// The npm package ships the licences of what it bundles: NOTICE and LICENSE are in `files`, and the build's notices
// name every bundled package with its licence text (the bundles are minified with their comments dropped).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
// @ts-expect-error a plain .mjs build script, no types
import { bundledPackages, noticesText } from '../scripts/notices.mjs';

test('package.json ships LICENSE, NOTICE and dist (where THIRD_PARTY_NOTICES.md is written)', () => {
  const files: string[] = JSON.parse(readFileSync('package.json', 'utf8')).files;
  for (const f of ['LICENSE', 'NOTICE', 'dist']) assert.ok(files.includes(f), `${f} is not in files: ${files}`);
  assert.match(readFileSync('scripts/build.mjs', 'utf8'), /dist\/THIRD_PARTY_NOTICES\.md/);
});

test('the notices list every package bundled into the CLI, with its licence text', async () => {
  const r = await build({ entryPoints: ['src/cli.ts'], bundle: true, write: false, platform: 'node', format: 'esm', metafile: true, logLevel: 'silent', external: ['jsdom', 'unpdf', 'esbuild', 'playwright-core', 'playwright'] });
  const pkgs: { name: string; license: string; text: string }[] = bundledPackages([r.metafile]);
  const names = pkgs.map((p) => p.name);
  for (const n of ['htmlparser2', 'undici', 'entities']) assert.ok(names.includes(n), `${n} missing from ${names}`);
  for (const n of ['jsdom', 'unpdf', 'esbuild']) assert.ok(!names.includes(n), `${n} is external, not bundled`);
  for (const p of pkgs) assert.ok(p.license && p.text, `${p.name}: licence ${p.license}, text ${p.text.length} chars`);
  const md = noticesText(pkgs);
  assert.match(md, /^- htmlparser2 [\d.]+: MIT$/m);
  assert.match(md, /^- undici [\d.]+: MIT$/m);
  assert.match(md, /Permission is hereby granted, free of charge/);
});
