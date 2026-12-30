#!/usr/bin/env node
// The first file that runs (dist/agentsurf.mjs). It keeps to syntax that old versions of Node can read, so someone
// on one of them gets a sentence about what to do and not a stack trace. The program itself is main.mjs, next to it.
const need = __AW_NODE__;
const have = process.versions.node.split('.').map(Number);
// 23 got the parts of Node 22.15 that we use in 23.8
if (have[0] < need[0] || (have[0] === need[0] && have[1] < need[1]) || (have[0] === 23 && have[1] < 8)) {
  console.error(
    'agentsurf needs Node ' + need.join('.') + ' or newer (Node 23 requires 23.8+). This is ' + process.versions.node + ' (' + process.execPath + ').\n' +
      'Install the current version from https://nodejs.org, then run the same command again.',
  );
  process.exit(1);
}
// Reuse V8's compilation of the bundled modules across CLI and stdio launches.
// Honour Node's cache settings. A missing or unwritable home must not prevent startup.
if (!process.env.NODE_COMPILE_CACHE && !process.env.NODE_DISABLE_COMPILE_CACHE) {
  try {
    const home = process.getBuiltinModule('node:os').homedir();
    const dir = process.getBuiltinModule('node:path').join(home, '.cache', 'agentsurf');
    process.getBuiltinModule('node:module').enableCompileCache(dir);
  } catch {}
}
// `agentsurf run` first asks the helper that keeps pages open (client.mjs, a small file); main.mjs is loaded only if it is needed
const quick = process.argv.includes('run')
  ? import('./client.mjs')
      .then((m) => m.quickRun(process.argv.slice(2)))
      .then((h) => {
        globalThis.__agentsurfRun = h;
        return h.done;
      })
  : Promise.resolve(false);
quick
  .then((done) => (done ? undefined : import('./main.mjs').then((m) => m.start())))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
