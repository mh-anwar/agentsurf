// Offline study results only. Never infer a participant or a verified task from
// a browser session, a tool call, a site visit or an installation.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

interface Week {
  week: number;
  firstSuccesses: number;
  returningParticipants: number;
  verifiedTasksByReturningParticipants: number;
}

/** Study weeks start at 1. Each task ID names one assignment to one participant
 * across the study. A retry can turn failure into success, never a second task. */
export function returns(data: string): Week[] {
  const weeks = new Map<number, Map<number, Set<number>>>();
  for (const [index, line] of data.split('\n').entries()) {
    if (!line.trim()) continue;
    const invalid = () => new Error('Invalid study row ' + (index + 1));
    let record;
    try { record = JSON.parse(line); } catch { throw invalid(); }
    if (!record || Object.keys(record).sort().join(',') !== 'participant,task,verified,week') throw invalid();
    const { participant, task, week, verified } = record;
    if (![participant, task, week].every(n => Number.isSafeInteger(n) && n > 0) || typeof verified !== 'boolean') throw invalid();
    let group = weeks.get(week);
    if (!group) weeks.set(week, group = new Map());
    if (!verified) continue;
    let tasks = group.get(participant);
    if (!tasks) group.set(participant, tasks = new Set());
    tasks.add(task);
  }

  const credited = new Map<number, Set<number>>();
  const totals: Week[] = [];
  for (const [week, group] of [...weeks].sort(([a], [b]) => a - b)) {
    const row = { week, firstSuccesses: 0, returningParticipants: 0, verifiedTasksByReturningParticipants: 0 };
    for (const [person, tasks] of group) {
      const prior = credited.get(person);
      if (!prior) {
        credited.set(person, tasks);
        row.firstSuccesses++;
        continue;
      }
      const before = prior.size;
      for (const id of tasks) prior.add(id);
      if (prior.size > before) {
        row.returningParticipants++;
        row.verifiedTasksByReturningParticipants += prior.size - before;
      }
    }
    totals.push(row);
  }
  return totals;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(returns(readFileSync(0, 'utf8')), null, 2));
}
