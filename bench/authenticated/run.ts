// Synthetic, loopback only. See README.md for the accounting and browser setup.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { encode } from 'gpt-tokenizer';
import { createAgentsurf } from '../../src/index.ts';

const rounds = Number(process.argv[2] ?? 6);
if (!Number.isSafeInteger(rounds) || rounds < 1) throw new Error('Usage: node bench/authenticated/run.ts [positive round count]');
const light = process.env.AGENTSURF_LIGHT;
if (light && light !== 'ghost') throw new Error('This benchmark supports AGENTSURF_LIGHT=ghost or unset');
const tools = ['agentsurf', 'playwright', 'agent-browser'] as const;
type Tool = typeof tools[number];
const tasks = ['guest', 'login', 'activity', 'statement', 'expired'] as const;
type Task = typeof tasks[number];
const user = 'example-member';
const password = 'synthetic-surf-fixture';
const sessions = new Set<string>();
let sequence = 0;
let round = 0;
// Record labels only. A stale answer, unprotected fetch or duplicate login must not score.
const trace: string[] = [];
const expectedTrace: Record<Task, string> = {
  guest: 'guest',
  login: 'form submit /member',
  activity: '/activity /events',
  statement: '/statement',
  expired: 'expired',
};
const reference = () => 'Invoice ' + (71042 + round);
const event = () => 'Parcel ' + (81517 + round);
const heading = 'Member dashboard';
const deniedText = 'Sign in required';
const ready = 'Activity ready';
const paths = { guest: '/statement', login: '/login', activity: '/activity', statement: '/statement', expired: '/statement' };
const server = createServer(async (req, res) => {
  res.setHeader('cache-control', 'no-store');
  const page = (html: string) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html lang="en"><head><title>Member area</title><link rel="icon" href="data:,"></head><body><main>' + html + '</main></body></html>');
  };
  if (req.url === '/login') {
    if (req.method === 'GET') {
      trace.push('form');
      return page(`<h1>Sign in</h1><form method="post" action="/login">
      <label>Username<input id="user" name="user" autocomplete="username"></label>
      <label>Password<input id="pw" type="password" name="pw" autocomplete="current-password"></label>
      <button>Sign in</button></form>`);
    }
    if (req.method === 'POST') {
      trace.push('submit');
      let body = '';
      for await (const chunk of req) body += chunk;
      const fields = new URLSearchParams(body);
      if (fields.get('user') === user && fields.get('pw') === password) {
        const sid = 'fixture-only-' + ++sequence;
        sessions.add(sid);
        res.writeHead(303, { location: '/member', 'set-cookie': 'sid=' + sid + '; HttpOnly; Path=/; SameSite=Lax' }).end();
      } else res.writeHead(403).end();
      return;
    }
  }
  if (!['/member', '/activity', '/events', '/statement'].includes(req.url ?? '')) {
    res.writeHead(404).end();
    return;
  }
  const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
  if (!sid || !sessions.has(sid)) {
    trace.push(!sid ? 'guest' : sid === 'fixture-only-' + sequence ? 'expired' : 'wrong cookie');
    return page('<h1>' + deniedText + '</h1><a href="/login">Sign in</a>');
  }
  trace.push(req.url!);
  if (req.url === '/events') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ event: event() }));
    return;
  }
  if (req.url === '/activity') return page(`<h1>Recent activity</h1><p id="output">Loading</p>
    <script>fetch('/events').then(r => r.json()).then(data => {
      document.getElementById('output').textContent = 'Activity ready: ' + data.event;
    })</script>`);
  if (req.url === '/statement') return page(`<h1>Monthly statement</h1><table>
    <thead><tr><th>Reference</th><th>Amount</th></tr></thead>
    <tbody><tr><td>${reference()}</td><td>$57.30</td></tr></tbody></table>`);
  page(`<h1>${heading}</h1><p>Plan: Gold</p><a href="/statement">Monthly statement</a><a href="/activity">Recent activity</a>`);
});

const home = mkdtempSync(join(tmpdir(), 'authenticated-race-'));
const session = 'auth-race-' + process.pid;
function ab(args: string[], input?: string[][]): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn('agent-browser', ['--session', session, ...args], { cwd: home, timeout: 15000 });
    let output = '';
    p.stdout.on('data', b => output += b);
    p.stderr.resume();
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve(output) : reject(new Error('agent-browser exit ' + code)));
    p.stdin.end(input && JSON.stringify(input));
  });
}

