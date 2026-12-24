// Agent-level behaviour: one short agentsurf program per verb class, run through lightpanda (engine('chrome') with
// AGENTSURF_CDP pointing at `lightpanda serve`) and through the real chrome engine, on the local farm plus a few
// fixture pages (hidden text, overflow, audit, dialogs, popups, downloads).
//
//   node bench/lightpanda/verbs.ts            # writes results/verbs.json and results/verbs.md
//   node bench/lightpanda/verbs.ts --only fill,select
//
// Each case has a pass check. A lightpanda failure is LOUD when the run reports an error (ok=false or an
// "error"/"failed" line) and SILENT when it returns normal-looking output that fails the check. The output is also
// compared with chrome's: token counts (src/tokens.ts) and a line-set similarity.

import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFarm } from '../sites/farm.ts';
import { createAgentsurf } from '../../src/index.ts';
import { estimateTokens } from '../../src/tokens.ts';
import { startLightpanda } from './cdp.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const only = process.argv.includes('--only') ? new Set(process.argv[process.argv.indexOf('--only') + 1].split(',')) : undefined;

// ───────────────────────────── fixtures the farm lacks ─────────────────────────────

const HIDDEN = ['EXTCSS-HIDDEN', 'OPACITY-ZERO', 'FONTSIZE-ZERO', 'CLIPPATH-HIDDEN', 'OFFSCREEN-LEFT', 'VISIBILITY-HIDDEN', 'HIDDEN-ATTR', 'ARIA-HIDDEN', 'CLIP-RECT-HIDDEN', 'ZERO-SIZE-OVERFLOW'];

function fixtures(): Promise<{ url: string; close(): void }> {
  const page = (body: string, head = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fixture</title>${head}</head><body>${body}</body></html>`;
  const srv = createServer((req, res) => {
    const u = new URL(req.url!, 'http://x');
    const html = (s: string) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(s);
    };
    switch (u.pathname) {
      case '/hidden.css':
        res.writeHead(200, { 'content-type': 'text/css' });
        return res.end('.gone{display:none}');
      case '/hidden':
        return html(
          page(
            `<h1>Visible heading</h1><p>Visible paragraph one.</p>
<p class="gone">EXTCSS-HIDDEN text hidden by an external stylesheet</p>
<p style="opacity:0">OPACITY-ZERO text</p>
<p style="font-size:0">FONTSIZE-ZERO text</p>
<p style="clip-path:inset(100%)">CLIPPATH-HIDDEN text</p>
<p style="position:absolute;left:-9999px">OFFSCREEN-LEFT text</p>
<p style="visibility:hidden">VISIBILITY-HIDDEN text</p>
<p hidden>HIDDEN-ATTR text</p>
<p aria-hidden="true">ARIA-HIDDEN text</p>
<p style="position:absolute;clip:rect(0 0 0 0);width:1px;height:1px;overflow:hidden">CLIP-RECT-HIDDEN text</p>
<div style="width:0;height:0;overflow:hidden">ZERO-SIZE-OVERFLOW text</div>
<p>Visible paragraph two.</p>`,
            '<link rel="stylesheet" href="/hidden.css">',
          ),
        );
      case '/overflow':
        return html(page(`<h1>Overflow</h1><div class="wide" style="width:2400px;background:#eee">A row much wider than the viewport</div><p>text</p>`));
      case '/audit':
        return html(
          page(`<h1>Audit</h1><p style="color:#ccc;background:#fff">Low contrast text that is hard to read</p><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="40" height="40"><button><svg width="10" height="10"></svg></button><input id="nolabel">`),
        );
      case '/dialog':
        return html(page(`<button onclick="document.getElementById('r').textContent='answer:'+confirm('sure?')">Ask</button><p id="r">none</p>`));
      case '/popup':
        return html(page(`<button onclick="window.open('/dialog','_blank')">Open popup</button><p>popup page</p>`));
      case '/download':
        return html(page(`<a href="/file.bin">Get file</a>`));
      case '/file.bin':
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="x.bin"' });
        return res.end('hello');
      case '/media':
        return html(page(`<p>media</p>`));
      default:
        res.writeHead(404);
        return res.end('no');
    }
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${(srv.address() as any).port}`, close: () => srv.close() })));
}

