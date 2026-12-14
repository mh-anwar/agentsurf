import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { addProblem, mergeProblems, type Problem } from '../src/engines/chrome/problems.ts';

const P = (page: string, text: string, extra: Partial<Problem> = {}): Problem => ({ doc: 1, page, kind: 'console', level: 'error', text, ...extra });

describe('problem buffer', () => {
  it('merges repeats into a count instead of growing', () => {
    const l: Problem[] = [];
    for (let i = 0; i < 5; i++) addProblem(l, P('http://x/a', 'boom', { step: `line ${i}` }));
    assert.equal(l.length, 1);
    assert.equal(l[0].n, 5);
    assert.equal(l[0].step, 'line 0', 'the first occurrence names the step');
    addProblem(l, P('http://x/a', 'boom', { doc: 2 }));
    addProblem(l, P('http://x/a', 'boom', { level: 'warning' }));
    assert.equal(l.length, 3, 'another document or level is another entry');
  });

  it("a noisy page evicts its own oldest entry, not another page's first error", () => {
    const l: Problem[] = [];
    addProblem(l, P('http://x/quiet', 'first error'));
    for (let i = 0; i < 20; i++) addProblem(l, P('http://x/noisy', `distinct ${i}`), 5);
    assert.equal(l.length, 5);
    assert.equal(l[0].text, 'first error');
    assert.equal(l.at(-1)!.text, 'distinct 19');
  });

  it('drops the oldest overall when the incoming page has nothing buffered', () => {
    const l: Problem[] = [];
    for (let i = 0; i < 3; i++) addProblem(l, P('http://x/a', `a${i}`), 3);
    addProblem(l, P('http://x/b', 'b'), 3);
    assert.deepEqual(l.map((p) => p.text), ['a1', 'a2', 'b']);
  });

  it('merges problems of closed pages into earlier ones as doc -1, summing counts', () => {
    const a = mergeProblems([], [P('http://x/a', 'boom', { n: 2 })]);
    const b = mergeProblems(a, [P('http://x/a', 'boom', { doc: 7, n: 3 })]);
    assert.equal(b.length, 1);
    assert.equal(b[0].n, 5);
    assert.equal(b[0].doc, -1);
    assert.equal(a[0].n, 2, 'inputs are not changed');
  });
});

describe('createAgentsurf: the chrome engine wrapper', () => {
  it('forwards problems() and takeGone() (evidence and closed pages reach real runs); nothing is launched', async () => {
    const { createAgentsurf } = await import('../src/index.ts');
    const rt = await createAgentsurf({ store: 'memory:', ghost: false, firefox: false, webkit: false, atlas: false, env: {} });
    try {
      const chrome = rt.deps.engines.chrome;
      if (!chrome) return; // no chrome engine in this build
      assert.equal(typeof chrome.problems, 'function');
      assert.equal(typeof chrome.takeGone, 'function');
      assert.equal(chrome.problems!('no-such-session'), undefined);
      assert.deepEqual(chrome.takeGone!('no-such-session'), []);
    } finally {
      await rt.close();
    }
  });
});
