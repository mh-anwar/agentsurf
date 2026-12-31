#!/usr/bin/env node
// agentsurf command line.
//
//   agentsurf                 MCP server on stdio (what an agent harness launches)
//   agentsurf run "<program>" run one program and print the result (sessions persist between calls)
//   agentsurf run -f prog.aw  the same, the program from a file (- for stdin)
//   agentsurf status | stop   the helpers that keep pages open between runs (src/helper)
//   agentsurf test [paths]    run *.aw end-to-end tests; failures in a few lines
//   agentsurf serve           MCP over HTTP + REST, for many agents
//   agentsurf tool            print the tool definition (mcp | openai | anthropic)
//   agentsurf doctor          what works on this machine
//   agentsurf report "<site> | <task> | <why>"   log that an agent gave up on agentsurf (needs AGENTSURF_USAGE_LOG)
//   agentsurf usage [--days N] summary of the usage log

import { pathToFileURL } from 'node:url';
import { config, parseArgs, runOptions } from './args.ts';
import type { AgentsurfConfig } from './index.ts';
import { printRun, quickRun, repeatable, type Handed } from './run.ts';
import { countUse, telemetryCommand } from './telemetry.ts';
import { STARTER, TOOL } from './tooldoc.ts';
import { attachUsageLog, summary, usagePath, writeReport } from './usage.ts';

import { BUILD, VERSION } from './version.ts';

/** (loaded when a command needs it: `agentsurf run` usually has its helper do the work) */
const createAgentsurf = async (c: AgentsurfConfig) => (await import('./index.ts')).createAgentsurf(c);

const HELP = `agentsurf ${VERSION} - a browser for agents

  agentsurf demo                  try a local example without changing any settings
  agentsurf capture --example     make an editable local animation and timed inputs for MP4 or JPEG (capture --help)
  agentsurf init [directory]      create an editable local example and two tests (default agentsurf-example)
  agentsurf help web              how to write a program (help topics lists focused guides, e.g. help shot)
  agentsurf setup                 register agentsurf with every coding agent on this machine (Claude Code, Codex,
                                 Cursor, VS Code, Windsurf, Gemini CLI, opencode, Copilot CLI, Claude Desktop)
        --agent NAME[,NAME]      only these (or "all")     --dry-run     --remove
  agentsurf [mcp]                 MCP server on stdio
  agentsurf run "<program>"       run a program, print the result
        --open-file PATH         open just this file before the program, in a temporary session
        --js FILE                run a JavaScript file in the page after the program
        -f, --file FILE          read the program from a file: steps on lines of their own or separated by ';', # comments
        -                        read it from stdin (so does -f -, and run with no program):  echo "open('x.example')" | agentsurf run -
        -s, --session NAME       session to use (default "cli"; sessions persist in ~/.agentsurf)
        -b, --budget N           max tokens of output (default 2000)
        --json                   print the full result as JSON
        The page stays open for the next call, in a small helper process that ends after 10 idle minutes
        (AGENTSURF_STAY_OPEN=0 turns that off; off by default when CI is set)
  agentsurf status | stop         the helpers that keep pages open: show them, or end them now (--json)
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
  agentsurf firefox-tab-local     request one tab through a private Linux desktop dialog (docs/FIREFOX.md)
  agentsurf firefox-tab           for embedded hosts only; requires a private pairing channel on stderr
  agentsurf bridge                run the extension bridge by itself and show who is connected
  agentsurf tool [--format mcp|openai|anthropic]
  agentsurf doctor [--offline] [--json]    list engines and check the network (skip it with --offline)
        --check wire,ghost,chrome          run local tasks on the named engines, exit 1 if any fail
  agentsurf bug "<site> | <program> | <expected> | <got>"  report an agentsurf bug (--engine chrome|ghost|wire); no page
                                 contents are saved, typed secrets are masked.   agentsurf bugs [--days N] lists them
  agentsurf report "<site> | <task> | <why>"   you gave up on agentsurf for a task and used another browser
  agentsurf usage [--days N]      summary of the usage log (AGENTSURF_USAGE_LOG)
  agentsurf telemetry [on|off]    the anonymous count of installs: show it, or switch it (docs/TELEMETRY.md)

  Common options: --store URL (memory: | file:/dir | sqlite:/file | redis://host)  --no-chrome  --no-ghost  --no-cache
                  --no-browser   disable Chrome, Firefox and WebKit, even for screenshots
                  --browser chrome|firefox|webkit   the real browser pages escalate to (also AGENTSURF_BROWSER)

  Program example:  agentsurf run "${STARTER}"
`;

