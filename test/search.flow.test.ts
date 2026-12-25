// What search() sends where: the words are checked like those of open() and fill() before they go to a site, a refused
// search goes nowhere else, and the web is not asked ahead of a private site's own search.
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRuntime } from '../src/runtime.ts';
import { parseHtml } from '../src/index.ts';
import { createJar, encodeForm } from '../src/net/index.ts';
import { createGuard, defaultPolicy } from '../src/guard/index.ts';
import { MemoryStore } from '../src/store/index.ts';
import { toBlocks } from '../src/search/index.ts';
import type { AskingRunOptions, AskPerson } from '../src/guard/ask.ts';
import type { Engine, SessionCtx } from '../src/types.ts';

const MAIL = 'ada.lovelace@private.example';
/** a public address, so that nothing here waits for a name to be looked up; the engine is a fake one */
const SITE = 'https://93.184.216.34';
const FORM = '<main><form action="/search"><input type="search" name="q"></form><p>home</p></main>';

function setUp(o: { body?: string; slow?: () => Promise<void>; ask?: AskPerson } = {}) {
  const asked: string[] = [];
  const opened: string[] = [];
  const wire = {
    tier: 'wire', available: async () => true, close: async () => {}, release: async () => {}, live: () => false,
    async open(c: SessionCtx, req: { url: string }) {
      opened.push(req.url);
      const u = new URL(req.url);
      const mail = u.hostname === 'mail.example';
      if (mail) c.jar.setFromHeaders(req.url, ['sid=1; Path=/']);
      const q = u.searchParams.get('q');
      if (q) await o.slow?.();
      const body = mail ? `<main><p>${MAIL} wrote to you</p></main>` : q ? `<main><h1>Results for ${q}</h1><a href="/a">${q} one</a> <a href="/b">${q} two</a></main>` : (o.body ?? FORM);
      return { url: req.url, status: 200, method: 'GET', contentType: 'text/html', bytes: 1, ms: 1, headers: {}, doc: parseHtml(`<!doctype html><title>t</title>${body}`) };
    },
  } as unknown as Engine;
  const policy = { ...defaultPolicy('local'), flow: 'block' as const };
  const rt = createRuntime({
    store: new MemoryStore(), engines: { wire: wire as never }, createJar, createGuard: (st, _id, ask) => createGuard(policy, st, { ask }), encodeForm,
    search: async (q) => (asked.push(q), { results: [], used: [], failed: [] }), searchBlocks: (rs, q) => toBlocks(rs, q),
  });
  const go = async (program: string) => rt.run('s', program, { interactive: true, ...(o.ask ? { ask: o.ask } : {}) } as AskingRunOptions);
  return { go, asked, sent: () => opened.filter((u) => u.includes('ada.lovelace')), close: () => rt.close() };
}

describe('the words of a search', () => {
  for (const [what, body] of [['by its form', FORM], ['on a page without a box', '<main><p>home</p></main>']] as const) {
    it(`shown on another site are not taken to this one, ${what}, nor to the web afterwards`, async () => {
      mock.timers.enable({ apis: ['setTimeout'] });
      try {
        const s = setUp({ body });
        await s.go("open('https://mail.example/'); view()");
        await s.go(`open('${SITE}/')`);
        const r = await s.go(`search('${MAIL}')`);
        assert.match(r.text, /✗ search\(.* — data going to https:\/\/93\.184\.216\.34 contains an e-mail address shown to you on https:\/\/mail\.example/);
        mock.timers.tick(20_000);
        await new Promise((ok) => setImmediate(ok));
        assert.deepEqual([s.sent(), s.asked], [[], []]);
        const token = /confirm\('(\w+)'\)/.exec(r.text)![1];
        const yes = await s.go(`confirm('${token}'); search('${MAIL}')`);
        if (body === FORM) assert.ok(yes.ok && s.sent().length === 1, yes.text);
        else assert.ok(!/✗/.test(yes.text), 'one approval is enough for all the ways one search() tries');
        await s.close();
      } finally {
        mock.timers.reset();
      }
    });
  }
  it('go nowhere while the user is being asked, and nowhere after a no', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let answer: (a: 'no') => void = () => {};
      const s = setUp({ body: '<main><p>home</p></main>', ask: () => new Promise((ok) => (answer = ok)) });
      await s.go("open('https://mail.example/'); view()");
      await s.go(`open('${SITE}/')`);
      let text = '';
      const run = s.go(`search('${MAIL}')`).then((r) => (text = r.text));
      for (let i = 0; i < 20; i++) {
        mock.timers.tick(1000);
        await new Promise((ok) => setImmediate(ok));
      }
      assert.deepEqual([text, s.sent(), s.asked], ['', [], []]);
      answer('no');
      await run;
      assert.match(text, /the answer was no, so it was not done/);
      mock.timers.tick(20_000);
      await new Promise((ok) => setImmediate(ok));
      assert.deepEqual([s.sent(), s.asked], [[], []]);
      await s.close();
    } finally {
      mock.timers.reset();
    }
  });
  it('stay on a private site while its own search may still answer; a public one has the web asked beside it', async () => {
    const ask = async (site: string) => {
      const s = setUp({ slow: () => new Promise((ok) => setTimeout(ok, 5300)) });
      const r = await s.go(`open('${site}'); search('salary')`);
      assert.match(r.text, /searched this site/);
      await s.close();
      return s.asked;
    };
    assert.deepEqual(await Promise.all([ask('http://192.168.1.5/'), ask('http://203.0.113.7.example/')]), [[], ['salary site:203.0.113.7.example']]);
  });
});
