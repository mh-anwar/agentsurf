// The page around a thin answer (src/around.ts): when an agent's call ends in a look that found little, the page follows
// in the same reply. Once per page, within the budget, and only from what the session already holds.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentsurf } from '../src/index.ts';
import type { RuntimeImpl } from '../src/runtime.ts';
import { estimateTokens } from '../src/tokens.ts';

const html = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body><nav><a href="/">Home</a></nav><main>${body}</main></body></html>`;
const long = Array.from({ length: 200 }, (_, i) => `<p>Paragraph ${i} tells about the river, its bridges and the mills beside them.</p>`).join('');
const PAGES: Record<string, string> = {
  '/specs': html('Specs', `<p>Ticker line above the title</p><h1>Lamp specs</h1><h2>Weight</h2><p>1.4 kg</p><h2>Colours</h2><p>Teal and <a href="/amber">amber</a></p>`),
  '/long': html('Long', `<h1>The river</h1><p>One zebra.</p>${long}`),
  '/wordy': html('Wordy', `<h1>Mills</h1>${long}`),
  '/list': html('List', `<p>Shop</p><h1>Things</h1><ul>${['Desk lamp', 'Floor lamp', 'Rug', 'Kettle', 'Mug'].map((x, i) => `<li><a href="/i${i}">${x}</a> $${i + 4}.00</li>`).join('')}</ul>`),
  '/amber': html('Amber', '<h1>Amber</h1><p>A warm yellow.</p>'),
};

describe('the page around a thin answer', () => {
  let server: Server;
  let base = '';
  let hits = 0;
  let rt: RuntimeImpl;
  let off: RuntimeImpl;
  let n = 0;
  before(async () => {
    server = createServer((q, r) => {
      hits++;
      const body = PAGES[new URL(q.url!, 'http://x').pathname];
      r.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }).end(body ?? 'no');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const env = { ...process.env, AGENTSURF_ALLOW_PRIVATE: '1' };
    rt = await createAgentsurf({ store: 'memory:', atlas: false, env });
    off = await createAgentsurf({ store: 'memory:', atlas: false, env: { ...env, AGENTSURF_AROUND: '0' } });
  });
  after(async () => {
    await Promise.all([rt.close(), off.close()]);
    server.close();
  });
  const ask = async (program: string, o: { s?: string; budget?: number; interactive?: boolean; on?: RuntimeImpl } = {}) =>
    (await (o.on ?? rt).run(o.s ?? `a${++n}`, program.replaceAll('$U', base), { interactive: o.interactive ?? true, budget: o.budget })).text;

  it('a find() with a short answer brings the page, from its title on, with links that can be clicked', async () => {
    const s = 'hit';
    const text = await ask("open('$U/specs'); find('weight')", { s });
    assert.match(text, /1 match for 'weight'/);
    assert.match(text, /The page:\nSpecs — http/);
    assert.match(text, /Teal and \[amber\]\d+/);
    assert.doesNotMatch(text.split('The page:')[1], /Ticker line/);
    const link = /\[amber\](\d+)/.exec(text)![1];
    assert.match(await ask(`click(${link})`, { s }), /A warm yellow/);
  });

  it('a miss brings it too, once: the first lines are not shown twice', async () => {
    const text = await ask("open('$U/specs'); find('voltage')");
    assert.match(text, /no match for 'voltage' on this page/);
    assert.doesNotMatch(text, /The page starts:/);
    assert.equal(text.split('1.4 kg').length, 2);
  });

  it('nothing is fetched for it', async () => {
    const s = 'net';
    await ask("open('$U/specs')", { s });
    const before = hits;
    await ask("find('weight')", { s });
    assert.equal(hits, before);
  });

  it('is bounded, says that more follows, and read() goes on from there', async () => {
    const s = 'long';
    const text = await ask("open('$U/long'); find('zebra')", { s });
    assert.ok(estimateTokens(text) < 1100, `${estimateTokens(text)} tokens`);
    assert.match(text, /more lines: read\(\) continues/);
    const last = Number([...text.matchAll(/Paragraph (\d+)/g)].at(-1)![1]);
    assert.equal(Number(/Paragraph (\d+)/.exec(await ask('read()', { s }))![1]), last + 1);
    const small = await ask("open('$U/long'); find('zebra')", { budget: 500 });
    assert.ok(estimateTokens(small) < 560, `${estimateTokens(small)} tokens`);
    assert.doesNotMatch(await ask("open('$U/long'); find('zebra')", { budget: 250 }), /The page:/);
  });

  it('once per page, and not when the page has been read', async () => {
    const s = 'once';
    assert.match(await ask("open('$U/long'); find('zebra')", { s }), /The page:/);
    assert.doesNotMatch(await ask("find('zebra')", { s }), /The page:/);
    assert.doesNotMatch(await ask("open('$U/specs'); read(); find('weight')"), /The page:/);
  });

  it('an answer of some length stands alone, and so does a look that is not the last step', async () => {
    assert.doesNotMatch(await ask("open('$U/wordy'); find('river')"), /The page:/);
    assert.doesNotMatch(await ask("open('$U/specs'); find('weight'); links('amber')"), /The page:/);
    assert.match(await ask("open('$U/specs'); links('violet')"), /The page:/);
    assert.doesNotMatch(await ask("open('$U/specs'); links('amber')"), /The page:/);
  });

  it('records() that lists some stands alone; one that found none brings the page', async () => {
    assert.doesNotMatch(await ask("open('$U/list'); records('lamp')"), /The (?:whole )?page:/);
    assert.match(await ask("open('$U/list'); records('zebra')"), /0 records[^]*The page:[^]*Desk lamp/);
  });

  it('only for an agent, and AGENTSURF_AROUND=0 turns it off', async () => {
    assert.doesNotMatch(await ask("open('$U/specs'); find('weight')", { interactive: false }), /The page:/);
    assert.doesNotMatch(await ask("open('$U/specs'); find('weight')", { on: off }), /The page:/);
    assert.match(await ask("open('$U/specs'); find('voltage')", { on: off }), /The page starts:/);
  });
});
