// Same-page costs, including the external edit. Run from a built checkout.
import assert from 'node:assert/strict';
import { encode } from 'gpt-tokenizer';
import { chromium, createSurfTest } from 'agentsurf/test';
import { serve } from '../../test/ghost.helpers.ts';

const rows = Array.from({ length: 600 }, (_, i) => `<article><h2>Item ${i}</h2><a href="/${i}">Browse ${i}</a></article>`);
const browser = await chromium.launch({ executablePath: process.env.AGENTSURF_CHROME });
const site = await serve({ '/': `<main><button>Save</button><p>Ready</p><label>Project<input></label>${rows.join('')}</main>` });
try {
  const { page, surf, close } = await createSurfTest(browser, { allowPrivate: true });
  try {
    await page.goto(site.url);
    for (const kind of ['edit+role', 'input+value', 'edit+text', 'stable+role']) {
      const samples: number[] = [];
      let tokens = 0;
      for (let i = 0; i < 18; i++) {
        const value = 'sample' + i;
        const start = performance.now();
        let program: string;
        if (kind === 'edit+role') {
          await page.locator('button').evaluate((el, v) => { el.textContent = v; }, value);
          program = `expect(role='button', name='${value}', exact=1, timeout=0)`;
        } else if (kind === 'input+value') {
          await page.locator('input').evaluate((el, v) => { if (!(el instanceof HTMLInputElement)) throw new Error('Expected input'); el.value = v; }, value);
          program = `expect(label='Project', value='${value}', timeout=0)`;
        } else if (kind === 'edit+text') {
          await page.locator('p').evaluate((el, v) => { el.textContent = v; }, value);
          program = `expect('${value}', timeout=0)`;
        } else program = "expect(role='main', timeout=0)";
        const output = await surf(program);
        const ms = performance.now() - start;
        if (i >= 3) {
          samples.push(ms);
          tokens += encode(output).length;
        }
      }
      samples.sort((a, b) => a - b);
      console.log(JSON.stringify({ kind, n: samples.length, medianMs: +samples[7].toFixed(1), p90Ms: +samples[13].toFixed(1), tokens }));
    }
    await assert.rejects(surf("expect(label='Project', value='old', timeout=0)"), /Project/);
  } finally {
    await close();
  }
} finally {
  await browser.close();
  await site.close();
}
