// Bounded exhaustive verification of the production typed serializer and parser.
// Each checked input occupies both keyword and positional fields inside one batch.
import assert from 'node:assert/strict';
import { parseProgram } from '../../src/dsl.ts';
import { steps } from '../../src/steps.ts';

function verify(value: string) {
  const source = steps().fill({ label: 'Demo' }, value).expect({ testId: 'item' }, { value }).find(value).toString();
  const result = parseProgram(source);
  const [fill, check, find] = result;
  if (
    result.length !== 3 ||
    fill.verb !== 'fill' || fill.args.length !== 1 || fill.args[0] !== value ||
    Object.keys(fill.opts).length !== 1 || fill.opts.label !== 'Demo' ||
    check.verb !== 'expect' || check.args.length !== 0 || check.opts.testid !== 'item' ||
    Object.keys(check.opts).length !== 2 || check.opts.value !== value ||
    find.verb !== 'find' || find.args.length !== 1 || find.args[0] !== value || Object.keys(find.opts).length
  ) throw new Error('Typed round trip failed for ' + JSON.stringify(value));
}

for (let i = 0; i <= 0xffff; i++) verify(String.fromCharCode(i));

// Delimiter interactions, quote and escape runs, and plausible fragments of commands.
const alphabet = ['"', "'", '\\', '\n', '\t', '(', ')', ',', ';', '=', '#', 'click', 'confirm'];
function explore(prefix: string, remaining: number): number {
  verify(prefix);
  let n = 1;
  if (remaining > 0) for (const token of alphabet) n += explore(prefix + token, remaining - 1);
  return n;
}
const combinations = explore('', 4);
assert.equal(combinations, 30941);
console.log('Typed round trips', { codeUnits: 65536, combinations });
