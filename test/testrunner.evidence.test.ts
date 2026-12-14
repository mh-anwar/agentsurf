// agentsurf test: the evidence line under a failure (requests and console errors since the last action). No browser.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Problem } from '../src/engines/chrome/problems.ts';
import { evidenceLines } from '../src/test/evidence.ts';
import { formatReport, summarize } from '../src/test/report.ts';

const url = 'http://127.0.0.1:4000/students';
const p = (kind: Problem['kind'], text: string, at: number, level: Problem['level'] = 'error'): Problem => ({ doc: 1, page: url, kind, level, text, at });
const since = { src: "click('Add student')", at: 1000 };

describe('evidenceLines', () => {
  it('names failed requests since the action, path first, status after the arrow', () => {
    const lines = evidenceLines([p('request', 'GET 404 http://127.0.0.1:4000/favicon.ico', 900), p('request', 'POST 500 http://127.0.0.1:4000/api/students', 1200)], { since, url, shown: '' });
    assert.deepEqual(lines, ["since click('Add student'): POST /api/students → 500"]);
  });

  it('requests that failed outright, and console errors on a second line', () => {
    const lines = evidenceLines([p('request', 'GET FAILED ERR_CONNECTION_REFUSED http://127.0.0.1:9/api', 1001), p('console', "TypeError: Cannot read properties of undefined (reading 'id')", 1002), p('console', 'just a warning', 1003, 'warning')], { since, url, shown: '' });
    assert.deepEqual(lines, ["since click('Add student'): GET http://127.0.0.1:9/api → failed (ERR_CONNECTION_REFUSED)", "console: TypeError: Cannot read properties of undefined (reading 'id')"]);
  });

  it("Chrome's console copy of a failed request is not said twice", () => {
    const lines = evidenceLines([p('request', 'POST 500 http://127.0.0.1:4000/api/students', 1001), p('console', 'Failed to load resource: the server responded with a status of 500 (Internal Server Error) (http://127.0.0.1:4000/api/students)', 1002)], { since, url, shown: '' });
    assert.deepEqual(lines, ["since click('Add student'): POST /api/students → 500"]);
  });

  it('console only: one line; repeats counted', () => {
    const lines = evidenceLines([p('console', 'boom happened here', 1001), p('console', 'boom happened here', 1002)], { since, url, shown: '' });
    assert.deepEqual(lines, ["since click('Add student'): console: boom happened here (×2)"]);
  });

  it('a repeat merged where it was recorded (n) is counted; its time is when it was last seen', () => {
    const lines = evidenceLines([{ ...p('request', 'GET 503 http://127.0.0.1:4000/api/poll', 1500), n: 4 }], { since, url, shown: '' });
    assert.deepEqual(lines, ["since click('Add student'): GET /api/poll → 503 (×4)"]);
  });

  it('nothing since the action, or nothing new: no lines', () => {
    assert.deepEqual(evidenceLines([p('request', 'POST 500 http://127.0.0.1:4000/api', 999)], { since, url, shown: '' }), []);
    assert.deepEqual(evidenceLines([], { since, url, shown: '' }), []);
    const shown = "expected 'Ada'\npage error: TypeError: Cannot read properties of undefined (reading 'id')";
    assert.deepEqual(evidenceLines([p('console', "Uncaught TypeError: Cannot read properties of undefined (reading 'id')", 1001)], { since, url, shown }), []);
  });

  it('many kinds: three shown and a count; lines stay short', () => {
    const many = Array.from({ length: 6 }, (_x, i) => p('request', `GET 500 http://127.0.0.1:4000/api/item/${i}/${'x'.repeat(60)}`, 1001 + i));
    const lines = evidenceLines(many, { since, url, shown: '' });
    assert.equal(lines.length, 1);
    assert.ok(lines[0].length <= 200, lines[0]);
    assert.match(lines[0], /^since click\('Add student'\): GET \/api\/item\/0\//);
  });

  it('nothing since the action but something earlier in the test: one line naming the step it happened during', () => {
    const save = { ...p('request', 'POST 500 http://127.0.0.1:4000/api/students', 600), step: "line 33: click('Add student')" };
    const afterReload = { src: 'reload()', at: 1000 };
    assert.deepEqual(evidenceLines([save], { since: afterReload, url, shown: '', start: 100 }), ["earlier, during line 33: click('Add student'): POST /api/students → 500"]);
    // before the test started: not this test's doing
    assert.deepEqual(evidenceLines([save], { since: afterReload, url, shown: '', start: 700 }), []);
    // something since the action wins and the earlier one is not added
    assert.deepEqual(evidenceLines([save, p('request', 'GET 503 http://127.0.0.1:4000/api/poll', 1100)], { since: afterReload, url, shown: '', start: 100 }), ['since reload(): GET /api/poll → 503']);
  });

  it('a problem without a time (an older record) is not shown', () => {
    const { at: _at, ...old } = p('request', 'POST 500 http://127.0.0.1:4000/api', 0);
    assert.deepEqual(evidenceLines([old as Problem], { since, url, shown: '' }), []);
  });
});

describe('report: evidence', () => {
  it('printed under the error, before the page excerpt', () => {
    const s = summarize([{ file: 't.aw', name: 'add', line: 1, ok: false, ms: 5, steps: 2, failure: { line: 3, step: "expect('Ada')", message: "'Ada' is not on the page", excerpt: 'Students', evidence: ["since click('Add student'): POST /api/students → 500"] } }], 10);
    const lines = formatReport(s).split('\n');
    const e = lines.findIndex((l) => l.startsWith('  error:'));
    assert.equal(lines[e + 1], "  since click('Add student'): POST /api/students → 500");
    assert.equal(lines[e + 2], '  page:');
  });
});
