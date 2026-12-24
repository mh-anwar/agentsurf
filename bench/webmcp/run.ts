// Do a shop's own tools (WebMCP) help an agent? The same shopping task twice, once with the line that names the page's
// tools and once without it (AGENTSURF_PAGE_TOOLS=0), by `claude -p` isolated as in bench/baselines/run-agent.ts.
//
//   node bench/webmcp/run.ts [--n 1] [--out bench/out/webmcp/rows.jsonl] [--only id,id] [--arms on,off] [--rep 1]
//
// A third arm, --arms told, also says in the task to use the shop's tools: what they are worth when they are used.
//
// Tasks (tasks.json): find a product in one variant, say its price, put one in the cart, stop. Nothing is bought and no
// personal data is typed. Success is read from the shop itself: the cart that belongs to the session's cookies holds
// that variant and nothing else, and the price in the answer is the cart's. Rows already in --out are not run again.
// Live shops: they change and they limit requests, so keep --n low and read a failure before counting it.

import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAgentTask } from '../baselines/run-agent.ts';
import { decodeBlob } from '../../src/store/index.ts';

interface Task {
  id: string;
  shop: string;
  product: string;
  variant: string;
  /** what the cart must hold */
  variantId: number;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const out = resolve(arg('out', join(REPO, 'bench/out/webmcp/rows.jsonl')));
const only = arg('only', '').split(',').filter(Boolean);
const arms = arg('arms', 'on,off').split(',');
const rep = Number(arg('rep', '1'));
const tasks = (JSON.parse(readFileSync(join(HERE, 'tasks.json'), 'utf8')) as Task[]).filter((t) => !only.length || only.includes(t.id));

const prompt = (t: Task, arm: string) =>
  `Go to https://${t.shop}/ and find the product "${t.product}" in this variant: ${t.variant}. ` +
  (arm === 'told' ? `This shop publishes tools for agents: use tools() and call() instead of clicking. ` : '') +
  `Put exactly one of it in the shopping cart, then stop. Do not go to checkout, do not sign in and do not type any personal data. ` +
  `End with one line of JSON: {"price": <price of one, as a number>, "in_cart": <true or false>}`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

/** The shop's cart for the cookies the agent's sessions ended with. */
async function cart(store: string, shop: string): Promise<{ items: { variant_id: number; quantity: number; price: number }[] } | { error: string }> {
  const cookies = new Map<string, string>();
  const db = new DatabaseSync(store.slice('sqlite:'.length), { readOnly: true });
  try {
    for (const row of db.prepare("SELECT v FROM aw_kv WHERE ns = 'session'").all()) {
      const rec = JSON.parse(await decodeBlob(row.v as Uint8Array)) as { cookies?: { name: string; value: string; domain?: string }[] };
      const mine = (rec.cookies ?? []).filter((c) => shop.endsWith(String(c.domain ?? '').replace(/^\.|^www\./, '')));
      if (mine.some((c) => c.name === 'cart')) for (const c of mine) cookies.set(c.name, c.value);
    }
  } finally {
    db.close();
  }
  if (!cookies.has('cart')) return { items: [] };
  for (let i = 0; i < 6; i++) {
    const r = await fetch(`https://${shop}/cart.js`, { headers: { 'user-agent': UA, cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') } });
    const body = await r.text();
    try {
      return JSON.parse(body);
    } catch {
      await sleep(10_000 * (i + 1)); // limited: ask later
    }
  }
  return { error: 'the cart could not be read' };
}

async function one(t: Task, arm: string): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'aw-webmcp-run-'));
  const store = `sqlite:${join(dir, 's.db')}`;
  try {
    const r = await runAgentTask({
      tool: 'agentsurf',
      prompt: prompt(t, arm),
      maxTurns: 30,
      timeoutMs: 300_000,
      outDir: join(dirname(out), 'runs'),
      label: `${t.id}-${arm}-${rep}`,
      mcp: () => ({
        id: 'agentsurf',
        server: 'agentsurf',
        label: 'agentsurf',
        spec: { command: 'node', args: [join(REPO, 'src/cli.ts'), 'mcp'], env: { AGENTSURF_STORE: store, ...(arm === 'off' ? { AGENTSURF_PAGE_TOOLS: '0' } : { AGENTSURF_PAGE_TOOLS: '1' }) } },
      }),
    });
    // claude's first message must show the server connected; without it the run says nothing about the tool
    if (r.missingTool) throw new Error(`no tool: ${r.missingTool}`);
    // the model did not get to work (usage limit, no connection): no result, so that the next start runs it again
    if (r.error && (!r.toolCalls || /limit|overloaded|\b(?:429|5\d\d)\b/i.test(r.error + r.answer))) throw new Error(`stopped: ${r.error} ${r.answer.slice(0, 120)}`);
    const c = await cart(store, t.shop);
    const said = /\{[^{}]*"price"[^{}]*\}/.exec(r.answer)?.[0] ?? '';
    const price = Number(/"price"\s*:\s*"?\$?([\d.,]+)/.exec(said)?.[1]?.replace(/,/g, '') ?? NaN);
    const items = 'items' in c ? c.items : [];
    const right = items.length === 1 && items[0].variant_id === t.variantId && items[0].quantity === 1;
    const programs = r.calls.map((x) => JSON.stringify(x.input));
    const row = {
      id: t.id, arm, rep, shop: t.shop,
      ok: right && Math.abs(price - items[0].price / 100) < 0.011,
      inCart: right, price, cartPrice: items[0] ? items[0].price / 100 : null, cartError: 'error' in c ? c.error : undefined,
      items: items.map((i) => [i.variant_id, i.quantity]),
      calls: r.toolCalls, turns: r.turns, input: r.totalInputTokens, uncached: r.inputTokens + r.cacheWriteTokens, output: r.outputTokens, results: r.toolResultTokens, cost: r.costUsd,
      listed: programs.filter((p) => /\btools\(/.test(p)).length, called: programs.join('\n').match(/\bcall\(\s*\\?['"][\w.-]+/g)?.map((x) => x.replace(/.*['"]/, '')) ?? [],
      limited: r.calls.length && /local_rate_limited|\b429\b/.test(readFileSync(r.transcriptPath, 'utf8')) ? true : undefined,
      error: r.error, answer: r.answer.slice(-300),
    };
    appendFileSync(out, JSON.stringify(row) + '\n');
    console.log(`${t.id} ${arm} ok=${row.ok} calls=${row.calls} in=${row.input} out=${row.output} results=${row.results} tools=${row.listed}/${row.called.join(',')}${row.limited ? ' LIMITED' : ''}${r.error ? ' ' + r.error : ''}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

mkdirSync(dirname(out), { recursive: true });
const done = new Set(existsSync(out) ? readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((r) => `${r.id} ${r.arm} ${r.rep}`) : []);
// a task's two arms directly after each other, the first arm alternating; a shop is never visited by two runs at once
const queue = tasks.flatMap((t, i) => (i % 2 ? [...arms].reverse() : arms).map((arm) => ({ t, arm }))).filter((x) => !done.has(`${x.t.id} ${x.arm} ${rep}`));
const busy = new Set<string>();
await Promise.all(
  Array.from({ length: Number(arg('n', '1')) }, async () => {
    while (queue.length) {
      const i = queue.findIndex((x) => !busy.has(x.t.shop));
      if (i < 0) {
        await sleep(1000);
        continue;
      }
      const [x] = queue.splice(i, 1);
      busy.add(x.t.shop);
      try {
        await one(x.t, x.arm);
      } catch (e) {
        console.log(`${x.t.id} ${x.arm} NOT RUN: ${String(e).slice(0, 200)}`);
        if (/stopped:/.test(String(e))) queue.length = 0;
      }
      await sleep(3000);
      busy.delete(x.t.shop);
    }
  }),
);
