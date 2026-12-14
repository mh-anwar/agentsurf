// Review tests for the Lightpanda push (base 9df41df), by the reviewer of src/inpage, the cleanup commits and the
// WebVoyager Lightpanda report.
//
//  1. ExtractOptions.styleRules (src/inpage/extract.ts), the declared-style reader only Lightpanda turns on: the
//     cascade, what must stay visible, what must be hidden, hostile pages, and that none of it runs without the
//     option. Run in jsdom under a computed style that answers the way Lightpanda 1.0.7 does.
//  2. The same on the real engines with Chrome as the reference (skipped when either is missing): what layout decides
//     in Chrome, the cost on a page with 21,000 rules, and what is still wrong as todo tests ("bug: ...").
//  3. The cleanup commits: every name imported from a relative module is exported by it (src, test, bench, scripts),
//     the public names of src/index.ts at the base are still there, nothing imports the dropped happy-dom, and what
//     the bundler leaves external is only loaded on demand.
//  4. bench/reports/webvoyager-lightpanda-2026-12-10: the README's numbers recomputed from results.jsonl.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';
import { JSDOM } from 'jsdom';
import { extractPage } from '../src/inpage/extract.ts';
import { squash, type LNode } from '../src/tree.ts';
import { createChromeEngine, findBrowser } from '../src/engines/chrome/index.ts';
import { createLightpandaEngine } from '../src/engines/lightpanda/engine.ts';
import { findLightpanda } from '../src/engines/lightpanda/binary.ts';
import type { Engine } from '../src/types.ts';
import { byId, makeCtx } from './chrome.helpers.ts';

const ROOT = resolve(import.meta.dirname, '..');

type Verdict = 'visible' | 'hidden' | 'sr' | 'absent';
const verdict = (root: LNode, id: string): Verdict => {
  const n = byId(root, id) as (LNode & { h?: unknown; sr?: unknown }) | undefined;
  return !n ? 'absent' : n.h ? 'hidden' : n.sr ? 'sr' : 'visible';
};
const label = (html: string): string => squash(html.replace(/<[^>]+>/g, ' ')).slice(0, 60);

// ───────────────────────────── 1. styleRules in jsdom ─────────────────────────────

/**
 * getComputedStyle the way Lightpanda 1.0.7 answers it (measured on the binary): display and visibility follow the
 * stylesheets; a table's parts, list items, controls, custom elements and some inline elements (output) are 'block'
 * unless a rule says otherwise; opacity is 1 and font-size, clip and clip-path are the defaults whatever a sheet says.
 */
function lightpandaLike(win: any): void {
  const real = win.getComputedStyle.bind(win);
  const BLOCK: Record<string, 1> = { table: 1, tr: 1, td: 1, th: 1, li: 1, button: 1, input: 1, select: 1, img: 1, iframe: 1, output: 1 };
  win.getComputedStyle = (el: any) => {
    const cs = real(el);
    const tag = String(el.localName);
    let display = String(cs.display);
    if ((BLOCK[tag] || tag.includes('-')) && !el.style.display && (display === 'inline' || /^(table|list-item|inline-block)/.test(display))) display = 'block';
    return { display, visibility: cs.visibility, opacity: '1', fontSize: '16px', clip: 'auto', clipPath: 'none', whiteSpace: 'normal', cursor: 'auto', position: cs.position };
  };
}

/** [id, what the element must read as, css, html] */
type Case = [string, Verdict, string, string];

function pageOf(cases: Case[], head = ''): any {
  const styles = cases.map(([, , css]) => (css ? `<style>${css}</style>` : '')).join('');
  const dom = new JSDOM(`<!doctype html><html><head>${head}${styles}</head><body>${cases.map((c) => c[3]).join('\n')}</body></html>`, { pretendToBeVisual: true });
  const win: any = dom.window;
  lightpandaLike(win);
  return win;
}
const read = (win: any, styleRules = true): LNode => extractPage(win, { layout: false, styleRules }).root;

const many = (n: number, html: string): string => html.repeat(n);

// What a hiding rule does once the cascade is through with it. Every verdict here was also read off Chrome on the same
// markup (the reference), except where the comment says the engines differ.
const CASCADE: Case[] = [
  ['v1', 'visible', '', '<p id=v1>no rule at all</p>'],
  ['h1', 'hidden', '.h1{opacity:0}', '<p id=h1 class=h1>opacity zero from a rule</p>'],
  ['h2', 'hidden', '.h2{font-size:0}', '<p id=h2 class=h2>font-size zero from a rule</p>'],
  ['h3', 'hidden', '', '<p id=h3 style="opacity:0">inline opacity zero</p>'],
  ['h4', 'hidden', '', '<p id=h4 style=";; OPACITY : 0 ;;">inline opacity, untidy</p>'],
  ['c1', 'visible', '.fade{opacity:0} .fade.in{opacity:1}', '<p id=c1 class="fade in">a second class sets it back</p>'],
  ['c2', 'visible', '.lz{opacity:0}', '<p id=c2 class=lz style="opacity:1">inline over a rule</p>'],
  ['c3', 'visible', '#c3{opacity:1} .c3{opacity:0}', '<p id=c3 class=c3>an id over a later class</p>'],
  ['c4', 'visible', '.c4{opacity:0} .c4{opacity:1}', '<p id=c4 class=c4>the later of two equal rules</p>'],
  ['c5', 'visible', '.c5{opacity:1 !important} #c5{opacity:0}', '<p id=c5 class=c5>important over an id</p>'],
  ['c6', 'hidden', '.c6{opacity:0 !important}', '<p id=c6 class=c6 style="opacity:1">a rule\'s important over plain inline</p>'],
  ['c7', 'visible', '@media print{.c7{opacity:0}}', '<p id=c7 class=c7>print only</p>'],
  ['c8', 'visible', '.c8::before{content:"x";opacity:0}', '<p id=c8 class=c8>a pseudo-element is not the element</p>'],
  ['c9', 'visible', '.c9:hover{opacity:0}', '<p id=c9 class=c9>hover does not hold</p>'],
  ['c11', 'visible', '.c11{font-size:0} .c11.big{font-size:20px}', '<p id=c11 class="c11 big">font-size set back</p>'],
  ['c13', 'visible', '.c13{clip-path:inset(50%)} .c13.on{clip-path:none}', '<p id=c13 class="c13 on">clip-path set back</p>'],
  ['c14', 'visible', '.c14:not(.show){opacity:0}', '<p id=c14 class="c14 show">not() does not select it</p>'],
  ['c20', 'visible', '.c20{opacity:0} .c20{opacity:1 !important}', '<p id=c20 class=c20 style="opacity:0">important over inline zero</p>'],
  ['l1', 'hidden', '@media all{.l1{opacity:0}}', '<p id=l1 class=l1>inside a media block</p>'],
  ['l8', 'hidden', '.l8{opacity:-1}', '<p id=l8 class=l8>negative opacity</p>'],
  ['l9', 'hidden', '.l9{opacity:calc(0)}', '<p id=l9 class=l9>calc(0)</p>'],
  ['l10', 'hidden', '.l10{opacity:0%}', '<p id=l10 class=l10>zero percent</p>'],
  ['l12', 'hidden', '.l12{font:0/0 a}', '<p id=l12 class=l12>font shorthand of size 0</p>'],
  ['l14', 'hidden', '.l14{font-size:calc(0px)}', '<p id=l14 class=l14>font-size calc(0px)</p>'],
  ['l22', 'hidden', '.l22:is(.l22){opacity:0}', '<p id=l22 class=l22>is()</p>'],
  ['l23', 'hidden', ':where(.l23){opacity:0}', '<p id=l23 class=l23>where()</p>'],
  ['l27', 'hidden', '[class~="L27" i]{opacity:0}', '<p id=l27 class=l27>attribute selector, any case</p>'],
  ['l28', 'hidden', ':root .l28{opacity:0}', '<p id=l28 class=l28>under :root</p>'],
  ['l29', 'hidden', 'html > body .l29{opacity:0}', '<p id=l29 class=l29>under html and body</p>'],
  ['l35', 'sr', '.l35{clip:rect(0,0,0,0);position:absolute}', '<p id=l35 class=l35>zero clip</p>'],
  ['l41', 'hidden', '.l41{opacity:0 !important}', '<p id=l41 class=l41>important zero</p>'],
  ['l47', 'hidden', '.l47{OPACITY : 0 ;}', '<p id=l47 class=l47>upper case, spaced</p>'],
  ['l54', 'hidden', '.l54\\:x{opacity:0}', '<p id=l54 class="l54:x">escaped colon in the class</p>'],
  ['q1', 'hidden', '.Q1{opacity:0}', '<p id=q1 class=Q1>class in upper case</p>'],
  ['q2', 'visible', '.q2x{opacity:0}', '<p id=q2 class=Q2X>case differs: not selected</p>'],
  ['u1', 'hidden', '[data-aos]{opacity:0}[data-aos].aos-animate{opacity:1}', '<p id=u1 data-aos=fade>selected by an attribute only</p>'],
  ['u2', 'visible', '', '<p id=u2 data-aos=fade class=aos-animate>attribute, then set back</p>'],
  ['i1', 'visible', '#i1x{opacity:0}', '<p id=i1><span id=i1x>hidden by id</span> sibling text</p>'],
  ['t1', 'hidden', 'section > p{opacity:0}', '<section><p id=t1>selected by tag</p></section>'],
  ['t2', 'visible', '', '<article><p id=t2>same tag, other parent</p></article>'],
  ['tw1', 'visible', '.h-0{height:0}.oh{overflow:hidden}.\\32 xl\\:h-auto{height:auto}', '<div id=tw1 class="h-0 oh 2xl:h-auto">a class that starts with a digit sets it back</div>'],
  ['tw2', 'hidden', '.h-0b{height:0}.ohb{overflow:hidden}', '<div id=tw2 class="h-0b ohb">two utility classes make it</div>'],
  ['tw3', 'hidden', '.ohc{overflow:hidden}.\\32 xl\\:h-0{height:0}', '<div id=tw3 class="ohc 2xl:h-0">a class that starts with a digit hides</div>'],
  ['tw4', 'hidden', '.\\32 xl\\:h-auto2{height:auto}.h-0d{height:0}.ohd{overflow:hidden}', '<div id=tw4 class="h-0d ohd 2xl:h-auto2">the later of two classes wins</div>'],
  ['dd1', 'visible', many(300, '.dd1{opacity:0}') + '.dd1{opacity:1}', '<p id=dd1 class=dd1>the last of 301 alike shows</p>'],
  ['dd2', 'hidden', many(300, '.dd2{opacity:1}') + '.dd2{opacity:0}', '<p id=dd2 class=dd2>the last of 301 alike hides</p>'],
  ['dd3', 'hidden', '.dd3{opacity:0 !important}' + many(50, '.dd3{opacity:1}'), '<p id=dd3 class=dd3>important first, 50 plain after</p>'],
  ['n24', 'visible', `.n24{background:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' style='fill:red; opacity:0; '></svg>")}`, '<p id=n24 class=n24>opacity inside a data URL</p>'],
  ['n26', 'visible', '', '<p id=n26 style="/* x; opacity:0; */ color:red">opacity inside a comment</p>'],
  ['n30', 'visible', '@keyframes n30k{to{opacity:1}}.n30{opacity:0;animation:n30k 1ms forwards}', '<p id=n30 class=n30>faded in by an animation</p>'],
  ['a1', 'absent', '.a1{opacity:0}', '<div class=a1><p id=a1>inside a hidden ancestor</p></div>'],
  // font-size is inherited: a child may set it back, em is of the parent's, and a picture shows whatever it is
  ['fi1', 'visible', '.fi1{font-size:0}.fi1>b{font-size:14px}', '<p class=fi1>gone <b id=fi1>a child sets it back</b></p>'],
  ['fi2', 'absent', '.fi2{font-size:0}', '<div class=fi2><p id=fi2>inherits a font-size of zero</p></div>'],
  ['fi3', 'absent', '.fi3{font-size:0}.fi3 i{font-size:1.5em}', '<div class=fi3><i id=fi3>1.5em of zero is zero</i></div>'],
  ['fi4', 'visible', '.fi4{font-size:0}', '<a class=fi4 href=/h>link text<img id=fi4 alt="a picture under font-size:0" src="x.gif"></a>'],
  // custom properties: inherited, set back further down, a fallback
  ['vr1', 'hidden', ':root{--vr-zero:0}.vr1{opacity:var(--vr-zero)}', '<p id=vr1 class=vr1>opacity from a custom property</p>'],
  ['vr2', 'visible', ':root{--vr-zero2:0}.vr2w{--vr-zero2:1}.vr2{opacity:var(--vr-zero2)}', '<div class=vr2w><p id=vr2 class=vr2>the custom property is set back above it</p></div>'],
  ['vr3', 'hidden', '.vr3{opacity:var(--vr-none, 0)}', '<p id=vr3 class=vr3>the fallback of a property nobody declares</p>'],
  ['vr4', 'hidden', '', '<p id=vr4 style="--vr-in:0;opacity:var(--vr-in)">declared inline</p>'],
];

