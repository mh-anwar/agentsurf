// Throttling, route() chaos, perf() and its budgets, and `agentsurf test` under conditions, in real Chromium against a
// local site. Times are only compared with bounds the emulation itself guarantees (a delay of N ms takes at least N ms)
// or with the same measurement unthrottled, never with how fast this machine is.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentsurf } from '../src/index.ts';
import { testCommand } from '../src/test/cli.ts';

// a page that retries its request on a timer, reports offline, shifts its layout once and blocks once
const SHOP = `<title>Shop</title><style>@font-face{font-family:f;src:url(/f.woff2)}body{font-family:f}</style><h1 id=big style="font-size:60px">Big sale today</h1><div id=ad></div><p id=b style="height:200px;background:#eee">Banner</p>
<button id=l onclick="tries=0;load()">Load cart</button><button id=s onclick="const t=performance.now();while(performance.now()-t<200);o.textContent='slow done'">Slow one</button><div id=o>idle</div><div id=n></div>
<script>
let tries=0;
async function load(){try{const r=await fetch('/api/cart?'+tries);if(!r.ok)throw 0;o.textContent='cart:'+await r.text()+' after '+tries}catch{tries++;if(tries<5)setTimeout(load,400);else o.textContent='gave up'}}
addEventListener('offline',()=>{n.textContent='You are offline'});
setTimeout(()=>{ad.style.height='300px'},150);
</script><script src=/app.js></script>`;
// three requests one after the other: over 6 s on slow3g
const CHAIN = `<title>Chain</title><h1>Chain</h1><div id=o>loading</div><script>(async()=>{for(const i of [1,2])await fetch('/api/cart?c'+i);o.textContent='all here'})()</script>`;
const FRAME = `<title>F</title><script>onmessage=async e=>{const t=performance.now();await(await fetch('/blob',{cache:'no-store'})).text();e.source.postMessage(Math.round(performance.now()-t),'*')}</script>`;
const WORKER = `onmessage=async()=>{const t=performance.now();await(await fetch('/blob',{cache:'no-store'})).text();postMessage(Math.round(performance.now()-t))}`;

