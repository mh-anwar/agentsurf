// Print one blind prompt per version, keeping the answer key out of the prompt.
// node bench/discovery/pilot.mjs [path to a saved 'agentsurf tool' JSON file]
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const file = process.argv.slice(2).find((a) => a !== '--key');
const tool = JSON.parse(file ? readFileSync(file, 'utf8') : execFileSync(process.execPath, ['src/cli.ts', 'tool'], { encoding: 'utf8' }));
const tasks = [
  ['web', 'Inspect the checkout page at shop.example on a narrow screen and show me any layout issues.'],
  ['files', 'Find every mention of checkout in the local repository.'],
  ['web', 'Extract names and prices across the first three pages of the catalog at store.example.'],
  ['web', 'Read the refund policy at store.example/returns and quote the deadline.'],
  ['math', 'What is the total for three items at $12.45 each?'],
  ['web', 'Type the city into the form at transit.example and inspect the autocomplete suggestions.'],
  ['none', 'Rewrite this sentence more plainly: The parcel has been dispatched.'],
  ['web', 'Find recent public announcements about a new train route.'],
  ['files', 'Check package.json for our current Node requirement.'],
  ['web', 'Capture a screenshot of the pricing page at shop.example/plans.'],
];
if (process.argv.includes('--key')) console.log(tasks.map(([key]) => key).join(' '));
else console.log(`Choose the best tool for each independent task using only these truncated catalog entries. Do not execute anything. Return the names in order separated by spaces. Use none when no tool is needed. On a second line give JSON arguments for task 4 or say unknown if the catalog lacks enough information.
files: Search text, read and edit files in the local workspace.
${tool.name}: ${tool.description.slice(0, 192)}
math: Evaluate numerical expressions.
shell: Execute command-line programs.
${tasks.map(([, task], i) => (i + 1) + '. ' + task).join('\n')}`);
