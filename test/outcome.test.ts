// What an agent is told when an action did nothing, or not what it looks like (src/outcome.ts, engines/chrome/pulse.ts):
// and, as important, that ordinary actions say nothing. Real Chromium for the live pages; skipped without it.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';
import type { RuntimeImpl } from '../src/runtime.ts';
import { findBrowser } from '../src/engines/chrome/index.ts';

const page = (body: string, script = '') => `<!doctype html><html><head><title>T</title></head><body><main><h1>T</h1>${body}</main><script>${script}</script></body></html>`;
const ROWS = ['Pear 3', 'Apple 1', 'Quince 9', 'Fig 4', 'Date 7', 'Lime 2'];
const list = (xs = ROWS) => `<ul id="l">${xs.map((x) => `<li>${x}</li>`).join('')}</ul>`;
const SORT = '<select id="s" aria-label="Sort by"><option>Featured</option><option>Name</option></select>';
const REDRAW = `const l=document.getElementById('l');const by=()=>[...l.children].sort((a,b)=>a.textContent<b.textContent?-1:1).forEach(x=>l.append(x));`;

const PAGES: Record<string, string> = {
  '/dead': page('<button>Save</button><button id="copy">Copy link</button><label>Nickname <input></label>'),
  '/refused': page('<form action="/dead"><label>Email <input name="e" type="email" required></label><label>Seat <select name="s" required><option value="">-</option><option>Window</option></select></label><button>Continue</button></form>'),
  '/wiped': page('<label>City <input id="c"></label><button>Go</button>', `document.getElementById('c').addEventListener('input',e=>setTimeout(()=>{e.target.value=''},20),{once:true});document.querySelector('button').onclick=()=>{document.querySelector('h1').textContent='sent '+document.getElementById('c').value}`),
  '/stubborn': page('<label>City <input id="c"></label><button>Go</button><p id="o"></p>', `document.getElementById('c').addEventListener('input',e=>setTimeout(()=>{e.target.value=''},20));document.querySelector('button').onclick=()=>{document.getElementById('o').textContent='sent'}`),
  // what was typed before the script woke up is gone, also in a field filled earlier
  '/hydrates': page('<label>Name <input id="a"></label><label>City <input id="c"></label><button>Go</button><p id="o"></p>', `const $=i=>document.getElementById(i);$('c').addEventListener('input',()=>setTimeout(()=>{$('a').value=''},20),{once:true});document.querySelector('button').onclick=()=>{$('o').textContent='sent '+$('a').value+' '+$('c').value}`),
  '/capped': page('<label>Code <input maxlength="4"></label><p>Words</p>'),
  '/sort-dead': page(SORT + list()),
  '/sort-works': page(SORT + list(), `${REDRAW}document.getElementById('s').onchange=by`),
  '/sort-late': page(SORT + list(), `${REDRAW}document.getElementById('s').onchange=()=>setTimeout(by,900)`),
  '/sort-form': page(`<form action="/sort-form">${SORT.replace('id="s"', 'id="s" name="s"')}<button>Apply</button></form>` + list()),
  '/signup': page(`<form method="post" action="/dead"><label>Email <input type="email" name="e"></label><label>Country <select name="c"><option>Canada</option><option>Peru</option></select></label><label><input type="checkbox" name="ok"> I agree</label><button>Join</button></form>` + list()),
  // ordinary controls whose effect is easy to miss
  '/quiet': page(
    `<button id="cls">Colour</button><button id="req">Ping</button><button id="foc">Search</button><input id="q" aria-label="Query">
     <button id="scr">Next slide</button><div id="car" style="overflow:auto;width:100px;height:40px"><div style="width:900px;height:20px">slides</div></div>
     <button id="mem">Remember me</button><button id="late">Later</button><p id="o"></p><label><input type="checkbox" id="box"> Box</label><label><input type="radio" name="r" checked> Standard</label><button aria-pressed="true">Metric</button><a href="#end">Jump</a>
     <button id="al">Warn</button><details><summary>More</summary><p>Inside</p></details><button id="val">Example</button><h2 id="end">End</h2>`,
    `const $=i=>document.getElementById(i);$('cls').onclick=()=>document.body.classList.toggle('x');$('req').onclick=()=>fetch('/dead');$('foc').onclick=()=>$('q').focus();
     $('scr').onclick=()=>$('car').scrollBy(100,0);$('mem').onclick=()=>localStorage.setItem('r',String(Date.now()));$('late').onclick=()=>setTimeout(()=>{$('o').textContent='done'},150);
     $('al').onclick=()=>alert('hey');$('val').onclick=()=>{$('q').value='sample'}`,
  ),
  '/canvas': page('<button>Draw</button><canvas></canvas>'),
  '/tags': page('<label>Tags <input id="t"></label><span id="chips"></span>', `document.getElementById('t').addEventListener('input',e=>{const v=e.target.value;setTimeout(()=>{e.target.value='';document.getElementById('chips').textContent=v},20)})`),
  '/phone': page('<label>Phone <input id="t"></label>', `document.getElementById('t').addEventListener('input',e=>{const v=e.target.value.replace(/\\D/g,'');e.target.value='('+v.slice(0,3)+') '+v.slice(3)})`),
};

