// Interactive reads, using the normal runtime with and without Lightpanda and with full browsers disabled.
// Run locally with Chrome and Lightpanda installed. Each round starts a fresh runtime, one session per page.
import assert from 'node:assert/strict';
import { createAgentsurf } from '../../src/index.ts';
import { startFarm } from '../sites/farm.ts';
import { money } from '../sites/rng.ts';
import { newsRank } from '../sites/truth.ts';

const farm = await startFarm({ seed: 7 });
const paths = ['/spa/', '/spa-preact/', '/spa-vue/', '/spa-vanilla/', '/hard/shadow', '/shop/', '/news/'];
const modes = ['chrome-fallback', 'automatic', 'no-browser'] as const;
const times = new Map<string, number[]>();
try {
  for (let round = 0; round < 3; round++) {
    for (const mode of round % 2 ? [...modes].reverse() : modes) {
      const rt = await createAgentsurf({
        store: 'memory:', atlas: false, lightpanda: mode === 'chrome-fallback' ? false : 'auto',
        env: {
          PATH: process.env.PATH,
          AGENTSURF_HOME: process.env.AGENTSURF_HOME,
          AGENTSURF_LIGHTPANDA: process.env.AGENTSURF_LIGHTPANDA,
          AGENTSURF_CHROME: process.env.AGENTSURF_CHROME,
          AGENTSURF_NO_BROWSER: mode === 'no-browser' ? '1' : '0',
        },
      });
      try {
        if (mode === 'no-browser') {
          for (const browser of ['chrome', 'firefox', 'webkit'] as const) assert.equal(rt.deps.engines[browser], undefined);
        }
        const samples = times.get(mode) ?? [];
        times.set(mode, samples);
        for (let j = 0; j < paths.length; j++) {
          const path = paths[(j + round) % paths.length];
          const r = await rt.run('read' + j, `open('${farm.url}${path}')`, { interactive: true });
          const scripted = path.startsWith('/spa') || path === '/hard/shadow';
          const want = path === '/hard/shadow' ? farm.truth.hard.shadow.flatMap((p) => [p.name, money(p.priceCents)])
            : path === '/news/' ? [newsRank(farm.truth.news.stories)[0].title] : farm.truth.shop.categories.map((c) => c.name);
          assert.ok(r.ok, r.text);
          for (const word of want) assert.ok(r.text.includes(word), `${mode} ${path}: missing ${word}`);
          assert.equal(r.stats.tier, !scripted ? 'wire' : mode === 'chrome-fallback' ? 'chrome' : 'lightpanda', r.text);
          if (scripted) samples.push(r.stats.ms);
          console.log(JSON.stringify({ round, mode, path, tier: r.stats.tier, ms: r.stats.ms, tokens: r.stats.tokens }));
        }
        if (mode !== 'chrome-fallback') {
          assert.equal(rt.metrics().chrome_opens ?? 0, 0);
          assert.equal(rt.metrics().head_starts ?? 0, 0);
        }
      } finally {
        await rt.close();
      }
    }
  }
  for (const [mode, samples] of times) {
    samples.sort((a, b) => a - b);
    console.error(`${mode}: ${samples.length} script reads, median ${samples[Math.floor(samples.length / 2)]} ms, total ${samples.reduce((a, b) => a + b)} ms`);
  }
} finally {
  await farm.close();
}