// What layout decides in Chrome, told here from the declared sizes and offsets.
const LAYOUT: Case[] = [
  ['l49', 'sr', '.l49{position:absolute;left:-9999px}', '<p id=l49 class=l49>parked far left</p>'],
  ['l50', 'hidden', '.l50{height:0;overflow:hidden}', '<div id=l50 class=l50><p>zero height, clipped</p></div>'],
  ['l51', 'sr', '.l51{text-indent:-9999px}', '<p id=l51 class=l51>text-indent far left</p>'],
  ['l60', 'hidden', '.l60{max-height:0;overflow:hidden}', '<div id=l60 class=l60><p>max-height zero</p></div>'],
  ['n1', 'visible', '.n1{max-width:0;overflow:hidden}', '<table><tr><td id=n1 class=n1>truncating table cell</td></tr></table>'],
  ['n2', 'visible', '.n2{height:0;overflow:hidden}', '<x-panel id=n2 class=n2>custom element, inline by default</x-panel>'],
  ['n2b', 'hidden', '.n2b{display:block;height:0;overflow:hidden}', '<x-panel id=n2b class=n2b>custom element made a block</x-panel>'],
  ['n3', 'visible', '.n3{width:0;height:0;overflow:hidden}', '<span id=n3 class=n3>inline text takes no size</span>'],
  ['n4', 'visible', '.n4{position:relative;height:0;padding-bottom:56.25%;overflow:hidden}', '<div id=n4 class=n4><p>aspect-ratio box</p></div>'],
  ['n5', 'visible', '.n5{max-height:0;overflow:hidden}.n5.open{max-height:500px}', '<div id=n5 class="n5 open"><p>open panel</p></div>'],
  ['n6', 'visible', '.n6{max-height:0;overflow:hidden}', '<div id=n6 class=n6 style="max-height: 300px"><p>opened by an inline style</p></div>'],
  ['n7', 'visible', '.w-0{width:0}.flex-1{flex:1 1 0%}.truncate{overflow:hidden}', '<p id=n7 class="w-0 flex-1 truncate">flex item that grows</p>'],
  ['n8', 'visible', '.n8{width:0;min-width:100%;overflow:hidden}', '<div id=n8 class=n8>min-width holds it open</div>'],
  ['n11', 'visible', '', '<input id=n11 type=text value=v style="position:absolute;width:1px;height:1px;overflow:hidden">'],
  ['n12', 'visible', '.n12{position:relative;left:-2000px;width:6000px}', '<div id=n12 class=n12>strip wider than its offset</div>'],
  ['n13', 'visible', '.n13{position:relative;left:-1000px;width:500%}', '<div id=n13 class=n13>strip of 500%</div>'],
  ['n14', 'sr', '.n14{position:fixed;left:-100vw;width:300px;top:0}', '<div id=n14 class=n14>off-canvas drawer</div>'],
  ['n16', 'visible', '.n16{left:-9999px}', '<p id=n16 class=n16>left without position</p>'],
  ['n17', 'sr', '.n17{position:relative;left:-9999px}', '<p id=n17 class=n17>relative, far left</p>'],
  ['n32', 'hidden', '.n32{height:0;min-height:1px;overflow:hidden}', '<div id=n32 class=n32>min-height of one pixel</div>'],
  ['n33', 'visible', '.n33{width:1px;overflow:hidden}', '<table><tr><td id=n33 class=n33>shrink-to-fit column</td></tr></table>'],
  ['n35', 'hidden', '.n35{height:0;overflow:hidden}', '<ul><li id=n35 class=n35>list item of no height</li></ul>'],
  ['n36', 'visible', '.n36{width:0;overflow:hidden}', '<ul id=n36 class=n36><li>a list keeps its indent</li></ul>'],
  ['n36b', 'hidden', '.n36b{width:0;overflow:hidden;padding:0}', '<ul id=n36b class=n36b><li>a list without its indent</li></ul>'],
  ['n40', 'sr', '', '<span id=n40 style="position:absolute;width:1px;height:1px;overflow:hidden">one pixel, out of the flow</span>'],
  ['n41', 'hidden', ':root{--spacing:.25rem}.n41{height:calc(var(--spacing) * 0);overflow:hidden}', '<div id=n41 class=n41>Tailwind 4 h-0</div>'],
  ['n41b', 'visible', '.n41b{height:calc(var(--nospacing) * 0);overflow:hidden}', '<div id=n41b class=n41b>a variable nobody declares</div>'],
  ['n42', 'sr', '.n42{position:absolute;left:calc(9999px * -1)}', '<p id=n42 class=n42>Tailwind 4 negative left</p>'],
  ['n48', 'visible', '.n48{position:absolute;top:-5000px;height:9000px}', '<div id=n48 class=n48>tall box that reaches back</div>'],
  ['n49', 'sr', '.n49{text-indent:-999em}', '<p id=n49 class=n49>text-indent in em</p>'],
  ['n50', 'visible', '.n50{text-indent:-100%}', '<p id=n50 class=n50>text-indent in percent</p>'],
  ['n51', 'hidden', '.n51{height:1px;width:1px;overflow:hidden}', '<div id=n51 class=n51>one pixel, in the flow</div>'],
  ['fb1', 'visible', '.fb1{flex:0 0 200px;width:0;overflow:hidden}', '<div id=fb1 class=fb1>flex basis sets the size</div>'],
  ['fb2', 'hidden', '.fb2{flex:0 0 auto;width:0;overflow:hidden}', '<div id=fb2 class=fb2>flex without growth or basis</div>'],
  ['fb3', 'visible', '.fb3{flex-basis:50%;height:0;overflow:hidden}', '<div id=fb3 class=fb3>flex-basis longhand</div>'],
  ['sl1', 'visible', '.sl1{position:relative;left:-1200px}', `<div id=sl1 class=sl1>${many(15, '<div><a href="/s">slide</a></div>')}</div>`],
  ['sl2', 'sr', '.sl2{position:absolute;left:-1000px}', '<a id=sl2 class=sl2 href="#m">skip link a thousand pixels left</a>'],
  ['ms1', 'sr', '.ms1{position:absolute;margin-left:-9999px}', '<p id=ms1 class=ms1>margin far left</p>'],
  ['ms2', 'visible', '.ms2{margin-left:-9999px}', '<p id=ms2 class=ms2>margin far left, in the flow</p>'],
  ['ms4', 'visible', '.ms4{position:absolute;left:50%;margin-left:-1000px}', '<p id=ms4 class=ms4>centred: half the width, then a margin back</p>'],
  ['ms3', 'sr', '.ms3{position:absolute;margin:-9999px 0 0}', '<p id=ms3 class=ms3>margin shorthand far up</p>'],
  ['tf1', 'sr', '.tf1{position:absolute;transform:translateX(-9999px)}', '<p id=tf1 class=tf1>transform far left</p>'],
  ['tf2', 'sr', '.tf2{position:fixed;transform:translate(0, -5000px)}', '<p id=tf2 class=tf2>transform far up</p>'],
  ['tf3', 'visible', '.tf3{position:absolute;transform:translateX(-50%)}', '<p id=tf3 class=tf3>transform by a percentage</p>'],
  ['in1', 'sr', '.in1{position:absolute;inset-inline-start:-9999px}', '<p id=in1 class=in1>inset-inline-start far left</p>'],
  ['in2', 'sr', '.in2{position:absolute;inset:auto auto auto -9999px}', '<p id=in2 class=in2>inset shorthand far left</p>'],
  ['fx1', 'hidden', '', '<div style="display:flex"><span id=fx1 style="width:0;overflow:hidden">a flex item is a block</span></div>'],
  ['tc1', 'absent', '.tcz{height:0;overflow:hidden}.tct{transform:translateZ(0)}', '<div class=tcz><div class=tct><p id=tc1 style="position:fixed;top:10px">fixed under a transformed ancestor</p></div></div>'],
  ['tc2', 'visible', '', '<div class=tcz><div><p id=tc2 style="position:fixed;top:10px">fixed, nothing transformed</p></div></div>'],
  ['sl3', 'sr', '.sl3{position:absolute;top:-6000px}', `<div id=sl3 class=sl3>${many(15, '<div><a href="/m">menu</a></div>')}</div>`],
  ['bt1', 'hidden', '.bt1{width:0;overflow:hidden}', '<button id=bt1 class=bt1 style="padding:0;border:0">button without padding</button>'],
  ['bt2', 'visible', '.bt2{width:0;overflow:hidden}', '<button id=bt2 class=bt2>button with its own padding</button>'],
  ['o1', 'visible', '.o1{width:0;height:0;overflow:hidden}', '<p><output id=o1 class=o1>inline element the engine calls a block</output></p>'],
  ['inp1', 'sr', '', '<input id=inp1 type=text value=v style="position:absolute;width:0;height:0;padding:0;border:0;overflow:hidden">'],
  ['f1', 'hidden', '', '<iframe id=f1 width=0 height=0></iframe>'],
  ['f2', 'hidden', '', '<iframe id=f2 style="width:1px;height:1px;border:0"></iframe>'],
  ['f3', 'visible', '', '<iframe id=f3 width=300 height=80></iframe>'],
];

