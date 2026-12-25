#!/usr/bin/env node
// The first file that runs (dist/agentsurf.mjs). It keeps to syntax that old versions of Node can read, so someone
// on one of them gets a sentence about what to do and not a stack trace. The program itself is main.mjs, next to it.
const need = __AW_NODE__;
const have = process.versions.node.split('.').map(Number);
// 23 got the parts of Node 22.15 that we use in 23.8
if (have[0] < need[0] || (have[0] === need[0] && have[1] < need[1]) || (have[0] === 23 && have[1] < 8)) {
  console.error(
    'agentsurf needs Node ' + need.join('.') + ' or newer; this is ' + process.versions.node + ' (' + process.execPath + ').\n' +
      'Install the current version from https://nodejs.org, then run the same command again.',
  );
  process.exit(1);
}
import('./main.mjs').catch((e) => {
  console.error(e);
  process.exit(1);
});
