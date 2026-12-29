import { test } from 'node:test';
import assert from 'node:assert/strict';
import { returns } from '../bench/discovery/returns.ts';

test('weekly verified returns exclude retries, gaps, first-week work and failed tasks', () => {
  const rows = [
    [3, 9, 4, true], [1, 9, 1, true], [1, 9, 2, true], [2, 8, 1, false],
    [3, 8, 1, true], [3, 9, 5, false], [3, 9, 4, true], [3, 9, 5, true],
    [2, 9, 1, true], [4, 8, 2, true], [4, 9, 6, true],
  ].map(([week, participant, task, verified]) => JSON.stringify({ week, participant, task, verified }));
  assert.deepEqual(returns(rows.join('\n')), [
    { week: 1, firstSuccesses: 1, returningParticipants: 0, verifiedTasksByReturningParticipants: 0 },
    { week: 2, firstSuccesses: 0, returningParticipants: 0, verifiedTasksByReturningParticipants: 0 },
    { week: 3, firstSuccesses: 1, returningParticipants: 1, verifiedTasksByReturningParticipants: 2 },
    { week: 4, firstSuccesses: 0, returningParticipants: 2, verifiedTasksByReturningParticipants: 2 },
  ]);
  assert.deepEqual(returns(''), []);
});

test('the scorer rejects extra fields and malformed data without printing input', () => {
  const row = { participant: 1, task: 1, week: 1, verified: true };
  for (const bad of ['private', 'null', JSON.stringify({ ...row, extra: 'private' }),
    JSON.stringify({ ...row, participant: 'private' }), JSON.stringify({ ...row, verified: 1 }),
    JSON.stringify({ ...row, week: 0 }), JSON.stringify({ ...row, task: -1 })]) {
    assert.throws(() => returns(JSON.stringify(row) + '\n' + bad), { message: 'Invalid study row 2' });
  }
});
