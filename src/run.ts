// `agentsurf run`: read the program, have the helper that keeps pages open run it (src/helper), print the answer.
// Without a helper (switched off, not possible here, or it failed) the caller, cli.ts, runs the program itself.
// This file and what it imports are bundled on their own (dist/client.mjs), so a call the helper answers does not
// load the whole program: keep its imports small.

import { readFileSync } from 'node:fs';
import { config, parseArgs, runOptions, type Flags } from './args.ts';
import { ask, type Lost } from './helper/client.ts';
import { sayFailure, survivePipe } from './lastline.ts';
import { countUse } from './telemetry.ts';
import type { RunResult } from './types.ts';

export interface Handed {
  /** answered and printed (or refused with a usage error): nothing is left to do */
  done: boolean;
  program: string;
  /** the helper had taken the call and went away before it answered */
  lost?: Lost;
}

export async function quickRun(argv: string[]): Promise<Handed> {
  const f = parseArgs(argv);
  if (f._[0] !== 'run' || f.help || f.version) return { done: false, program: '' };
  const program = await programOf(f);
  if (program === undefined) return { done: true, program: '' };
  survivePipe();
  countUse('cli');
  // A local file outside the workspace is granted for this process only.
  if (f['open-file']) return { done: false, program };
  const r = await ask(config(f), {
    session: typeof f.session === 'string' ? f.session : 'cli',
    program,
    options: runOptions(f),
    onResult: (x) => printRun(x, f),
    onStderr: (s) => void process.stderr.write(s),
  });
  return { done: r === 'answered', program, lost: typeof r === 'object' ? r : undefined };
}

export function printRun(r: RunResult, f: Flags): void {
  if (f.json) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(r.text);
    if (r.images?.length) console.error(`(${r.images.length} image(s) omitted; use --json)`);
    if (f.stats) console.error(`[${r.stats.steps} steps, ${r.stats.fetches} fetches, ${r.stats.ms} ms, ~${r.stats.tokens} tokens, ${r.stats.tier ?? '-'}]`);
  }
  if (!r.ok) {
    process.exitCode = 1;
    if (!f.json) sayFailure(r.text);
  }
}

/** verbs that only fetch or look: a program of nothing else can run twice without doing anything twice */
const REPEATABLE = /^(?:open|find|read|view|links|outline|images|console|network|help|wait|expect|url|html)$/;

/** Is it safe to run this program again when nobody knows how far it got? Judged on its words alone; unsure means no. */
export function repeatable(program: string): boolean {
  // strings are taken out first, so an address or a search text cannot look like a step
  const bare = program.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, '""').replace(/(^|\s)#[^\n]*/g, '$1');
  if (/['"`={}]/.test(bare.replace(/""/g, ''))) return false;
  if (process.env.AGENTSURF_YGG_AGENT && /\bopen\s*\(/.test(bare)) return false;
  const steps = bare.split(/[;\n]/).map((s) => s.trim()).filter(Boolean);
  return steps.length > 0 && steps.every((s) => REPEATABLE.test(/^([a-z]+)\s*\([^()]*\)$/.exec(s)?.[1] ?? ''));
}

/** The program from the argument, a file or stdin; undefined after saying what is wrong with the arguments. */
async function programOf(f: Flags): Promise<string | undefined> {
  const given = f._.slice(1).join(' ');
  const bad = (text: string) => {
    console.error(text);
    process.exitCode = 2;
    return undefined;
  };
  const page = f['open-file'];
  if (page !== undefined && (typeof page !== 'string' || !page || page === '-')) return bad('agentsurf run: --open-file needs a file path');
  if (page && (f.session || f.store || f.cdp)) return bad('agentsurf run: --open-file uses a temporary session, omit --session, --store and --cdp');
  if (f.js !== undefined && (typeof f.js !== 'string' || !f.js || f.js === '-')) return bad('agentsurf run: --js needs a JavaScript file');
  if (f.file === true || (f.file && given)) return bad(f.file === true ? 'agentsurf run: -f needs a file (or - for stdin)' : 'agentsurf run: give the program as an argument or with -f, not both');
  const from = typeof f.file === 'string' ? f.file : given;
  let program = given;
  if (from === '-' || (!from && !page && !f.js && !process.stdin.isTTY)) program = await readStdin();
  else if (f.file) {
    try {
      program = readFileSync(from, 'utf8').replace(/^\ufeff/, '');
    } catch (e) {
      return bad(`agentsurf run: cannot read ${from}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
    }
  }
  if (typeof f.js === 'string') {
    try {
      const code = readFileSync(f.js, 'utf8');
      program += '\njs(json=' + JSON.stringify(code) + ')';
    } catch (e) {
      return bad(`agentsurf run: cannot read ${f.js}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
    }
  }
  return page || program.trim() ? program : bad('usage: agentsurf run "<program>"   (or -f FILE, or - for stdin)');
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let s = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (s += c));
    process.stdin.on('end', () => resolve(s));
  });
}