async function main() {
  const argv = process.argv.slice(2);
  const f = parseArgs(argv);
  const cmd = f._[0] ?? (process.stdin.isTTY ? 'help' : 'mcp');
  if (cmd === 'telemetry') {
    process.exitCode = await telemetryCommand(argv.slice(argv.indexOf('telemetry') + 1));
    return;
  }
  // (`run` counts itself, in run.ts)
  if (!f.help && !f.version && /^(?:mcp|serve|test|demo|setup|install)$/.test(cmd) && !f['dry-run'] && !f.remove) countUse(cmd === 'mcp' || cmd === 'serve' ? 'mcp' : 'cli');

  if (cmd === 'capture') {
    const { captureCommand } = await import('./capture/cli.ts');
    process.exitCode = await captureCommand(argv.filter((_, i) => i !== argv.indexOf('capture')));
    return;
  }

  if (cmd === 'init') {
    const { starterCommand } = await import('./starter.ts');
    process.exitCode = await starterCommand(argv.slice(argv.indexOf('init') + 1));
    return;
  }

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
  if (cmd === 'help' && f._[1]) {
    const topic = f._.slice(1).join(' ');
    if (topic === 'web') return void console.log(TOOL.description);
    const { helpText } = await import('./help.ts');
    return void console.log(helpText(topic === 'topics' ? undefined : topic));
  }
  if (cmd === 'doctor') {
    const { doctorCommand } = await import('./doctor.ts');
    process.exitCode = await doctorCommand(f, argv);
    return;
  }
  if (f.help || cmd === 'help') return void console.log(HELP);

  if (cmd === 'demo') {
    const { demo } = await import('./demo.ts');
    if (!f.json) console.log('Local demo · When is the library open on Saturday?');
    const result = await demo();
    printRun(result, f);
    if (result.ok && !f.json) console.log(`\nTry a live page: npx -y agentsurf run "${STARTER}"\nMake two editable local tests: npx -y agentsurf init\nMore examples: agentsurf help web`);
    return;
  }

  if (cmd === 'setup' || cmd === 'install' || cmd === 'uninstall') {
    const { setup } = await import('./setup.ts');
    const agents = typeof f.agent === 'string' ? f.agent.split(',') : typeof f.agents === 'string' ? f.agents.split(',') : undefined;
    const r = setup({ agents, dryRun: !!f['dry-run'], remove: cmd === 'uninstall' || !!f.remove, withLightpanda: !!f['with-lightpanda'] });
    return void console.log(r.text);
  }

  if (cmd === 'firefox-tab' || cmd === 'firefox-tab-local') {
    if (f['no-browser'] || process.env.AGENTSURF_NO_BROWSER === '1') throw new Error('browser access is disabled');
    const { firefoxTabCommand } = await import('./bridge/firefox-tab.ts');
    if (cmd === 'firefox-tab-local') {
      const { firefoxDesktopDisplay } = await import('./bridge/firefox-dialog.ts');
      return firefoxTabCommand(firefoxDesktopDisplay());
    }
    return firefoxTabCommand();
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
    // the packaged launcher has asked the helper already (scripts/launcher.mjs)
    const h = (globalThis as { __agentsurfRun?: Handed }).__agentsurfRun ?? (await quickRun(argv));
    if (h.done) return;
    const session = typeof f.session === 'string' ? f.session : 'cli';
    const file = f['open-file'];
    const options = config(f);
    if (typeof file === 'string') {
      const { singlePage } = await import('./localfiles.ts');
      try {
        h.program = 'open(' + JSON.stringify(await singlePage(file)) + ')\n' + h.program;
      } catch (error) {
        if (!f.json) throw error;
        printRun({ ok: false, text: (error as Error).message, stats: { steps: 0, ms: 0, tokens: 0, fetches: 0 } }, f);
        return;
      }
      // The temporary URL is local to this machine. Never inherit an attached profile
      // or use a remote debugging port. Lightpanda has no per-origin proxy exclusion.
      options.store = 'memory:';
      options.atlas = false;
      options.extension = false;
      options.cdp = '';
      options.cdpShared = false;
      options.requireSandbox = true;
      if (process.env.AGENTSURF_PROXY) options.lightpanda = false;
    }
    const rt = await createAgentsurf({ ...options, oneCall: true });
    attachUsageLog(rt, 'shell');
    try {
      if (h.lost?.owner) await rt.dropLease(session, h.lost.owner);
      if (h.lost && !repeatable(h.program)) {
        const text = `✗ the background helper stopped during this call (${h.lost.why}); its steps may or may not have run\nlook before you repeat a step that sends or changes something: view()`;
        printRun({ ok: false, text, stats: { steps: 0, ms: 0, tokens: 0, fetches: 0 } }, f);
        return;
      }
      printRun(await rt.run(session, h.program, runOptions(f)), f);
    } finally {
      await rt.close();
    }
    return;
  }

  if (cmd === 'helper') {
    const { helperMain } = await import('./helper/serve.ts');
    return void (await helperMain(String(f._[1] ?? '')));
  }

  if (cmd === 'status' || cmd === 'stop') {
    const { statusText, stopText } = await import('./helper/control.ts');
    return void console.log(await (cmd === 'status' ? statusText : stopText)(!!f.json));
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

  console.error(`unknown command '${cmd}'\n\n${HELP}`);
  process.exitCode = 2;
}

export function start() {
  return main().catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}

if (import.meta.main ?? (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)) start();
