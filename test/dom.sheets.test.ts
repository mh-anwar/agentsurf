// Stylesheets of the built-in DOM on live pages: what @import conditions, layers and @scope decide, and that the
// kept index of rules follows every way a stylesheet can come, go or change.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createGhostEngine } from '../src/engines/ghost/index.ts';
import type { Engine } from '../src/types.ts';
import { serve, html, makeCtx, textOf } from './ghost.helpers.ts';

let srv: Awaited<ReturnType<typeof serve>>;
let eng: Engine;
const css = (body: string) => (_q: any, res: any) => void res.writeHead(200, { 'content-type': 'text/css' }).end(body);
before(async () => {
  srv = await serve({
    '/scope': html(`<style>
        @scope (.card) to (.inner) { p { display: none } :scope > b { display: none } }
        @scope (.x) { > i { display: none } }
      </style><p>one </p><div class="card"><p>two </p><b>three </b><div class="inner"><p>four </p><b>five </b></div></div><div class="x"><i>six </i><u><i>seven</i></u></div>`),
    '/import': html(`<style>
        @import url("/a.css") layer(base); @import "/b.css" supports(display: grid); @import "/c.css" supports(not (display: grid)); @import "/d.css" print;
        #a2 { display: block } </style><p id="a">a </p><p id="a2">a2 </p><p id="b">b </p><p id="c">c </p><p id="d">d</p>`),
    '/a.css': css('#a, #a2 { display: none }'), '/b.css': css('#b { display: none }'), '/c.css': css('#c { display: none }'), '/d.css': css('#d { display: none }'),
    '/late.css': css('#t { opacity: 0.1 }'),
    '/changes': html(`<style id="s">#t { opacity: 0.9 }</style><p id="t">- </p><pre id="r"></pre><script>
      const out = [], t = document.getElementById('t'), s = document.getElementById('s');
      const see = (k) => { document.body.append(document.createElement('i')); out.push(k + '=' + getComputedStyle(t).opacity); };
      see('start');
      s.textContent = '#t { opacity: 0.8 }'; see('text');
      s.firstChild.data = '#t { opacity: 0.7 }'; see('data');
      s.sheet.insertRule('#t { opacity: 0.6 }', 1); see('insertRule');
      s.sheet.cssRules[1].style.opacity = '0.55'; see('rule style');
      s.sheet.cssRules[1].selectorText = '#other'; see('selector');
      s.sheet.deleteRule(0); see('deleteRule');
      const n = document.createElement('style'); n.append('#t { opacity: 0.5 }'); document.head.append(n); see('added');
      n.media = 'print'; see('media'); n.media = 'all'; see('media back'); n.sheet.disabled = true; see('disabled'); n.sheet.disabled = false;
      n.remove(); see('removed');
      const a = new CSSStyleSheet(); a.replaceSync('#t { opacity: 0.4 }'); document.adoptedStyleSheets = [a]; see('adopted');
      a.replaceSync('#t { opacity: 0.3 }'); see('replaced'); document.adoptedStyleSheets.pop(); see('popped');
      t.style.opacity = '0.2'; see('inline'); t.removeAttribute('style');
      const l = document.createElement('link'); l.rel = 'stylesheet'; l.media = 'print'; l.href = '/late.css';
      l.onload = () => { see('link print'); l.media = 'all'; see('link'); document.getElementById('r').textContent = out.join('\\n'); };
      document.head.append(l);
    </script>`),
  });
  eng = createGhostEngine({});
});
after(async () => {
  await eng?.close();
  await srv?.close();
});
const read = async (path: string) => textOf((await eng.open(makeCtx(), { url: srv.url + path })).doc!.root).replace(/\s+/g, ' ').trim();

test('@scope reaches from its start to its end and no further', async () => {
  assert.equal(await read('/scope'), 'one four five seven');
});

test('@import: a layer loses to plain rules, supports() and media decide whether the sheet counts', async () => {
  assert.equal(await read('/import'), 'a2 c d');
});

test('the computed style follows every change of a stylesheet, and other changes in between', async () => {
  const l = await eng.open(makeCtx(), { url: srv.url + '/changes' });
  const got = Object.fromEntries((textOf(l.doc!.root).match(/[a-zA-Z][a-zA-Z ]*=[\d.]+/g) ?? []).map((x) => x.trim().split('=')));
  assert.deepEqual(got, {
    start: '0.9', text: '0.8', data: '0.7', insertRule: '0.6', 'rule style': '0.55', selector: '0.7', deleteRule: '1', added: '0.5', media: '1', 'media back': '0.5', disabled: '1',
    removed: '1', adopted: '0.4', replaced: '0.3', popped: '1', inline: '0.2', 'link print': '1', link: '0.1',
  }, JSON.stringify(l.events));
});
