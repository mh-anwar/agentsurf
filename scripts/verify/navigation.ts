// Enumerate short programs. Model each open as an empty requirement, attaching
// only the first observed need until the next transition ends that page.
import assert from 'node:assert/strict';
import { parseProgram } from '../../src/dsl.ts';
import { browserNeed, type BrowserNeed } from '../../src/navigation.ts';

const cases = [
  ["open('example.test')", 'open'],
  ["tab('new')", 'stop'],
  ["engine('wire')", 'stop'],
  ["profile('demo')", 'stop'],
  ["click('Next')", 'stop'],
  ["read('example.test')", 'stop'],
  ['reload()', 'stop'],
  ["expect('Ready')", 'same'],
  ["fill('Query','shot()')", 'same'],
  ["expect(role='heading')", 'same'],
  ["expect(role='button')", 'locator'],
  ['expect(overflow=0)', 'layout'],
  ['click(x=3,y=4)', 'coords'],
  ['screenshot()', 'pixels'],
  ['expect(ttfb=500)', 'performance'],
  ['expect(console=0)', 'diagnostics'],
] as const;
const actions = cases.map(([src, kind]) => ({ step: parseProgram(src)[0], kind }));
const steps = [actions[0].step];
let programs = 0;
function explore(left: number, active: boolean, need?: BrowserNeed) {
  if (browserNeed(steps, 1) !== need) throw new Error('Bad navigation plan for ' + steps.map(s => s.src).join('; '));
  programs++;
  if (!left) return;
  for (const { step, kind } of actions) {
    steps.push(step);
    if (!active || kind === 'stop' || kind === 'open') explore(left - 1, false, need);
    else if (kind === 'same') explore(left - 1, true, need);
    else explore(left - 1, false, kind);
    steps.pop();
  }
}
explore(4, true);
assert.equal(programs, 69905);
console.log('Navigation programs', programs);
