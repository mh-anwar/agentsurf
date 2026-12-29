// Warm direct API vs warm CLI batch. Synthetic data only. No model, judge or external sites.
// Put agent-browser on PATH and set AGENTSURF_CHROME to a sandbox-capable Chromium.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { encode } from 'gpt-tokenizer';
import { startFarm } from '../sites/farm.ts';
import { newsRank } from '../sites/truth.ts';
import { money } from '../sites/rng.ts';
import { pathToFileURL } from 'node:url';
const { createAgentsurf }: typeof import('../../src/index.ts') = await import(pathToFileURL(resolve(process.argv[3] ?? '.', 'src/index.ts')).href);

const farm = await startFarm({ seed: 73 });
const { bank, shop, news, hard } = farm.truth;
const home = mkdtempSync(join(tmpdir(), 'surf-race-'));
const session = 'race-' + process.pid;
const options = { executablePath: process.env.AGENTSURF_CHROME, chromiumSandbox: true, headless: true };
const rt = await createAgentsurf({ store: 'memory:', atlas: false, cache: false, env: {
  PATH: process.env.PATH, HOME: process.env.HOME, AGENTSURF_CHROME: process.env.AGENTSURF_CHROME, AGENTSURF_LIGHTPANDA: process.env.AGENTSURF_LIGHTPANDA, AGENTSURF_SECRET_BANK: bank.password, AGENTSURF_SECRET_BANK_ORIGINS: farm.url, AGENTSURF_ALLOW_PRIVATE: '1',
} });
type Case = { path: string; want: string[]; login?: boolean; script?: boolean };
const cases: Case[] = [
  { path: '/shop/', want: shop.categories.map(c => c.name) },
  { path: '/news/', want: newsRank(news.stories).slice(0, 3).map(s => s.title) },
  ...shop.products.slice(0, 2).map(p => ({ path: '/shop/product/' + p.id + '-' + p.slug, want: [p.name, money(p.priceCents), p.specs[0][1]] })),
  { path: '/hard/shadow', script: true, want: hard.shadow.flatMap(p => [p.name, money(p.priceCents)]) },
  { path: '/spa/', script: true, want: shop.categories.map(c => c.name) },
  { path: '/bank/login', login: true, want: [bank.fullName, ...bank.accounts.map(a => money(a.balanceCents))] },
  ...bank.accounts.map(a => ({ path: '/bank/account/' + a.number, want: [a.name, money(a.balanceCents), a.history[0].desc] })),
];
function ab(args: string[], input?: string[][]): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn('agent-browser', ['--session', session, ...args], { cwd: home, timeout: 15000 });
    let text = '';
    p.stdout.on('data', b => text += b);
    p.stderr.resume();
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve(text) : reject(new Error('agent-browser exit ' + code)));
    p.stdin.end(input && JSON.stringify(input));
  });
}
const samples: { tool: string; group: string; ms: number; tokens: number; ok: boolean }[] = [];
try {
  const pw = await chromium.launch(options);
  try {
    const ctx = await chromium.launchPersistentContext(home, { ...options, args: ['--remote-debugging-port=0'] });
    try {
      const port = readFileSync(join(home, 'DevToolsActivePort'), 'utf8').split('\n')[0];
      await ab(['connect', port]);
      const page = await pw.newPage();
      page.setDefaultTimeout(5000);
      const tools = ['agentsurf', 'playwright', 'agent-browser'];
      for (let round = -1; round < Number(process.argv[2] ?? 3); round++) {
        for (const [i, task] of cases.entries()) {
          const url = farm.url + task.path;
          const group = task.path.startsWith('/bank') ? 'account' : task.script ? 'script' : 'static';
          for (let k = 0; k < tools.length; k++) {
            const tool = tools[(i + round + 1 + k) % tools.length];
            const logins = farm.state().logins.length;
            const start = performance.now();
            let text = '';
            let success = true;
            try {
              if (tool === 'agentsurf') {
                const r = await rt.run(group === 'account' ? 'account' : 'read' + round + '-' + i, `open('${url}')` + (task.login ? `; fill('User ID','${bank.user}'); fill('Password','{{secret:bank}}'); submit()` : task.script ? `; expect('${task.path === '/spa/' ? 'Headphones' : 'Add to basket'}')` : ''), { interactive: true });
                text = r.text;
                success = r.ok;
              } else if (tool === 'playwright') {
                await page.goto(url);
                if (task.login) {
                  await page.fill('#username', bank.user);
                  await page.fill('#password', bank.password);
                  await page.click('form[action="/bank/login"] button');
                }
                if (task.path === '/spa/' || task.login) await page.getByText(task.login ? 'Welcome back' : 'Headphones', { exact: false }).first().waitFor({ timeout: 1500 });
                text = await page.locator('body').ariaSnapshot();
              } else {
                const commands = [['open', url]];
                if (task.login) commands.push(['fill', '#username', bank.user], ['fill', '#password', bank.password], ['click', 'form[action="/bank/login"] button']);
                if (task.path === '/spa/' || task.login) commands.push(['wait', '--text', task.login ? 'Welcome back' : 'Headphones']);
                text = await ab(['batch', '--bail'], [...commands, ['snapshot', '-c']]);
              }
            } catch { success = false; }
            const ms = Math.round((performance.now() - start) * 10) / 10;
            const authenticated = !task.login || (farm.state().logins.length === logins + 1 && farm.state().logins[logins].ok);
            const ok = authenticated && success && !text.includes(bank.password) && task.want.every(s => text.includes(s));
            if (!ok) console.error('failed', tool, i, success, task.want.map(s => text.includes(s)), text.length);
            if (round >= 0) samples.push({ tool, group, ms, tokens: encode(text).length, ok });
          }
        }
      }
      for (const group of ['static', 'script', 'account', 'all']) for (const tool of tools) {
        const rows = samples.filter(s => s.tool === tool && (group === 'all' || s.group === group));
        const times = rows.map(s => s.ms).sort((a,b) => a-b);
        console.log(JSON.stringify({ group, tool, passed: rows.filter(s => s.ok).length, n: rows.length, medianMs: (times[Math.floor(times.length/2)] + times[Math.floor((times.length-1)/2)]) / 2, totalMs: Math.round(times.reduce((a,b) => a+b,0)), tokens: rows.reduce((n,s) => n+s.tokens,0) }));
      }
    } finally { await ab(['close']).catch(() => {}); await ctx.close().catch(() => {}); }
  } finally { await pw.close(); }
} finally {
  await rt.close();
  await farm.close();
  rmSync(home, { recursive: true, force: true });
}
