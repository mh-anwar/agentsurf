// The failure once more, short, after the output of a failed run in a shell. Agents pipe the output through head, tail
// or grep, which drops the line that says it failed and replaces the exit code with the filter's own.

import { fstatSync } from 'node:fs';

/** `failed: wait('Total') — "Total" did not appear within 10 s`, or undefined when the output already ends on it. */
export function failureLine(text: string): string | undefined {
  const lines = text.trimEnd().split('\n');
  const said = (l: string) => l.startsWith('✗ ') || l.startsWith('blocked: ');
  // the run's own lines come first, the page after them; a session that could not be saved is said at the end
  const why = said(lines[0]) ? lines[0] : said(lines[lines.length - 1]) ? lines[lines.length - 1] : lines[0];
  if (lines.length === 1 && said(why)) return undefined;
  const short = why.replace(/^(?:✗|blocked:) /, '').replace(/\s+/g, ' ');
  return `${why.startsWith('blocked: ') ? 'blocked' : 'failed'}: ${short.length > 160 ? short.slice(0, 159) + '…' : short}`;
}

/**
 * Print a failed run's last line: on stdout, and when stdout is a pipe also on stderr, which `| grep words` lets through.
 * (A pipe of the shell's; a program that starts this one and reads both gets it once more, which is harmless.)
 */
export function sayFailure(text: string, out = (s: string) => console.log(s), err = (s: string) => console.error(s)): void {
  const line = failureLine(text);
  if (!line) return;
  out(line);
  try {
    if (fstatSync(1).isFIFO()) err(line);
  } catch {
    // stdout is closed: nothing to say it to
  }
}

/** `| head -5` closes the pipe while the page is still being printed: that ends the output, not the program. */
export function survivePipe(): void {
  process.stdout.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code !== 'EPIPE') throw e;
  });
}
