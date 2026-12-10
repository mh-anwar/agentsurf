#!/usr/bin/env node
// A stand-in for the Lightpanda binary, so tests never need the real one.
//   version                                   prints FAKE version
//   serve (--host H --port P | --unix-socket S) [--fake-env-out FILE] [--fake-args-out FILE]
//         [--fake-crash-after MS] [--fake-ignore-term] [--fake-never-ready] [--fake-pid-out FILE]
// Serves GET /json/version like Lightpanda does. CommonJS so it runs without a package.json.
'use strict';
const http = require('node:http');
const fs = require('node:fs');

const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

if (cmd === 'version') {
  process.stdout.write('1.0.7\n');
  process.exit(0);
}
if (cmd !== 'serve') {
  process.stderr.write(`fake lightpanda: unknown command ${cmd}\n`);
  process.exit(2);
}

if (opt('--fake-env-out')) fs.writeFileSync(opt('--fake-env-out'), JSON.stringify(process.env));
if (opt('--fake-args-out')) fs.writeFileSync(opt('--fake-args-out'), JSON.stringify(argv));
if (opt('--fake-pid-out')) fs.writeFileSync(opt('--fake-pid-out'), String(process.pid));
if (argv.includes('--fake-ignore-term')) process.on('SIGTERM', () => process.stderr.write('ignoring SIGTERM\n'));

const sock = opt('--unix-socket');
const host = opt('--host') || '127.0.0.1';
const port = Number(opt('--port') || 9222);
const ws = sock ? `ws+unix://${sock}:/` : `ws://${host}:${port}/`;
const server = http.createServer((req, res) => {
  if (req.url === '/json/version' && !argv.includes('--fake-never-ready')) {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ Browser: 'Lightpanda/fake', 'Protocol-Version': '1.3', 'Lightpanda-Version': '1.0.7', webSocketDebuggerUrl: ws }));
  } else {
    res.statusCode = 404;
    res.end();
  }
});
server.on('error', (e) => {
  process.stderr.write(`$level=fatal $msg="address already in use" err=${e.code === 'EADDRINUSE' ? 'AddressInUse' : e.code}\n`);
  process.exit(1);
});
const ready = () => process.stderr.write(`$level=note $msg="server running" ${sock ? `path=${sock}` : `address=${host}:${port}`}\n`);
if (sock) server.listen(sock, ready);
else server.listen(port, host, ready);

const crash = Number(opt('--fake-crash-after') || 0);
if (crash) setTimeout(() => {
  process.stderr.write('$level=fatal $msg="boom"\n');
  process.exit(3);
}, crash);
