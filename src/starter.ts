// Keep the example independent of the directory where it was created.
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DEFAULT_DIR = 'agentsurf-example';
const HELP = `agentsurf init [directory]
agentsurf init --workshop [directory]

  Create library.html and library.aw in ${DEFAULT_DIR} or a directory you choose.
  The two tests run offline with the built-in engines. Existing files are never replaced.

  agentsurf init
  agentsurf init "my first tests"

  --workshop  Create an offline quiz and two Chrome tests in agentsurf-workshop.
              One fails on purpose. Find and fix the bug with the portable HTML report.`;

const files = {
  'library.html': `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>City library</title>
<style>
  body { margin: 4rem auto; max-width: 30rem; padding: 0 1rem; font: 1.1rem/1.5 system-ui; color: #15372f; }
  button { padding: .5rem 1rem; border: 0; border-radius: .4rem; background: #146451; color: white; font: inherit; cursor: pointer; }
</style>
<main>
  <h1>City library</h1>
  <h2>Opening hours</h2>
  <p>Monday to Friday 9 am to 6 pm</p>
  <p>Sunday closed</p>
  <button>Show Saturday hours</button>
  <p id="hours" role="status"></p>
</main>
<script>
  document.querySelector('button').addEventListener('click', () => {
    document.querySelector('#hours').textContent = 'Saturday 10 am to 4 pm';
  });
</script>
</html>
`,
  'library.aw': `# expect-timeout: 500ms

## Check Sunday hours
# engine: wire
open('file:./library.html')
expect(title='City library')
expect('Sunday closed')

## Show Saturday hours
# engine: ghost
open('file:./library.html')
expect(not='Saturday 10 am to 4 pm')
click('Show Saturday hours')
expect('Saturday 10 am to 4 pm')
`,
};

export function shellPath(dir: string): string {
  if (process.platform === 'win32') return '"' + dir + '"';
  return /^[\w./-]+$/.test(dir) ? dir : "'" + dir.replaceAll("'", "'\\''") + "'";
}

export function writeExample(dir: string, files: Record<string, string>): void {
  mkdirSync(dir, { recursive: true });
  // Include dangling symlinks in the preflight and keep exclusive writes for races.
  const paths = Object.entries(files).map(([name, text]) => ({ path: join(dir, name), text }));
  for (const { path } of paths) {
    if (lstatSync(path, { throwIfNoEntry: false })) throw new Error(`${path} already exists. Nothing was written. Choose another directory`);
  }
  for (const { path, text } of paths) writeFileSync(path, text, { flag: 'wx' });
}

export async function starterCommand(argv: string[]): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(HELP);
    return 0;
  }
  const workshop = argv.includes('--workshop');
  if (workshop) argv = argv.toSpliced(argv.indexOf('--workshop'), 1);
  const [dir = workshop ? 'agentsurf-workshop' : DEFAULT_DIR] = argv;
  if (!dir.trim() || dir.startsWith('-') || argv.length > 1) {
    console.error('agentsurf init takes one optional directory. Quote names containing spaces.\n' + HELP);
    return 2;
  }

  try {
    writeExample(dir, workshop ? (await import('./workshop.ts')).workshopFiles : files);
  } catch (e) {
    console.error(`agentsurf init: ${(e as Error).message}.`);
    return 1;
  }

  const cli = process.env.npm_command === 'exec' ? 'npx --offline -y agentsurf' : 'agentsurf';
  const cd = dir === '.' ? '' : `  cd ${shellPath(dir)}\n`;
  if (workshop) {
    console.log(`Created the Low Tide workshop in ${dir}. One test fails on purpose.

${cd}  ${cli} test field-guide.aw --report-file report.html

Open report.html to compare the screenshots and find the missing hint. README.md walks through the fix.`);
    return 0;
  }
  console.log(`Created library.html and library.aw in ${dir}.

${cd}  ${cli} test library.aw --verbose

Look for "2 passed". Change "Sunday closed" in library.html and run the tests again to see which check fails.`);
  return 0;
}
