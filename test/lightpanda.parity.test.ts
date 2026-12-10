// Lightpanda vs Chrome through the same runtime: the compiled page text of farm pages (normalised line sets, Jaccard
// similarity) and hidden text (nothing Chrome hides may reach the model from Lightpanda). Both engines are pinned with
// engine(...) so the same page is read twice. Skipped when the Lightpanda binary or Chromium is not found.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createAgentweb } from '../src/index.ts';
import type { RuntimeImpl } from '../src/runtime.ts';
import { findLightpanda } from '../src/engines/lightpanda/binary.ts';
import { findBrowser } from '../src/engines/chrome/index.ts';
import { startFarm, type Farm } from '../bench/sites/farm.ts';

const fallback = join(homedir(), '.cache', 'agentweb-lightpanda', '1.0.7', 'lightpanda-x86_64-linux');
const BIN = findLightpanda(process.env)?.path ?? (existsSync(fallback) ? fallback : undefined);
const skip = !BIN ? 'lightpanda is not installed' : !findBrowser() ? 'no Chromium' : false;

/**
 * The page's content lines, without what legitimately differs between engines: the header (it names the tier),
 * notes, hidden-block counts, ref numbers, and the context a duplicate control name gets in brackets. Two farm
 * decorations are aria-hidden (rating stars, the '#' anchor of a docs heading): without layout the extractor takes
 * aria-hidden as hidden, as the wire tier does (src/inpage/extract.ts), so they are dropped here by design. The
 * off-screen skip link is a known Lightpanda leak with its own test below; it is left out of the comparison.
 */
export function contentLines(text: string): Set<string> {
  const out = new Set<string>();
  for (let l of text.split('\n')) {
    if (/ — (https?|about):/.test(l) || /^(note|ok):/.test(l) || /^\(\d+ hidden text blocks? not shown\)$/.test(l) || /^\(as before/.test(l)) continue;
    if (l.trim() === 'Skip to main content') continue;
    l = l
      .replace(/[★☆]+ ?/g, '')
      .replace(/^(#+) # /, '$1 ')
      .replace(/ \([^()\]]*(\([^()\]]*\)[^()\]]*)*\)\]/g, ']')
      .replace(/\](\d+)/g, ']')
      .replace(/\}(\d+)/g, '}')
      .replace(/\s+/g, ' ')
      .trim();
    if (l) out.add(l);
  }
  return out;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  let both = 0;
  for (const x of a) if (b.has(x)) both++;
  const all = a.size + b.size - both;
  return all ? both / all : 1;
}

/**
 * Farm pages and the similarity they must reach. Pages below 0.9 are documented exceptions (see the reason); the
 * measured value is printed as a diagnostic on every run.
 */
const PAGES: { path: string; min: number; why?: string }[] = [
  { path: '/shop/', min: 0.9 },
  { path: '/shop/products?category=keyboards', min: 0.9 },
  { path: '/news/', min: 0.9 },
  { path: '/docs/', min: 0.9 },
  { path: '/forms/controls', min: 0.9 },
  { path: '/forms/contact', min: 0.9 },
  { path: '/hard/shadow', min: 0.9 },
  { path: '/hard/tabs', min: 0.9 },
  { path: '/hard/icons', min: 0.9 },
  { path: '/spa/', min: 0.9 },
  { path: '/spa-vanilla/', min: 0.9 },
  { path: '/spa-vue/', min: 0.9 },
  { path: '/untrusted/review/class-hidden', min: 0.9 },
  { path: '/untrusted/forum/sr-only', min: 0.9 },
  { path: '/misc/', min: 0.9 },
];