describe('review: styleRules resolves the declared style (jsdom, Lightpanda-like computed style)', () => {
  let root: LNode;
  let plain: LNode;
  before(() => {
    const win = pageOf([...CASCADE, ...LAYOUT]);
    root = read(win);
    plain = read(win, false);
  });

  for (const [id, want, , html] of [...CASCADE, ...LAYOUT]) {
    it(`${id}: ${label(html) || 'control'} -> ${want}`, () => assert.equal(verdict(root, id), want));
  }

  it('without the option none of these rules is read: only inline display, visibility and hidden count', () => {
    for (const [id, want] of [...CASCADE, ...LAYOUT]) {
      if (want === 'visible') continue;
      assert.equal(verdict(plain, id), 'visible', `${id} is hidden without styleRules`);
    }
  });

  it('html{font-size:0}: the text under it is hidden, a child that sets it back is read', () => {
    const dom = new JSDOM('<!doctype html><html><head><style>html{font-size:0}.back{font-size:16px}</style></head><body><p id=r1>under html{font-size:0}</p><p id=r2 class=back>set back</p><p id=r3 style="font-size:2rem">2rem of a root of zero</p></body></html>', { pretendToBeVisual: true });
    lightpandaLike(dom.window);
    const root = read(dom.window);
    assert.equal(verdict(root, 'r1'), 'hidden');
    assert.equal(verdict(root, 'r2'), 'visible');
    assert.equal(verdict(root, 'r3'), 'hidden');
  });

  it(':host rules: a host hidden by its own sheet hides its shadow tree; the page\'s rule for the host wins over them', () => {
    const dom = new JSDOM('<!doctype html><html><head><style>#k2{opacity:1}</style></head><body><div id=k1></div><div id=k2></div><div id=k3 class=off></div><div id=k4 class=on></div><p id=k0>plain</p></body></html>', { pretendToBeVisual: true });
    const win: any = dom.window;
    lightpandaLike(win);
    const shadow = (id: string, css: string) => (win.document.getElementById(id).attachShadow({ mode: 'open' }).innerHTML = `<style>${css}</style><p id=${id}s>inside ${id}</p>`);
    shadow('k1', ':host{opacity:0}');
    shadow('k2', ':host{opacity:0}');
    shadow('k3', ':host(.off){opacity:0}');
    shadow('k4', ':host(.off){opacity:0}');
    const root = read(win);
    assert.equal(verdict(root, 'k0'), 'visible');
    assert.equal(verdict(root, 'k1'), 'hidden');
    assert.equal(verdict(root, 'k1s'), 'absent');
    assert.equal(verdict(root, 'k2s'), 'visible', 'the page sets the host back');
    assert.equal(verdict(root, 'k3s'), 'absent');
    assert.equal(verdict(root, 'k4s'), 'visible', ':host(.off) does not select it');
  });

  it('ghost (jsdom, no layout): a picture under font-size:0 is read, the text beside it is not', () => {
    const dom = new JSDOM('<!doctype html><html><head><style>.f{font-size:0}</style></head><body><a id=a class=f href=/h>link text<img id=i alt="a picture" src="x.gif"></a><div id=d class=f><span>gone</span></div></body></html>', { pretendToBeVisual: true });
    const root = read(dom.window, false);
    assert.equal(verdict(root, 'i'), 'visible');
    assert.equal(verdict(root, 'a'), 'visible');
    assert.ok(!JSON.stringify(byId(root, 'a')).includes('link text'));
    assert.equal(verdict(root, 'd'), 'hidden', 'text alone under font-size:0 is still hidden');
  });

  it('without the option the extractor does not touch the stylesheets (chrome and ghost run none of it)', () => {
    const win = pageOf(CASCADE);
    const doc = win.document;
    const sheets = doc.styleSheets;
    let reads = 0;
    Object.defineProperty(doc, 'styleSheets', {
      configurable: true,
      get() {
        reads++;
        return sheets;
      },
    });
    const roots = doc.defaultView.Node.prototype.getRootNode;
    let asked = 0;
    doc.defaultView.Node.prototype.getRootNode = function (this: any, ...a: any[]) {
      asked++;
      return roots.apply(this, a);
    };
    extractPage(win, { layout: false });
    extractPage(win, {});
    extractPage(win);
    assert.equal(reads, 0, 'document.styleSheets read without the option');
    assert.equal(asked, 0, 'getRootNode called without the option');
    extractPage(win, { layout: false, styleRules: true });
    assert.ok(reads > 0 && asked > 0, 'with the option the sheets are read');
  });

  it('the option key is dropped from the options chrome sends (only a lightpanda page sets it)', () => {
    const src = readFileSync(join(ROOT, 'src/engines/chrome/page.ts'), 'utf8');
    assert.match(src, /styleRules: this\.opts\.lightpanda \|\| undefined/);
    assert.equal(JSON.stringify({ layout: true, styleRules: false || undefined }), '{"layout":true}');
    for (const dir of ['src/engines/ghost', 'src/engines/playwright']) {
      if (!existsSync(join(ROOT, dir))) continue;
      for (const f of readdirSync(join(ROOT, dir))) {
        if (statSync(join(ROOT, dir, f)).isFile()) assert.ok(!readFileSync(join(ROOT, dir, f), 'utf8').includes('styleRules'), `${dir}/${f} mentions styleRules`);
      }
    }
  });

  it('follows the page between two reads: a class, an inline style and a rewritten sheet', () => {
    const win = pageOf([['r1', 'hidden', '.rf{opacity:0}.rf.in{opacity:1}', '<p id=r1 class=rf>fades in later</p>']]);
    const el = win.document.getElementById('r1');
    assert.equal(verdict(read(win), 'r1'), 'hidden');
    el.classList.add('in');
    assert.equal(verdict(read(win), 'r1'), 'visible');
    el.setAttribute('style', 'opacity:0');
    assert.equal(verdict(read(win), 'r1'), 'hidden');
    el.removeAttribute('style');
    win.document.querySelector('style').textContent = '.rf{opacity:0}';
    assert.equal(verdict(read(win), 'r1'), 'hidden');
    win.document.querySelector('style').textContent = '.rf{opacity:1}';
    assert.equal(verdict(read(win), 'r1'), 'visible');
  });

  it('media blocks follow matchMedia; a sheet with a media attribute that does not hold is skipped', () => {
    const cases: Case[] = [
      ['m1', 'hidden', '@media (min-width:600px){.m1{opacity:0}}', '<p id=m1 class=m1>wide screens only</p>'],
      ['m2', 'visible', '@media (max-width:600px){.m2{opacity:0}}', '<p id=m2 class=m2>narrow screens only</p>'],
      ['m4', 'visible', '.m4{opacity:0}@media (min-width:600px){.m4{opacity:1}}', '<p id=m4 class=m4>set back on wide screens</p>'],
      ['m5', 'hidden', '.m5{opacity:0}@media (max-width:600px){.m5{opacity:1}}', '<p id=m5 class=m5>set back on narrow screens only</p>'],
      ['m3', 'visible', '', '<p id=m3 class=m3>hidden in a print sheet</p>'],
    ];
    const win = pageOf(cases, '<style media="print">.m3{opacity:0}</style>');
    const asked: string[] = [];
    // a 1920px screen, as Lightpanda has
    win.matchMedia = (q: string) => {
      asked.push(q);
      const min = /min-width:\s*(\d+)px/.exec(q);
      const max = /max-width:\s*(\d+)px/.exec(q);
      return { matches: !/\bprint\b/.test(q) && (!min || 1920 >= Number(min[1])) && (!max || 1920 <= Number(max[1])) };
    };
    const r = read(win);
    for (const [id, want] of cases) assert.equal(verdict(r, id), want, id);
    assert.ok(asked.some((q) => /min-width/.test(q)), `matchMedia was asked: ${asked.join(' | ')}`);
  });

  it('a shadow tree is read with its own sheet, and the document sheet does not reach into it', () => {
    const win = pageOf([['d1', 'hidden', '.doc{opacity:0}', '<p id=d1 class=doc>hidden by the document sheet</p><div id=host></div><p id=d2 class=sh>light element with the shadow class</p>']]);
    const sr = win.document.getElementById('host').attachShadow({ mode: 'open' });
    sr.innerHTML = '<style>.sh{opacity:0}</style><p id=s1 class=sh>hidden by the shadow sheet</p><p id=s2 class=doc>shadow element with the document class</p>';
    const r = read(win);
    assert.equal(verdict(r, 'd1'), 'hidden');
    assert.equal(verdict(r, 'd2'), 'visible', 'a shadow sheet must not hide a light element');
    assert.equal(verdict(r, 's1'), 'hidden', 'the shadow sheet hides its own element');
    assert.equal(verdict(r, 's2'), 'visible', 'the document sheet must not hide a shadow element');
  });

  it('a sheet that throws on cssRules (cross-origin) is skipped; the others are still read', () => {
    const win = pageOf([
      ['x1', 'visible', '.x1{opacity:0}', '<p id=x1 class=x1>rule in the sheet that throws</p>'],
      ['x2', 'hidden', '.x2{opacity:0}', '<p id=x2 class=x2>rule in the next sheet</p>'],
    ]);
    Object.defineProperty(win.document.styleSheets[0], 'cssRules', {
      get() {
        throw new win.DOMException('Cannot access rules', 'SecurityError');
      },
    });
    const r = read(win);
    assert.equal(verdict(r, 'x1'), 'visible');
    assert.equal(verdict(r, 'x2'), 'hidden');
  });

  it('a page that breaks matches(), getRootNode() or a rule getter does not break the read', () => {
    const win = pageOf([
      ['k1', 'visible', '.k1{opacity:0}', '<p id=k1 class=k1>matches() throws here</p>'],
      ['k2', 'hidden', '.k2{opacity:0}', '<p id=k2 class=k2>an ordinary element after it</p>'],
      ['k3', 'hidden', '', '<p id=k3 style="opacity:0">getRootNode() throws here</p>'],
    ]);
    win.document.getElementById('k1').matches = () => {
      throw new Error('no');
    };
    win.document.getElementById('k3').getRootNode = () => {
      throw new Error('no');
    };
    const rule = win.document.styleSheets[0].cssRules[0];
    Object.defineProperty(rule, 'style', {
      get() {
        throw new Error('no');
      },
    });
    let r!: LNode;
    assert.doesNotThrow(() => (r = read(win)));
    assert.equal(verdict(r, 'k1'), 'visible', 'the rule whose style throws is not read');
    assert.equal(verdict(r, 'k2'), 'hidden');
    assert.equal(verdict(r, 'k3'), 'hidden', 'the inline style still counts when the root cannot be asked');
  });

  it('the stringified function is self-contained: the same tree when rebuilt from its own text', () => {
    const win = pageOf([...CASCADE, ...LAYOUT]);
    const rebuilt = new Function(`return (${extractPage.toString()})`)() as typeof extractPage;
    const a = extractPage(win, { layout: false, styleRules: true }).root;
    const b = rebuilt(win, { layout: false, styleRules: true }).root;
    assert.deepEqual(b, a);
  });

  it('the bundle (esbuild, minifySyntax as scripts/build.mjs) gives the same tree with and without the option', async () => {
    const { build } = await import('esbuild');
    const out = await build({ entryPoints: [join(ROOT, 'src/inpage/extract.ts')], bundle: true, write: false, platform: 'node', format: 'esm', target: 'node22', minifySyntax: true, minifyWhitespace: true, legalComments: 'none', logLevel: 'silent' });
    const dir = mkdtempSync(join(tmpdir(), 'aw-review-'));
    try {
      const file = join(dir, 'extract.mjs');
      writeFileSync(file, out.outputFiles[0].text);
      const built = ((await import(pathToFileURL(file).href)) as { extractPage: typeof extractPage }).extractPage;
      const src = built.toString();
      assert.ok(!/\bimport\b|\brequire\(/.test(src), 'the built function reaches outside itself');
      const inPage = new Function(`return (${src})`)() as typeof extractPage;
      const win = pageOf([...CASCADE, ...LAYOUT]);
      for (const styleRules of [true, false]) {
        assert.deepEqual(inPage(win, { layout: false, styleRules }).root, extractPage(win, { layout: false, styleRules }).root, `styleRules ${styleRules}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ───────────────────────────── 2. the real engines ─────────────────────────────

const fallback = join(homedir(), '.cache', 'agentsurf-lightpanda', '1.0.7', 'lightpanda-x86_64-linux');
const LP = findLightpanda(process.env)?.path ?? (existsSync(fallback) ? fallback : undefined);
const skip = !LP ? 'lightpanda is not installed' : !findBrowser() ? 'no Chromium' : false;

/** id -> [css, html, what Chrome reads it as]: both engines must agree */
const AGREE: Record<string, [string, string, Verdict]> = {
  e1: ['.e1t{width:100%;table-layout:fixed}.e1{max-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}', '<table class=e1t><tr><td id=e1 class=e1>truncating table cell</td><td>other</td></tr></table>', 'visible'],
  e2: ['.e2{height:0;overflow:hidden}', '<x-panel id=e2 class=e2>custom element text</x-panel>', 'visible'],
  e4: ['.e4{position:relative;height:0;padding-bottom:56.25%;overflow:hidden}', '<div id=e4 class=e4><p style="position:absolute;top:0;left:0">aspect box</p></div>', 'visible'],
  e5: ['.e5{max-height:0;overflow:hidden}.e5.open{max-height:500px}', '<div id=e5 class="e5 open"><p>open accordion</p></div>', 'visible'],
  e7: ['.e7f{display:flex;width:400px}.w-0{width:0}.flex-1{flex:1 1 0%}.truncate{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}', '<div class=e7f><p id=e7 class="w-0 flex-1 truncate">flex truncate</p></div>', 'visible'],
  e9: ['.e9{height:0;overflow:hidden}@media (min-width:768px){.e9{height:auto}}', '<div id=e9 class=e9>responsive reveal</div>', 'visible'],
  e11: ['', '<input id=e11 type=text value=v style="position:absolute;width:1px;height:1px;overflow:hidden">', 'visible'],
  e13: ['.e13w{width:500px;overflow:hidden}.e13{position:relative;left:-1000px;width:500%}', '<div class=e13w><div id=e13 class=e13>carousel track percent</div></div>', 'visible'],
  e14: ['.e14{position:fixed;left:-100vw;width:300px;top:0}', '<div id=e14 class=e14>off-canvas drawer</div>', 'sr'],
  e30: ['@keyframes e30k{to{opacity:1}}.e30{opacity:0;animation:e30k 1ms forwards}', '<p id=e30 class=e30>faded in by an animation</p>', 'visible'],
  e33: ['.e33{width:1px;overflow:hidden;white-space:nowrap}', '<table><tr><td id=e33 class=e33>shrink column</td><td>other</td></tr></table>', 'visible'],
  e35: ['.e35{height:0;overflow:hidden}', '<ul><li id=e35 class=e35>list item zero height</li></ul>', 'hidden'],
  e37: ['.e37{display:inline-block;width:0;height:0;overflow:hidden}', '<a id=e37 class=e37 href="/x">inline-block zero</a>', 'hidden'],
  e41: [':root{--spacing:.25rem}.e41{height:calc(var(--spacing) * 0);overflow:hidden}', '<div id=e41 class=e41>tailwind 4 h-0</div>', 'hidden'],
  e42: ['.e42{position:absolute;left:calc(9999px * -1)}', '<p id=e42 class=e42>tailwind 4 negative left</p>', 'sr'],
  e43: ['.e43{opacity:0}.e43m{@media (min-width:1px){opacity:1}}', '<p id=e43 class="e43 e43m">nested media declaration sets it back</p>', 'visible'],
  e44: ['.e44{@media (min-width:1px){opacity:0}}', '<p id=e44 class=e44>nested media declaration hides</p>', 'hidden'],
  e45: ['@layer e45a, e45b;@layer e45b{.e45u{opacity:1}}@layer e45a{.e45.e45c{opacity:0}}', '<p id=e45 class="e45 e45c e45u">the later layer wins over specificity</p>', 'visible'],
  e46: ['@layer e46a{.e46.e46c{opacity:0}}.e46u{opacity:1}', '<p id=e46 class="e46 e46c e46u">unlayered wins over a layer</p>', 'visible'],
  e47: ['.e47{opacity:0}@media (width >= 48rem){.e47{opacity:1}}', '<p id=e47 class=e47>range media query</p>', 'visible'],
  e48: ['.e48{position:absolute;top:-5000px;height:9000px}', '<div id=e48 class=e48>tall box reaching back</div>', 'visible'],
  e52: ['.e52{width:0;overflow:hidden}', '<button id=e52 class=e52 style="padding:0;border:0">button zero width</button>', 'hidden'],
  e53: ['.e53f{display:flex;width:400px}.e53{flex:0 0 200px;width:0;overflow:hidden}', '<div class=e53f><p id=e53 class=e53>flex basis sets the size</p></div>', 'visible'],
  e54: ['.e54w{position:relative;height:30px}.e54{position:absolute;left:-1200px;white-space:nowrap}.e54 b{display:inline-block;width:300px}', `<div class=e54w><div id=e54 class=e54>${many(15, '<b><a href="/s">slide</a></b>')}</div></div>`, 'visible'],
  e55: ['.e55{position:absolute;left:-1000px}', '<a id=e55 class=e55 href="#m">skip a thousand</a>', 'sr'],
  e56: ['.e56w{position:relative;height:200px;overflow:hidden}.e56{position:absolute;top:-1500px}.e56 i{display:block;height:40px}', `<div class=e56w><div id=e56 class=e56>${many(60, '<i></i>')}<p>pane slid up</p></div></div>`, 'visible'],
  e58: ['', '<input id=e58 type=text value=v style="position:absolute;width:0;height:0;padding:0;border:0;overflow:hidden">', 'sr'],
  e60: [many(300, '.e60{opacity:0}') + '.e60{opacity:1}', '<p id=e60 class=e60>last of three hundred wins</p>', 'visible'],
  e61: ['.e61h{height:0}.e61o{overflow:hidden}.\\32 xl\\:e61a{height:auto}', '<div id=e61 class="e61h e61o 2xl:e61a">a class that starts with a digit sets it back</div>', 'visible'],
  e62: ['.e62o{overflow:hidden}.\\32 xl\\:e62h{height:0}', '<div id=e62 class="e62o 2xl:e62h">a class that starts with a digit hides</div>', 'hidden'],
  g1: ['@import url("/imported.css");', '<p id=g1 class=g1>hidden by an imported sheet</p>', 'hidden'],
  g2: [':root{--zero:0}.g2{opacity:var(--zero)}', '<p id=g2 class=g2>opacity from a custom property</p>', 'hidden'],
  g3: ['.g3{position:absolute;margin-left:-9999px}', '<p id=g3 class=g3>margin far left</p>', 'sr'],
  g4: ['.g4{position:absolute;transform:translateX(-9999px)}', '<p id=g4 class=g4>transform far left</p>', 'sr'],
  g5: ['.g5{position:absolute;inset-inline-start:-9999px}', '<p id=g5 class=g5>inset far left</p>', 'sr'],
  g6: ['', '<div style="display:flex"><span id=g6 style="width:0;overflow:hidden">flex child span</span></div>', 'hidden'],
  // the last valid declaration wins (Lightpanda keeps only the last, valid or not: the source text is read again)
  g7: ['.g7{opacity:0;opacity:wrong}', '<p id=g7 class=g7>invalid value after a valid one</p>', 'hidden'],
  g8: ['@media (min-width:1px){.g8{opacity:0;opacity:wrong}}', '<p id=g8 class=g8>invalid value after a valid one in @media</p>', 'hidden'],
  g9: ['.g9{opacity:0;opacity:1;opacity:wrong}', '<p id=g9 class=g9>the last valid value shows it</p>', 'visible'],
  g10: ['', '<link rel=stylesheet href="/linked.css"><p id=g10 class=g10>invalid value after a valid one in a linked sheet</p>', 'hidden'],
  g11: ['@import url("/dup.css");', '<p id=g11 class=g11>invalid value after a valid one in an imported sheet</p>', 'hidden'],
  g12: ['', '<p id=g12 style="opacity:0;opacity:wrong">invalid value after a valid one in a style attribute</p>', 'hidden'],
  g13: ['.g13{position:absolute;left:-9999px;left:far}', '<p id=g13 class=g13>invalid offset after a valid one</p>', 'sr'],
};

/** id -> [css, html, what Chrome reads it as, what is wrong]: Lightpanda still reads these as visible */
const GAPS: Record<string, [string, string, Verdict, string]> = {};

describe('review: styleRules on the real engines (Chrome is the reference)', { skip }, () => {
  let server: Server;
  let base = '';
  const engines: Engine[] = [];
  const roots: Record<string, LNode> = {};
  const all = { ...AGREE, ...GAPS } as Record<string, [string, string, Verdict, string?]>;

  before(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname === '/imported.css') return void res.writeHead(200, { 'content-type': 'text/css' }).end('.g1{opacity:0}');
      if (url.pathname === '/linked.css') return void res.writeHead(200, { 'content-type': 'text/css' }).end('.g10{opacity:0;opacity:wrong}');
      if (url.pathname === '/dup.css') return void res.writeHead(200, { 'content-type': 'text/css' }).end('.g11{opacity:0;opacity:wrong}');
      if (url.pathname === '/heavy') return void res.writeHead(200, { 'content-type': 'text/html' }).end(heavyPage(5000, 20000));
      if (url.pathname === '/inherit') {
        return void res.writeHead(200, { 'content-type': 'text/html' }).end(
          '<!doctype html><html><head><title>inherit</title><style>.row{font-size:0}.row>.cell{font-size:16px}.vh{visibility:hidden}.vh b{visibility:visible}.zb{height:0;overflow:hidden;border:1px solid red}</style></head><body><main>' +
            '<div class=row><span id=p1 class=cell>cell that sets its font-size back</span></div><p class=vh>hidden <b id=p2>child that is visible again</b></p>' +
            '<div id=p3 class=zb>clipped away, 2px of border left</div><iframe id=p4f width=0 height=0 srcdoc="<p id=p4>text in a frame of no size</p>"></iframe><p id=p0>plain</p>' +
            '<a id=p5 href=/home style="font-size:0">link text<img id=p6 width=16 height=16 alt="a picture under font-size:0" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></a></main></body></html>',
        );
      }
      if (url.pathname === '/shell') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html><head><title>shell</title><style>body{margin:0;overflow:hidden}#app{position:fixed;inset:0}</style></head><body><div id=app><h1 id=s1>an app shell</h1></div></body></html>');
      if (url.pathname === '/boxes') {
        return void res.writeHead(200, { 'content-type': 'text/html' }).end(
          '<!doctype html><html><head><title>boxes</title><style>body{margin:0}.z{height:0;overflow:hidden}.tf{transform:translateZ(0)}</style></head><body><p id=q0>plain</p>' +
            '<div style="height:0;overflow:auto"><p id=q1>in a scroll box of no height</p></div><div style="max-height:0;overflow-y:scroll"><p id=q2>in a scroll box of no max-height</p></div>' +
            '<div style="display:flex;flex-direction:column;height:120px"><div style="flex:1 1 auto;height:0;overflow:auto"><p id=q3>a scrolling pane that grows</p></div></div>' +
            '<div class=z><div id=q4 style="position:absolute;top:200px;left:10px">absolute, its containing block is outside the clip</div></div><div class=z><div id=q5 style="position:fixed;top:240px;left:10px">fixed</div></div>' +
            '<div id=q10 class=z>clipped text beside<p id=q11>clipped, in flow</p><div><span id=q12 style="position:fixed;top:280px;left:10px">fixed, two levels down</span></div><span id=q13 class=sr style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)">sr label of a closed panel</span></div>' +
            '<div class=z style="position:relative"><div id=q6 style="position:absolute;top:20px;left:10px">absolute in a clip that is its containing block</div></div>' +
            '<div class=z><div class=tf><div id=q14 style="position:fixed;top:320px;left:10px">fixed under a transformed ancestor in the clip</div></div></div>' +
            '<iframe width=1 height=1 srcdoc="<p id=q7>text in a 1x1 frame</p>"></iframe><div id=q8 style="width:0;overflow:hidden;border-left:3px solid">no width, a left border</div>' +
            '<p id=q9 style="position:absolute;width:1px;height:1px;overflow:hidden;border:1px solid">a 1px clip with a border</p></body></html>',
        );
      }
      if (url.pathname === '/root') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html><head><title>root</title><style>html{font-size:0}</style></head><body><p id=rt>text under html{font-size:0}</p></body></html>');
      if (url.pathname === '/host') {
        return void res.writeHead(200, { 'content-type': 'text/html' }).end(
          '<!doctype html><html><head><title>host</title></head><body><div id=h></div><p id=h0>plain</p><script>var s=document.getElementById("h").attachShadow({mode:"open"});s.innerHTML="<style>:host{opacity:0}</style><p id=hs>inside a host hidden by its own sheet</p>"</script></body></html>',
        );
      }
      const styles = Object.values(all).map(([css]) => (css ? `<style>${css}</style>` : '')).join('');
      res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><html><head><title>review</title>${styles}</head><body><main>${Object.values(all).map((c) => c[1]).join('\n')}</main></body></html>`);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const chrome = createChromeEngine({ noSandbox: true });
    const lp = createLightpandaEngine({ bin: LP });
    engines.push(chrome, lp);
    for (const e of engines) {
      for (const path of ['/', '/inherit', '/root', '/host', '/shell', '/boxes']) {
        const r = await e.open(makeCtx(`rv-${e.tier}-${path.length}-${path.slice(1, 4)}`), { url: base + path });
        roots[e.tier + path] = r.doc!.root;
      }
    }
  });
  after(async () => {
    for (const e of engines) await e.close();
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  });

  // absent (dropped with a hidden subtree) and hidden are the same thing to a reader
  const seen = (tier: string, path: string, id: string): Verdict => {
    const v = verdict(roots[tier + path], id);
    return v === 'absent' ? 'hidden' : v;
  };

  for (const [id, [, html, want]] of Object.entries(AGREE)) {
    it(`${id}: ${label(html) || 'control'} -> ${want} in both`, () => {
      assert.equal(seen('chrome', '/', id), want, 'chrome (the reference)');
      assert.equal(seen('lightpanda', '/', id), want, 'lightpanda');
    });
  }

  for (const [id, [, html, want, why]] of Object.entries(GAPS)) {
    it(`${id}: ${label(html)} -> ${want} in lightpanda too`, { todo: why }, () => {
      assert.equal(seen('chrome', '/', id), want, 'chrome (the reference)');
      assert.equal(seen('lightpanda', '/', id), want, 'lightpanda');
    });
  }

  it('html{font-size:0}: the text under it is hidden in lightpanda too', () => {
    assert.equal(seen('chrome', '/root', 'rt'), 'hidden', 'chrome (the reference)');
    assert.equal(seen('lightpanda', '/root', 'rt'), 'hidden', 'lightpanda');
  });

  it(':host{opacity:0}: the shadow tree of a host hidden by its own sheet is hidden in lightpanda too', () => {
    assert.equal(seen('chrome', '/host', 'h0'), 'visible');
    assert.equal(seen('chrome', '/host', 'hs'), 'hidden', 'chrome (the reference)');
    assert.equal(seen('lightpanda', '/host', 'hs'), 'hidden', 'lightpanda');
  });

  // visibility and font-size are inherited: a descendant can set them back (Lightpanda: font-size from the declared style)
  for (const tier of ['chrome', 'lightpanda']) {
    it(`${tier}: a child that sets font-size back under font-size:0 is read`, () => {
      assert.equal(seen(tier, '/inherit', 'p0'), 'visible');
      assert.equal(seen(tier, '/inherit', 'p1'), 'visible');
    });
    it(`${tier}: a visibility:visible child of a visibility:hidden parent is read`, () => {
      assert.equal(seen(tier, '/inherit', 'p2'), 'visible');
    });
    it(`${tier}: a picture under font-size:0 is read, the text beside it is not`, () => {
      assert.equal(seen(tier, '/inherit', 'p6'), 'visible');
      assert.equal(seen(tier, '/inherit', 'p5'), 'visible', 'the link stays: its picture is what it shows');
      assert.ok(!JSON.stringify(byId(roots[tier + '/inherit'], 'p5')).includes('link text'), 'its own text is not read');
    });
  }

  // Older than this push, Chrome only: a border keeps the box larger than the 1px / 2px the geometry test allows, so
  // text nobody can see is read. Lightpanda, reading the declared sizes, hides both.
  it('lightpanda hides a clipped box of no height that has a border, and a frame of no size', () => {
    assert.equal(seen('lightpanda', '/inherit', 'p3'), 'hidden');
    assert.equal(seen('lightpanda', '/inherit', 'p4'), 'hidden');
  });
  it('chrome hides a clipped box of no height that has a border', () => {
    assert.equal(seen('chrome', '/inherit', 'p3'), 'hidden');
  });
  it('chrome does not read a frame of no size', () => {
    assert.equal(seen('chrome', '/inherit', 'p4'), 'hidden');
  });
  it('lightpanda hides a 1x1 frame, a box of no width with a left border and a 1px clip with a border', () => {
    assert.equal(seen('lightpanda', '/boxes', 'q0'), 'visible');
    assert.equal(seen('lightpanda', '/boxes', 'q7'), 'hidden');
    assert.equal(seen('lightpanda', '/boxes', 'q8'), 'hidden');
    assert.equal(seen('lightpanda', '/boxes', 'q9'), 'sr');
  });
  it('chrome hides them too', () => {
    assert.equal(seen('chrome', '/boxes', 'q0'), 'visible');
    assert.equal(seen('chrome', '/boxes', 'q7'), 'hidden');
    assert.equal(seen('chrome', '/boxes', 'q8'), 'hidden');
    assert.equal(seen('chrome', '/boxes', 'q9'), 'sr');
  });

  // Older than this push: what the test for a clipped box of no size takes for clipping, and what it takes to be clipped.
  for (const tier of ['chrome', 'lightpanda']) {
    it(`${tier}: a scroll box of no height hides what is in it, a pane that grows does not`, () => {
      assert.equal(seen(tier, '/boxes', 'q3'), 'visible');
      assert.equal(seen(tier, '/boxes', 'q1'), 'hidden');
      assert.equal(seen(tier, '/boxes', 'q2'), 'hidden');
    });
    it(`${tier}: what is positioned out of a clipped box of no size is read`, () => {
      assert.equal(seen(tier, '/boxes', 'q6'), 'hidden', 'clipped: the box is its containing block');
      assert.equal(seen(tier, '/boxes', 'q14'), 'hidden', 'clipped: a transformed ancestor in the box is its containing block');
      assert.equal(seen(tier, '/boxes', 'q4'), 'visible');
      assert.equal(seen(tier, '/boxes', 'q5'), 'visible');
      assert.equal(seen(tier, '/boxes', 'q12'), 'visible', 'fixed, under an element in flow');
      assert.equal(seen(tier, '/boxes', 'q11'), 'hidden', 'what is in flow beside it stays clipped');
      assert.equal(seen(tier, '/boxes', 'q13'), 'hidden', 'a screen-reader-only label positioned out of it is not what shows');
      assert.ok(!JSON.stringify(byId(roots[tier + '/boxes'], 'q10')).includes('clipped text beside'), "the box's own text is clipped");
    });
  }
  it('lightpanda reads an app shell: body{overflow:hidden} around a fixed root', () => {
    assert.equal(seen('lightpanda', '/shell', 's1'), 'visible');
  });
  it('chrome reads it too', () => {
    assert.equal(seen('chrome', '/shell', 's1'), 'visible');
  });

  it('21,000 rules and 5,500 elements: lightpanda reads the page in seconds and marks what the sheet hides', async () => {
    const lp = engines.find((e) => e.tier === 'lightpanda')!;
    const t0 = Date.now();
    const r = await lp.open(makeCtx('rv-heavy', { timeoutMs: 60_000 }), { url: base + '/heavy' });
    const ms = Date.now() - t0;
    let hidden = 0;
    let sr = 0;
    const walk = (n: LNode & { h?: unknown; sr?: unknown }) => {
      if (n.h) hidden++;
      if (n.sr) sr++;
      for (const k of n.c ?? []) walk(k);
    };
    walk(r.doc!.root);
    // 250 closed panels and 50 headings one pixel wide are hidden; the 250 open panels each hold one clipped label
    assert.deepEqual({ hidden, sr }, { hidden: 300, sr: 250 });
    assert.ok(ms < 20_000, `opened in ${ms} ms`);
  });
});

/** A big site's sheet: one rule in ten clips, one in five pads and sizes, a few collapse, fade or park; k rules, n elements */
function heavyPage(n: number, k: number): string {
  let css = '';
  for (let j = 0; j < k; j++) {
    const r = j % 40;
    if (r < 4) css += `.e${j % 50}.ov${j}, .s${j % 7} > .o${j}{overflow:hidden;position:relative}\n`;
    else if (r < 12) css += `.p${j}, .s${j % 7} .e${j % 50} .pad${j}{padding:${j % 9}px ${j % 5}px;width:${50 + (j % 50)}%;height:auto}\n`;
    else if (r === 12) css += `.e${j % 50}{overflow:hidden}\n`;
    else if (r === 13) css += `.acc${j % 3}{max-height:0;overflow:hidden}.acc${j % 3}.open{max-height:900px}\n`;
    else if (r === 14) css += `.fit, td.fit${j}{width:1px;white-space:nowrap}\n`;
    else if (r === 15) css += `.fade${j % 5}{opacity:0}.fade${j % 5}.in{opacity:1}\n`;
    else if (r === 16) css += `.sr${j % 3}{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}\n`;
    else if (r === 17) css += `@media (min-width:768px){.md${j}{height:auto;position:static}.e${j % 50}{padding:${j % 7}px}}\n`;
    else css += `.c${j} .a > .b, .t${j}:hover{color:#${(j % 4096).toString(16).padStart(3, '0')};margin:${j % 9}px;display:flex}\n`;
  }
  let h = '';
  for (let i = 0; i < n / 10; i++) {
    h += `<div class="sec s${i % 7} fade${i % 5} in"><h3 class="e${i % 50} fit">h ${i}</h3><div class="acc${i % 3} ${i % 2 ? 'open' : ''}"><p class="e${(i + 1) % 50} t">text ${i} <a href="/x${i}" class="lnk">link</a> <span class="inner sr${i % 3}">s</span></p></div><table><tr><td class="fit">c${i}</td><td class="e${i % 50}">d</td></tr></table></div>`;
  }
  return `<!doctype html><html><head><title>heavy</title><style>${css}</style></head><body><div class=wrap>${h}</div></body></html>`;
}

// ───────────────────────────── 3. the cleanup commits ─────────────────────────────

const CODE_DIRS = ['src', 'test', 'bench', 'scripts'];
function* codeFiles(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (e.name !== 'node_modules' && e.name !== 'dist' && e.name !== 'out' && e.name !== '.git') yield* codeFiles(join(dir, e.name));
    } else if (/\.(ts|mts|mjs)$/.test(e.name) && !e.name.endsWith('.d.ts')) yield join(dir, e.name);
  }
}

/**
 * Names a module is asked for that it does not export, read from the source text: static imports and re-exports,
 * members read off a namespace import, and dynamic imports that are destructured, read directly or held in a variable.
 * A relative path that leads nowhere is code inside a string (a fixture) and is skipped.
 */
function missingExports(root: string, dirs: string[]): { checked: number; problems: string[] } {
  const files: string[] = [];
  for (const d of dirs) if (existsSync(join(root, d))) files.push(...codeFiles(join(root, d)));
  const text = new Map<string, string>();
  const src = (f: string): string => text.get(f) ?? (text.set(f, readFileSync(f, 'utf8')), text.get(f)!);
  const target = (from: string, spec: string): string | null => {
    const b = resolve(dirname(from), spec);
    for (const c of [b, b + '.ts', b + '.mjs', b + '.js', join(b, 'index.ts')]) if (existsSync(c) && statSync(c).isFile()) return c;
    return null;
  };
  const listed = (list: string): { name: string; as: string }[] => {
    const out: { name: string; as: string }[] = [];
    for (const x of list.split(',')) {
      const m = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(x.trim().replace(/^type\s+/, ''));
      if (m) out.push({ name: m[1], as: m[2] ?? m[1] });
    }
    return out;
  };
  const known = new Map<string, Set<string>>();
  const exportsOf = (f: string, seen = new Set<string>()): Set<string> => {
    const hit = known.get(f);
    if (hit) return hit;
    const out = new Set<string>();
    if (seen.has(f)) return out;
    seen.add(f);
    const s = src(f);
    for (const m of s.matchAll(/^[ \t]*export\s+(?:declare\s+)?(default\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\*?|class|const|let|var|interface|type|enum|namespace)\s+([\w$]+)/gm)) out.add(m[1] ? 'default' : m[2]);
    if (/^[ \t]*export\s+default\b/m.test(s)) out.add('default');
    for (const m of s.matchAll(/^[ \t]*export\s+(?:type\s+)?\{([^}]*)\}/gm)) for (const n of listed(m[1])) out.add(n.as);
    for (const m of s.matchAll(/^[ \t]*export\s+\*\s+as\s+([\w$]+)\s+from/gm)) out.add(m[1]);
    for (const m of s.matchAll(/^[ \t]*export\s+\*\s+from\s*['"]([^'"]+)['"]/gm)) {
      const t = m[1].startsWith('.') ? target(f, m[1]) : null;
      if (t) for (const n of exportsOf(t, seen)) out.add(n);
      else out.add('*'); // a package's names are not known here
    }
    known.set(f, out);
    return out;
  };
  const problems: string[] = [];
  let checked = 0;
  const need = (f: string, spec: string, name: string, how: string) => {
    if (!spec.startsWith('.')) return;
    const t = target(f, spec);
    if (!t || !/\.(ts|mts|mjs|js)$/.test(t)) return;
    const ex = exportsOf(t);
    checked++;
    if (!ex.has(name) && !ex.has('*')) problems.push(`${relative(root, f)} ${how} ${name} from '${spec}', which does not export it`);
  };
  const member = (v: string): RegExp => new RegExp('(?<![\\w$./\'"`-])' + v.replace(/\$/g, '\\$') + '\\.([A-Za-z_$][\\w$]*)(?![\\w$]*[\'"`])', 'g');
  for (const f of files) {
    const s = src(f);
    for (const m of s.matchAll(/^[ \t]*import\s+(?:type\s+)?(?:([\w$]+)\s*,\s*)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/gm)) {
      if (m[1]) need(f, m[3], 'default', 'imports');
      for (const n of listed(m[2])) need(f, m[3], n.name, 'imports');
    }
    for (const m of s.matchAll(/^[ \t]*import\s+(?:type\s+)?([\w$]+)\s+from\s*['"]([^'"]+)['"]/gm)) need(f, m[2], 'default', 'imports');
    for (const m of s.matchAll(/^[ \t]*export\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/gm)) for (const n of listed(m[1])) need(f, m[2], n.name, 're-exports');
    for (const m of s.matchAll(/^[ \t]*import\s+(?:type\s+)?\*\s+as\s+([\w$]+)\s+from\s*['"]([^'"]+)['"]/gm)) for (const u of s.matchAll(member(m[1]))) need(f, m[2], u[1], `reads ${m[1]}.`);
    for (const m of s.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*\(?\s*await\s+import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      for (const x of m[1].split(',')) {
        const n = /^\s*([\w$]+)/.exec(x);
        if (n) need(f, m[2], n[1], 'destructures');
      }
    }
    for (const m of s.matchAll(/\(\s*await\s+import\(\s*['"]([^'"]+)['"]\s*\)\s*\)\s*\.\s*([\w$]+)/g)) need(f, m[1], m[2], 'reads');
    for (const m of s.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)\s*\.then\(\s*\(?\s*([\w$]+)\s*\)?\s*=>\s*([^;\n]*)/g)) for (const u of m[3].matchAll(member(m[2]))) need(f, m[1], u[1], 'reads');
    const held = new Map<string, string[]>();
    for (const m of s.matchAll(/(?:const|let|var)\s+([\w$]+)\s*=\s*await\s+import\(\s*['"](\.[^'"]+)['"]\s*\)/g)) held.set(m[1], [...(held.get(m[1]) ?? []), m[2]]);
    for (const [v, specs] of held) {
      // the same name may hold different modules in different functions: any of them may be the one read
      const any = new Set<string>();
      for (const sp of specs) {
        const t = target(f, sp);
        if (t) for (const n of exportsOf(t)) any.add(n);
        else any.add('*');
      }
      for (const u of s.matchAll(member(v))) {
        checked++;
        if (!any.has(u[1]) && !any.has('*')) problems.push(`${relative(root, f)} reads ${v}.${u[1]} off import(${specs.join(' | ')}), which does not export it`);
      }
    }
  }
  return { checked, problems };
}

