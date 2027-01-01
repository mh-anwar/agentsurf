import { existsSync, unwatchFile, watchFile } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { questionText, type Answer, type Question } from '../../../guard/ask.ts';
import { newSession, saveSession, type SessionRecord } from '../../../session.ts';
import { AwError, type Store } from '../../../types.ts';
import { surfaceRequest, validRevision } from './surface.ts';

export interface Profile {
  agent: string;
  origin: string;
  revision: string;
  file: string;
}

export function validGrant(grant: any): grant is { directory: string; revision: string } {
  return typeof grant?.directory === 'string' && isAbsolute(grant.directory) && validRevision(grant.revision);
}

export async function directory(p: Profile) {
  const grant = await surfaceRequest(p.agent, { type: 'surface_access', url: p.origin + '/', revision: p.revision });
  if (!validGrant(grant) || grant.revision !== p.revision) throw new AwError('policy', 'Profile access denied.');
  return grant.directory;
}

// The normal store has only an opaque reference. A fork, schedule or other
// store reader cannot obtain a signed-in cookie jar by copying the record.
export async function restoreProfile(stub: SessionRecord, agent: string, watch: (dir: string) => void) {
  const p = stub.ygg!;
  if (p.agent !== agent || !/^[a-f0-9]{48}$/.test(p.file)) throw new AwError('policy', 'Wrong agent.');
  const dir = await directory(p);
  watch(dir);
  const rec: SessionRecord = JSON.parse(await readFile(join(dir, p.file), 'utf8'));
  if (rec.id !== stub.id || rec.ygg?.file !== p.file) throw new AwError('policy', 'Wrong profile.');
  return rec;
}

export async function saveYggProfile(store: Store, rec: SessionRecord, ttl: number, base: SessionRecord | undefined, watch: (dir: string) => void) {
  const p = rec.ygg!;
  const dir = await directory(p);
  watch(dir);
  const file = randomBytes(24).toString('hex');
  const path = join(dir, file);
  p.file = file;
  rec.touched = Date.now();
  await writeFile(path, JSON.stringify(rec), { flag: 'wx', mode: 0o600 });
  try {
    await saveSession(store, { ...newSession(rec.id), ygg: p }, ttl, base);
  } catch (e) {
    await unlink(path).catch(() => {});
    throw e;
  }
  if (base?.ygg && /^[a-f0-9]{48}$/.test(base.ygg.file)) await unlink(join(dir, base.ygg.file)).catch(() => {});
}

// Stop removes this generation's directory even if AgentSurf is idle. A new
// generation uses another path, so a quick allow cannot revive old tabs.
export function watchProfile(dir: string, revoke: () => void) {
  const check = () => { if (!existsSync(dir)) revoke(); };
  watchFile(dir, { persistent: false, interval: 250 }, check);
  check();
  return () => unwatchFile(dir, check);
}

export async function askOwner(p: Profile, q: Question, signal: AbortSignal): Promise<Answer> {
  try {
    const answer = await surfaceRequest(p.agent, {
      type: 'surface_action', url: p.origin + '/', revision: p.revision, detail: questionText(q),
    }, 120000, signal);
    return !signal.aborted && answer?.approved === true ? 'yes' : 'no';
  } catch {
    return 'gone';
  }
}
