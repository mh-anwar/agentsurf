// Bad conditions as data (src/conditions.ts), the chaos options of route(), the wording and budgets of src/perf.ts, and
// `# emulate:` / `# conditions:` in test files. No browser.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mergeConditions, parseConditions, parseConditionSpec, parseCpu, parseThrottle, planConditions, slowFactor, THROTTLE, withConditions } from '../src/conditions.ts';
import { chance, matchRoute, syncRoute, takeRoute } from '../src/netcontrol.ts';
import { overBudget, parseBudget, perfLines, type PerfReport } from '../src/perf.ts';
import { lintTestText } from '../src/test/lint.ts';
import { expandConditions, parseTestFile } from '../src/test/parse.ts';
import { testSlowness } from '../src/test/runner.ts';
import { testCommand } from '../src/test/cli.ts';
import type { NetRoute } from '../src/types.ts';

describe('network and CPU', () => {
  it("presets are DevTools' values", () => {
    assert.deepEqual(THROTTLE.slow3g, { latency: 2000, down: 50_000, up: 50_000 });
    assert.deepEqual(THROTTLE.slow4g, { latency: 562.5, down: 180_000, up: 84_375 });
    assert.deepEqual(THROTTLE.fast4g, { latency: 165, down: 1_012_500, up: 168_750 });
    assert.equal(parseThrottle('Fast 3G'), 'slow4g');
    assert.equal(parseThrottle('slow-4g'), 'slow4g');
    assert.equal(parseThrottle('2G'), '2g');
    assert.equal(parseThrottle('offline'), 'offline');
    assert.equal(parseThrottle('off'), undefined);
  });

  it('a link of your own', () => {
    assert.deepEqual(parseThrottle('1.5mbps/500kbps/200ms'), { down: 187_500, up: 62_500, latency: 200 });
    assert.deepEqual(parseThrottle('800 kbit/s'), { down: 100_000, up: 100_000, latency: 0 });
    assert.deepEqual(parseThrottle('0.3s'), { down: -1, up: -1, latency: 300 });
    assert.deepEqual(withConditions({}, { latency: 200, down: '1.5mbps' }).throttle, { latency: 200, down: 187_500, up: -1 });
    // on top of a preset only what is named changes
    assert.deepEqual(withConditions({ throttle: 'slow3g' }, { latency: 500 }).throttle, { latency: 500, down: 50_000, up: 50_000 });
  });

  it('says what is wrong with a speed', () => {
    assert.throws(() => withConditions({}, { down: 1500 }), /down=1500 has no unit/);
    assert.throws(() => withConditions({}, { down: '2MB/s' }), /in bytes/);
    assert.throws(() => withConditions({}, { up: 'quick' }), /up='quick' is not a speed/);
    assert.throws(() => withConditions({}, { latency: 'long' }), /latency='long' is not a time/);
    assert.throws(() => parseThrottle('1mbps/1mbps/1mbps'), /3 speeds/);
    assert.throws(() => parseThrottle('5g'), /unknown network speed/);
  });

  it('offline as a speed ends with the next speed; offline=1 is its own switch', () => {
    const off = withConditions({}, { throttle: 'offline' });
    assert.equal(withConditions(off, { throttle: 'off' }).throttle, undefined);
    assert.equal(withConditions(off, { offline: 0 }).throttle, undefined);
    assert.equal(withConditions({ offline: true }, { throttle: 'slow3g' }).offline, true);
  });

  it('CPU tiers', () => {
    assert.equal(parseCpu('mid'), 4);
    assert.equal(parseCpu('low'), 6);
    assert.equal(parseCpu('3x'), 3);
    assert.equal(parseCpu(1), undefined);
    assert.throws(() => parseCpu('slow'), /slowdown factor/);
    assert.throws(() => parseCpu(0), /slowdown factor/);
  });

  it('default waits grow with the emulation, within bounds', () => {
    assert.equal(slowFactor(undefined), 1);
    assert.equal(slowFactor({ throttle: 'offline' }), 1);
    const [a, b, c, d] = (['fast4g', 'slow4g', 'slow3g', '2g'] as const).map((throttle) => slowFactor({ throttle }));
    assert.ok(1 < a && a < b && b < c && c < d && d < 8);
    assert.equal(slowFactor({ cpu: 4 }), 1.75);
    assert.equal(slowFactor({ throttle: parseThrottle('1kbps') }), 8);
  });
});