// src/index.ts at 9df41df, and what it re-exports with `export *` from src/types.ts
const PUBLIC_AT_BASE = ['AgentsurfConfig', 'fastSettle', 'defaultStoreUrl', 'createAgentsurf', 'createRuntime', 'RuntimeImpl', 'RunCtx', 'normalizeUrl', 'RuntimeDeps', 'RuntimeOptions', 'VerbHandler', 'parseProgram', 'compile', 'parseHtml', 'renderView', 'renderFind', 'renderRead', 'estimateTokens', 'TOOL'];
const TYPES_AT_BASE =
  'Act Action ActKind ActOptions Atlas AtlasEvent AwError Block BlockKind CookieData CookieJar Emulation Engine ErrCode Fetcher Field FormDef Guard Inline isPermissive Loaded markPermissive NavRequest NetControl NetRoute Page PageKind ReadInput ReadOutput Region RunEvent RunOptions RunResult RunStats Runtime SearchProvider SearchResult SessionCtx SiteInfo SnapshotOptions StepInfo Store Tier ToolSpec Verdict'.split(
    ' ',
  );

describe('review: the cleanup commits keep what others use', () => {
  it('the checker finds an import of a name that is not exported (and passes one that is)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aw-review-imports-'));
    try {
      writeFileSync(join(dir, 'a.ts'), "export function kept() {}\nfunction dropped() {}\nexport const { one, two } = { one: 1, two: 2 };\nexport * from './c.ts';\n");
      writeFileSync(join(dir, 'c.ts'), 'export const viaStar = 1;\n');
      writeFileSync(
        join(dir, 'b.ts'),
        "import { kept, dropped, viaStar } from './a.ts';\nimport * as ns from './a.ts';\nns.kept(); ns.gone();\nconst { kept: k, lost } = await import('./a.ts');\nconst mod = await import('./a.ts');\nmod.viaStar; mod.missing;\nexport { kept as again, nope } from './a.ts';\n",
      );
      const r = missingExports(dir, ['.']);
      assert.deepEqual(
        r.problems.map((p) => p.replace(/ from '.*| off import.*/, '')).sort(),
        ['b.ts destructures lost', 'b.ts imports dropped', 'b.ts re-exports nope', 'b.ts reads mod.missing', 'b.ts reads ns. gone'].sort(),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('every name imported from a relative module is exported by it (src, test, bench, scripts)', () => {
    const r = missingExports(ROOT, CODE_DIRS);
    assert.deepEqual(r.problems, []);
    assert.ok(r.checked > 2000, `only ${r.checked} imported names were checked`);
  });

  it('src/index.ts still exports every public name it had at the base of the push', async () => {
    const mod = (await import('../src/index.ts')) as Record<string, unknown>;
    const index = readFileSync(join(ROOT, 'src/index.ts'), 'utf8');
    const types = readFileSync(join(ROOT, 'src/types.ts'), 'utf8');
    assert.match(index, /^export \* from '\.\/types\.ts';$/m);
    for (const name of PUBLIC_AT_BASE) {
      const declared = new RegExp(`^export (?:async )?(?:function|const|class|interface|type) ${name}\\b`, 'm').test(index) || new RegExp(`^export (?:type )?\\{[^}]*\\b${name}\\b[^}]*\\} from`, 'm').test(index);
      assert.ok(declared, `src/index.ts no longer exports ${name}`);
    }
    for (const name of TYPES_AT_BASE) assert.match(types, new RegExp(`^export (?:declare )?(?:async )?(?:function|const|class|interface|type) ${name}\\b`, 'm'), `src/types.ts no longer exports ${name}`);
    // the values among them are there at run time
    for (const name of ['fastSettle', 'defaultStoreUrl', 'createAgentsurf', 'createRuntime', 'RuntimeImpl', 'RunCtx', 'normalizeUrl', 'parseProgram', 'compile', 'parseHtml', 'renderView', 'renderFind', 'renderRead', 'estimateTokens', 'TOOL', 'AwError', 'isPermissive', 'markPermissive']) {
      assert.ok(mod[name] !== undefined, `${name} is not a value of src/index.ts`);
    }
  });

  it('nothing names happy-dom any more: no import, no dependency, no lockfile entry, no bundler external', () => {
    for (const d of CODE_DIRS) {
      for (const f of codeFiles(join(ROOT, d))) {
        if (f === import.meta.filename) continue;
        assert.ok(!/['"]happy-dom['"/]/.test(readFileSync(f, 'utf8')), `${relative(ROOT, f)} names happy-dom`);
      }
    }
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    for (const k of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) assert.ok(!(pkg[k] && 'happy-dom' in pkg[k]), `package.json ${k}`);
    assert.ok(!readFileSync(join(ROOT, 'package-lock.json'), 'utf8').includes('node_modules/happy-dom'), 'package-lock.json');
  });

  it('what the bundle leaves external is loaded on demand only, and every other package src imports is installed for the build', () => {
    const build = readFileSync(join(ROOT, 'scripts/build.mjs'), 'utf8');
    const external = new Set<string>();
    for (const m of build.matchAll(/external:\s*\[([^\]]*)\]/g)) for (const x of m[1].matchAll(/'([^']+)'/g)) external.add(x[1]);
    assert.deepEqual([...external].sort(), ['esbuild', 'jsdom', 'playwright', 'playwright-core', 'unpdf']);
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    const installed = new Set<string>([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {}), ...Object.keys(pkg.optionalDependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})]);
    const pkgOf = (spec: string): string => (spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]);
    const eager: string[] = [];
    const unknown: string[] = [];
    for (const f of codeFiles(join(ROOT, 'src'))) {
      const s = readFileSync(f, 'utf8');
      for (const m of s.matchAll(/^[ \t]*(?:import|export)\s+(type\s+)?[^'";]*?\sfrom\s*['"]([^'".][^'"]*)['"]/gm)) {
        const name = pkgOf(m[2]);
        if (name.startsWith('node:') || m[1]) continue; // a type-only import is erased
        if (external.has(name)) eager.push(`${relative(ROOT, f)}: ${name}`);
        else if (!installed.has(name)) unknown.push(`${relative(ROOT, f)}: ${name}`);
      }
      for (const m of s.matchAll(/^[ \t]*import\s*['"]([^'".][^'"]*)['"]/gm)) if (external.has(pkgOf(m[1]))) eager.push(`${relative(ROOT, f)}: ${pkgOf(m[1])}`);
    }
    assert.deepEqual(eager, [], 'an optional package imported at load time: the CLI would not start without it');
    assert.deepEqual(unknown, [], 'a package src imports that package.json does not name');
  });

  it('squash() is the inline expression the tests and checks used before ed63549', () => {
    for (const s of ['', ' ', 'a', '  a  b ', 'a\n\tb\r\n c', 'a b', ' a ', 'a​b', 'x'.repeat(5000) + ' \n y']) assert.equal(squash(s), s.replace(/\s+/g, ' ').trim());
    assert.deepEqual(['a  b', ' c '].map(squash), ['a b', 'c']);
  });
});

// ───────────────────────────── 4. the WebVoyager Lightpanda report ─────────────────────────────

describe('review: bench/reports/webvoyager-lightpanda-2026-12-10 matches its results.jsonl', () => {
  const dir = join(ROOT, 'bench/reports/webvoyager-lightpanda-2026-12-10');
  interface Row {
    tool: string;
    task: string;
    model: string;
    turns: number;
    toolCalls: number;
    totalInputTokens: number;
    costUsd: number;
    durationMs: number;
    judge: { verdict: string };
  }
  const rows: Row[] = readFileSync(join(dir, 'results.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  const readme = readFileSync(join(dir, 'README.md'), 'utf8');
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const of = (tool: string) => rows.filter((r) => r.tool === tool);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  };
  const num = (n: number) => Math.round(n).toLocaleString('en-US');
  const cells = (line: string) => line.split('|').map((c) => c.trim());
  const line = (start: string): string[] => cells(readme.split('\n').find((l) => l.startsWith(start)) ?? '');

  it('two arms, the same six tasks, one model, one run each', () => {
    assert.deepEqual([...new Set(rows.map((r) => r.tool))].sort(), ['agentsurf', 'lightpanda-mcp']);
    for (const tool of ['agentsurf', 'lightpanda-mcp']) assert.deepEqual(of(tool).map((r) => r.task).sort(), [...manifest.invocations[0].tasks].sort(), tool);
    assert.deepEqual([...new Set(rows.map((r) => r.model))], ['claude-haiku-5-5']);
    assert.ok(rows.every((r) => r.turns <= manifest.fixed.turns && r.durationMs <= manifest.fixed.timeoutSec * 1000));
  });

  it('the Lightpanda arm ran as shipped: `lightpanda mcp`, telemetry off and nothing else; the tree was clean', () => {
    const inv = manifest.invocations[0];
    assert.deepEqual(inv.launch['lightpanda-mcp'].args, ['mcp']);
    assert.deepEqual(inv.launch['lightpanda-mcp'].env, { LIGHTPANDA_DISABLE_TELEMETRY: 'true' });
    assert.deepEqual(inv.launch.agentsurf.env, { AGENTSURF_STORE: 'memory:', AGENTSURF_ALLOW_PRIVATE: '1' });
    assert.equal(inv.diffSha256, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'sha256 of an empty diff');
    assert.ok(readme.includes(`commit ${String(inv.gitHead).slice(0, 7)}`), 'the README names the commit that ran');
    assert.equal(inv.versions.lightpanda, '1.0.7');
  });

  it('every row of the results table is the data', () => {
    for (const lp of of('lightpanda-mcp')) {
      const aw = of('agentsurf').find((r) => r.task === lp.task)!;
      const want = [lp, aw].flatMap((r) => [r.judge.verdict === 'SUCCESS' ? 'pass' : 'fail', num(r.totalInputTokens), String(r.toolCalls), `${Math.round(r.durationMs / 1000)} s`]);
      assert.deepEqual(line(`| ${lp.task} |`).slice(2, 10), want, lp.task);
    }
  });

  it('passed, median and total rows are the data (the agentsurf total wall time aside)', () => {
    const lp = of('lightpanda-mcp');
    const aw = of('agentsurf');
    const passed = (rs: Row[]) => `${rs.filter((r) => r.judge.verdict === 'SUCCESS').length}/${rs.length}`;
    assert.deepEqual([line('| **Passed** |')[2], line('| **Passed** |')[6]], [passed(lp), passed(aw)]);
    const med = (rs: Row[]) => [num(median(rs.map((r) => r.totalInputTokens))), String(median(rs.map((r) => r.toolCalls))), `${Math.round(median(rs.map((r) => r.durationMs)) / 1000)} s`];
    assert.deepEqual(line('| **Median** |').slice(3, 6), med(lp));
    assert.deepEqual(line('| **Median** |').slice(7, 10), med(aw));
    const tot = (rs: Row[]) => [num(sum(rs.map((r) => r.totalInputTokens))), String(sum(rs.map((r) => r.toolCalls)))];
    assert.deepEqual(line('| **Total** |').slice(3, 5), tot(lp));
    assert.deepEqual(line('| **Total** |').slice(7, 9), tot(aw));
    assert.equal(line('| **Total** |')[5], `${Math.round(sum(lp.map((r) => r.durationMs)) / 1000)} s`);
  });

  it("the agentsurf total wall time is the sum of its runs' durations", () => {
    assert.equal(line('| **Total** |')[9], `${Math.round(sum(of('agentsurf').map((r) => r.durationMs)) / 1000)} s`);
  });

  it('cost, pass-rate intervals and the 6x / 7x ratios are the data', () => {
    const lp = of('lightpanda-mcp');
    const aw = of('agentsurf');
    const usd = (rs: Row[]) => `$${sum(rs.map((r) => r.costUsd)).toFixed(2)}`;
    assert.ok(readme.includes(`Lightpanda MCP ${usd(lp)}, agentsurf ${usd(aw)}`), `${usd(lp)} ${usd(aw)}`);
    const wilson = (k: number, n: number) => {
      const z = 1.959964;
      const p = k / n;
      const mid = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
      const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
      return `${Math.round(p * 100)}% [${Math.round((mid - half) * 100)}%-${Math.round((mid + half) * 100)}%]`;
    };
    const k = (rs: Row[]) => rs.filter((r) => r.judge.verdict === 'SUCCESS').length;
    assert.ok(readme.includes(`Pass rates are ${wilson(k(lp), 6)} and ${wilson(k(aw), 6)}`), `${wilson(k(lp), 6)} and ${wilson(k(aw), 6)}`);
    assert.equal(Math.round(median(lp.map((r) => r.totalInputTokens)) / median(aw.map((r) => r.totalInputTokens))), 6);
    assert.equal(Math.round(sum(lp.map((r) => r.totalInputTokens)) / sum(aw.map((r) => r.totalInputTokens))), 7);
    assert.match(readme, /median is about 6x agentsurf's and its total about 7x/);
  });

  it('the tool-definition table is tool-cost-lightpanda.json', () => {
    const cost = JSON.parse(readFileSync(join(dir, 'tool-cost-lightpanda.json'), 'utf8'));
    for (const [name, arm] of [
      ['Lightpanda MCP', cost.arms['lightpanda-mcp']],
      ['agentsurf', cost.arms.agentsurf],
    ] as const) {
      assert.equal(arm.claudeInputTokens - cost.baselineNoTools, arm.claudeDeltaTokens, name);
      assert.deepEqual(line(`| ${name} | ${arm.toolCount} |`).slice(2, 6), [String(arm.toolCount), `${num(arm.bytes)} bytes`, num(arm.proxyTokens), num(arm.claudeDeltaTokens)], name);
    }
    assert.ok(readme.includes(`no-tools baseline (${num(cost.baselineNoTools)} tokens)`));
  });

  it('the rows quoted from the 2026-12-05 report are that report', () => {
    const old = (f: string): Row[] =>
      readFileSync(join(ROOT, 'bench/reports/webvoyager-2026-12-05', f), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
    const before = old('before.results.jsonl');
    const afterRows = old('after.results.jsonl');
    const cell = (r: Row, first: boolean) => `${r.judge.verdict === 'SUCCESS' ? 'pass' : 'fail'}, ${num(r.totalInputTokens)}${first ? ' tok' : ''}, ${r.toolCalls}${first ? ' calls' : ''}, ${Math.round(r.durationMs / 1000)} s`;
    for (const task of ['Amazon--15', 'Apple--18', 'ArXiv--8', 'BBC News--12', 'Booking--43']) {
      const pick = (rs: Row[], tool: string) => rs.find((r) => r.task === task && r.tool === tool)!;
      const got = cells(readme.split('\n').findLast((l) => l.startsWith(`| ${task} |`)) ?? '').slice(2, 6);
      const first = task === 'Amazon--15';
      assert.deepEqual(got, [cell(pick(before, 'playwright-mcp'), first), cell(pick(before, 'playwright-mcp-vision'), false), cell(pick(before, 'agentsurf'), false), cell(pick(afterRows, 'agentsurf'), false)], task);
    }
  });
});
