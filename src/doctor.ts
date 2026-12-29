// Inventory answers "is it installed?". --check requires a real task on each requested local engine.
import { config, type Flags } from './args.ts';
import { withDemoSite } from './demo.ts';
import { lightpandaDoctorLine, lightpandaLicenceLine } from './engines/lightpanda/binary.ts';
import { createAgentsurf, type RuntimeImpl, type Tier } from './index.ts';
import { isBrowser } from './runtime.ts';
import { BUILD } from './version.ts';

const engines: Tier[] = ['wire', 'ghost', 'chrome', 'firefox', 'webkit', 'lightpanda'];
const help = `agentsurf doctor [--offline] [--json]
  List engines and check HTTPS access to example.com. --offline checks local installations only.
agentsurf doctor --check wire,ghost,chrome [--json]
  Run tasks on a temporary local page. Choose one or more of ${engines.join(', ')}.
  Browser checks include a screenshot. Checks use fresh sessions, no external site or remote browser.
  Exit 1 if any requested engine fails, 2 for invalid arguments.`;

type Status = 'available' | 'missing' | 'disabled';
interface Entry {
  engine: Tier;
  status: Status;
  hint?: string;
  check?: { ok: boolean; task: string; ms: number };
}

function advice(engine: Tier, status: Status): string {
  if (status === 'disabled') return 'Enable this engine in your flags or environment.';
  switch (engine) {
    case 'chrome': return 'Install Chrome or set AGENTSURF_CHROME to a Chromium executable.';
    case 'firefox':
    case 'webkit': return `Install playwright-core and run npx playwright-core install ${engine}.`;
    case 'lightpanda': return 'Run agentsurf lightpanda status to check the optional binary.';
    case 'ghost': return 'Reinstall agentsurf and check that Node can start child processes.';
    case 'wire': return 'Check that this process can listen and connect on the loopback address.';
  }
}

async function check(rt: RuntimeImpl, row: Entry, url: string): Promise<void> {
  const t = row.engine;
  const pixels = isBrowser(t);
  const task = t === 'wire' ? 'follow a link' : pixels ? 'click and capture a screenshot' : 'run a scripted button';
  const start = performance.now();
  let ok = false;
  if (row.status === 'available') {
    const steps = t === 'wire' ? `open('${url}'); click('Opening hours')` : `open('${url}script'); click('Show hours')`;
    const program = `engine('${t}'); ${steps}; expect('Saturday 10 am to 4 pm')` + (pixels ? '; shot()' : '');
    const r = await rt.run('doctor-' + t, program).catch(() => undefined);
    ok = !!r?.ok && r.stats.tier === t && (!pixels || !!r.images?.[0]?.data);
    if (!ok) row.hint = pixels ? 'Check that the browser can start in a sandbox and reach the local test page.' : advice(t, row.status);
  }
  row.check = { ok, task, ms: Math.round(performance.now() - start) };
}

export async function doctorCommand(f: Flags, argv: string[]): Promise<number> {
  if (f.help) {
    console.log(help);
    return 0;
  }
  const names = typeof f.check === 'string' ? f.check.split(',').map(s => s.trim().toLowerCase()) : [];
  const allowed = new Set(['_', 'check', 'offline', 'json', 'browser', 'no-browser', 'no-ghost', 'no-chrome', 'no-cache', 'cdp', 'store']);
  const repeated = argv.filter(arg => arg === '--check' || arg.startsWith('--check=')).length > 1;
  if (repeated || Object.keys(f).some(k => !allowed.has(k)) || f._.length > 1 || f.check === true || names.some(name => !engines.includes(name as Tier))) {
    console.error(help);
    return 2;
  }
  const local = !!f.offline || names.length > 0;
  // No persistent sessions. Offline checks must never attach to the user's browser, run a
  // credentials command, or send local page traffic through a configured proxy.
  const env = local ? Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.startsWith('AGENTSURF_') || /^AGENTSURF_(HOME|BROWSER|CHROME|CHROME_ENGINE|GHOST|FIREFOX_ENGINE|WEBKIT_ENGINE|NO_BROWSER|LIGHT|LIGHTPANDA)$/.test(key))) : process.env;
  if (local) env.AGENTSURF_DOWNLOADS = 'off';
  const options = config(f);
  const rt = await createAgentsurf({
    ...options, env, store: 'memory:', cache: false, atlas: false, requireSandbox: true,
    cdp: local ? undefined : options.cdp, runTimeoutMs: 15_000,
  });
  try {
    const entries: Entry[] = [];
    for (const engine of engines) {
      const status = !rt.deps.engines[engine] ? 'disabled' : await rt.available(engine) ? 'available' : 'missing';
      const hint = status === 'available' ? undefined : advice(engine, status);
      entries.push({ engine, status, hint });
    }
    if (names.length) await withDemoSite(async url => {
      for (const row of entries) if (names.includes(row.engine)) await check(rt, row, url);
    });
    const net = local ? undefined : await rt.run('doctor', "open('https://example.com')").catch(() => ({ ok: false, text: 'network check failed' }));
    const network = !net ? 'skipped' : net.ok ? 'ok' : 'failed';
    const ok = entries.every(row => row.check?.ok !== false) && network !== 'failed';
    const browser = rt.deps.engines[rt.ladder[2]] ? rt.ladder[2] : null;
    if (f.json) {
      // Keep paths, page content, proxy details, remote endpoints and browser logs out of the report.
      console.log(JSON.stringify({ ok, version: BUILD, node: process.version, browser, network, engines: entries }, null, 2));
    } else {
      const lines = [`agentsurf ${BUILD} on node ${process.version}`];
      for (const row of entries) {
        const { engine, status, hint, check } = row;
        let text = engine === 'lightpanda' ? await lightpandaDoctorLine(env) : `${engine.padEnd(7)} ${status}`;
        if (engine === browser) text += ' (browser tier)';
        if (engine === 'lightpanda' && rt.ladder[1] === engine) text += ' (light slot)';
        if (check) text += ` · ${check.ok ? 'passed' : 'failed'} · ${check.task} (${check.ms} ms)`;
        lines.push(text);
        if (hint && (check || engine === browser)) lines.push('        ' + hint);
      }
      if (!engines.some(t => isBrowser(t) && rt.deps.engines[t])) lines.push('Full browsers disabled. HTTP and available light engines can still read pages.');
      const licence = lightpandaLicenceLine(env);
      if (licence) lines.push(licence);
      lines.push('network ' + (net && !net.ok ? 'failed: ' + net.text.split('\n')[0] : network));
      console.log(lines.join('\n'));
    }
    // Preserve the informational default on machines with no Internet connection.
    return names.length && !ok ? 1 : 0;
  } finally {
    await rt.close();
  }
}
