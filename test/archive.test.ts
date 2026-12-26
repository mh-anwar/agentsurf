// archived(): the last good copy the Wayback Machine has of a page that is refused. What it is told, and what it is not.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseHtml, type Runtime } from '../src/index.ts';
import { createRuntime } from '../src/runtime.ts';
import { copyNote, notPublic, register } from '../src/archive.ts';
import { createJar, encodeForm } from '../src/net/index.ts';
import { createGuard, defaultPolicy } from '../src/guard/index.ts';
import { MemoryStore } from '../src/store/index.ts';
import type { Engine } from '../src/types.ts';

const WALL = '<title>Attention Required! | Cloudflare</title><p>Verify you are human</p>';
const GUIDE = '<title>Get a passport</title><main><h1>Get a passport</h1><p>Fill in form DS-11 and bring a photo.</p><a href="/web/20260526062644/https://gov.example.org/fees">Fees</a><form><input name=q aria-label=Search><button>Go</button></form></main>';
const row = (at: string, url: string, type = 'text/html') => [at, url, type];

/** `index`: what the archive's index answers; `copies`: what it has, by day. Everything else refuses. */
function setup(index: unknown, copies: Record<string, string> = {}, policy = {}) {
  const asked: string[] = [];
  const open = async (_: unknown, r: { url: string }) => {
    asked.push(r.url);
    const at = { url: r.url, method: 'GET', bytes: 1, ms: 1, headers: {} };
    if (r.url.includes('/cdx/')) return typeof index === 'number' ? { ...at, status: index, contentType: 'text/html', body: { text: '<h1>Error</h1>' } } : { ...at, status: 200, contentType: 'application/json', body: { text: JSON.stringify(index) } };
    const day = /\/web\/(\d{8})/.exec(r.url)?.[1];
    const html = day && copies[day];
    return { ...at, status: day ? 200 : 403, contentType: 'text/html', doc: parseHtml(html || WALL, { url: r.url }) };
  };
  const wire = { tier: 'wire', available: async () => true, close: async () => {}, release: async () => {}, live: () => false, open } as unknown as Engine;
  const rt = createRuntime({ store: new MemoryStore(), createJar, encodeForm, createGuard: (st) => createGuard({ ...defaultPolicy('local'), ...policy }, st), engines: { wire: wire as never } });
  register(rt);
  return { rt, asked, archive: () => asked.filter((u) => u.includes('archive.org')) };
}
const run = async (rt: Runtime | ReturnType<typeof setup>['rt'], program: string, s = 's') => (rt as Runtime).run(s, program, { interactive: true });

const HEAD = ['timestamp', 'original', 'mimetype'];
const PAGE = 'https://gov.example.org/passports';

describe('archived()', () => {
  it('a refusal offers it, and the archive hears of the page only when the step is run', async () => {
    const t = setup([HEAD, row('20260520000000', PAGE), row('20260526062644', PAGE)], { 20260526: GUIDE });
    const no = await run(t.rt, `open('${PAGE}')`);
    assert.match(no.text, /^blocked: [^\n]+\nnext: archived\(\) opens the last good copy [^\n]+; search\('gov\.example\.org passports', site='web'\)/);
    assert.deepEqual(t.archive(), []);
    const r = await run(t.rt, "archived(); find('photo')");
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /note: this is the Wayback Machine's copy from 26 May 2026 \([^)]+ ago\), not the live site/);
    assert.match(r.text, /DS-11 and bring a photo/);
    assert.doesNotMatch(r.text, /leak/);
    assert.match(t.archive()[0], /cdx\/search\/cdx\?url=https%3A%2F%2Fgov\.example\.org%2Fpassports&.*statuscode:200/);
    assert.equal(t.archive()[1], `https://web.archive.org/web/20260526062644if_/${PAGE}`);
    // the day is said again in a later call, and what is typed does not go to the archive
    assert.match((await run(t.rt, "find('form')")).text, /copy from 26 May 2026/);
    const typed = await run(t.rt, "fill('Search', 'my name')");
    assert.equal(typed.ok, false);
    assert.match(typed.text, /only for reading/);
    assert.equal(t.archive().length, 2);
  });

  it('a copy that is the bot check itself is passed over for an older one', async () => {
    const t = setup([HEAD, row('20260520000000', PAGE), row('20260526062644', PAGE)], { 20260520: GUIDE });
    assert.match((await run(t.rt, `archived('${PAGE}')`)).text, /copy from 20 May 2026[^]*DS-11/);
    const none = setup([HEAD, row('20260526062644', PAGE)]);
    const r = await run(none.rt, `archived('${PAGE}')`);
    assert.equal(r.ok, false);
    assert.match(r.text, /copies of this page are the site's refusal too/);
  });

  it('says so when there is no copy, when the site keeps the archive out, and when the archive does not answer', async () => {
    for (const [index, said] of [[[], /has no usable copy/], [403, /does not show copies of this site/], [503, /did not answer \(HTTP 503\)/]] as const) {
      const r = await run(setup(index).rt, `archived('${PAGE}')`);
      assert.equal(r.ok, false);
      assert.match(r.text, said);
    }
  });

  it('is not suggested again for a page it had nothing for', async () => {
    const t = setup([]);
    await run(t.rt, `open('${PAGE}')`);
    const r = await run(t.rt, 'archived()');
    assert.match(r.text, /has no usable copy/);
    assert.doesNotMatch(r.text, /^next: archived/m);
    assert.match(r.text, /^next: search\(/m);
  });

  it('never asks about what is private', async () => {
    const t = setup([]);
    for (const u of ['http://127.0.0.1/a', 'http://wiki/a', 'https://wiki.corp/a', 'https://a:b@gov.example.org/', 'https://gov.example.org/reset?token=abc', 'https://docs.example.org/d/1AbCdEf2GhIjKl3MnOpQr/edit', 'https://gov.example.org/i/3f2df146-428a-443e-a8e4-9bb5b809e3a6']) {
      assert.ok(notPublic(u), u);
      assert.equal((await run(t.rt, `archived('${u}')`)).ok, false, u);
      assert.doesNotMatch((await run(t.rt, `open('${u}')`)).text, /archived\(\)/, u);
    }
    assert.deepEqual(t.archive(), []);
    for (const u of [PAGE, 'https://news.example.org/2026/12/25/what-the-new-2026-passport-rules-mean', 'https://news.example.org/a?id=4711']) assert.equal(notPublic(u), undefined, u);
    // the results of a search are nothing a copy has
    assert.doesNotMatch((await run(t.rt, "open('https://gov.example.org/find?q=passport')")).text, /archived\(\)/);
  });

  it('a site that may not be opened is not read by way of its copy', async () => {
    const t = setup([HEAD, row('20260526062644', PAGE)], { 20260526: GUIDE }, { deny: ['gov.example.org'] });
    assert.equal((await run(t.rt, `archived('${PAGE}')`)).ok, false);
    assert.deepEqual(t.archive(), []);
  });

  it('the age is in words', () => {
    const now = Date.UTC(2026, 11, 25, 12);
    for (const [at, said] of [['20261225', 'today'], ['20261224', '1 day ago'], ['20260526', '7 months ago'], ['20161113', '10 years ago']]) assert.match(copyNote(`https://web.archive.org/web/${at}000000if_/https://a.example/`, now)!, new RegExp(`\\(${said}\\)`));
    assert.equal(copyNote('https://a.example/'), undefined);
  });
});