const SAYS = /nothing happened after|does not keep|typed again|is set, but the list|was not sent/;

describe('action outcomes', { skip: findBrowser() ? false : 'no Chromium' }, () => {
  let srv: Server;
  let rt: RuntimeImpl;
  let base = '';
  let n = 0;
  const run = (path: string, steps: string, interactive = true) => rt.run(`o${++n}`, `engine('chrome'); open('${base}${path}'); ${steps}`, { interactive });

  before(async () => {
    srv = createServer((q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(PAGES[q.url!.split('?')[0]!] ?? page('?'))).listen(0, '127.0.0.1');
    await new Promise((r) => srv.once('listening', r));
    base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    rt = await createAgentsurf({ store: 'memory:', atlas: false, env: { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_NO_SANDBOX: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0' } });
  });
  after(async () => {
    await rt?.close();
    srv?.close();
  });

  it('a click that sets nothing off is said, also when more steps follow', async () => {
    assert.match((await run('/dead', `click('Save'); find('T')`)).text, /note: nothing happened after click\('Save'\): no request, no change on the page/);
    // also when the click takes the focus off a field just typed into, which reports its change then
    assert.match((await run('/dead', `fill('Nickname', 'Kes'); click('Save'); find('T')`)).text, /note: nothing happened after click\('Save'\)/);
  });

  it('not in a test run, and not for a control that works outside the page', async () => {
    assert.doesNotMatch((await run('/dead', `click('Save'); find('T')`, false)).text, SAYS);
    assert.doesNotMatch((await run('/dead', `click('Copy link'); find('T')`)).text, SAYS);
  });

  it('a form the browser will not send names the field and the reason, for a click and for Enter', async () => {
    assert.match((await run('/refused', `click('Continue'); find('T')`)).text, /note: the form was not sent, the browser asks for: \{Email\} "Please fill out this field\.", \{Seat\} "Please select an item in the list\."/);
    assert.match((await run('/refused', `fill('Email', 'ada'); press('Enter'); find('T')`)).text, /the form was not sent.*\{Email\} "Please include an '@'/);
    assert.doesNotMatch((await run('/refused', `fill('Email', 'a@b.co'); select('Seat', 'Window'); click('Continue'); find('T')`)).text, SAYS);
  });

  it('what the page empties is typed again before the form is sent', async () => {
    const r = await run('/wiped', `fill('City', 'Lisbon'); click('Go'); view()`);
    assert.match(r.text, /note: the page emptied \{City\} after it was filled; it was typed again/);
    assert.match(r.text, /# sent Lisbon/);
    assert.match((await run('/hydrates', `fill('Name', 'Ada'); fill('City', 'Rome'); click('Go'); view()`)).text, /sent Ada Rome/);
  });

  it('a field that will not keep its value stops the program before the form is sent', async () => {
    const r = await run('/stubborn', `fill('City', 'Lisbon'); click('Go'); find('sent')`);
    assert.equal(r.ok, false);
    assert.match(r.text, /✗ click\('Go'\) — not run: \{City\} does not keep "Lisbon": the page empties it again/);
    assert.match(r.text, /not run: find\('sent'\)/);
    // the agent may still press it: the check is about fields filled in the same program
    assert.match((await rt.run(`o${n}`, `click('Go'); find('sent')`, { interactive: true })).text, /1 match for 'sent'/);
  });

  it('a field that keeps only a part', async () => {
    assert.match((await run('/capped', `fill('Code', '123456'); find('Words')`)).text, /note: the field holds at most 4 characters; it now reads "1234"/);
  });

  it('a sort order that is set while the list stays as it was', async () => {
    assert.match((await run('/sort-dead', `select('Sort by', 'Name'); find('Pear')`)).text, /\{Sort by\} is set, but the list on the page is still the one from before: same lines, same order; the page did not apply it/);
    assert.match((await run('/sort-form', `select('Sort by', 'Name'); find('Pear')`)).text, /is set, but the list.*; \[Apply\]\d+ sends the choice/);
    // the same form without a browser
    assert.match((await rt.run('wire', `open('${base}/sort-form'); select('Sort by', 'Name'); find('Pear')`, { interactive: true })).text, /is set, but the list.*\[Apply\]\d+ sends the choice/);
  });

  it('says nothing about a list that did change, changes late, or is about to be sent', async () => {
    assert.doesNotMatch((await run('/sort-works', `select('Sort by', 'Name'); find('Pear')`)).text, SAYS);
    const late = (await run('/sort-late', `select('Sort by', 'Name'); view()`)).text;
    assert.doesNotMatch(late, SAYS);
    assert.ok(late.indexOf('Apple') < late.indexOf('Pear'), 'and the late list is the one shown');
    assert.doesNotMatch((await run('/sort-form', `select('Sort by', 'Name'); click('Apply'); find('Pear')`)).text, SAYS);
    assert.doesNotMatch((await run('/signup', `select('Country', 'Peru'); find('Pear')`)).text, SAYS);
    assert.doesNotMatch((await run('/signup', `check('I agree'); find('Pear')`)).text, SAYS);
  });

  for (const [what, path, steps] of [
    ['a class change', '/quiet', `click('Colour')`],
    ['a request without an answer on the page', '/quiet', `click('Ping')`],
    ['focus moved to a field', '/quiet', `click('Search')`],
    ['a carousel that scrolls', '/quiet', `click('Next slide')`],
    ['something stored', '/quiet', `click('Remember me')`],
    ['a change a moment later', '/quiet', `click('Later')`],
    ['a checkbox', '/quiet', `click('Box'); check('Box'); uncheck('Box')`],
    ['a radio button that is chosen already', '/quiet', `click('Standard')`],
    ['a toggle that is on already', '/quiet', `click('Metric')`],
    ['a click into a text field', '/quiet', `click('Query')`],
    ['a link within the page', '/quiet', `click('Jump')`],
    ['an alert', '/quiet', `click('Warn')`],
    ['a disclosure', '/quiet', `click('More')`],
    ['a value set by script', '/quiet', `click('Example')`],
    ['a page that draws', '/canvas', `click('Draw')`],
    ['a tag field that clears itself', '/tags', `fill('Tags', 'garden')`],
    ['a phone mask', '/phone', `fill('Phone', '5551234')`],
  ] as const) {
    it(`quiet: ${what}`, async () => {
      const r = await run(path, `${steps}; find('T')`);
      assert.ok(r.ok, r.text);
      assert.doesNotMatch(r.text, SAYS);
    });
  }
});
