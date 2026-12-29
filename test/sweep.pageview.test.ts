// Sweep of what the agent reads: the compiled page view and find(). Token waste and correctness.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHtml } from '../src/parse.ts';
import { compile } from '../src/compile.ts';
import { renderRead, renderView, sectionRange, type Refs, type ViewState } from '../src/render.ts';
import type { LNode } from '../src/tree.ts';
import type { Act, Page } from '../src/types.ts';

/** data-hint="…" stands for the data-aw-hint a live engine writes (static HTML parsing keeps no such attribute). */
const page = (html: string, tier: 'wire' | 'chrome' = 'wire'): Page => {
  const hints: string[] = [];
  const doc = parseHtml(html.replace(/ data-hint="([^"]*)"/g, (_, h: string) => ` data-qa="hint${hints.push(h) - 1}"`));
  (function walk(n: LNode) {
    const k = n.a?.['data-qa'];
    if (k?.startsWith('hint')) {
      n.a!['data-aw-hint'] = hints[Number(k.slice(4))];
      delete n.a!['data-qa'];
    }
    for (const c of n.c ?? []) walk(c);
  })(doc.root);
  return compile(doc, 'https://x.example/', { tier });
};
const acts = (p: Page) => p.blocks.flatMap((b) => b.i).filter((x): x is Act => typeof x !== 'string');
const numbering = (): Refs => {
  const m = new Map<string, number>();
  return { of: (a) => m.get(a.f) ?? (m.set(a.f, m.size + 1), m.size) };
};
const view = (p: Page, budget = 4000) => renderView(p, { seq: 1, seen: {} }, numbering(), { budget }).text;

