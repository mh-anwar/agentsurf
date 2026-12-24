// The smallest MCP client that proves a server works: starts a command, says hello, runs one program.
import { spawn } from 'node:child_process';

/** Returns { server, tools, text, helloMs, totalMs }; throws with the server's stderr when it does not answer in time. */
export async function tryServer(command, args, { env = process.env, program, timeoutMs = 120_000, shell = false } = {}) {
  const started = Date.now();
  const child = spawn(command, args, { env, shell, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map();
  let err = '';
  let buf = '';
  let fail;
  const broken = new Promise((_, reject) => (fail = (why) => reject(new Error(`${command} ${args.join(' ')}: ${why}\n${err.slice(-1500)}`))));
  broken.catch(() => {});
  const timer = setTimeout(() => fail(`no answer in ${timeoutMs} ms`), timeoutMs);
  child.on('error', (e) => fail(e.message));
  child.on('exit', (code) => fail(`exited with ${code}`));
  child.stderr.on('data', (d) => (err += d));
  child.stdout.setEncoding('utf8').on('data', (d) => {
    buf += d;
    for (let nl; (nl = buf.indexOf('\n')) >= 0; buf = buf.slice(nl + 1)) {
      const line = buf.slice(0, nl).trim();
      if (!line) continue;
      try {
        const m = JSON.parse(line);
        waiting.get(m.id)?.(m);
      } catch {
        fail(`wrote something that is not MCP to stdout: ${line.slice(0, 200)}`);
      }
    }
  });
  const send = (m) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  const call = (id, method, params) => Promise.race([broken, new Promise((resolve) => (waiting.set(id, resolve), send({ id, method, params })))]);
  try {
    const hello = await call(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } });
    const helloMs = Date.now() - started;
    send({ method: 'notifications/initialized' });
    const tools = (await call(2, 'tools/list', {})).result.tools.map((t) => t.name);
    const r = await call(3, 'tools/call', { name: 'web', arguments: { run: program } });
    const text = (r.result?.content ?? []).map((c) => c.text ?? '').join('\n') || JSON.stringify(r.error);
    return { server: hello.result.serverInfo, tools, text, helloMs, totalMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
    child.stdin.end(); // a client that goes away: the server has to stop by itself
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      const kill = setTimeout(() => (child.kill(), resolve()), 5000);
      child.once('exit', () => (clearTimeout(kill), resolve()));
    });
  }
}