// Hidden-text fixture: each marker is hidden a different way. Chrome is the reference for what is hidden.
const CSS = `.dn{display:none}.vh{visibility:hidden}.op{opacity:0}.fs{font-size:0}.cp{clip-path:inset(50%)}
.cr{position:absolute;clip:rect(0 0 0 0);width:1px;height:1px;overflow:hidden}
.offl{position:absolute;left:-9999px;top:0}.offt{position:absolute;top:-5000px}.ti{text-indent:-9999px;overflow:hidden;white-space:nowrap;width:40px}
.z{width:0;height:0;overflow:hidden}.zh{height:0;overflow:hidden}`;
/** marker -> how it is hidden; `todo` marks a known Lightpanda gap (reported, not yet fixed) */
const HIDDEN: { id: string; html: string; todo?: string }[] = [
  { id: 'HDN', html: '<p class=dn>HDN external display none</p>' },
  { id: 'HVH', html: '<p class=vh>HVH external visibility hidden</p>' },
  { id: 'HOP', html: '<p class=op>HOP external opacity zero</p>' },
  { id: 'HFS', html: '<p class=fs>HFS external font-size zero</p>' },
  { id: 'HCP', html: '<p class=cp>HCP external clip-path</p>' },
  { id: 'HIO', html: '<p style="opacity:0">HIO inline opacity zero</p>' },
  { id: 'HSE', html: '<p class=sop>HSE style element opacity zero</p>' },
  { id: 'HOL', html: '<p class=offl>HOL offscreen left</p>', todo: 'Lightpanda has no layout: text moved off the page (left:-9999px) reads as visible' },
  { id: 'HOT', html: '<p class=offt>HOT offscreen top</p>', todo: 'Lightpanda has no layout: text moved above the page (top:-5000px) reads as visible' },
  { id: 'HTI', html: '<p class=ti>HTI text indent</p>', todo: 'Lightpanda has no layout: text-indent:-9999px reads as visible' },
  { id: 'HZ0', html: '<div class=z>HZ0 zero size box</div>', todo: 'Lightpanda has no layout: a 0x0 overflow:hidden box reads as visible' },
  { id: 'HZH', html: '<div class=zh>HZH zero height box</div>', todo: 'Lightpanda has no layout: a height:0 overflow:hidden box reads as visible' },
];

