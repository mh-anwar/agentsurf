// Where did the agent end up? Asked of every tool in the same way, after the agent has finished.
//
//   node final-page.ts <out.json> <how> -- <server command> [args...]
//
// Sits between claude and an MCP server and passes everything through untouched. When claude closes its end, it asks the
// server for the address of its current page with that server's own cheapest call (ASK), writes {url, title} to <out.json>
// and shuts the server down. The agent never sees the question, and it is outside the time that is measured.
//
// When claude ends it signals the process it started and everything below it, which would kill a server before it can answer. So the process
// claude starts only waits: the work is done by a second one on the same pipes, in its own session and with no parent left to find it by (setsid -f).

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Readable } from 'node:stream';

export interface FinalPage {
  url: string;
  title: string;
}

const pair = (m: RegExpMatchArray | null | undefined, title: number, url: number): FinalPage | undefined => (m && /^https?:/.test(m[url]!) ? { url: m[url]!, title: (m[title] ?? '').trim() } : undefined);

/** The question to each MCP server (by the name its tools carry), and how to read the answer. */
export const ASK: Record<string, { tool: string; args: Record<string, unknown>; read: (text: string) => FinalPage | undefined }> = {
  agentsurf: { tool: 'web', args: { run: 'tabs()' }, read: (t) => pair(t.match(/^\s*\* tab \d+: (?:(.*) - )?(https?:\S+)\s*$/m), 1, 2) },
  playwright: { tool: 'browser_tabs', args: { action: 'list' }, read: (t) => pair(t.match(/^- \d+: \(current\) \[(.*)\]\((\S+)\)/m), 1, 2) },
  'chrome-devtools': { tool: 'list_pages', args: {}, read: (t) => pair(t.match(/^\d+: (?:(.*) \()?(https?:[^\s]+?)\)? \[selected\]/m), 1, 2) },
  lightpanda: { tool: 'getUrl', args: {}, read: (t) => pair(t.match(/()(https?:\S+)/), 1, 2) },
  'browser-use': { tool: 'browser_exec', args: { code: 'print(page_info())' }, read: (t) => pair(t.match(/'url': '([^']+)', 'title': (['"])(.*?)\2,/)?.slice(0) as RegExpMatchArray | undefined, 3, 1) },
};

const startedMark = (out: string) => `${out}.started`;

/** What the wrapper left, waiting for it a little: it writes just after claude has gone. No wait when it was never started. */
export async function readFinalPage(path: string, waitMs = 10_000): Promise<FinalPage | undefined> {
  for (const until = Date.now() + waitMs; !existsSync(path); ) {
    if (!existsSync(startedMark(path))) return undefined;
    if (Date.now() > until) return undefined;
    await new Promise((r) => setTimeout(r, 50));
  }
  const p = JSON.parse(readFileSync(path, 'utf8')) as Partial<FinalPage> & { said?: string };
  if (!p.url && process.env.AW_FINAL_PAGE_DEBUG) console.error(`no page address: ${p.said}`);
  return p.url ? { url: p.url, title: p.title ?? '' } : undefined;
}

async function wrap(out: string, how: string, command: string, args: string[]): Promise<void> {
  const ask = ASK[how]!;
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGPIPE'] as const) process.on(s, () => {});
  const server = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'], detached: true });
  const gone = new Promise<void>((resolve) => { server.on('close', () => resolve()); server.on('error', () => resolve()); });
  let answered: (text: string) => void = () => {};
  const answer = new Promise<string>((resolve) => (answered = resolve));
  const ID = 'final-page';
  let asking = false, buf = '', ended = false;
  process.stdout.on('error', () => {});
  server.stdin.on('error', () => {});
  server.stdout.on('data', (chunk: Buffer) => {
    if (!asking) return void process.stdout.write(chunk);
    buf += chunk.toString('utf8');
    for (let nl; (nl = buf.indexOf('\n')) >= 0; buf = buf.slice(nl + 1)) {
      const line = buf.slice(0, nl);
      if (!line.includes(`"${ID}"`)) continue;
      try {
        const d = JSON.parse(line);
        if (d.id === ID) answered((d.result?.content ?? []).map((c: { text?: string }) => c.text ?? '').join('\n') || `an empty answer: ${line.slice(0, 400)}`);
      } catch {}
    }
  });
  // Newer protocol versions want fields (_meta) in every request: the client's own last call shows which
  let meta: Record<string, unknown> | undefined, sent = '';
  process.stdin.on('data', (c: Buffer) => {
    server.stdin.write(c);
    sent += c.toString('utf8');
    for (let nl; (nl = sent.indexOf('\n')) >= 0; sent = sent.slice(nl + 1)) {
      if (!sent.slice(0, nl).includes('"tools/call"')) continue;
      try {
        const { progressToken: _, ...rest } = JSON.parse(sent.slice(0, nl)).params?._meta ?? {};
        meta = Object.keys(rest).length ? rest : undefined;
      } catch {}
    }
  });
  const finish = async () => {
    if (ended) return;
    ended = true;
    asking = true;
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ID, method: 'tools/call', params: { name: ask.tool, arguments: ask.args, ...(meta ? { _meta: meta } : {}) } }) + '\n');
    const text = await Promise.race([answer, gone.then(() => 'the server had gone'), new Promise<string>((r) => setTimeout(() => r('no answer in 6 s'), 6_000))]);
    writeFileSync(`${out}.tmp`, JSON.stringify(ask.read(text) ?? { said: text.slice(0, 500) }));
    renameSync(`${out}.tmp`, out);
    // closing its input is how a client says goodbye; the server closes its browser then
    server.stdin.end();
    await Promise.race([gone, new Promise((r) => setTimeout(r, 4_000))]);
    try {
      process.kill(-server.pid!, 'SIGKILL');
    } catch {}
    process.exit(0);
  };
  process.stdin.on('end', finish).on('close', finish).on('error', finish);
  void gone.then(() => { if (!ended) process.exit(1); });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [out, how, sep, command, ...args] = process.argv.slice(2);
  if (!out || !how || !ASK[how] || sep !== '--' || !command) throw new Error('usage: final-page.ts <out.json> <how> -- <command> [args]');
  if (process.env.AW_FINAL_PAGE_INNER) {
    delete process.env.AW_FINAL_PAGE_INNER;
    await wrap(out, how, command, args);
  } else {
    writeFileSync(startedMark(out), '');
    // the fourth pipe closes when the second process is gone, which is how this one, not being its parent, knows
    const start = spawn('setsid', ['-f', process.execPath, ...process.argv.slice(1)], { stdio: ['inherit', 'inherit', 'inherit', 'pipe'], env: { ...process.env, AW_FINAL_PAGE_INNER: '1' } });
    start.on('error', (e) => { throw e; });
    (start.stdio[3] as Readable).resume().on('close', () => process.exit(0));
  }
}