describe('conditions of test files', () => {
  it('reads the one-line notation', () => {
    assert.deepEqual(parseConditionSpec("slow3g cpu=4 device='iPhone 15'"), { throttle: 'slow3g', cpu: 4, device: 'iPhone 15' });
    assert.deepEqual(parseConditions('fast; slow3g cpu=low; train: 2g latency=5000').map((c) => c.name), ['fast', 'slow3g cpu=low', 'train']);
    assert.throws(() => parseConditionSpec('iPhone 15'), /quote a device name|not a network speed/);
    assert.throws(() => parseConditionSpec('slow3g speed=4'), /unknown option 'speed'/);
    assert.throws(() => parseConditions('slow3g; Slow3g'), /there twice/);
  });

  it('later layers win: a new speed replaces the whole link', () => {
    assert.deepEqual(mergeConditions({ throttle: 'slow3g', latency: 9, cpu: 4 }, { throttle: 'fast4g' }), { throttle: 'fast4g', cpu: 4 });
    assert.deepEqual(planConditions(mergeConditions({ throttle: 'slow3g', cpu: 4, device: 'ipad' }, parseConditionSpec('fast'))), { start: { device: 'ipad' }, offline: false });
    assert.deepEqual(planConditions(parseConditionSpec('fast')), { start: undefined, offline: false });
    assert.deepEqual(planConditions(parseConditionSpec('offline cpu=2')), { start: { cpu: 2 }, offline: true });
  });

  it('reads viewport dimensions in # emulate and rejects malformed sizes', () => {
    const parse = (size: string) => parseTestFile(`# emulate: ${size} mobile=1\nopen('/')`, 'a.aw')[0].emulate;
    for (const size of ['360x740', '360, 740', '360 × 740']) {
      assert.deepEqual(parse(size), { width: 360, height: 740, mobile: 1 });
    }
    for (const size of ['360x', '360x740px', '0x740', 'width=bad height=740']) assert.throws(() => parse(size));
  });

  const FILE = "# emulate: cpu=2\n## cart\n# conditions: fast; slow3g cpu=4; offline\nopen('/')\n## plain\nopen('/')\n## own\n# emulate:\nopen('/')";

  it('one test per condition, named', () => {
    const cases = expandConditions(parseTestFile(FILE, 'a.aw'));
    assert.deepEqual(cases.map((c) => c.name), ['cart [fast]', 'cart [slow3g cpu=4]', 'cart [offline]', 'plain', 'own']);
    assert.deepEqual(cases.map((c) => c.title), ['cart', 'cart', 'cart', 'plain', 'own']);
    assert.deepEqual(cases[1].emulate, { cpu: 4, throttle: 'slow3g' });
    assert.deepEqual(cases[3].emulate, { cpu: 2 });
    assert.equal(cases[4].emulate, undefined);
  });

  it('--matrix replaces the header, flags go over # emulate:', () => {
    const cases = expandConditions(parseTestFile(FILE, 'a.aw'), { matrix: 'a: slow4g; b: 2g', flags: { cpu: 6 } });
    assert.equal(cases.length, 6);
    assert.equal(cases[0].name, 'cart [a]');
    assert.deepEqual(cases[0].emulate, { cpu: 6, throttle: 'slow4g' });
  });

  it("${name} of # each: works in both headers", () => {
    const cases = expandConditions(parseTestFile("# each: net in slow3g, fast4g\n# emulate: ${net}\n# conditions: a: cpu=2\n## t\nopen('/')", 'a.aw'));
    assert.deepEqual(cases.map((c) => [c.name, c.emulate!.throttle, c.emulate!.cpu]), [['t [slow3g] [a]', 'slow3g', 2], ['t [fast4g] [a]', 'fast4g', 2]]);
  });

  it('a test is as slow as its slowest emulation', () => {
    const [tc] = parseTestFile("open('/'); emulate(throttle='slow3g'); emulate(throttle='off')", 'a.aw');
    assert.equal(testSlowness(tc), slowFactor({ throttle: 'slow3g' }));
  });

  it('the static check knows the headers, budgets and route options', () => {
    const msgs = (t: string) => lintTestText(t).map((i) => i.message);
    assert.deepEqual(msgs("# emulate: slow3g cpu=mid\n# conditions: fast; x: 1mbps/200ms; offline\nopen('/'); perf(); expect(lcp=2500, cls=0.1, tbt=1, fcp=1, ttfb=1, inp=1, requests_max=50, kb=500); route('*', delay=200, times=2, rate=0.3, seed=2)"), []);
    assert.match(msgs("# emulate: slow5g\nopen('/')")[0], /# emulate: 'slow5g' is not a network speed or a device/);
    assert.match(msgs("# conditions: throtle=slow3g\nopen('/')")[0], /unknown option 'throtle' \(did you mean throttle\?\)/);
    assert.match(msgs("# condition: fast\nopen('/')")[0], /did you mean conditions/);
    assert.match(msgs("emulate(down=1500)")[0], /has no unit/);
    assert.match(msgs("route('*', status=500, tmes=2)")[0], /unknown option 'tmes' \(did you mean times\?\)/);
  });

  it('bad flags stop the run', async () => {
    const run = async (...a: string[]) => {
      let err = '';
      const code = await testCommand([...a, 'nowhere'], { out: () => {}, err: (s) => (err += s) });
      return `${code} ${err}`;
    };
    assert.match(await run('--throttle', '2mbs'), /^2 .*is not a speed/);
    assert.match(await run('--cpu', '99'), /^2 .*slowdown factor/);
    assert.match(await run('--device', 'toaster'), /^2 .*unknown device 'toaster'/);
    assert.match(await run('--matrix', 'fast; warp'), /^2 .*'warp' is not/);
    assert.match(await run('--throttle', 'slow3g', '--engine', 'firefox'), /^2 .*need chrome/);
  });
});

describe('route times= and rate=', () => {
  const picks = (r: NetRoute, n: number) => Array.from({ length: n }, () => (takeRoute(r) ? 'x' : '.')).join('');

  it('times= applies to the first N, then the next route has it', () => {
    const routes: NetRoute[] = [{ pattern: '*', status: 200, hits: 0, id: 't1' }, { pattern: '*', status: 503, times: 2, hits: 0, id: 't2' }];
    const got = [1, 2, 3].map(() => matchRoute(routes, 'http://x/', 'GET', takeRoute)?.status);
    assert.deepEqual(got, [503, 503, 200]);
  });

  it('rate= is a repeatable sequence close to its share', () => {
    const mk = (id: string, seed?: number): NetRoute => ({ pattern: '*', hits: 0, rate: 0.3, seed, id });
    const a = picks(mk('r1'), 200);
    assert.equal(picks(mk('r2'), 200), a);
    assert.notEqual(picks(mk('r3', 7), 200), a);
    const share = Array.from({ length: 10_000 }, (_, i) => chance(1, i + 1)).filter((x) => x < 0.3).length;
    assert.ok(share > 2800 && share < 3200, String(share));
  });

  it('hits between calls are not lost when the session record is an older copy', () => {
    const live: NetRoute = { pattern: '*', hits: 0, times: 2, id: 'c1' };
    const stored = { ...live };
    assert.equal(picks(live, 2), 'xx');
    assert.equal(takeRoute(stored), false);
    assert.equal(syncRoute(stored).hits, 2);
    // and in a new process the stored count is where it goes on
    assert.equal(picks({ pattern: '*', hits: 1, times: 2, id: 'c2' }, 2), 'x.');
  });
});

describe('perf() wording and budgets', () => {
  const r: PerfReport = {
    url: 'http://x/', ttfb: 120, fcp: 900, lcp: { ms: 3120, el: 'h1 "Sale"' }, cls: { value: 0.21, worst: 0.18, el: 'div.ad' },
    tbt: { ms: 0, tasks: 0, longest: 0, by: '', more: false }, interactions: 0, hidden: false,
    requests: 3, bytes: 312_000, types: [{ type: 'script', n: 2, bytes: 300_000 }, { type: 'document', n: 1, bytes: 12_000 }], largest: { url: '/app.js', bytes: 250_000 }, skipped: [{ type: 'font', n: 2 }], images: true,
  };

  it('a few lines, with culprits and what is missing', () => {
    const t = perfLines(r, 'slow3g').join('\n');
    assert.match(t, /TTFB 120 ms · FCP 900 ms · LCP 3\.12 s, h1 "Sale"/);
    assert.match(t, /CLS 0\.21: largest shift 0\.18, div\.ad/);
    assert.match(t, /not available: INP \(nobody has clicked/);
    assert.match(t, /not measured: 2 fonts/);
    assert.doesNotMatch(t, /INP 0/);
  });

  it('nothing measured is never a 0, nor a passed budget', () => {
    const none: PerfReport = { url: 'http://x/', interactions: 0, hidden: true, types: [], skipped: [], images: true };
    assert.doesNotMatch(perfLines(none).join('\n'), /\b0\b/);
    const all = overBudget(none, [['lcp', 1e9], ['cls', 9], ['requests_max', 99], ['kb', 99], ['inp', 1e9]]);
    assert.equal(all.failed.length, 5);
    assert.ok(all.failed.every((l) => /could not be measured/.test(l)));
    assert.equal(overBudget(r, [['inp', 100]]).wait, false, 'an interaction will not come by itself');
  });

  it('a failed budget says the value, the budget and the culprit', () => {
    const f = overBudget(r, [['lcp', 2500], ['cls', 0.1], ['tbt', 200], ['requests_max', 2], ['kb', 100]]).failed;
    assert.deepEqual(f, [
      'LCP 3.12 s is over the budget of 2.5 s: h1 "Sale"',
      'CLS 0.21 is over the budget of 0.1: largest shift 0.18, div.ad',
      '3 requests are over the budget of 2: 2 script, 1 document',
      '312 KB is over the budget of 100 KB: script 300 KB (2), document 12 KB; largest /app.js 250 KB',
    ]);
    assert.deepEqual(overBudget(r, [['lcp', 3120], ['kb', 312]]).failed, [], 'at most: equal is within');
  });

  it('quicker than the browser reports: known only as "under"', () => {
    const quick = { ...r, interactions: 1, inp: { under: 16, what: '', el: '' } };
    assert.deepEqual(overBudget(quick, [['inp', 200]]).failed, []);
    assert.match(overBudget(quick, [['inp', 8]]).failed[0], /under 16 ms, but not known more closely/);
  });

  it('budget values', () => {
    assert.equal(parseBudget('lcp', '2.5s'), 2500);
    assert.equal(parseBudget('kb', '1.5mb'), 1500);
    assert.throws(() => parseBudget('cls', '0.1s'), /is not a budget/);
    assert.throws(() => parseBudget('lcp', -1), /is not a budget/);
  });
});