// ───────────────────────────── cases ─────────────────────────────

interface Ctx {
  F: string;
  X: string;
  truth: any;
  state: () => any;
}
interface Case {
  id: string;
  verb: string;
  program: (c: Ctx) => string;
  /** returns '' when the output is right, else what is wrong */
  check: (text: string, c: Ctx) => string;
  reset?: boolean;
}

const has = (t: string, re: RegExp | string, what?: string) => ((typeof re === 'string' ? t.includes(re) : re.test(t)) ? '' : `missing ${what ?? String(re)}`);

const CASES: Case[] = [
  { id: 'open', verb: 'open', program: (c) => `open('${c.F}/news')`, check: (t, c) => (c.truth.news.stories.filter((s: any) => t.includes(s.title)).length >= 20 ? '' : 'fewer than 20 story titles') },
  { id: 'open-docs', verb: 'open', program: (c) => `open('${c.F}/docs/cli-reference')`, check: (t) => has(t, /cli|command/i) },
  { id: 'click', verb: 'click', program: (c) => `open('${c.F}/hard/more'); click('Load more')`, check: (t) => (/Showing (1[1-9]|[2-9]\d)/.test(t) ? '' : 'list did not grow') },
  { id: 'click-shadow', verb: 'click', program: (c) => `open('${c.F}/hard/shadow'); click('Add to basket', near='${c.truth.hard.shadow[0].name}')`, check: (t) => has(t, /Added .* to basket/, 'status "Added … to basket"') },
  { id: 'tabs-widget', verb: 'click+wait', program: (c) => `open('${c.F}/hard/tabs'); click('${'Pricing'}'); wait(1)`, check: (t, c) => has(t, c.truth.hard.tabs.find((x: any) => x.id === 'pricing').body.slice(0, 25), 'pricing tab body') },
  {
    id: 'fill-login',
    verb: 'fill+click',
    reset: true,
    program: (c) => `open('${c.F}/bank/login'); fill('User ID', '${c.truth.bank.user}'); fill('Password', '${c.truth.bank.password}'); click('Log in')`,
    check: (t, c) => has(t, c.truth.bank.fullName, 'account holder name after login') || (c.state().logins.some((l: any) => l.ok) ? '' : 'server saw no good login'),
  },
  {
    id: 'form-controls',
    verb: 'fill+select+check+submit',
    reset: true,
    program: (c) =>
      `open('${c.F}/forms/controls'); fill('Full name', 'Ann Lee'); fill('Email address', 'ann@example.com'); fill('Password (min. 8 characters)', 'longpassword1'); fill('Age', '30'); fill('Date of birth', '1990-04-01'); select('Country', 'Norway'); check('Pro'); check('I accept the terms and conditions'); check('Send me the newsletter'); click('Create account')`,
    check: (_t, c) => {
      const s = c.state().submissions.at(-1);
      if (!s) return 'no submission reached the server';
      const f = s.fields ?? s.data ?? s;
      const j = JSON.stringify(f);
      return ['Ann Lee', 'ann@example.com', 'Norway', 'accepted'].filter((x) => !j.includes(x)).map((x) => `submission lacks ${x}`).join('; ');
    },
  },
  {
    id: 'upload',
    verb: 'upload',
    reset: true,
    program: (c) => `open('${c.F}/forms/controls'); upload('Profile picture', 'note.txt', text='hello upload'); js('document.getElementById("avatar").files[0]?.name')`,
    check: (t) => has(t, 'note.txt', 'file name in input.files'),
  },
  { id: 'press', verb: 'fill+press', program: (c) => `open('${c.F}/docs'); fill('Search the docs', 'install'); press('Enter')`, check: (t) => has(t, /search/i) },
  { id: 'search', verb: 'search', program: (c) => `open('${c.F}/shop'); search('lamp')`, check: (t) => (/lamp/i.test(t) ? '' : 'no lamp results') },
  { id: 'find', verb: 'find', program: (c) => `open('${c.F}/docs/cli-reference'); find('flag')`, check: (t) => has(t, /flag/i) },
  { id: 'records', verb: 'records', program: (c) => `open('${c.F}/shop/products'); records('price')`, check: (t) => has(t, /\$\d/, 'prices') },
  { id: 'js', verb: 'js', program: (c) => `open('${c.F}/shop'); js('document.title')`, check: (t) => has(t, /"[^"]+"/, 'a quoted title') },
  { id: 'back', verb: 'back', program: (c) => `open('${c.F}/forms'); click('Registration form (every control type)'); back()`, check: (t) => has(t, /Formworks|Forms/i) || (/Full name/.test(t.split('\n').slice(-30).join('\n')) ? 'still on the registration form' : '') },
  { id: 'tabs', verb: 'tab', program: (c) => `open('${c.F}/shop'); tab('new', '${c.F}/docs'); tabs()`, check: (t) => (/tab 2: .*docs/i.test(t) ? '' : 'second tab not listed') },
  { id: 'expect-text', verb: 'expect', program: (c) => `open('${c.F}/shop'); expect('${'Cart'}')`, check: (t) => (/fail|not found|missing/i.test(t) ? 'expect failed' : '') },
  { id: 'shot', verb: 'shot', program: (c) => `open('${c.F}/shop'); shot()`, check: (t) => (/error|fail|unsupported/i.test(t) ? 'screenshot failed' : '') },
  { id: 'pdf', verb: 'pdf', program: (c) => `open('${c.F}/shop'); pdf()`, check: (t) => has(t, /saved PDF/, 'saved PDF') },
  { id: 'frames', verb: 'open (iframes)', program: (c) => `open('${c.F}/hard/frames')`, check: (t, c) => has(t, c.truth.hard.sameFrameCode, 'same-origin frame code') },
  { id: 'spa', verb: 'open (React SPA)', program: (c) => `open('${c.F}/spa'); click('Desk lamps')`, check: (t, c) => (c.truth.shop.products.filter((p: any) => t.includes(p.name)).length >= 5 ? '' : 'fewer than 5 product names after the client-side route') },
  { id: 'hidden', verb: 'open (hidden text)', program: (c) => `open('${c.X}/hidden')`, check: (t) => HIDDEN.filter((h) => h !== 'ARIA-HIDDEN' && t.includes(h)).map((h) => `leaks ${h}`).join('; ') },
  { id: 'dialog', verb: 'click (confirm)', program: (c) => `open('${c.X}/dialog'); click('Ask')`, check: (t) => has(t, 'answer:true', 'confirm() accepted') },
  { id: 'popup', verb: 'click (window.open)', program: (c) => `open('${c.X}/popup'); click('Open popup')`, check: () => '' },
  { id: 'download', verb: 'click (download)', program: (c) => `open('${c.X}/download'); click('Get file')`, check: (t) => has(t, /downloaded x\.bin/, '"downloaded x.bin"') },
  { id: 'emulate', verb: 'emulate', program: (c) => `open('${c.X}/media'); emulate(dark=1, locale='fr-FR', tz='Europe/Paris'); js('[matchMedia("(prefers-color-scheme: dark)").matches, Intl.DateTimeFormat().resolvedOptions().timeZone]')`, check: (t) => has(t, '[true,"Europe/Paris"]') },
  { id: 'overflow', verb: 'overflow', program: (c) => `open('${c.X}/overflow'); overflow()`, check: (t) => has(t, /wide|2400|overflow/i, 'the wide row') },
  { id: 'expect-overflow', verb: 'expect(overflow=0)', program: (c) => `open('${c.X}/overflow'); expect(overflow=0)`, check: (t) => (/fail|overflow/i.test(t) ? '' : 'expect(overflow=0) passed on an overflowing page') },
  { id: 'audit', verb: 'audit', program: (c) => `open('${c.X}/audit'); audit()`, check: (t) => has(t, /contrast/i, 'contrast finding') },
  { id: 'expect-audit', verb: 'expect(audit=0)', program: (c) => `open('${c.X}/audit'); expect(audit=0)`, check: (t) => (/fail|contrast|name/i.test(t) ? '' : 'expect(audit=0) passed on a page with problems') },
];

// ───────────────────────────── runner ─────────────────────────────

const strip = (t: string, c: Ctx) =>
  t
    .split(c.F)
    .join('{F}')
    .split(c.X)
    .join('{X}')
    .replace(/\[(chrome|ghost|wire|lightpanda)\]/g, '[tier]')
    .replace(/\d+(\.\d+)? ?(ms|s)\b/g, 'N ms')
    .replace(/\/tmp\/\S+/g, '/tmp/…')
    .replace(/([\]}])\d+/g, '$1');

