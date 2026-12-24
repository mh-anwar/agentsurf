#!/usr/bin/env node
// agentsurf command line.
//
//   agentsurf                 MCP server on stdio (what an agent harness launches)
//   agentsurf run "<program>" run one program and print the result (sessions persist between calls)
//   agentsurf run -f prog.aw  the same, the program from a file (- for stdin)
//   agentsurf test [paths]    run *.aw end-to-end tests; failures in a few lines
//   agentsurf serve           MCP over HTTP + REST, for many agents
//   agentsurf tool            print the tool definition (mcp | openai | anthropic)
//   agentsurf doctor          what works on this machine
//   agentsurf report "<site> | <task> | <why>"   log that an agent gave up on agentsurf (needs AGENTSURF_USAGE_LOG)
//   agentsurf usage [--days N] summary of the usage log

import { readFileSync } from 'node:fs';
import { createAgentsurf, type AgentsurfConfig } from './index.ts';
import { sayFailure, survivePipe } from './lastline.ts';
import { TOOL } from './tooldoc.ts';
import { attachUsageLog, summary, usagePath, writeReport } from './usage.ts';

import { BUILD, VERSION } from './version.ts';

interface Flags {
  _: string[];
  [k: string]: string | boolean | string[];
}

/** options that never take a value: `agentsurf run --stats "program"` must not read the program as the value of --stats */
const SWITCHES = new Set(['json', 'stats', 'no-chrome', 'no-ghost', 'no-cache', 'dry-run', 'with-lightpanda', 'remove', 'help', 'version', 'schedules', 'on-change', 'verbose']);

function parseArgs(argv: string[]): Flags {
  const f: Flags = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      f._.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) f[a.slice(2, eq)] = a.slice(eq + 1);
      else if (!SWITCHES.has(a.slice(2)) && i + 1 < argv.length && (!argv[i + 1].startsWith('-') || argv[i + 1] === '-')) f[a.slice(2)] = argv[++i];
      else f[a.slice(2)] = true;
    } else if (a.length === 2 && a[0] === '-') {
      const k = { s: 'session', b: 'budget', p: 'port', f: 'file', h: 'help', v: 'version' }[a[1]] ?? a[1];
      if (i + 1 < argv.length && (!argv[i + 1].startsWith('-') || argv[i + 1] === '-') && k !== 'help' && k !== 'version') f[k] = argv[++i];
      else f[k] = true;
    } else f._.push(a);
  }
  return f;
}

const HELP = `agentsurf ${VERSION} - a browser for agents

  agentsurf setup                 register agentsurf with every coding agent on this machine (Claude Code, Codex,
                                 Cursor, VS Code, Windsurf, Gemini CLI, opencode, Copilot CLI, Claude Desktop)
        --agent NAME[,NAME]      only these (or "all")     --dry-run     --remove
  agentsurf [mcp]                 MCP server on stdio
  agentsurf run "<program>"       run a program, print the result
        -f, --file FILE          read the program from a file: steps on lines of their own or separated by ';', # comments
        -                        read it from stdin (so does -f -, and run with no program):  echo "open('x.example')" | agentsurf run -
        -s, --session NAME       session to use (default "cli"; sessions persist in ~/.agentsurf)
        -b, --budget N           max tokens of output (default 2000)
        --json                   print the full result as JSON
  agentsurf serve                 MCP (Streamable HTTP) at /mcp and REST at /v1/run
        -p, --port N             default 4455        --host H   default 127.0.0.1
        --workers N              processes (default 1)
        --keys k1=tenant1,k2=…   bearer API keys (also AGENTSURF_KEYS)
        --schedules              also run the programs set with 'agentsurf schedule add'
  agentsurf test [paths] [--base URL] [--json] [--update] [--record out.aw "program"] [--from-playwright x.spec.ts -o x.aw]   end-to-end tests (agentsurf test --help)
  agentsurf program list|show|save|run|delete   saved programs you can run again (agentsurf program --help)
  agentsurf schedule add|list|run|log|remove|daemon   programs on a timetable (agentsurf schedule --help)
  agentsurf lightpanda install|status|uninstall|path   optional Lightpanda engine (a separate AGPL-3.0 program, telemetry off)
  agentsurf extension             where the browser extension is and how to load it (lets agents use your own Chrome)
  agentsurf bridge                run the extension bridge by itself and show who is connected
  agentsurf tool [--format mcp|openai|anthropic]
  agentsurf doctor
  agentsurf bug "<site> | <program> | <expected> | <got>"  report an agentsurf bug (--engine chrome|ghost|wire); no page
                                 contents are saved, typed secrets are masked.   agentsurf bugs [--days N] lists them
  agentsurf report "<site> | <task> | <why>"   you gave up on agentsurf for a task and used another browser
  agentsurf usage [--days N]      summary of the usage log (AGENTSURF_USAGE_LOG)

  Common options: --store URL (memory: | file:/dir | sqlite:/file | redis://host)  --no-chrome  --no-ghost  --no-cache
                  --browser chrome|firefox|webkit   the real browser pages escalate to (also AGENTSURF_BROWSER)

  Program example:  agentsurf run "open('news.ycombinator.com'); find('rust')"
`;

