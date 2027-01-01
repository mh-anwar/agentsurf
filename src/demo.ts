// A first run with no accounts, browser, external site, saved session or configuration changes.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Flags } from './args.ts';
import { createAgentsurf } from './index.ts';
import { printRun } from './run.ts';
import { STARTER } from './tooldoc.ts';
import type { RunResult } from './types.ts';

export async function withDemoSite<T>(run: (url: string) => Promise<T>): Promise<T> {
  const site = createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/') res.end('<title>City library</title><main><h1>City library</h1><a href="/hours">Opening hours</a></main>');
    else if (req.url === '/hours') res.end('<title>Opening hours</title><main><h1>Opening hours</h1><p>Monday to Friday 9 am to 6 pm</p><p>Saturday 10 am to 4 pm</p><p>Sunday closed</p></main>');
    else if (req.url === '/script') res.end(`<main><button>Show hours</button><p id="hours"></p></main>
      <script>document.querySelector('button').onclick = () => document.getElementById('hours').textContent = 'Saturday 10 am to 4 pm'</script>`);
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => {
    site.once('error', reject);
    site.listen(0, '127.0.0.1', resolve);
  });
  try {
    const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
    return await run(url);
  } finally {
    site.close();
    site.closeAllConnections();
  }
}

const help = `agentsurf demo           Follow a link to the library's opening hours.
agentsurf demo button    Check the hours are hidden, click a JavaScript button, then check they appear.

Both use a temporary local page and leave your agent settings alone.
Add --stats for engine and request counts or --json for the full result.`;

const buttonSteps = "expect(not='Saturday 10 am to 4 pm'); click('Show hours'); expect('Saturday 10 am to 4 pm')";

export async function demo(button = false): Promise<RunResult> {
  return withDemoSite(async url => {
    const rt = await createAgentsurf({
      store: 'memory:', cache: false, atlas: false, ghost: button, lightpanda: false, chrome: false, firefox: false, webkit: false,
      env: { AGENTSURF_ALLOW_PRIVATE: '1' },
    });
    try {
      const program = button
        ? `engine('ghost'); open('${url}script'); ${buttonSteps}; find('Saturday')`
        : `open('${url}'); click('Opening hours'); expect('Saturday'); find('Saturday')`;
      return await rt.run('demo', program, { interactive: true, evidence: button });
    } finally {
      await rt.close();
    }
  });
}

export async function demoCommand(f: Flags): Promise<void> {
  if (f.help) return console.log(help);
  const button = f._[1] === 'button';
  const allowed = ['_', 'stats', 'json', 'no-browser', 'no-chrome', 'no-ghost', 'no-cache'];
  if (f._.length > 2 || (f._.length === 2 && !button) || Object.keys(f).some(k => !allowed.includes(k))) {
    console.error(help);
    process.exitCode = 2;
    return;
  }
  const ghostDisabled = f['no-ghost'] || /^(0|off)$/.test(process.env.AGENTSURF_GHOST ?? '');
  if (button && ghostDisabled) {
    console.error('The button needs the built-in JavaScript engine (ghost), which is disabled. Try agentsurf demo for a static page.');
    process.exitCode = 2;
    return;
  }
  if (!f.json) {
    console.log('Local demo · When is the library open on Saturday?');
    if (button) console.log(buttonSteps);
  }
  const result = await demo(button);
  printRun(result, f);
  if (result.ok && !f.json) {
    const cli = process.env.npm_command === 'exec' ? 'npx --offline -y agentsurf' : 'agentsurf';
    console.log();
    if (!button && !ghostDisabled) console.log(`Try the JavaScript version with ${cli} demo button`);
    console.log(`Make two editable local tests with ${cli} init\nTry a live page with ${cli} run "${STARTER}"\nSee more examples with ${cli} help web`);
  }
}
