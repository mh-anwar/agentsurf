// agentsurf test: which engines a run starts ahead of its first test, and which tests start in the real browser
// because another test on their site needs one. Reads parsed tests only: no browser, no page process, no server.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseTestFile } from '../src/test/parse.ts';
import { ghostPages, pinMode, planRun, prewarmOn } from '../src/test/runner.ts';

const cases = (text: string, file = 't.aw') => parseTestFile(text, file);

describe('agentsurf test prewarm plan', () => {
  it('a site with a browser-only test pins the climbing tests there; other sites, snapshots and engine: auto keep the climb', () => {
    const app = cases(
      [
        '# base: http://app.test:3000',
        '## needs a browser',
        "open('/'); expect(role='button', name='Save', disabled=1)",
        '## plain',
        "open('/about'); expect('About')",
        '## stored view',
        "open('/'); snapshot('home')",
      ].join('\n'),
      'app.aw',
    );
    const auto = cases("# base: http://app.test:3000\n# engine: auto\n## opted out\nopen('/x')\n", 'auto.aw');
    const other = cases("# base: http://other.test\n## elsewhere\nopen('/'); expect('Hi')\n", 'other.aw');
    const plan = planRun([...app, ...auto, ...other], {}, true);
    assert.deepEqual([...plan.browserOrigins], ['http://app.test:3000']);
    // the browser-only test and the plain test on its site start in the browser; the snapshot, engine: auto and the
    // other site climb (wire -> ghost -> browser)
    assert.equal(plan.browser, 2);
    assert.equal(plan.climb, 3);
    assert.equal(plan.ghost, 0);
    assert.equal(ghostPages(plan, 3), 1);
  });

  it('# engine: headers, --engine and engine() steps count; skipped tests do not', () => {
    const t = cases(
      [
        '# base: http://a.test',
        '## pinned ghost',
        '# engine: ghost',
        "open('/g')",
        '## ghost by step',
        "engine('ghost'); open('/g2')",
        '## browser partway',
        "open('/p'); engine('chrome'); open('/q')",
        '## skipped',
        '# skip: yes',
        "open('/s'); expect(console=0)",
      ].join('\n'),
    );
    const plan = planRun(t, {}, true);
    // engine('chrome') in a step marks the site; tests that pick their engine themselves are not pinned by it
    assert.deepEqual([...plan.browserOrigins], ['http://a.test']);
    assert.equal(plan.ghost, 2);
    assert.equal(plan.browser, 1);
    assert.equal(ghostPages(plan, 1), 1);
    assert.equal(ghostPages(plan, 4), 2);
    const forced = planRun(t, { engine: 'chrome' }, true);
    assert.equal(forced.browser, 3);
    assert.equal(forced.ghost + forced.climb, 0);
    // --engine wire: only the tests' own engine() steps leave the wire engine
    const wire = planRun(t, { engine: 'wire' }, true);
    assert.deepEqual([wire.browser, wire.ghost, wire.climb], [1, 1, 0]);
  });

  it('pinning switched off (AGENTSURF_TEST_PIN=off or pin: off): no site is pinned, nothing extra starts in the browser', () => {
    const t = cases("# base: http://a.test\n## b\nopen('/'); expect(console=0)\n## plain\nopen('/x')\n");
    assert.equal(prewarmOn({}, { AGENTSURF_TEST_PREWARM: '0' }), false);
    assert.equal(prewarmOn({}, { AGENTSURF_TEST_PREWARM: 'off' }), false);
    assert.equal(prewarmOn({}, {}), false, 'opt-in since the Dec 5 measurement');
    assert.equal(prewarmOn({}, { AGENTSURF_TEST_PREWARM: '1' }), true);
    assert.equal(prewarmOn({ prewarm: true }, { AGENTSURF_TEST_PREWARM: '0' }), true);
    const off = planRun(t, { pin: 'off' }, true);
    assert.equal(off.browserOrigins.size, 0);
    assert.equal(off.browser, 1);
    assert.equal(off.climb, 1);
    // no real browser in this runtime: nothing is pinned to one either
    const none = planRun(t, {}, false);
    assert.equal(none.browser, 1);
    assert.equal(none.climb, 1);
  });

  it('AGENTSURF_TEST_PIN: static by default, dynamic, off; its own switch, apart from AGENTSURF_TEST_PREWARM', () => {
    assert.equal(pinMode({}, {}), 'static');
    assert.equal(pinMode({}, { AGENTSURF_TEST_PIN: 'dynamic' }), 'dynamic');
    assert.equal(pinMode({}, { AGENTSURF_TEST_PIN: 'off' }), 'off');
    assert.equal(pinMode({}, { AGENTSURF_TEST_PIN: '0' }), 'off');
    assert.equal(pinMode({}, { AGENTSURF_TEST_PIN: 'nonsense' }), 'static');
    assert.equal(pinMode({ pin: 'dynamic' }, { AGENTSURF_TEST_PIN: 'off' }), 'dynamic');
    // prewarm off no longer switches pinning off
    const t = cases("# base: http://a.test\n## b\nopen('/'); expect(console=0)\n## plain\nopen('/x')\n");
    const prev = process.env.AGENTSURF_TEST_PREWARM;
    process.env.AGENTSURF_TEST_PREWARM = '0';
    try {
      assert.deepEqual([...planRun(t, {}, true).browserOrigins], ['http://a.test']);
    } finally {
      if (prev === undefined) delete process.env.AGENTSURF_TEST_PREWARM;
      else process.env.AGENTSURF_TEST_PREWARM = prev;
    }
  });

  it('the static plan is the same whatever order the tests come in', () => {
    const t = [
      ...cases("# base: http://a.test\n## plain one\nopen('/x')\n## needs\nopen('/'); expect(console=0)\n## plain two\nopen('/y')\n", 'a.aw'),
      ...cases("# base: http://b.test\n## b plain\nopen('/')\n", 'b.aw'),
    ];
    const key = (p: ReturnType<typeof planRun>) => JSON.stringify([[...p.browserOrigins].sort(), p.browser, p.ghost, p.climb]);
    const want = key(planRun(t, {}, true));
    assert.equal(want, JSON.stringify([['http://a.test'], 3, 0, 1]));
    for (const perm of [[...t].reverse(), [t[2], t[0], t[3], t[1]], [t[1], t[3], t[2], t[0]]]) assert.equal(key(planRun(perm, {}, true)), want);
  });
});