function config(f: Flags): AgentsurfConfig {
  const c: AgentsurfConfig = {};
  if (typeof f.store === 'string') c.store = f.store;
  if (f['no-chrome']) c.chrome = false;
  if (f['no-ghost']) c.ghost = false;
  if (f['no-cache']) c.cache = false;
  if (typeof f.cdp === 'string') c.cdp = f.cdp;
  if (typeof f.budget === 'string') c.budget = Number(f.budget);
  if (typeof f.browser === 'string') {
    const b = f.browser.toLowerCase() === 'safari' ? 'webkit' : f.browser.toLowerCase();
    if (b === 'chrome' || b === 'firefox' || b === 'webkit') c.browser = b;
  }
  return c;
}

async function main() {
  const argv = process.argv.slice(2);
  const f = parseArgs(argv);
  const cmd = f._[0] ?? (process.stdin.isTTY ? 'help' : 'mcp');
  if (cmd === 'test') {
    const { testCommand } = await import('./test/cli.ts');
    process.exitCode = await testCommand(argv.slice(argv.indexOf('test') + 1));
    return;
  }

  if (cmd === 'program') {
    const { programCommand } = await import('./programs/cli.ts');
    process.exitCode = await programCommand(argv.slice(argv.indexOf('program') + 1));
    return;
  }

  if (cmd === 'schedule') {
    const { scheduleCommand } = await import('./schedule/cli.ts');
    process.exitCode = await scheduleCommand(argv.slice(argv.indexOf('schedule') + 1));
    return;
  }

  if (cmd === 'lightpanda') {
    const { lightpandaCli } = await import('./engines/lightpanda/binary.ts');
    process.exitCode = await lightpandaCli(argv.slice(argv.indexOf('lightpanda') + 1));
    return;
  }

  if (f.version || cmd === 'version') return void console.log(BUILD);
  if (f.help || cmd === 'help') return void console.log(HELP);

  if (cmd === 'setup' || cmd === 'install' || cmd === 'uninstall') {
    const { setup } = await import('./setup.ts');
    const agents = typeof f.agent === 'string' ? f.agent.split(',') : typeof f.agents === 'string' ? f.agents.split(',') : undefined;
    const r = setup({ agents, dryRun: !!f['dry-run'], remove: cmd === 'uninstall' || !!f.remove, withLightpanda: !!f['with-lightpanda'] });
    return void console.log(r.text);
  }

  if (cmd === 'extension') {
    const { extensionDir, EXTENSION_HELP } = await import('./setup.ts');
    const dir = extensionDir();
    if (!dir) return void console.log('agentsurf: the extension folder is missing from this install');
    const { bridgeKey } = await import('./bridge/hub.ts');
    return void console.log(EXTENSION_HELP(dir, bridgeKey()));
  }

  if (cmd === 'bridge') {
    const { bridgeEndpoint, bridgeKey, ownHub } = await import('./bridge/hub.ts');
    await bridgeEndpoint();
    const hub = await ownHub();
    const pairing = `pairing code for the extension's popup (paste it once): ${hub?.pairCode ?? bridgeKey()}`;
    if (!hub) return void console.log(`agentsurf: a bridge is already running on this machine (another agentsurf process owns it)\n${pairing}`);
    console.error(`agentsurf bridge listening on 127.0.0.1:${hub.port}; waiting for the browser extension (Ctrl-C to stop)\n${pairing}`);
    let last = '';
    const tick = setInterval(() => {
      const st = hub.status();
      const line = st.extension ? `extension connected (${st.browser}); ${st.clients} agent process(es), ${st.tabs.length} tab(s) in use, ${st.offered.length} shared by the user` : 'extension not connected';
      if (line !== last) console.error((last = line));
    }, 1000);
    const stop = async () => {
      clearInterval(tick);
      await hub.close().catch(() => {});
      process.exit(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    return;
  }

  if (cmd === 'tool') {
    const fmt = typeof f.format === 'string' ? f.format : 'mcp';
    const out =
      fmt === 'openai'
        ? { type: 'function', function: { name: TOOL.name, description: TOOL.description, parameters: TOOL.inputSchema } }
        : fmt === 'anthropic'
          ? { name: TOOL.name, description: TOOL.description, input_schema: TOOL.inputSchema }
          : TOOL;
    return void console.log(JSON.stringify(out, null, 2));
  }

  if (cmd === 'bug' || cmd === 'bugs') {
    const { writeBug, bugsText, readBugs } = await import('./usage.ts');
    if (cmd === 'bugs') {
      const days = typeof f.days === 'string' ? Number(f.days) || 30 : 30;
      return void console.log(f.json ? JSON.stringify(readBugs(days), null, 2) : bugsText(days));
    }
    // the program may itself contain '|': the site is the first field, expected and got are the last two
    const parts = f._.slice(1).join(' ').split(/\s+\|\s+/).map((x) => x.trim());
    if (parts.length < 4 || !parts[1]) {
      console.error('usage: agentsurf bug "<site> | <program you ran> | <what you expected> | <what you got>" [--engine chrome|ghost|wire]\n' + "example: agentsurf bug \"shop.example | open('shop.example'); click('Add to cart') | cart shows 1 item | nothing clickable matches\"");
      process.exitCode = 2;
      return;
    }
    const got = parts.pop()!;
    const expected = parts.pop()!;
    const path = writeBug({ site: parts[0], program: parts.slice(1).join(' | '), expected, got, engine: typeof f.engine === 'string' ? f.engine : undefined, from: 'cli' });
    return void console.log(`bug recorded (${path}). Thank you; carry on with the task another way if you can.`);
  }

  if (cmd === 'report' || cmd === 'usage') {
    // reports need no setup: without a usage log they go to ~/.agentsurf/reports.jsonl
    const { homedir } = await import('node:os');
    const { join } = await import('node:path');
    const p = usagePath() ?? (cmd === 'report' ? join(process.env.AGENTSURF_HOME ?? join(homedir(), '.agentsurf'), 'usage.jsonl') : undefined);
    if (!p) {
      console.error('agentsurf: set AGENTSURF_USAGE_LOG=<file> to keep a usage log');
      process.exitCode = 2;
      return;
    }
    if (cmd === 'usage') return void console.log(summary(p, typeof f.days === 'string' ? Number(f.days) || 7 : 7));
    const text = f._.slice(1).join(' ').trim();
    if (!text) {
      console.error('usage: agentsurf report "<site> | <what you were doing> | <what went wrong>"');
      process.exitCode = 2;
      return;
    }
    writeReport(p, text);
    const { reportsPath } = await import('./usage.ts');
    console.log(`reported (${reportsPath(p)})`);
    console.log('To reach the maintainers too: gh issue create -R mh-anwar/agentsurf --title "<site>: <problem>" --body "<the same line, no secrets or personal data>"');
    return;
  }

  if (cmd === 'run') {
    const given = f._.slice(1).join(' ');
    if (f.file === true || (f.file && given)) {
      console.error(f.file === true ? 'agentsurf run: -f needs a file (or - for stdin)' : 'agentsurf run: give the program as an argument or with -f, not both');
      process.exitCode = 2;
      return;
    }
    const from = typeof f.file === 'string' ? f.file : given;
    let program = given;
    if (from === '-' || (!from && !process.stdin.isTTY)) program = await readStdin();
    else if (f.file) {
      try {
        program = readFileSync(from, 'utf8').replace(/^\ufeff/, '');
      } catch (e) {
        console.error(`agentsurf run: cannot read ${from}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
        process.exitCode = 2;
        return;
      }
    }
    if (!program.trim()) {
      console.error('usage: agentsurf run "<program>"   (or -f FILE, or - for stdin)');
      process.exitCode = 2;
      return;
    }
    const rt = await createAgentsurf(config(f));
    attachUsageLog(rt, 'shell');
    survivePipe();
    try {
      const r = await rt.run(typeof f.session === 'string' ? f.session : 'cli', program, { budget: typeof f.budget === 'string' ? Number(f.budget) : undefined, interactive: true, files: f.json ? 'also' : 'only' });
      if (f.json) console.log(JSON.stringify(r, null, 2));
      else {
        console.log(r.text);
        if (r.images?.length) console.error(`(${r.images.length} image(s) omitted; use --json)`);
        if (f.stats) console.error(`[${r.stats.steps} steps, ${r.stats.fetches} fetches, ${r.stats.ms} ms, ~${r.stats.tokens} tokens, ${r.stats.tier ?? '-'}]`);
      }
      if (!r.ok) {
        process.exitCode = 1;
        if (!f.json) sayFailure(r.text);
      }
    } finally {
      await rt.close();
    }
    return;
  }

  if (cmd === 'mcp') {
    const { serveStdio } = await import('./server/index.ts');
    const rt = await createAgentsurf(config(f));
    attachUsageLog(rt, 'mcp');
    const server = serveStdio(rt, { stdin: process.stdin, stdout: process.stdout });
    const done = (server as { closed?: Promise<void> }).closed;
    const stop = async () => {
      await rt.close().catch(() => {});
      process.exit(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    if (done) await done.then(stop);
    return;
  }

  if (cmd === 'serve') {
    const { createHttpServer } = await import('./server/index.ts');
    const rt = await createAgentsurf(config(f));
    const keysArg = typeof f.keys === 'string' ? f.keys : process.env.AGENTSURF_KEYS;
    const keys = keysArg ? Object.fromEntries(keysArg.split(',').map((kv) => kv.split('=').map((x) => x.trim()) as [string, string])) : undefined;
    const port = Number(f.port ?? process.env.PORT ?? 4455);
    const host = typeof f.host === 'string' ? f.host : '127.0.0.1';
    const storeUrl = String(f.store ?? process.env.AGENTSURF_STORE ?? '');
    if (Number(f.workers) > 1 && /^(memory:|sqlite::memory:|sqlite:\/\/:memory:)/.test(storeUrl))
      console.error(`agentsurf: warning: --workers ${f.workers} with an in-memory store (${storeUrl}): each worker keeps its own sessions, so a session's next step can land on a worker that has no page open. Use a shared store (sqlite:/path, file:/dir or redis://host).`);
    const server = createHttpServer(rt, { keys, secret: process.env.AGENTSURF_SECRET, workers: f.workers ? Number(f.workers) : undefined } as never);
    const { url } = await server.listen(port, host);
    console.error(`agentsurf listening on ${url}  (MCP: ${url}/mcp  REST: ${url}/v1/run  metrics: ${url}/metrics)`);
    const sched = f.schedules ? (await import('./schedule/index.ts')).startDaemon(rt, process.env) : undefined;
    if (sched) console.error('agentsurf: running scheduled programs (agentsurf schedule list)');
    const stop = async () => {
      await sched?.stop();
      await server.close().catch(() => {});
      await rt.close().catch(() => {});
      process.exit(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    return;
  }

  if (cmd === 'doctor') {
    const rt = await createAgentsurf(config(f));
    const lines: string[] = [`agentsurf ${BUILD} on node ${process.version}`];
    for (const t of ['wire', 'ghost', 'chrome', 'firefox', 'webkit'] as const) lines.push(`${t.padEnd(7)} ${(await rt.available(t)) ? 'available' : 'not available'}${t === rt.ladder[2] ? ' (browser tier)' : ''}`);
    if (rt.ladder[2] === 'chrome' && !(await rt.available('chrome'))) lines.push('        most pages work without it; for the rest install Chrome from https://www.google.com/chrome, or set AGENTSURF_CHROME to a Chromium');
    const { lightpandaDoctorLine, lightpandaLicenceLine } = await import('./engines/lightpanda/binary.ts');
    lines.push(`${await lightpandaDoctorLine()}${rt.ladder[1] === 'lightpanda' ? ' (light slot)' : ''}`);
    const licence = lightpandaLicenceLine();
    if (licence) lines.push(licence);
    const r = await rt.run('doctor', "open('https://example.com')").catch((e) => ({ ok: false, text: String(e) }));
    lines.push(`network ${r.ok ? 'ok' : 'failed: ' + r.text.split('\n')[0]}`);
    console.log(lines.join('\n'));
    await rt.close();
    return;
  }

  console.error(`unknown command '${cmd}'\n\n${HELP}`);
  process.exitCode = 2;
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let s = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (s += c));
    process.stdin.on('end', () => resolve(s));
  });
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
