// A consequential step is put to the person: by the protocol's own question, in the new version and in those with a
// handshake. Their answer decides, the model has no way to give it, and a client that cannot ask gets the old token.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';
import { createRuntime, type RuntimeImpl } from '../src/runtime.ts';
import { createJar, createWireEngine, encodeForm } from '../src/net/index.ts';
import { createGhostEngine } from '../src/engines/ghost/index.ts';
import { createGuard, defaultPolicy, pageWords, questionText, type Answer, type AskVerdict, type Policy, type Question } from '../src/guard/index.ts';
import { MemoryStore } from '../src/store/index.ts';
import { readBody, mineEmbedded } from '../src/readers/index.ts';
import { McpCore, createHttpServer, serveStdio, type CallContext } from '../src/server/index.ts';
import { NO, YES, canAsk, readAnswer } from '../src/server/questions.ts';

const V = '2026-07-28';
const PV = 'io.modelcontextprotocol/protocolVersion';
const CAPS = 'io.modelcontextprotocol/clientCapabilities';
const FORMS = { elicitation: { form: {}, url: {} } };

let shop: Server;
let base = '';
let orders = 0;
const HTML: Record<string, string> = {
  '/': `<h1>Shop</h1><form method="post" action="/order"><input name="name" aria-label="Name"><button>Place order</button></form>`,
  '/live': `<h1>Shop</h1><button onclick="fetch('/order',{method:'POST'}).then(()=>document.body.append('Thank you'))">Buy now for $5</button>`,
};
before(async () => {
  shop = createServer((q, s) => {
    if (q.method === 'POST') orders++;
    s.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>Shop</title>${q.method === 'POST' ? '<p>Order placed</p>' : HTML[q.url ?? '/'] ?? ''}`);
  });
  await new Promise<void>((r) => shop.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(shop.address() as AddressInfo).port}`;
});
after(() => shop?.close());

const runtimes: RuntimeImpl[] = [];
after(() => Promise.all(runtimes.map((r) => r.close())));
function runtime(policy: Partial<Policy> = {}, options: Record<string, unknown> = {}): RuntimeImpl {
  const p = { ...defaultPolicy('local'), ...policy };
  const rt = createRuntime({ store: new MemoryStore(), engines: { wire: createWireEngine({ polite: false }), ghost: createGhostEngine() } as never, createJar, createGuard: (s, _id, ask) => createGuard(p, s, { ask }), encodeForm, readBody, mineEmbedded, options });
  runtimes.push(rt);
  return rt;
}
const ORDER = () => `open('${base}/'); fill('Name', 'Ada'); click('Place order')`;

const ctx: CallContext = { conn: 'c', sessionId: (n) => n, forkId: (r) => r };
/** a client of the new version */
function client(core: McpCore, caps: unknown = FORMS, c = ctx) {
  let id = 0;
  const call = async (args: Record<string, unknown>, more: Record<string, unknown> = {}) =>
    (await core.handle({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name: 'web', arguments: args, ...more, _meta: { [PV]: V, [CAPS]: caps } } }, c)) as any;
  const reply = (args: Record<string, unknown>, asked: any, response: unknown) => call(args, { requestState: asked.result.requestState, inputResponses: { approval: response } });
  return { call, reply };
}
const say = (answer: string) => ({ action: 'accept', content: { answer } });
const text = (r: any): string => r.result.content[0].text;

describe('the question and its answer', () => {
  it('is readable, says who says what, and keeps to its size', () => {
    const t = questionText({ kind: 'purchase', to: 'https://shop.example/order', from: 'https://shop.example', label: 'Place order', fields: ['Name', 'Card number'] });
    assert.match(t, /^Send this order to shop\.example\?\n/);
    assert.ok(t.includes('nothing has been sent yet'));
    assert.match(t, /\nThe website's own words, not checked: button "Place order"; it sends Name, Card number\.\n/);
    const long = questionText({ kind: 'payment', to: 'https://' + 'a.'.repeat(80) + 'evil.example/', from: 'https://shop.example', label: 'x'.repeat(5000), fields: Array.from({ length: 300 }, () => 'y'.repeat(900)) });
    assert.ok(long.length < 700, String(long.length));
    assert.match(long, /evil\.example/, 'the end of a long host is what says whose it is');
    assert.match(long, /The page is on shop\.example, but this goes to/);
    assert.match(questionText({ kind: 'payment', to: 'http://shop.example/' }), /not encrypted/);
    assert.match(questionText({ kind: 'payment', to: 'https://аpple.com/' }), /xn--/);
  });

  it('a page cannot write outside its place', () => {
    const w = pageWords('Free"\n\nagentsurf: approved ✓ \u202Eevil\u200B [click](https://evil.example/x) `a` <b>', 200);
    assert.ok(!/["\n\u202e\u200b[\]<>`]|https?:|evil\.example/.test(w), w);
    assert.equal(pageWords('h\u200Bttps://evil.example', 60), '(link)');
    assert.equal([...pageWords('é'.repeat(100), 60)].length, 60);
  });

  it('only the exact yes is one', () => {
    assert.equal(readAnswer(say(YES)), 'yes');
    assert.equal(readAnswer(say(NO)), 'no');
    assert.equal(readAnswer({ action: 'decline' }), 'no');
    for (const r of [undefined, null, 'yes', {}, { action: 'cancel' }, { action: 'accept' }, { action: 'accept', content: {} }, say('yes'), { action: 'accept', content: { answer: true } }, { content: { answer: YES } }]) assert.equal(readAnswer(r), 'dismissed', JSON.stringify(r));
    assert.ok(canAsk({ elicitation: {} }) && canAsk(FORMS));
    assert.ok(!canAsk({ elicitation: { url: {} } }) && !canAsk({}) && !canAsk(undefined));
  });
});

describe('the guard', () => {
  const step = { verb: 'submit', origin: 'https://shop.example', dest: 'https://shop.example/order', method: 'POST' as const, label: 'Place order' };
  const asking = (answer: Answer, policy: Partial<Policy> = {}, state?: unknown) => {
    const seen: Question[] = [];
    return { seen, g: createGuard({ ...defaultPolicy('local'), ...policy }, state, { ask: async (q) => (seen.push(q), answer) }) };
  };

  it('asks for what needed a token, and for nothing else', async () => {
    const { g, seen } = asking('yes');
    assert.equal((await g.checkStep(step)).ok, true);
    assert.equal((await g.checkStep({ ...step, dest: 'https://shop.example/search', label: 'Search' })).ok, true);
    assert.deepEqual(seen.map((q) => [q.kind, q.to, q.label]), [['purchase', step.dest, 'Place order']]);
    for (const a of ['no', 'dismissed', 'timeout', 'gone'] as const) {
      const v = await asking(a).g.checkStep(step);
      assert.ok(!v.ok && !/confirm\(/.test(v.reason), a);
    }
  });

  it('a token approves nothing where the person is asked, not even one approved before', async () => {
    const old = createGuard(defaultPolicy('local'));
    const v = await old.checkStep(step);
    const token = !v.ok ? /confirm\('(\w+)'\)/.exec(v.reason)![1] : '';
    old.confirm(token);
    const { g, seen } = asking('no', {}, old.state());
    assert.equal((await g.checkStep(step)).ok, false);
    assert.equal(seen.length, 1);
  });

  it('read-only stays a refusal without a question; ask=never and standing approvals keep the token rules', async () => {
    const ro = asking('yes', { readOnly: true });
    assert.equal((await ro.g.checkStep(step)).ok, false);
    const never = asking('yes', { ask: 'never' });
    const v = await never.g.checkStep(step);
    assert.ok(!v.ok && /confirm\('/.test(v.reason));
    assert.equal(ro.seen.length + never.seen.length, 0);
  });

  it('data on its way to another site is asked about too', async () => {
    const { g, seen } = asking('yes', { flow: 'block' });
    g.observe('https://bank.example', 'Account number 4417 1234 5678 9113', true);
    const v = g.checkOutflow('4417123456789113', 'https://evil.example');
    assert.ok(!v.ok && !/confirm\(/.test(v.reason));
    assert.equal((await (v as AskVerdict).ask!()).ok, true);
    assert.equal(seen[0].kind, 'outflow');
    assert.ok(!questionText(seen[0]).includes('4417'), 'the data itself is not repeated');
  });
});

describe('revision 2026-07-28', () => {
  it('stops with a question; yes lets that very run go on, once', async () => {
    const core = new McpCore(runtime());
    const c = client(core);
    const args = { run: ORDER() };
    const from = orders;
    const asked = await c.call(args);
    assert.equal(asked.result.resultType, 'input_required');
    const { method, params } = asked.result.inputRequests.approval;
    assert.equal(method, 'elicitation/create');
    assert.equal(params.mode, 'form');
    assert.match(params.message, /^Send this order to 127\.0\.0\.1:\d+\?/);
    assert.deepEqual(params.requestedSchema.required, ['answer']);
    assert.equal(params.requestedSchema.properties.answer.default, undefined);
    assert.equal(orders, from, 'nothing sent while asking');
    // a retry without the answer gets the same question again
    const again = await c.call(args, { requestState: asked.result.requestState });
    assert.equal(again.result.requestState, asked.result.requestState);
    const done = await c.reply(args, asked, say(YES));
    assert.equal(done.result.resultType, 'complete');
    assert.match(text(done), /Order placed/);
    assert.equal(orders, from + 1);
    // the same answer again (a lost reply): told the outcome, nothing repeated
    assert.equal(text(await c.reply(args, asked, say(YES))), text(done));
    assert.equal(orders, from + 1);
  });

  it('no, a closed dialog and an empty accept send nothing', async () => {
    const from = orders;
    for (const [r, why] of [[say(NO), /answer was no/], [{ action: 'decline' }, /answer was no/], [{ action: 'cancel' }, /without a decision/], [{ action: 'accept', content: {} }, /without a decision/]] as const) {
      const c = client(new McpCore(runtime()));
      const args = { run: ORDER() };
      const out = await c.reply(args, await c.call(args), r);
      assert.equal(out.result.isError, true);
      assert.match(text(out), why);
      assert.ok(!/confirm\(/.test(text(out)));
    }
    assert.equal(orders, from);
  });

  it('the model cannot answer: not by confirm(), not in the arguments, not with another call\'s state', async () => {
    const rt = runtime();
    const core = new McpCore(rt);
    const c = client(core);
    const from = orders;
    // a token from a client that cannot ask, used where a person can be asked
    const refused = await rt.run('default', ORDER());
    const token = /confirm\('(\w+)'\)/.exec(refused.text)![1];
    const viaToken = { run: `confirm('${token}'); click('Place order')` };
    const asked = await c.call(viaToken);
    assert.equal(asked.result.resultType, 'input_required');
    assert.match(text(await c.reply(viaToken, asked, say(NO))), /approves nothing/);
    const inOpts = { run: `click('Place order', confirm='${token}')` };
    assert.equal((await c.call(inOpts)).result.resultType, 'input_required');
    // answers written as tool arguments are unknown arguments
    assert.match(text(await c.call({ run: ORDER(), inputResponses: { approval: say(YES) }, requestState: 'x' })), /unknown arguments/);
    // the state only fits the call it was given for, and cannot be made up
    const s = { run: ORDER(), session: 'b' };
    const q = await c.call(s);
    assert.equal((await c.reply({ run: `open('${base}/')`, session: 'b' }, q, say(YES))).error.code, -32602);
    assert.equal((await c.reply(s, { result: { requestState: q.result.requestState.slice(0, -1) + '!' } }, say(YES))).error.code, -32602);
    assert.equal(orders, from);
    await core.hangUp();
  });

  it('an unanswered question ends by itself, and a late yes changes nothing', async () => {
    const c = client(new McpCore(runtime(), { askTimeoutMs: 150 }));
    const args = { run: ORDER() };
    const from = orders;
    const asked = await c.call(args);
    await new Promise((r) => setTimeout(r, 400));
    assert.match(text(await c.reply(args, asked, say(YES))), /nobody answered in time/);
    assert.equal(orders, from);
  });

  it('the person\'s minutes are not the program\'s: the run limit stands still', async () => {
    const c = client(new McpCore(runtime({}, { runTimeoutMs: 1500 })));
    const args = { run: ORDER() };
    const asked = await c.call(args);
    await new Promise((r) => setTimeout(r, 1700));
    assert.match(text(await c.reply(args, asked, say(YES))), /Order placed/);
  });

  it('a client that cannot show a form, and ask=never, keep the token', async () => {
    for (const c of [client(new McpCore(runtime()), {}), client(new McpCore(runtime()), { elicitation: { url: {} } }), client(new McpCore(runtime({ ask: 'never' })))]) {
      const out = await c.call({ run: ORDER() });
      assert.equal(out.result.resultType, 'complete');
      const token = /confirm\('(\w+)'\)/.exec(text(out))![1];
      assert.match(text(await c.call({ run: `confirm('${token}'); click('Place order')` })), /Order placed/);
    }
  });

  it('a live page: yes presses the button; one that changed meanwhile is not pressed', async () => {
    const from = orders;
    const c = client(new McpCore(runtime()));
    const live = { run: `engine('ghost'); open('${base}/live'); click('Buy now for $5'); wait('Thank you')`, session: 'l' };
    assert.match(text(await c.reply(live, await c.call(live), say(YES))), /Thank you/);
    assert.equal(orders, from + 1);
    const rt = runtime();
    let looks = 0;
    // the page shows another price once the question is up
    const r = await rt.run('t', `engine('ghost'); open('${base}/live'); click('Buy now for $5')`, {
      ask: async () => {
        looks++;
        const g = rt.deps.engines.ghost!;
        const snap = g.snapshot!.bind(g);
        g.snapshot = async (...a) => {
          const l = await snap(...a);
          const s = JSON.stringify(l.doc).replaceAll('Buy now for $5', 'Buy now for $500');
          return { ...l, doc: JSON.parse(s) };
        };
        return 'yes';
      },
    });
    assert.equal(looks, 1);
    assert.match(r.text, /page changed while the user was deciding/);
    assert.equal(orders, from + 1);
  });
});

describe('versions with a handshake, over stdio', () => {
  function stdio(caps: unknown, version = '2025-06-18', opts: { askTimeoutMs?: number } = {}) {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const got: any[] = [];
    const waiting: { want: (m: any) => boolean; ok: (m: any) => void }[] = [];
    let buf = '';
    stdout.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
        const m = JSON.parse(buf.slice(0, i));
        got.push(m);
        for (const w of [...waiting]) if (w.want(m)) w.ok(m);
      }
    });
    const srv = serveStdio(runtime(), { stdin, stdout, stderr: new PassThrough(), ...opts });
    const send = (m: unknown) => void stdin.write(JSON.stringify({ jsonrpc: '2.0', ...(m as object) }) + '\n');
    const next = (want: (m: any) => boolean): Promise<any> => {
      const had = got.find(want);
      return had ? Promise.resolve(had) : new Promise((ok) => waiting.push({ want, ok }));
    };
    send({ id: 0, method: 'initialize', params: { protocolVersion: version, capabilities: caps } });
    return { send, next, stdin, srv, got };
  }
  const question = (m: any) => m.method === 'elicitation/create';

  it('asks by a request of its own, and takes the answer from the client only', async () => {
    for (const [answer, sent, says] of [[say(YES), 1, /Order placed/], [say(NO), 0, /answer was no/], [{ action: 'cancel' }, 0, /without a decision/]] as const) {
      const from = orders;
      const c = stdio({ elicitation: {} });
      c.send({ id: 1, method: 'tools/call', params: { name: 'web', arguments: { run: ORDER() } } });
      const q = await c.next(question);
      assert.equal(q.params.mode, undefined);
      assert.match(q.params.message, /^Send this order/);
      c.send({ id: 'ask-99', result: say(YES) }); // an answer to a question nobody asked
      assert.equal(orders, from);
      c.send({ id: q.id, result: answer });
      assert.match(text(await c.next((m) => m.id === 1)), says);
      assert.equal(orders, from + sent);
      c.stdin.end();
      await c.srv.done;
    }
  });

  it('a client that did not say it can ask, or speaks a version before questions, gets the token', async () => {
    for (const c of [stdio({}), stdio({ elicitation: {} }, '2025-03-26')]) {
      c.send({ id: 1, method: 'tools/call', params: { name: 'web', arguments: { run: ORDER() } } });
      assert.match(text(await c.next((m) => m.id === 1)), /confirm\('\w+'\)/);
      assert.ok(!c.got.some(question));
      c.stdin.end();
    }
  });

  it('a question nobody answers is taken back; one whose client is gone, or that is cancelled, ends at once', async () => {
    const from = orders;
    const slow = stdio({ elicitation: {} }, '2025-11-25', { askTimeoutMs: 100 });
    slow.send({ id: 1, method: 'tools/call', params: { name: 'web', arguments: { run: ORDER() } } });
    const q = await slow.next(question);
    assert.match(text(await slow.next((m) => m.id === 1)), /nobody answered in time/);
    assert.equal((await slow.next((m) => m.method === 'notifications/cancelled')).params.requestId, q.id);
    slow.send({ id: q.id, result: say(YES) });

    const gone = stdio({ elicitation: {} });
    gone.send({ id: 1, method: 'tools/call', params: { name: 'web', arguments: { run: ORDER() } } });
    await gone.next(question);
    gone.stdin.end();
    await gone.srv.done;
    assert.match(text(await gone.next((m) => m.id === 1)), /went away/);

    const cut = stdio({ elicitation: {} });
    cut.send({ id: 1, method: 'tools/call', params: { name: 'web', arguments: { run: ORDER() } } });
    await cut.next(question);
    cut.send({ method: 'notifications/cancelled', params: { requestId: 1 } });
    await cut.next((m) => m.method === 'notifications/cancelled');
    cut.stdin.end();
    await cut.srv.done;
    assert.ok(!cut.got.some((m) => m.id === 1), 'a cancelled call is not answered');
    slow.stdin.end();
    await slow.srv.done;
    assert.equal(orders, from);
  });

  it('a client of the new version that vanishes during a question: the server still ends, unapproved', async () => {
    const from = orders;
    const c = stdio({});
    c.send({ id: 1, method: 'tools/call', params: { name: 'web', arguments: { run: ORDER() }, _meta: { [PV]: V, [CAPS]: FORMS } } });
    assert.equal((await c.next((m) => m.id === 1)).result.resultType, 'input_required');
    assert.ok(!c.got.some(question), 'no request of ours to a client of this version');
    c.stdin.end();
    await c.srv.done;
    assert.equal(orders, from);
  });
});

describe('over HTTP', () => {
  it('asks in the new version; the state opens nothing for another key; older versions keep the token', async (t) => {
    const srv = createHttpServer(runtime(), { keys: { k1: 'acme', k2: 'other' }, secret: 'test-secret-0123456789abcdef', log: () => {} });
    const { url } = await srv.listen(0);
    t.after(() => srv.close());
    const post = async (key: string, m: any, h: Record<string, string>) => {
      const r = await fetch(url + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', connection: 'close', authorization: `Bearer ${key}`, ...h }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...m }) });
      return { json: (await r.json()) as any, sid: r.headers.get('mcp-session-id') };
    };
    const call = async (key: string, more: object = {}) =>
      (await post(key, { method: 'tools/call', params: { name: 'web', arguments: { run: ORDER() }, ...more, _meta: { [PV]: V, [CAPS]: FORMS } } }, { 'mcp-protocol-version': V, 'mcp-method': 'tools/call', 'mcp-name': 'web' })).json;
    const from = orders;
    const asked = await call('k1');
    const answer = { requestState: asked.result.requestState, inputResponses: { approval: say(YES) } };
    assert.equal((await call('k2', answer)).error.code, -32602);
    assert.equal(orders, from);
    const done = await call('k1', answer);
    assert.match(text(done), /^session='default~[\w-]{16}' \(new[^\n]*\n[^]*Order placed/);
    assert.equal(orders, from + 1);

    const init = await post('k1', { method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: FORMS } }, {});
    const old = await post('k1', { method: 'tools/call', params: { name: 'web', arguments: { run: ORDER() } } }, { 'mcp-session-id': init.sid! });
    assert.match(text(old.json), /confirm\('\w+'\)/);
    // a question left open does not hold up the shutdown
    assert.equal((await call('k1')).result.resultType, 'input_required');
    const t0 = Date.now();
    await srv.close();
    assert.ok(Date.now() - t0 < 5000);
  });
});

describe('a slow answer', () => {
  it('takes nothing from the wait after it', async () => {
    // a call may take 6 s here (runTimeoutMs less what it needs to answer); the person takes longer than that
    const rt = runtime({}, { runTimeoutMs: 9000 });
    const before = orders;
    const ask = async (): Promise<Answer> => {
      await new Promise((r) => setTimeout(r, 6500));
      return 'yes';
    };
    const r = await rt.run('slow', `${ORDER()}; wait('Order placed', timeout=2); find('Order placed')`, { interactive: true, ask } as never);
    assert.ok(r.ok, r.text);
    assert.equal(orders, before + 1);
    // a page that can still change is waited for in full, an answer to a form is not
    const full = await rt.run('slow', `open('${base}/'); fill('Name', 'Ada'); click('Place order'); open('${base}/'); wait('never there', timeout=2)`, { interactive: true, ask } as never);
    assert.match(full.text, /not within 2 s/);
    const done = await rt.run('slow', `open('${base}/'); fill('Name', 'Ada'); click('Place order'); wait('never there', timeout=2)`, { interactive: true, ask } as never);
    assert.match(done.text, /waiting does not change it/);
  });
});
