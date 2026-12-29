// Shots from abandoned retries are private to a run. Publish only the images the final report references.
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { htmlReport, type Summary } from './report.ts';

const imageName = /^[a-z0-9_-]+\.(?:png|jpe?g|webp)$/i;

// Publish a complete file by replacing the directory entry. Never write through an old symlink or hard link.
function replace(file: string, write: (temp: string) => void) {
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true });
  const work = mkdtempSync(join(dir, '.agentsurf-report-'));
  try {
    const temp = join(work, basename(file));
    write(temp);
    renameSync(temp, file);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export function stageReport(output: string, portable: boolean) {
  const staging = mkdtempSync(join(tmpdir(), 'agentsurf-report-'));
  const path = portable ? output : join(output, 'index.html');
  const cleanup = () => {
    process.off('exit', cleanup);
    rmSync(staging, { recursive: true, force: true });
  };
  process.once('exit', cleanup);
  return {
    staging, path, cleanup,
    publish(summary: Summary) {
      if (!portable && lstatSync(output, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error('Choose a report folder that is not a symbolic link');
      }
      const files = new Set<string>();
      for (const test of summary.tests) {
        if (test.shot) files.add(test.shot);
        for (const shot of test.shots ?? []) files.add(shot.file);
      }
      const embedded = portable ? new Map<string, string>() : undefined;
      let bytes = 0;
      for (const file of files) {
        if (!imageName.test(file)) throw new Error('Unsupported report image name');
        const source = join(staging, file);
        const stat = lstatSync(source);
        if (!stat.isFile()) throw new Error('Expected a regular report image');
        if (embedded) {
          bytes += stat.size;
          if (bytes > 64 * 1024 * 1024) throw new Error('Images exceed 64 MiB. Use --report DIR for a folder report.');
          const mime = /\.png$/i.test(file) ? 'png' : /\.webp$/i.test(file) ? 'webp' : 'jpeg';
          embedded.set(file, `data:image/${mime};base64,${readFileSync(source).toString('base64')}`);
        } else {
          replace(join(output, file), temp => copyFileSync(source, temp));
        }
      }
      const html = htmlReport(summary, embedded);
      replace(path, temp => writeFileSync(temp, html, { mode: 0o600, flag: 'wx' }));
      // Never remove prior artifacts from a user-selected directory.
      if (!portable && readdirSync(output).some(file => imageName.test(file) && !files.has(file))) {
        return 'Other images remain in this folder. Share only the linked images or use --report-file FILE.html.';
      }
    },
  };
}