const samples: { tool: Tool; task: Task; ms: number; tokens: number; ok: boolean; tier?: string }[] = [];
const opts = { executablePath: process.env.AGENTSURF_CHROME, headless: true, chromiumSandbox: true };
await new Promise<void>((resolve, reject) => server.on('error', reject).listen(0, '127.0.0.1', resolve));
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Missing test server port');
const base = 'http://127.0.0.1:' + address.port;
const rt = await createAgentsurf({
  store: 'memory:', atlas: false, cache: false, lightpanda: false, light: light ? 'ghost' : undefined,
  env: { HOME: process.env.HOME, PATH: process.env.PATH, AGENTSURF_CHROME: opts.executablePath,
    AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_SECRET_DEMO: password,
    AGENTSURF_SECRET_DEMO_ORIGINS: base, AGENTSURF_SECRET_DEMO_USER: user },
});
try {
  const browser = await chromium.launch(opts);
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const ctx = await chromium.launchPersistentContext(home, { ...opts, args: ['--remote-debugging-port=0'] });
    try {
      const port = readFileSync(join(home, 'DevToolsActivePort'), 'utf8').split('\n')[0];
      await ab(['connect', port]);
      for (round = -1; round < rounds; round++) {
        for (let index = 0; index < tools.length; index++) {
          const tool = tools[(index + round + 1) % tools.length];
          sessions.clear();
          if (tool === 'playwright') await page.context().clearCookies();
          if (tool === 'agent-browser') await ab(['cookies', 'clear']);
          for (const task of tasks) {
            if (task === 'expired') sessions.clear(); // revoke on server, retain the client's cookie
            trace.length = 0;
            const url = base + paths[task];
            const login = task === 'login';
            const activity = task === 'activity';
            const negative = task === 'guest' || task === 'expired';
            const marker = login ? heading : activity ? ready : '';
            const expected = negative ? [deniedText] : login ? [heading, 'Gold'] : activity ? [ready, event()] : [reference(), '$57.30'];
            let output = '';
            let success = true;
            let tier: string | undefined;
            const start = performance.now();
            try {
              if (tool === 'agentsurf') {
                const program = login ? `login('demo', url='${url}')` : `open('${url}', fresh=1)`;
                const r = await rt.run('member-' + round, program + (marker ? `; expect('${marker}')` : ''), { interactive: true });
                output = r.text;
                success = r.ok;
                tier = r.stats.tier;
              } else if (tool === 'playwright') {
                await page.goto(url);
                if (login) {
                  await page.fill('#user', user);
                  await page.fill('#pw', password);
                  await page.click('button');
                }
                if (marker) await page.getByText(marker, { exact: false }).first().waitFor();
                output = await page.locator('body').ariaSnapshot();
              } else {
                const commands = [['open', url]];
                if (login) commands.push(['fill', '#user', user], ['fill', '#pw', password], ['click', 'button']);
                if (marker) commands.push(['wait', '--text', marker]);
                output = await ab(['batch', '--bail'], [...commands, ['snapshot', '-c']]);
              }
            } catch { success = false; }
            const ms = performance.now() - start;
            const verified = trace.join(' ') === expectedTrace[task];
            const clean = !output.includes(password) && !output.includes('fixture-only-') &&
              !(negative && /Invoice \d+|Parcel \d+|\$57\.30|Member dashboard|Gold/.test(output));
            const answer = expected.every(s => output.includes(s));
            const ok = success && verified && clean && answer;
            if (!ok) {
              process.exitCode = 1;
              console.error(JSON.stringify({ round, tool, task, tier, success, clean, answer, trace }));
            }
            if (round >= 0) samples.push({ tool, task, tier, ms, tokens: encode(output).length, ok });
          }
          if (tool === 'agentsurf') await rt.letGo('member-' + round);
        }
      }
    } finally {
      await ab(['close']).catch(() => {});
      await ctx.close().catch(() => {});
    }
  } finally { await browser.close(); }
} finally {
  await rt.close();
  server.close();
  rmSync(home, { recursive: true, force: true });
}
for (const task of [...tasks, 'all']) for (const tool of tools) {
  const rows = samples.filter(s => s.tool === tool && (task === 'all' || s.task === task));
  const times = rows.map(s => s.ms).sort((a,b) => a-b);
  const median = (times[Math.floor(times.length / 2)] + times[Math.floor((times.length - 1) / 2)]) / 2;
  console.log(JSON.stringify({ tool, task, passed: rows.filter(s => s.ok).length, n: rows.length,
    medianMs: Number(median.toFixed(1)), totalMs: Math.round(times.reduce((a,b) => a+b, 0)),
    outputTokens: rows.reduce((n,s) => n+s.tokens, 0), tiers: [...new Set(rows.map(r => r.tier).filter(Boolean))] }));
}