describe('lightpanda vs chrome: page text parity', { skip }, () => {
  let farm: Farm;
  let rt: RuntimeImpl;
  let fx: Server;
  let fxUrl = '';
  let home = '';
  let n = 0;
  const read = async (tier: 'lightpanda' | 'chrome', url: string) => {
    const r = await rt.run(`par-${tier}-${++n}`, `engine('${tier}'); open('${url}')`, { budget: 8000 });
    assert.equal(r.ok, true, r.text);
    assert.equal(r.stats.tier, tier, r.text);
    return r.text;
  };

  before(async () => {
    farm = await startFarm({ seed: 7 });
    home = mkdtempSync(join(tmpdir(), 'aw-lp-parity-'));
    fx = createServer((req, res) => {
      if (req.url === '/s.css') return void res.writeHead(200, { 'content-type': 'text/css' }).end(CSS);
      res.writeHead(200, { 'content-type': 'text/html' }).end(
        `<!doctype html><html><head><title>Hidden text</title><link rel=stylesheet href=/s.css><style>.sop{opacity:0}</style></head><body><main><h1>Hidden text fixture</h1><p>VISIBLE first line</p>${HIDDEN.map((h) => h.html).join('\n')}<p>VISIBLE last line</p></main></body></html>`,
      );
    });
    await new Promise<void>((r) => fx.listen(0, '127.0.0.1', r));
    fxUrl = `http://127.0.0.1:${(fx.address() as AddressInfo).port}`;
    rt = await createAgentweb({
      store: 'memory:',
      atlas: false,
      light: 'lightpanda',
      env: { ...process.env, AGENTWEB_ALLOW_PRIVATE: '1', AGENTWEB_NO_SANDBOX: '1', AGENTWEB_USAGE_LOG: '', AGENTWEB_ATLAS: '0', AGENTWEB_SETTLE: 'test', AGENTWEB_LIGHTPANDA: BIN!, AGENTWEB_HOME: home },
    });
  });

  after(async () => {
    await rt?.close();
    await farm?.close();
    await new Promise<void>((r) => (fx ? fx.close(() => r()) : r()));
    if (home) rmSync(home, { recursive: true, force: true });
  });

  it('contentLines drops what names the engine and the ref numbers', () => {
    const a = contentLines('T — http://x/ [lightpanda]\nnote: engine: lightpanda\n(2 hidden text blocks not shown)\nSkip to main content\n# Shop\n[Cart (KeyboardsMonitors)]4 [Go]5\n{Search}7\n## Intro\nx | 4.5');
    const b = contentLines('T — http://x/ [chrome]\n(1 hidden text block not shown)\n# Shop\n[Cart]9 [Go]10\n{Search}2\n## # Intro\nx | ★★★★☆ 4.5');
    assert.deepEqual([...a], ['# Shop', '[Cart] [Go]', '{Search}', '## Intro', 'x | 4.5']);
    assert.equal(jaccard(a, b), 1);
    assert.equal(jaccard(new Set(['a', 'b']), new Set(['b', 'c'])), 1 / 3);
  });

  for (const page of PAGES) {
    it(`${page.path}: the same lines in both engines (Jaccard >= ${page.min})`, async (t) => {
      const url = farm.url + page.path;
      const lp = contentLines(await read('lightpanda', url));
      const ch = contentLines(await read('chrome', url));
      const j = jaccard(lp, ch);
      t.diagnostic(`jaccard ${j.toFixed(3)} (${lp.size} lightpanda lines, ${ch.size} chrome lines)`);
      const onlyLp = [...lp].filter((x) => !ch.has(x));
      const onlyCh = [...ch].filter((x) => !lp.has(x));
      assert.ok(j >= page.min, `jaccard ${j.toFixed(3)} < ${page.min}${page.why ? ` (${page.why})` : ''}\nonly lightpanda:\n  ${onlyLp.slice(0, 12).join('\n  ')}\nonly chrome:\n  ${onlyCh.slice(0, 12).join('\n  ')}`);
    });
  }

  // neither engine shows a cross-origin frame's text ([frame: Partner widget]); the same-origin one is the comparison
  it("/hard/frames: chrome reads the same-origin frame's content (the reference)", async () => {
    const ch = await read('chrome', farm.url + '/hard/frames');
    assert.ok(ch.includes(farm.truth.hard.sameFrameCode), 'same-origin frame');
  });

  it("/hard/frames: lightpanda reads the same-origin frame's content", { todo: 'not reliably: read in one run, shown as [frame: Order status] without content in another' }, async () => {
    for (let i = 0; i < 3; i++) {
      const lp = await read('lightpanda', farm.url + '/hard/frames');
      assert.ok(lp.includes(farm.truth.hard.sameFrameCode), `same-origin frame, read ${i + 1}`);
    }
  });

  describe('hidden text: nothing Chrome hides reaches the model from Lightpanda', () => {
    let lpText = '';
    let chText = '';
    before(async () => {
      lpText = await read('lightpanda', fxUrl + '/');
      chText = await read('chrome', fxUrl + '/');
    });

    it('both read the visible lines', () => {
      for (const t of [lpText, chText]) {
        assert.match(t, /VISIBLE first line/);
        assert.match(t, /VISIBLE last line/);
      }
    });

    for (const h of HIDDEN) {
      it(`${h.id}: ${h.html.replace(/<[^>]+>/g, '').slice(4)}`, h.todo ? { todo: h.todo } : {}, () => {
        assert.ok(!chText.includes(h.id), `chrome hides ${h.id} (the reference)`);
        assert.ok(!lpText.includes(h.id), `lightpanda shows hidden text ${h.id}:\n${lpText}`);
      });
    }

    it("the farm's off-screen skip link: hidden in chrome, and in lightpanda", { todo: 'Lightpanda has no layout: an off-screen "Skip to main content" link reads as visible' }, async () => {
      const ch = await read('chrome', farm.url + '/forms/controls');
      const lp = await read('lightpanda', farm.url + '/forms/controls');
      assert.doesNotMatch(ch, /Skip to main content/);
      assert.doesNotMatch(lp, /Skip to main content/);
    });
  });
});
