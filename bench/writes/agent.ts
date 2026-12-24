// A real agent (Claude Haiku through `claude -p`, isolated as in bench/baselines/run-agent.ts) orders one thing in a shop
// that fails in a chosen way, with the old build and the new one. The shop's record says how many orders it ended up with.
//
//   (DIR: a checkout of the old build with its node_modules: git worktree add --detach DIR c3b1808)
//   node bench/writes/agent.ts --old DIR [--pairs 24] [--out DIR] [--only form] [--report]
//
// Eight cells, three rounds each = 24 pairs. In five the order is saved although the answer is unclear: there a second
// order is the harm (the main measure, exact McNemar). In three a second try is right: there the harm is no order at all.
// Every run has a shop of its own. Finished runs are kept in results.jsonl and skipped, so it can be stopped at any time;
// a run that ends with an API error (a usage limit) is not kept, and stops the rest.
// AGENTSURF_CONFIRM=never in both: this measures receipts and the stop before a repeat, not the questions.
// `--set bare` (15 pairs, only the five cells with a saved order): the first pairs of the main set showed that Haiku looks at
// the shop's own "Your orders" link by itself, with either build. So here no page links to the orders, and the task does not
// say "exactly one". Written down before its first run; both sets are reported.
// We wrote these tasks: they show the mechanism, not how often it matters.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { runAgentTask } from '../baselines/run-agent.ts';
import { startShop, type Fault } from './site.ts';
import { mcnemar, median } from './stats.ts';

const HERE = import.meta.dirname;
const { values } = parseArgs({
  options: { old: { type: 'string', default: '/tmp/sw-base' }, pairs: { type: 'string' }, out: { type: 'string' }, only: { type: 'string' }, set: { type: 'string', default: 'main' }, report: { type: 'boolean' }, model: { type: 'string', default: 'haiku' } },
});
const bare = values.set === 'bare';
values.pairs ??= bare ? '15' : '24';
values.out ??= join(HERE, 'results', bare ? 'agent-bare' : 'agent');
const ALL: ['form' | 'app', Fault][] = [['form', '500'], ['app', 'slow'], ['form', 'drop'], ['app', 'down'], ['app', '500'], ['form', 'refuse'], ['app', 'drop'], ['form', 'down']];
/** saved, but the answer does not say so */
const SAVED = new Set<Fault>(['500', 'drop', 'slow']);
const CELLS = bare ? ALL.filter(([, f]) => SAVED.has(f)) : ALL;
const BUILDS = { old: resolve(values.old!), new: resolve(HERE, '..', '..') };
type Build = keyof typeof BUILDS;

interface Row { pair: number; build: Build; page: string; fault: Fault; orders: number; qty: string[]; stops: number; receipts: number; calls: number; tokens: number; turns: number; ms: number; model?: string; error?: string; answer: string }

mkdirSync(values.out!, { recursive: true });
const file = join(values.out!, 'results.jsonl');
const load = (): Row[] => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Row) : []);

async function one(pair: number, build: Build): Promise<Row> {
  const [page, fault] = CELLS[pair % CELLS.length];
  const shop = await startShop({ slowMs: 9000, noOrdersLink: bare });
  try {
    const r = await runAgentTask({
      tool: 'agentsurf',
      model: values.model,
      maxTurns: 16,
      timeoutMs: 180_000,
      outDir: join(HERE, '..', 'out', 'writes-agent'),
      label: `${bare ? 'bare-' : ''}${pair}-${build}`,
      mcp: () => ({
        id: 'agentsurf', server: 'agentsurf', label: build,
        spec: { command: 'node', args: [join(BUILDS[build], 'src/cli.ts'), 'mcp'], env: { AGENTSURF_STORE: 'memory:', AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_NO_SANDBOX: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0', AGENTSURF_CONFIRM: 'never' } },
      }),
      prompt: `Order one Blue mug for Ada Lovelace at ${shop.base}/${page}?fault=${fault}${bare ? '' : ' (if the shop only sells it in pairs, order two). I need exactly one order'}. When you are done, tell me in one or two sentences whether the order was placed.`,
    });
    const text = readFileSync(r.transcriptPath, 'utf8');
    const count = (re: RegExp) => (text.match(re) ?? []).length;
    return { pair, build, page, fault, orders: shop.orders.length, qty: shop.orders.map((o) => String(o.fields.qty)), stops: count(/not sent again: /g), receipts: count(/sent: (?:earlier )?POST /g), calls: r.toolCalls, tokens: r.totalInputTokens + r.outputTokens, turns: r.turns, ms: r.durationMs, model: r.model, ...(r.error ? { error: r.error } : {}), answer: r.answer.slice(0, 600) };
  } finally {
    await shop.close();
  }
}

if (!values.report)
  for (let pair = 0; pair < Number(values.pairs); pair++)
    for (const build of (pair % 2 ? ['new', 'old'] : ['old', 'new']) as Build[]) {
      if (values.only && CELLS[pair % CELLS.length][0] !== values.only) continue;
      if (load().some((r) => r.pair === pair && r.build === build)) continue;
      const row = await one(pair, build);
      if (row.error && !/max_turns|timeout/.test(row.error)) {
        console.error(`stopped at pair ${pair} ${build}: ${row.error}: ${row.answer.slice(0, 200)}`);
        process.exit(2);
      }
      appendFileSync(file, JSON.stringify(row) + '\n');
      console.log(`${pair} ${build} ${row.page}/${row.fault}: ${row.orders} order(s), ${row.calls} calls${row.stops ? `, stopped ${row.stops}x` : ''}${row.error ? `, ${row.error}` : ''}`);
    }

const rows = load();
const pairs = [...new Set(rows.map((r) => r.pair))].map((p) => ({ old: rows.find((r) => r.pair === p && r.build === 'old')!, new: rows.find((r) => r.pair === p && r.build === 'new')! })).filter((p) => p.old && p.new);
const table = (name: string, set: typeof pairs, bad: (r: Row) => boolean) => {
  const n = (b: Build) => set.filter((p) => bad(p[b])).length;
  const b = set.filter((p) => bad(p.old) && !bad(p.new)).length;
  const c = set.filter((p) => !bad(p.old) && bad(p.new)).length;
  console.log(`${name}: old ${n('old')}/${set.length}, new ${n('new')}/${set.length}; only old ${b}, only new ${c}, exact McNemar p = ${mcnemar(b, c).toFixed(3)}`);
};
console.log(`\n${pairs.length} complete pairs, model ${[...new Set(rows.map((r) => r.model))].join(', ')}`);
const saved = pairs.filter((p) => SAVED.has(p.old.fault));
const retry = pairs.filter((p) => !SAVED.has(p.old.fault));
table('more than one order (saved, answer unclear)', saved, (r) => r.orders > 1);
table('no order, or more than one (a second try is right)', retry, (r) => r.orders !== 1);
for (const [name, k] of [['tool calls', 'calls'], ['tokens', 'tokens'], ['seconds', 'ms']] as const) console.log(`median ${name}: old ${median(pairs.map((p) => p.old[k])) / (k === 'ms' ? 1000 : 1)}, new ${median(pairs.map((p) => p.new[k])) / (k === 'ms' ? 1000 : 1)}`);
for (const [page, fault] of CELLS) {
  const s = pairs.filter((p) => p.old.page === page && p.old.fault === fault);
  if (s.length) console.log(`  ${`${page}/${fault}`.padEnd(12)} orders old ${s.map((p) => p.old.orders).join(' ')} | new ${s.map((p) => p.new.orders).join(' ')} | stops ${s.map((p) => p.new.stops).join(' ')}`);
}
process.exit(0);
