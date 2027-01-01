import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Installation identity, separate from profiles and session exports.
export function installationKey() {
  const dir = process.env.AGENTSURF_HOME || join(homedir(), '.agentsurf');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, 'ygg.key');
  try {
    writeFileSync(path, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  const info = lstatSync(path);
  if (!info.isFile() || info.size !== 64 || (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077)))
    throw Error('invalid installation key');
  const key = readFileSync(path, 'utf8');
  if (!/^[0-9a-f]{64}$/.test(key)) throw Error('invalid installation key');
  return key;
}