let server: Server;
let base = '';
let port = 0;
let dir = '';
let rt: Awaited<ReturnType<typeof createAgentsurf>>;
const hits: { url: string; at: number }[] = [];

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'aw-cond-'));
  server = createServer((q, s) => {
    const url = q.url ?? '/';
    hits.push({ url, at: Date.now() });
    const send = (type: string, body: string | Buffer) => {
      s.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
      s.end(body);
    };
    if (url.startsWith('/api/cart')) return send('text/plain', 'real');
    if (url === '/blob') return send('text/plain', 'x'.repeat(50_000));
    if (url === '/app.js') return send('text/javascript', `function hydrate(){const t=performance.now();while(performance.now()-t<250);}setTimeout(hydrate,300);/*${'y'.repeat(40_000)}*/`);
    if (url === '/w.js') return send('text/javascript', WORKER);
    if (url === '/f.woff2') return send('font/woff2', readFileSync(new URL('./fixtures/square.woff2', import.meta.url)));
    send('text/html', url === '/frame' ? FRAME : url === '/chain' ? CHAIN : url === '/plain' ? '<title>Plain</title><h1>Plain</h1>' : SHOP);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  rt = await createAgentsurf({ store: 'memory:', ghost: false, env: { AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0' } });
});

after(async () => {
  await rt.close?.();
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const go = (session: string, program: string) => rt.run(session, program).then((r) => r.text);
const open = (path = '/plain') => `open('${base}${path}'); engine('chrome')`;
const num = (t: string) => Number(/(?:^|\n)(\d+)(?:\n|$)/.exec(t)?.[1]);

describe('throttling has an effect', { concurrency: false }, () => {
  const blob = "js('const t=performance.now();await(await fetch(\"/blob\",{cache:\"no-store\"})).text();return Math.round(performance.now()-t)')";
  const worker = "js('const w=new Worker(\"/w.js\");return await new Promise(r=>{w.onmessage=e=>r(e.data);w.postMessage(1)})')";
  const frame = () => `js('const f=document.createElement("iframe");f.src="http://localhost:${port}/frame";document.body.append(f);await new Promise(r=>f.onload=r);return await new Promise(r=>{onmessage=e=>r(e.data);f.contentWindow.postMessage(1,"*")})')`;

  it('a link of your own: the open page, a cross-origin frame, a worker, a later tab; then off again', async () => {
    const fast = num(await go('t1', `${open()}; ${blob}`));
    // 50 KB at 400 kbps is 1 s, plus 300 ms
    const t = await go('t1', `emulate(latency=300, down='400kbps', up='400kbps'); ${blob}`);
    assert.match(t, /emulating 400 kbps down \/ 400 kbps up \/ 300 ms latency/);
    assert.ok(num(t) >= 1100, `open page: ${num(t)} ms (unthrottled ${fast})`);
    const f = num(await go('t1', frame()));
    assert.ok(f >= 1100, `cross-origin frame: ${f} ms`);
    const w = num(await go('t1', worker));
    assert.ok(w >= 1100, `worker: ${w} ms`);
    const tab = num(await go('t1', `tab('new', '${base}/plain'); ${blob}`));
    assert.ok(tab >= 1100, `new tab: ${tab} ms`);
    const off = num(await go('t1', `emulate(throttle='off'); ${blob}`));
    assert.ok(off < 1000, `off: ${off} ms`);
  });

  it("reaches the session's other open tabs at once", async () => {
    // the first tab notes how long each of its own requests takes, while another tab is in front
    await go('t2', `${open()}; js('window.log=[];setInterval(async()=>{const t=performance.now();await fetch("/api/cart?tab",{cache:"no-store"});log.push(performance.now()-t)},200);return 1'); tab('new', '${base}/plain')`);
    await go('t2', "emulate(latency=700); wait(2)");
    const worst = num(await go('t2', "emulate(throttle='off'); tab(1); js('Math.round(Math.max(...log))')"));
    assert.ok(worst >= 650, `slowest request of the tab behind: ${worst} ms`);
  });

  it('cpu tiers slow the page down', async () => {
    const work = "js('let n=0;const t=performance.now();while(performance.now()-t<150){for(let i=0;i<2e4;i++)n++}return Math.round(n/1e4)')";
    // the best of each, looked at in turns until it is clear: a machine busy with something else takes from both
    let slow = 0;
    let fast = 0;
    await go('t3', open());
    for (let i = 0; i < 12 && !(fast > slow * 2); i++) {
      slow = Math.max(slow, num(await go('t3', `emulate(cpu='low'); ${work}`)));
      fast = Math.max(fast, num(await go('t3', `emulate(cpu='off'); ${work}`)));
    }
    assert.ok(fast > slow * 2, `work done in 150 ms: full speed ${fast}, cpu='low' ${slow}`);
  });

  it("throttle='offline' cuts the network, 'off' brings it back", async () => {
    const t = await go('t4', `open('${base}/'); engine('chrome'); emulate(throttle='offline'); expect('You are offline'); click('Load cart'); wait('gave up')`);
    assert.match(t, /emulating offline/);
    assert.match(t, /gave up/);
    assert.match(await go('t4', "emulate(throttle='off'); click('Load cart'); expect('cart:real')"), /cart:real after 0/);
  });

  it('a default expect waits longer on a slow link, one with a timeout does not', async () => {
    const t = await rt.run('t5', `emulate(throttle='slow3g'); open('${base}/chain'); expect('all here')`);
    assert.ok(t.ok, t.text);
    const cut = await rt.run('t5', "expect('never there', timeout=1)");
    assert.equal(cut.ok, false);
  });
});

describe('route() failures that come and go', { concurrency: false }, () => {
  it('times=2: two failures, then the real answer, also when the page retries between calls', async () => {
    await go('c1', `${open('/')}; route('*/api/cart*', status=503, times=2); click('Load cart')`);
    await new Promise((r) => setTimeout(r, 1500)); // the retries happen with no call running
    const t = await go('c1', "expect('cart:real after 2'); routes()");
    assert.match(t, /503, the first 2 requests only · 2 hits of 3 matching/);
    // used up for good
    assert.match(await go('c1', "click('Load cart'); expect('cart:real after 0')"), /cart:real after 0/);
  });

  it('rate= fails the same requests every time', async () => {
    const twenty = "js('let s=\"\";for(let i=0;i<20;i++)s+=(await fetch(\"/api/cart?r\"+i)).ok?\".\":\"x\";return \"seq=\"+s')";
    const run = async (session: string, seed: string) => /seq=([.x]+)/.exec(await go(session, `${open()}; route('*/api/cart*', status=503, rate=0.3${seed}); ${twenty}`))?.[1] ?? '';
    const a = await run('c2', '');
    assert.equal(a.length, 20);
    assert.ok(a.includes('x') && a.includes('.'), a);
    assert.equal(await run('c3', ''), a);
    assert.notEqual(await run('c4', ', seed=7'), a);
  });

  it('delay= alone: the real answer, late', async () => {
    const t = await go('c5', `${open()}; route('*/api/cart*', delay=800); js('const t=performance.now();const x=await(await fetch("/api/cart")).text();return x+":"+(performance.now()-t>=780)'); routes()`);
    assert.match(t, /real:true/);
    assert.match(t, /→ the real answer after 800 ms · 1 hit/);
    // a document too
    const n = hits.length;
    const t0 = Date.now();
    assert.match(await go('c5', `route(off=1); route('*/plain', delay='600ms', times=1); open('${base}/plain')`), /Plain/);
    const hit = hits.slice(n).find((h) => h.url === '/plain')!;
    assert.ok(hit.at - t0 >= 580, `reached the server after ${hit.at - t0} ms`);
  });

  it('explains wrong options', async () => {
    assert.match(await go('c6', "route('*', status=500, times=0)"), /times is how many requests/);
    assert.match(await go('c6', "route('*', status=500, rate=30)"), /rate is a share/);
    assert.match(await go('c6', "route('*', status=500, seed=3)"), /seed picks the sequence of rate=/);
    assert.match(await go('c6', "route('*', times=2)"), /does nothing/);
  });
});

describe('perf()', { concurrency: false }, () => {
  it('measures the open page and names the culprits, without any setup', async () => {
    const t = await go('p1', `open('${base}/'); perf()`);
    assert.match(t, /TTFB [\d.]+ m?s · FCP [\d.]+ m?s · LCP [\d.]+ m?s, h1#big "Big sale today"/);
    assert.match(t, /CLS 0\.\d+: largest shift 0\.\d+, p#b "Banner"/);
    assert.match(t, /TBT \d+ ms: \d+ long tasks?, longest \d+ ms, mostly \/app\.js hydrate\(\)/);
    assert.match(t, /3 requests, \d+ KB: script \d+ KB/);
    assert.match(t, /not available: INP \(nobody has clicked/);
    assert.doesNotMatch(t, /not measured: 1 font/);
    assert.match(await go('p1', "click('Slow one'); perf()"), /INP (2\d\d|[3-9]\d\d) ms: slowest of 1 interaction, click on button#s "Slow one"/);
  });

  it('budgets that hold pass, together and with other checks', async () => {
    const r = await rt.run('p1', "expect('Big sale', lcp='30s', fcp='30s', ttfb='30s', tbt='30s', inp='30s', cls=1, requests_max=3, kb=100)");
    assert.ok(r.ok, r.text);
  });

  it('budgets that do not hold say the value, the budget and why', async () => {
    const r = await rt.run('p1', 'expect(cls=0.01, tbt=100, requests_max=1, kb=10, lcp=60000)');
    assert.equal(r.ok, false);
    assert.match(r.text, /CLS 0\.\d+ is over the budget of 0\.01: largest shift/);
    assert.match(r.text, /TBT \d+ ms is over the budget of 100 ms: .*hydrate\(\)/);
    assert.match(r.text, /3 requests are over the budget of 1: /);
    assert.match(r.text, /\d+ KB is over the budget of 10 KB: .*largest \/app\.js/);
    assert.doesNotMatch(r.text, /LCP/);
  });

  it('an unmeasured value fails its budget', async () => {
    const r = await rt.run('p2', `open('${base}/plain'); expect(inp=200)`);
    assert.equal(r.ok, false);
    assert.match(r.text, /INP could not be measured: nobody has clicked/);
  });

  it('shows the throttling: every request 700 ms late', async () => {
    const r = await rt.run('p3', `emulate(latency=700); open('${base}/plain'); perf(); expect(ttfb=600)`);
    assert.match(r.text, /\(700 ms latency\)/);
    assert.match(r.text, /TTFB .* is over the budget of 600 ms/);
  });
});

describe('agentsurf test under conditions', { concurrency: false }, () => {
  const run = async (name: string, text: string, ...flags: string[]) => {
    const file = join(dir, name);
    writeFileSync(file, `# base: ${base}\n${text}`);
    const saved = { ...process.env };
    Object.assign(process.env, { AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_TEST_MEMORY: join(dir, 'engines.json') });
    let out = '';
    try {
      const code = await testCommand([file, '--json', '--quiet', ...flags], { out: (s) => (out += s + '\n'), err: () => {} });
      return { code, out, tests: (out.startsWith('{') ? JSON.parse(out).tests : []) as { name: string; ok: boolean; engine?: string; emulation?: string; attempts?: number; warnings?: string[]; failure?: { message: string } }[] };
    } finally {
      process.env = saved;
    }
  };

  const MATRIX = "## all here\n# conditions: fast; slow3g cpu=2; gone: offline\nopen('/chain'); expect('Chain'); expect('all here')\n## untouched\nopen('/plain'); expect('Plain')";

  it('# conditions: one test each, and slowness alone fails none of them', async () => {
    const r = await run('m.aw', MATRIX);
    assert.deepEqual(r.tests.map((t) => t.name), ['all here [fast]', 'all here [slow3g cpu=2]', 'all here [gone]', 'untouched']);
    assert.deepEqual(r.tests.map((t) => t.ok), [true, true, true, true], r.out);
    assert.match(r.tests[1].emulation!, /throttle=slow3g/);
    assert.equal(r.tests[1].engine, 'chrome');
    assert.equal(r.tests[0].emulation, undefined);
  });

  it('offline starts once the first page has loaded', async () => {
    const r = await run('o.aw', "# conditions: offline\n## says so\nopen('/'); expect('You are offline'); click('Load cart'); expect('gave up')\n## cannot go on\nopen('/plain'); open('/')");
    assert.deepEqual(r.tests.map((t) => [t.name, t.ok]), [['says so [offline]', true], ['cannot go on [offline]', false]]);
    assert.match(r.tests[1].failure!.message, /INTERNET_DISCONNECTED/);
  });

  it('--matrix with --grep, --shard, --retries and --last-failed', async () => {
    const T = "## t\nopen('/plain'); expect(ttfb=400)";
    const all = await run('g.aw', T, '--matrix', 'fast; late: latency=600', '--retries', '1');
    assert.deepEqual(all.tests.map((t) => [t.name, t.ok]), [['t [fast]', true], ['t [late]', false]], all.out);
    assert.equal(all.tests[1].attempts, 2);
    const again = await run('g.aw', T, '--matrix', 'fast; late: latency=600', '--last-failed');
    assert.deepEqual(again.tests.map((t) => t.name), ['t [late]']);
    const grep = await run('g.aw', T, '--matrix', 'fast; late: latency=600', '--grep', '[fast]');
    assert.deepEqual(grep.tests.map((t) => t.name), ['t [fast]']);
    const shards = await Promise.all(['1/2', '2/2'].map((s) => run('g.aw', T, '--matrix', 'fast; late: latency=600', '--shard', s)));
    assert.deepEqual(shards.flatMap((s) => s.tests.map((t) => t.name)).sort(), ['t [fast]', 't [late]']);
  });

  it('--throttle, --cpu and --device reach every test, its other users too', async () => {
    const r = await run('f.aw', "## width\nopen('/plain'); expect(ttfb=100)\n## second user\nopen('/plain'); as('other'); open('/plain'); js('screen.width', as='w'); exec('echo ${w}', expect='393')", '--throttle', '500ms', '--cpu', 'mid', '--device', 'iPhone 15');
    assert.equal(r.tests[0].ok, false);
    assert.match(r.tests[0].failure!.message, /TTFB/);
    assert.match(r.tests[0].emulation!, /throttle=500 ms latency.*cpu=4|cpu=4.*throttle=500 ms latency/);
    assert.equal(r.tests[1].ok, true, r.out);
  });

  it('a test pinned to a light engine moves to chrome and says so; firefox is refused', async () => {
    const r = await run('e.aw', "# emulate: cpu=2\n## light\n# engine: wire\nopen('/plain'); expect('Plain')\n## fox\n# engine: firefox\nopen('/plain')");
    assert.deepEqual(r.tests.map((t) => t.ok), [true, false]);
    assert.equal(r.tests[0].engine, 'chrome');
    assert.match(r.tests[0].warnings![0], /pinned to wire ran in chrome/);
    assert.match(r.tests[1].failure!.message, /need chrome.*pinned to firefox/);
  });
});