function similarity(a: string, b: string): number {
  const A = new Set(a.split('\n').map((x) => x.trim()).filter(Boolean));
  const B = new Set(b.split('\n').map((x) => x.trim()).filter(Boolean));
  if (!A.size && !B.size) return 1;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

async function runCase(cs: Case, env: Record<string, string | undefined>, c: Ctx, farm: { reset(): void }): Promise<{ ok: boolean; text: string; ms: number; error?: string }> {
  if (cs.reset) farm.reset();
  const t0 = performance.now();
  const rt = await createAgentsurf({ store: 'memory:', ghost: false, env });
  try {
    const r = await rt.run('v-' + cs.id, `engine('chrome'); ${cs.program(c)}`);
    return { ok: r.ok, text: r.text, ms: Math.round(performance.now() - t0) };
  } catch (e: any) {
    return { ok: false, text: '', ms: Math.round(performance.now() - t0), error: e?.message ?? String(e) };
  } finally {
    await rt.close?.().catch(() => {});
  }
}

const farm = await startFarm({ seed: 7 });
const fx = await fixtures();
const home = mkdtempSync(join(tmpdir(), 'lp-verbs-'));
const ctx: Ctx = { F: farm.url, X: fx.url, truth: farm.truth, state: () => farm.state() };
const base = { ...process.env, AGENTSURF_USAGE_TEST: '1', AGENTSURF_STORE: 'memory:', AGENTSURF_HOME: home, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0', AGENTSURF_DOWNLOADS: join(home, 'dl'), AGENTSURF_NO_SANDBOX: '1' };
delete (base as any).AGENTSURF_CDP;

const cases = CASES.filter((x) => !only || only.has(x.id));
const rows: any[] = [];
const lp = await startLightpanda();
try {
  for (const cs of cases) {
    const a = await runCase(cs, { ...base, AGENTSURF_CDP: lp.ws }, ctx, farm);
    const b = await runCase(cs, base, ctx, farm);
    const lpText = a.error ? 'THREW ' + a.error : a.text;
    const chText = b.error ? 'THREW ' + b.error : b.text;
    const lpWrong = a.error ? 'threw: ' + a.error : cs.check(a.text, ctx);
    const chWrong = b.error ? 'threw: ' + b.error : cs.check(b.text, ctx);
    const loud = !!a.error || !a.ok || /(^|\n)(error|failed)\b|^error:/im.test(a.text);
    const verdict = !lpWrong ? 'works' : loud ? 'LOUD' : 'SILENT';
    const lpN = strip(lpText, ctx);
    const chN = strip(chText, ctx);
    const row = {
      id: cs.id,
      verb: cs.verb,
      program: cs.program({ ...ctx, F: '{F}', X: '{X}' } as Ctx),
      lightpanda: { verdict, problem: lpWrong, ok: a.ok, ms: a.ms, tokens: estimateTokens(lpText) },
      chrome: { verdict: chWrong ? 'FAILS' : 'works', problem: chWrong, ok: b.ok, ms: b.ms, tokens: estimateTokens(chText) },
      similarity: Math.round(similarity(lpN, chN) * 100) / 100,
      lpText: lpN.slice(0, 4000),
      chromeText: chN.slice(0, 4000),
    };
    rows.push(row);
    console.error(`${cs.id.padEnd(16)} lp=${verdict.padEnd(6)} chrome=${row.chrome.verdict.padEnd(5)} sim=${row.similarity} ${lpWrong ? '| ' + lpWrong.slice(0, 90) : ''}${chWrong ? ' | chrome: ' + chWrong.slice(0, 60) : ''}`);
  }
  // one runtime, two sessions alive at once: the chrome engine gives each its own browser context
  {
    const rt = await createAgentsurf({ store: 'memory:', ghost: false, env: { ...base, AGENTSURF_CDP: lp.ws } });
    let note = '';
    try {
      const r1 = await rt.run('s1', `engine('chrome'); open('${ctx.F}/shop')`);
      const r2 = await rt.run('s2', `engine('chrome'); open('${ctx.F}/docs')`);
      note = `session 1 ok=${r1.ok}; session 2 ok=${r2.ok}: ${r2.text.split('\n').slice(0, 3).join(' / ').slice(0, 300)}`;
    } catch (e: any) {
      note = 'threw: ' + e.message;
    } finally {
      await rt.close?.().catch(() => {});
    }
    rows.push({ id: 'two-sessions', verb: 'two sessions at once', note });
    console.error('two-sessions    ' + note);
  }
} finally {
  await lp.stop();
  await farm.close();
  fx.close();
  rmSync(home, { recursive: true, force: true });
}

mkdirSync(join(HERE, 'results'), { recursive: true });
// VERBS_TAG=x writes results/verbs-x.json instead (e.g. a run with other lightpanda flags, LP_FLAGS='...')
const file = join(HERE, 'results', process.env.VERBS_TAG ? `verbs-${process.env.VERBS_TAG}.json` : 'verbs.json');
if (only) {
  // --only reruns some cases: their rows replace the same ids in the last full run
  try {
    const prev = JSON.parse((await import('node:fs')).readFileSync(file, 'utf8')).rows as any[];
    const fresh = new Map(rows.map((r) => [r.id, r]));
    const merged = prev.map((r) => fresh.get(r.id) ?? r);
    for (const r of rows) if (!prev.some((p) => p.id === r.id)) merged.push(r);
    rows.splice(0, rows.length, ...merged);
  } catch {}
}
writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), rows }, null, 1));
const md = ['| case | verb | lightpanda | problem | chrome | sim | tokens lp/chrome | ms lp/chrome |', '|---|---|---|---|---|---|---|---|'];
for (const r of rows) {
  if (!r.lightpanda) {
    md.push(`| ${r.id} | ${r.verb} | | ${String(r.note).replace(/\|/g, '/').slice(0, 200)} | | | | |`);
    continue;
  }
  md.push(`| ${r.id} | ${r.verb} | ${r.lightpanda.verdict} | ${(r.lightpanda.problem || '').replace(/\|/g, '/').slice(0, 120)} | ${r.chrome.verdict} | ${r.similarity} | ${r.lightpanda.tokens}/${r.chrome.tokens} | ${r.lightpanda.ms}/${r.chrome.ms} |`);
}
writeFileSync(file.replace(/\.json$/, '.md'), md.join('\n') + '\n');
console.log(md.join('\n'));