// Live engines tag same-named controls with a few words of the row they sit in (data-aw-hint). When the
// line the control is printed on already holds those words, the hint only repeats it.
test('a same-name hint the line already says is not repeated inside the control', () => {
  // as the engine words them: the first five words of the row without the control's own name, cut at 32 characters
  const cut = (s: string) => s.split(' ').slice(0, 5).join(' ').slice(0, 32);
  const row = (n: number, title: string, by: string) =>
    `<tr><td>${n}.</td><td><a href="/vote?id=${n}" data-hint="${cut(`${n}. ${title}`)}">upvote</a></td><td><a href="https://s${n}.example/">${title}</a></td></tr>` +
    `<tr><td></td><td colspan="2">90 points by <a href="/user?id=${by}">${by}</a> 1 hour ago | <a href="/hide?id=${n}" data-hint="90 points by ${by} 1">hide</a> | <a href="/item?id=${n}" data-hint="90 points by ${by} 1">3 comments</a></td></tr>`;
  const p = page(`<main><table>${row(1, 'Benchmarking text editor against text editor', 'ann')}${row(2, 'Notes on building a scheduler', 'bob')}</table></main>`, 'chrome');
  const text = view(p);
  assert.doesNotMatch(text, /upvote \(/, text);
  assert.doesNotMatch(text, /hide \(/, text);
  assert.doesNotMatch(text, /comments \(/, text);
  // nothing lost: every row still names its story and its author on the line the controls sit on
  assert.match(text, /\[upvote\]\d+ \| \[Benchmarking text editor against text editor\]/);
  assert.match(text, /90 points by \[bob\]\d+ 1 hour ago \| \[hide\]\d+/);
});

test('a hint is matched against the line whatever the spacing: the engine reads text as the DOM joins it', () => {
  const p = page(
    '<main><nav><a href="/docs">Docs</a><a href="/api">API</a><a href="/cli">CLI</a><a href="/changelog" data-hint="DocsAPICLI Community">Changelog</a><a href="/forum">Community</a></nav>' +
      '<p>Read the <a href="/changelog" data-hint="Read the">Changelog</a> for this release.</p></main>',
    'chrome',
  );
  assert.deepEqual(acts(p).filter((a) => a.l === 'Changelog').map((a) => a.h), [undefined, undefined]);
});

test('a hint stays when the line does not say it, or when two same-named controls share the line', () => {
  const p = page(
    '<main><p>Follow us <a href="/s/t" data-hint="Twitter logo">Share</a></p><p>Or here <a href="/s/f" data-hint="Facebook logo">Share</a></p>' +
      '<p>Row one <button data-hint="Row one">Edit</button> Row two <button data-hint="Row two">Edit</button></p>' +
      '<ul><li>USB hub $12 <button data-hint="USB hub $12">Remove</button></li><li>Desk lamp $30 <button data-hint="Desk lamp $30">Remove</button></li></ul></main>',
    'chrome',
  );
  const hints = acts(p).map((a) => a.h);
  // the last two are all their line says: a short clean name, as the guide shows it ([Remove (USB hub $12)])
  assert.deepEqual(hints, ['Twitter logo', 'Facebook logo', 'Row one', 'Row two', 'USB hub $12', 'Desk lamp $30']);
});

// Docs sites put a permalink glyph on every heading (Sphinx ¶, GitHub and MkDocs #, 🔗, §). It is a same-page
// anchor, so it is printed as text: "## Install ¶", "## # About" on every heading, saying nothing.
test('heading permalink glyphs are not printed', () => {
  const p = page(
    '<main><h1 id="a">asyncio<a class="headerlink" href="#a" title="Link to this heading">¶</a></h1><p>Body text.</p>' +
      '<h2 id="b"><a class="anchor" href="#b">#</a> About the CLI</h2><h2 id="c">Install <a href="https://x.example/#c">🔗</a></h2>' +
      '<h3 id="d">Notes <a href="#d">§</a></h3><p>See <a href="#b">#</a> and <a href="#d">§ 3</a>.</p></main>',
  );
  const text = view(p);
  assert.match(text, /^# asyncio$/m, text);
  assert.match(text, /^## About the CLI$/m, text);
  assert.match(text, /^## Install$/m, text);
  assert.match(text, /^### Notes$/m, text);
  // a same-page link with words in it is still text
  assert.match(text, /§ 3/);
});

test("read(section=) finds a heading by its name when the heading starts with a permalink '#'", () => {
  const p = page('<main><h2 id="i"><a href="#i">#</a> Install</h2><p>pip install x</p><h2 id="w">Install on Windows</h2><p>winget install x</p></main>');
  const r = sectionRange(p, 'Install');
  assert.ok(r);
  assert.match(p.blocks.slice(r.from, r.to).map((b) => b.i.join('')).join('\n'), /pip install x/);
});

// Sites print the same sidebar twice (a mobile copy and a desktop copy). Both copies are the same lines with the
// same numbers, so the compact region line repeated every one of them.
test('a navigation region does not print the same line twice', () => {
  const side = '<div><h3>Previous topic</h3><p><a href="/net">Networking</a></p><h3>Next topic</h3><p><a href="/runners">Runners</a></p></div>';
  const p = page(`<nav>${side}</nav><main><h1>asyncio</h1><p>asyncio is a library.</p></main><nav>${side}</nav>`);
  const text = view(p);
  const nav = text.split('\n').find((l) => l.startsWith('nav: ')) ?? '';
  assert.equal(nav.match(/Previous topic/g)?.length, 1, nav);
  assert.equal(nav.match(/\[Runners\]/g)?.length, 1, nav);
  // and as its own view
  const only = renderView(p, { seq: 1, seen: {} }, numbering(), { budget: 4000, region: 'nav' }).text;
  assert.equal(only.match(/Previous topic/g)?.length, 1, only);
});

// read() promises "read() continues". A block larger than one read (a long code listing, a transcript with no
// paragraph breaks) was clipped and then skipped: the next read() started at the block after it.
const readAll = (p: Page, budget: number) => {
  const st: ViewState = { seq: 1, seen: {} };
  const refs = numbering();
  const parts: string[] = [];
  for (let k = 0; k < 60; k++) {
    const t = renderRead(p, st, refs, { budget }).text;
    parts.push(t);
    if (/\(end of page\)$/.test(t)) break;
    st.seq++;
  }
  return parts;
};

test('read() continues inside a block too large for one read, and reaches the end', () => {
  // 300 lines stay under the compiler's 8000-character cap on one code block
  const code = Array.from({ length: 300 }, (_, i) => `line ${i + 1} = compute(${i + 1})`).join('\n');
  const parts = readAll(page(`<main><h1>Listing</h1><pre>${code}</pre><p>After the listing.</p></main>`), 300);
  const all = parts.join('\n');
  for (let n = 1; n <= 300; n++) assert.ok(all.includes(`line ${n} = compute(${n})`), `line ${n} never shown`);
  assert.match(all, /After the listing\./);
  assert.match(parts.at(-1)!, /\(end of page\)$/);
  // each part of the listing is its own fenced block
  for (const t of parts.slice(0, -1)) assert.equal((t.match(/```/g) ?? []).length % 2, 0, t);
});

test('read() continues inside one long paragraph', () => {
  const words = Array.from({ length: 3000 }, (_, i) => `w${i}`).join(' ');
  const parts = readAll(page(`<main><p>${words}</p><p>Closing line.</p></main>`), 500);
  const seen = new Set(parts.join(' ').split(/\s+/));
  for (let n = 0; n < 3000; n++) assert.ok(seen.has(`w${n}`), `w${n} never shown`);
  assert.match(parts.join('\n'), /Closing line\./);
});

test('a capped table still counts controls and hidden text after plain rows', () => {
  const html = '<table><tr><th>Item</th><th>Price</th></tr>' +
    '<tr><td>Apple</td><td>12</td></tr>'.repeat(10) +
    '<tr><td><a href="/buy">Buy</a></td><td><span hidden>not displayed</span></td></tr></table>';
  const capped = compile(parseHtml(html), 'https://x.example/', { tier: 'wire', maxBlocks: 1 });
  const full = page(html);
  assert.deepEqual(capped.blocks, full.blocks.slice(0, 1));
  assert.equal(capped.stats.acts, full.stats.acts);
  assert.equal(capped.stats.hidden, full.stats.hidden);
  assert.ok(full.stats.acts && full.stats.hidden);
});
