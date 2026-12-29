// Bundle the CLI into one file with no runtime dependencies, so `npx agentsurf` installs nothing else.
// Heavy optional pieces (the ghost engine's DOM library, the PDF reader) stay external and are
// loaded only if present. The licences of the packages bundled in are written to dist/THIRD_PARTY_NOTICES.md.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { bundledPackages, noticesText } from './notices.mjs';

mkdirSync('dist', { recursive: true });
// the commit being built, so `agentsurf --version` can say which build is installed (0.1.0+c399234)
let commit = process.env.AGENTSURF_COMMIT ?? '';
if (!commit) {
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {}
}
const define = { __AW_COMMIT__: JSON.stringify(/^[0-9a-f]{7,40}$/.test(commit) ? commit : '') };
/**
 * undici's index loads everything it has (mocks, caches, WebSocket, interceptors that need a newer Node). Only four
 * things of it are used, so only their files go in (and what the index does on load: request() and friends on every dispatcher): a smaller bundle that also starts on older versions of Node.
 */
const undiciParts = {
  name: 'undici-parts',
  setup(b) {
    b.onResolve({ filter: /^undici$/ }, () => ({ path: 'undici', namespace: 'undici-parts' }));
    b.onLoad({ filter: /.*/, namespace: 'undici-parts' }, () => ({
      resolveDir: process.cwd(),
      contents: `Object.assign(require('./node_modules/undici/lib/dispatcher/dispatcher.js').prototype, require('./node_modules/undici/lib/api/index.js'));
        exports.Agent = require('./node_modules/undici/lib/dispatcher/agent.js');
        exports.ProxyAgent = require('./node_modules/undici/lib/dispatcher/proxy-agent.js');
        exports.buildConnector = require('./node_modules/undici/lib/core/connect.js');
        exports.fetch = (...a) => require('./node_modules/undici/lib/web/fetch/index.js').fetch(...a);`,
    }));
  },
};
const bundles = [];
bundles.push(await build({
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/main.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minifySyntax: true,
  minifyWhitespace: true,
  keepNames: false,
  legalComments: 'none',
  external: ['jsdom', 'unpdf', 'esbuild', 'playwright-core', 'playwright'],
  plugins: [undiciParts],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
  define,
  metafile: true,
}));
writeFileSync('dist/native.mjs', "export { createSurf } from './main.mjs';\n");
writeFileSync('dist/native.d.mts', readFileSync('src/native.d.mts'));
// Keep the optional driver and native assertions out of CLI startup.
const testModules = ['browsers', 'assertions'];
await build({
  entryPoints: testModules.map(name => 'src/test/' + name + '.ts'),
  outdir: 'dist', outExtension: { '.js': '.mjs' }, platform: 'node', format: 'esm', target: 'node22',
});
for (const name of testModules) writeFileSync('dist/' + name + '.d.mts', readFileSync('src/test/' + name + '.d.mts'));
writeFileSync('dist/test.mjs', `export { createSurfTest } from './main.mjs';
export { expect } from './assertions.mjs';
export * from './browsers.mjs';
`);
writeFileSync('dist/test.d.mts', readFileSync('src/test/public.d.mts'));
// the ghost engine's page process: one per live page, found next to the bundle at run time
bundles.push(await build({
  entryPoints: ['src/engines/ghost/child.ts'],
  outfile: 'dist/ghost-child.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minifySyntax: true,
  minifyWhitespace: true,
  legalComments: 'none',
  external: ['jsdom'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
  define,
  metafile: true,
}));
// what `agentsurf run` loads first: it asks the helper that keeps pages open (src/helper) and needs nothing else for that
bundles.push(await build({
  entryPoints: ['src/run.ts'],
  outfile: 'dist/client.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minifySyntax: true,
  minifyWhitespace: true,
  legalComments: 'none',
  logLevel: 'warning',
  define,
  metafile: true,
}));
// the launcher in front of it, with the version of Node that package.json asks for
const engine = /^>=(\d+)\.(\d+)/.exec(JSON.parse(readFileSync('package.json', 'utf8')).engines.node);
writeFileSync('dist/agentsurf.mjs', readFileSync('scripts/launcher.mjs', 'utf8').replace('__AW_NODE__', `[${engine[1]}, ${engine[2]}]`));
const pkgs = bundledPackages(bundles.map((b) => b.metafile));
writeFileSync('dist/THIRD_PARTY_NOTICES.md', noticesText(pkgs));
console.log(`dist/THIRD_PARTY_NOTICES.md: ${pkgs.length} bundled packages (${pkgs.map((p) => p.name).join(', ')})`);
chmodSync('dist/agentsurf.mjs', 0o755);
for (const f of ['dist/main.mjs', 'dist/client.mjs', 'dist/ghost-child.mjs']) console.log(`${f} ${(statSync(f).size / 1024).toFixed(0)} KB`);

